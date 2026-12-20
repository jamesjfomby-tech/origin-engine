/**
 * OriginHost (slice 53): the engine's drawing systems inside a game that already has a renderer,
 * a scene, a camera and a render loop, and keeps all four.
 *
 *   const origin = await OriginHost.adopt({ THREE, renderer, scene, camera, surface, systems });
 *   origin.frame(dtMs, { position, heading, speed, mounted }); // before the game's render
 *   origin.render();                                           // in place of renderer.render()
 *
 * Rules:
 *  - Every system draws in a named group of its own ("origin terrain", "origin meadow", …) and has
 *    its own switch. A system that is off costs nothing: it is built when it is first switched on
 *    and taken down when it is switched off.
 *  - A system can also be paused (pause()): hidden and idle, its meshes, textures and shaders kept,
 *    and the game's lights, fog and shadows put back. It is on again within a frame, for a door
 *    the player goes in and out of. Switching it off is what frees its memory.
 *  - The game's property stays the game's. The renderer's settings, the scene's fog and background
 *    and the game's lights are put back when the system that needed them goes off, and renderer
 *    state a draw touches is put back after the draw.
 *  - A system that throws is switched off, its group is removed, the reason is recorded and the
 *    game is told (onSwitch), so the game can show its own again. The rest keep running.
 *  - The game's rays do not hit the engine's meshes. A game that gathers meshes into a list of its
 *    own must leave these groups out (userData.host marks them).
 *  - Work before the draw shares one budget (budgetMs). Systems run in a fixed order, the ground
 *    first; each is told what is left, and each always gets to do its smallest step, so a busy
 *    frame delays detail and never starves the ground.
 */
import { ForestLook } from "../../renderer/src/trees.ts";
import type { WorldSpec } from "../../terrain/src/surface.ts";
import { seasonLook, seasonMix, seasonalWeather, SEASONS, type Climate, type Season, type SeasonLook, type SeasonMix } from "../../lighting/src/season.ts";
import { makeWet, wetAll, wetUniforms } from "../../renderer/src/weather.ts";
import { Air, blendSky } from "../../lighting/src/air.ts";
import type { LookZones } from "../../lighting/src/zones.ts";
import { CALM, COMFORT, FlashLimit, type Comfort } from "../../lighting/src/comfort.ts";
import { RimLight } from "../../renderer/src/rim.ts";
import { overcast, steadyWeather, weatherLook, type WeatherCycle, type WeatherKind, type WeatherLook, type WeatherState } from "../../lighting/src/weather.ts";
import { skyAt, type SkyState } from "../../lighting/src/index.ts";
import { qualityNames, type QualityNames } from "../../experience/src/quality-names.ts";
import { surfaceFor } from "../../workers/src/jobs.ts";
import type { GenerationPool } from "../../workers/src/pool.ts";
import { ThreeBackend, type RenderStats, type ThreeWorld } from "../../renderer/src/three.ts";
import { HostMaterials, Readiness, type PrepareOptions } from "./ready.ts";
import { BUILDERS, type HostSystem, type MeadowSystem, type SystemConfigs, type TerrainSystem } from "./systems.ts";

type Three = any;

/** In the order they run: the ground before what stands on it, light before what reflects it. */
export const HOST_SYSTEMS = ["terrain", "canopy", "meadow", "plants", "water", "characters", "sky", "weather", "look", "shadows", "post"] as const;
export type HostSystemName = (typeof HOST_SYSTEMS)[number];

/** Where the player is this frame. Heading 0 looks along −z; forward is (−sin h, −cos h). */
export interface Traveler {
  position: { x: number; y?: number; z: number };
  heading?: number;
  /** Metres a second. */
  speed?: number;
  mounted?: boolean;
  /** Hour of the game's day, 0 to 24, for sky, water and haze. */
  hour?: number;
}

export interface HostFrame {
  dtMs: number;
  /** Seconds since the host started. */
  time: number;
  n: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  speed: number;
  mounted: boolean;
  hour: number;
}

export interface HostOptions {
  THREE: Three;
  renderer: any;
  scene: any;
  camera: any;
  /** Main-thread time the systems may use before each draw, ms. */
  budgetMs?: number;
  /** The ground: the name registerSurface() gave the game's module, or one of the engine's specs. */
  surface: WorldSpec;
  /** Workers to build ground, grass and plants in. Without it (or when all die) the page builds them. */
  pool?: GenerationPool | null;
  /** What each system needs. A system left out cannot be switched on. */
  systems: SystemConfigs;
  /** Which of them start switched on. Default: every one that is configured. */
  on?: Partial<Record<HostSystemName, boolean>>;
  /** The game's main light and sky light. Default: the first of each kind in the scene. */
  lights?: { sun?: any; sky?: any };
  /** Detail, 0 (richest) to 4. Usually the governor's level. */
  level?: number;
  /** The game's own words for the levels, richest first. */
  quality?: readonly string[];
  /** Lit materials of ground the game still draws itself: they get wet and snowed on with the engine's, and their sand is wet by the sea. */
  ground?: readonly any[];
  /** Called when a system goes on or off, so the game can hide or show its own. */
  onSwitch?: (name: HostSystemName, on: boolean, reason: string) => void;
}

export interface SystemReport {
  on: boolean;
  /** Off for now, with everything it built kept: see pause(). */
  paused: boolean;
  /** Why it is off, or what it fell back to. */
  reason: string;
  failed: boolean;
  buildMs: number;
  /** Main-thread time in frame(): smoothed, and the most in one frame since it went on. */
  ms: number;
  maxMs: number;
  stats: Record<string, unknown>;
}

interface Slot {
  system: HostSystem | null;
  group: any;
  report: SystemReport;
  /** The detail level it was last given. */
  level: number;
}

const clock = () => performance.now();
const EASED = ["rain", "storm", "fog", "cloud", "snow", "hail", "pour", "gust"] as const, LEFT = ["wet", "cover", "flood"] as const;

export class OriginHost {
  readonly THREE: Three;
  readonly backend: ThreeBackend;
  readonly scene: any;
  /** The game may replace its camera: set this too. */
  camera: any;
  readonly surface: ReturnType<typeof surfaceFor>;
  readonly surfaceRef: WorldSpec;
  readonly pool: GenerationPool | null;
  readonly config: SystemConfigs;
  readonly names: QualityNames;
  budgetMs: number;
  level: number;
  /** The game's lights (they light the engine's systems too). */
  readonly lights: { sun: any; sky: any };
  /**
   * The light of the hour, kept apart from the game's scene: applySky() and weather work on these,
   * and only the sky system copies them onto the game's lights, fog and background.
   */
  readonly own: { sun: any; hemi: any; fog: any };
  /** The sky dome, while the sky system is on. */
  dome: any = null;
  sky: SkyState;
  weather: { state: WeatherState; look: WeatherLook } | null = null;
  readonly stats = { frames: 0, /** Frames whose work before the draw went over the budget. */ over: 0, lastMs: 0, maxMs: 0 };
  readonly log: { time: number; system: HostSystemName; on: boolean; reason: string }[] = [];
  last: HostFrame;
  /** The game's own materials, for prepare() to compile ahead of use. */
  readonly materials: HostMaterials = new HostMaterials(this);
  /** The season of the trees and the far forest: host.forest.set({ autumn: 1 }). */
  readonly forest: ForestLook;
  /** The look of the place, while the look system is on (slice 66). */
  zones: LookZones | null = null;
  /** The edge of sky light on people and animals. The engine's characters have it; `host.rim.wear(material)` gives it to the game's own. */
  readonly rim: RimLight;
  /** What the place adds to the hour: the region's colours, a cave, the open sea. host.air.set({ cave: 1 }). */
  readonly air = new Air();
  /** The season, once the game has named one with setSeason(). */
  season: { mix: SeasonMix; look: SeasonLook } | null = null;
  /** 0 new moon, 0.5 full, 1 new again. */
  moon = 0.5;
  private seasonTo: SeasonMix | null = null;
  private snowy = 0.6;
  private skySet = false;
  private gates = new Set<Readiness>();
  private slots = new Map<HostSystemName, Slot>();
  readonly ground: readonly any[];
  private onSwitch?: HostOptions["onSwitch"];
  private disposed = false;

  /** Attach to a game. Systems that cannot start are reported, not thrown: the game goes on. */
  static async adopt(options: HostOptions): Promise<OriginHost> {
    // A WebGPU renderer knows its real backend only after init().
    if (options.renderer?.isWebGPURenderer && options.renderer.hasInitialized?.() === false) await options.renderer.init();
    return new OriginHost(options);
  }

  private constructor(o: HostOptions) {
    const T = (this.THREE = o.THREE);
    this.rim = new RimLight(T);
    if (!o.scene?.isScene) throw new Error("adopt() needs the game's scene.");
    if (!o.camera?.isCamera) throw new Error("adopt() needs the game's camera.");
    this.backend = ThreeBackend.adopt(T, o.renderer);
    this.forest = new ForestLook(this.backend.THREE);
    this.scene = o.scene;
    this.camera = o.camera;
    this.surfaceRef = o.surface;
    this.surface = surfaceFor(o.surface);
    this.pool = o.pool ?? null;
    this.config = o.systems;
    this.budgetMs = o.budgetMs ?? 4;
    this.level = o.level ?? 0;
    this.names = qualityNames(o.quality ?? ["highest", "high", "medium", "low", "lowest"]);
    this.onSwitch = o.onSwitch;
    this.ground = o.ground ?? [];
    if (this.config.weather && o.renderer?.isWebGLRenderer) for (const m of this.ground) makeWet(m, wetUniforms(o.THREE, o.scene), "ground");
    let sun = o.lights?.sun, hemi = o.lights?.sky;
    this.scene.traverse((x: any) => {
      if (x.isDirectionalLight) sun ??= x;
      else if (x.isHemisphereLight) hemi ??= x;
    });
    this.lights = { sun: sun ?? new T.DirectionalLight("#ffffff", 0), sky: hemi ?? new T.HemisphereLight("#ffffff", "#808080", 0) };
    this.own = { sun: new T.DirectionalLight(), hemi: new T.HemisphereLight(), fog: new T.Fog("#b9cde0", 260, 2400) };
    this.sky = skyAt(12);
    const p = this.camera.position;
    this.last = { dtMs: 0, time: 0, n: 0, x: p.x, y: p.y, z: p.z, vx: 0, vz: 0, speed: 0, mounted: false, hour: 12 };
    for (const name of HOST_SYSTEMS) {
      const configured = !!this.config[name];
      this.slots.set(name, { system: null, group: null, level: -1, report: { on: false, paused: false, reason: configured ? "Not switched on." : "Not set up by the game.", failed: false, buildMs: 0, ms: 0, maxMs: 0, stats: {} } });
    }
    for (const name of HOST_SYSTEMS) if (this.config[name] && (o.on ? o.on[name] : true)) this.set(name, true);
  }

  on(name: HostSystemName): boolean {
    return this.slots.get(name)!.report.on;
  }

  /** Whether it is paused: not drawing, and ready to go on in a frame. */
  paused(name: HostSystemName): boolean {
    return this.slots.get(name)!.report.paused;
  }

  /**
   * Stop systems for a while and keep what they built: below ground, in a menu, through a doorway.
   * A paused system draws nothing, does no work and gives the game its lights, fog and shadows back;
   * on() says false and the game is told, as when it goes off. set(name, true) goes on where it was,
   * without building or compiling again; set(name, false) frees it.
   */
  pause(names: HostSystemName | Iterable<HostSystemName>, reason = "Paused by the game."): void {
    const all = new Set(typeof names === "string" ? [names] : names);
    // Last first: shadows and weather work on what the sky and the look have set.
    for (const name of [...HOST_SYSTEMS].reverse()) {
      const slot = this.slots.get(name)!;
      if (!all.has(name) || !slot.report.on) continue;
      slot.report = { ...slot.report, on: false, paused: true, reason };
      slot.group.visible = false;
      this.guard(name, slot, (s) => s.pause?.());
      if (slot.system) this.note(name, false, reason);
    }
  }

  private resume(name: HostSystemName, slot: Slot, reason: string): boolean {
    slot.report = { ...slot.report, on: true, paused: false, reason: slot.system!.reason ?? reason };
    slot.group.visible = true;
    this.guard(name, slot, (s) => {
      s.resume?.();
      if (slot.level !== this.level) s.level?.(this.level);
    });
    slot.level = this.level;
    if (!slot.system) return false;
    this.note(name, true, reason);
    return true;
  }

  /** The group a system draws in, while it is on or paused. */
  group(name: HostSystemName): any | null {
    return this.slots.get(name)?.group ?? null;
  }

  /** The running or paused system, for its own controls (views, fields, maps). */
  system<T extends HostSystem = HostSystem>(name: HostSystemName): T | null {
    return (this.slots.get(name)?.system as T) ?? null;
  }

  /** Switch one system. Returns whether it is on afterwards. */
  set(name: HostSystemName, on: boolean, reason = on ? "Switched on by the game." : "Switched off by the game."): boolean {
    const slot = this.slots.get(name);
    if (!slot) throw new Error(`There is no system called "${name}".`);
    if (this.disposed || (slot.report.on === on && !slot.report.paused)) return slot.report.on;
    // Small lights go into a material before the sun's shadows do: the shadows step aside for them.
    if (name === "look" && this.config.look && this.on("shadows")) {
      this.pause("shadows", "Making room for the look.");
      const now = this.set(name, on, reason);
      this.set("shadows", true);
      return now;
    }
    if (on && slot.report.paused) return this.resume(name, slot, reason);
    if (!on) {
      this.takeDown(name, slot, reason, false);
      return false;
    }
    if (!this.config[name]) return false;
    const T = this.THREE, t0 = clock();
    const group = (slot.group = new T.Group());
    group.name = `origin ${name}`;
    group.userData.host = true;
    // The game's rays pass through: the ground alone is tens of thousands of triangles to the horizon,
    // and the game knows its heights without hitting them. (false stops three.js going into the group.)
    group.raycast = () => false;
    this.scene.add(group);
    try {
      slot.system = BUILDERS[name](this, this.worldFor(name, group));
      slot.system.level?.(this.level);
      slot.level = this.level;
      // Rain may begin later: what can get wet is made ready now, so the weather's first drop compiles nothing.
      if (this.config.weather && this.backend.backend === "webgl2" && (name === "terrain" || name === "plants" || name === "canopy")) wetAll(group, wetUniforms(T, this.scene), () => (name === "terrain" ? "ground" : "foliage"));
    } catch (error) {
      this.takeDown(name, slot, `Could not start: ${(error as Error).message}`, true);
      return false;
    }
    slot.report = { on: true, paused: false, reason: slot.system.reason ?? reason, failed: false, buildMs: +(clock() - t0).toFixed(2), ms: 0, maxMs: 0, stats: {} };
    this.note(name, true, slot.report.reason);
    return true;
  }

  /** What a view is given: the game's scene, the system's group to draw in, and the host's own light. */
  private worldFor(_name: HostSystemName, group: any): ThreeWorld {
    const host = this;
    return {
      scene: this.scene, root: group, ground: group, grass: group, fog: this.own.fog,
      get sky() { return host.dome; },
      sunLight: this.own.sun, hemiLight: this.own.hemi, base: { sun: 1, hemi: 1, fogFar: this.own.fog.far },
    };
  }

  private takeDown(name: HostSystemName, slot: Slot, reason: string, failed: boolean): void {
    try {
      slot.system?.dispose();
    } catch (error) {
      reason += ` (It also failed to clean up: ${(error as Error).message})`;
    }
    slot.system = null;
    if (slot.group) this.scene.remove(slot.group);
    slot.group = null;
    const told = slot.report.on || failed;
    slot.report = { ...slot.report, on: false, paused: false, reason, failed };
    if (told) this.note(name, false, reason);
  }

  private note(system: HostSystemName, on: boolean, reason: string): void {
    this.log.push({ time: +this.last.time.toFixed(2), system, on, reason });
    if (this.log.length > 200) this.log.shift();
    this.onSwitch?.(system, on, reason);
  }

  private guard(name: HostSystemName, slot: Slot, work: (s: HostSystem) => void): void {
    try {
      work(slot.system!);
    } catch (error) {
      this.takeDown(name, slot, `Stopped: ${(error as Error).message}`, true);
    }
  }

  /** Detail level, 0 (richest) to 4: give it the governor's level whenever that changes. */
  setLevel(level: number): void {
    this.level = Math.max(0, Math.min(this.names.levels - 1, Math.round(level)));
    for (const [name, slot] of this.slots) {
      if (!slot.system || slot.report.paused) continue;
      slot.level = this.level;
      if (slot.system.level) this.guard(name, slot, (s) => s.level!(this.level));
    }
  }

  /** The same in the game's own words. */
  setQuality(name: string): void {
    this.setLevel(this.names.levelOf(name));
  }

  get quality(): string {
    return this.names.nameOf(this.level);
  }

  /** The size of the part of the screen the game draws in, in CSS pixels. */
  viewport(): [number, number, number, number] {
    const v = this.backend.renderer.getViewport?.(new this.THREE.Vector4());
    return v ? [v.x, v.y, v.z, v.w] : [0, 0, 1, 1];
  }

  /** Before each draw, after the game has moved its camera and its lights. */
  frame(dtMs: number, traveler: Traveler): void {
    if (this.disposed) return;
    const t0 = clock(), p = traveler.position, speed = traveler.speed ?? 0, h = traveler.heading ?? 0, last = this.last;
    const f: HostFrame = (this.last = {
      dtMs, time: last.time + Math.max(0, dtMs) / 1000, n: last.n + 1, x: p.x, y: p.y ?? this.surface.height(p.x, p.z), z: p.z,
      vx: -Math.sin(h) * speed, vz: -Math.cos(h) * speed, speed, mounted: !!traveler.mounted, hour: traveler.hour ?? last.hour,
    });
    this.pool?.tick();
    this.light(f);
    for (const [name, slot] of this.slots) {
      if (slot.report.paused) {
        if (slot.system?.rest) this.guard(name, slot, (s) => s.rest!(f));
        continue;
      }
      if (!slot.system?.frame) continue;
      const a = clock();
      this.guard(name, slot, (s) => s.frame!(f, Math.max(0.2, this.budgetMs - (a - t0))));
      const ms = clock() - a, r = slot.report;
      r.ms += (ms - r.ms) * (r.ms ? 0.05 : 1);
      r.maxMs = Math.max(r.maxMs, ms);
    }
    for (const gate of this.gates) {
      if (gate.step(Math.max(0.5, this.budgetMs - (clock() - t0)))) this.gates.delete(gate);
      break; // one at a time, in the order they were asked for
    }
    const ms = (this.stats.lastMs = clock() - t0);
    this.stats.frames++;
    this.stats.maxMs = Math.max(this.stats.maxMs, ms);
    if (ms > this.budgetMs) this.stats.over++;
  }

  /**
   * Get a place ready before the player sees it: its ground, grass and plants, its textures and
   * every shader. frame() does the work while the game goes on. See ready.ts.
   */
  prepare(options: PrepareOptions = {}): Readiness {
    const gate = new Readiness(this, options);
    if (this.disposed) gate.cancel();
    else this.gates.add(gate);
    return gate;
  }

  /**
   * The season of everything that shows one: leaves, grass, lying snow and which weather falls.
   * A name, the point in the year from 0 to 1, or a mix. It drifts there over a few seconds;
   * `now` is for a loading screen. `snowy` is how much snow lies in this place's deep winter;
   * `climate` says instead what its winter is like.
   */
  setSeason(season: Season | number | Partial<SeasonMix>, options: { snowy?: number; climate?: Climate | null; now?: boolean } = {}): void {
    this.seasonTo = seasonMix(season);
    if (options.climate !== undefined) this.climate = options.climate ?? undefined;
    if (options.snowy !== undefined) this.snowy = Math.min(1, Math.max(0, options.snowy));
    if (options.now || !this.season) this.turn(1);
  }

  private climate: Climate | undefined;
  /** For everyone's eyes: calmer motion, a limit on flashes, a floor under the night. Change it at any time. */
  readonly comfort: Comfort = { ...COMFORT };
  private flashes = new FlashLimit();

  private turn(k: number): void {
    const to = this.seasonTo!, from = this.season?.mix ?? to, mix = { ...to };
    for (const s of SEASONS) mix[s] = from[s] + (to[s] - from[s]) * k;
    const look = seasonLook(mix, this.snowy, this.climate);
    this.season = { mix, look };
    const lying = Math.max(look.cover, (this.weather?.state.cover ?? 0) * 0.9);
    this.forest.set({ ...look.forest, snow: lying });
    const meadow = this.system<MeadowSystem>("meadow")?.look;
    if (!meadow) return;
    meadow.tint(...look.meadow);
    meadow.snow = lying;
    meadow.growth = look.growth;
  }

  /** The hour's light, under the weather when weather is on. Everything that shows the sky reads it. */
  private light(f: HostFrame): void {
    const s = this.config.sky, w = this.config.weather;
    const dt = Math.max(0, f.dtMs) / 1000;
    this.air.frame(dt);
    const zones = this.zones;
    zones?.frame(dt, f.x, f.z);
    if (this.seasonTo) this.turn(1 - Math.exp(-dt / 2.5));
    // Haze begins to close where the built ground ends, and never nearer to cover a gap in it.
    const built = this.on("terrain") ? this.system<TerrainSystem>("terrain")!.ladder.horizon() : Infinity;
    const haze = this.air.haze(s?.fog?.near ?? 260, Math.min(s?.fog?.far ?? 2400, Math.max(600, built)), s?.cave ?? { near: 6, far: 110 });
    if (zones) { haze.near *= zones.now.sight; haze.far *= zones.now.sight; }
    const clear = { fogNear: haze.near, fogFar: haze.far };
    let sky = this.air.apply(skyAt(f.hour, { peak: s?.peak, azimuth: s?.azimuth, moon: s?.moonlight ? this.moon : undefined }));
    if (zones) sky = zones.sky(sky);
    this.weather = null;
    if (w && this.on("weather")) {
      let state = typeof w.state === "function" ? w.state(f.time) : typeof w.state === "string" ? steadyWeather(w.state as WeatherKind, f.time) : (w.state as WeatherCycle).at(f.time);
      if (typeof w.state === "function") state = this.calm(state, dt);
      if (this.season) state = seasonalWeather(state, this.season.look);
      if (zones) state = zones.weather(state);
      state = { ...state, flash: this.flashes.at(f.time, state.flash, this.comfort.reducedMotion ? Math.min(0.15, this.comfort.flash) : this.comfort.flash) };
      if (this.comfort.reducedMotion) state = { ...state, gust: CALM.gust, wind: [state.wind[0] * CALM.wind, state.wind[1] * CALM.wind] };
      const look = weatherLook(state, clear);
      this.weather = { state, look };
      sky = overcast(sky, state, look);
    }
    // A game's clock may jump (the server's time, a spell, a new place): the light follows within a second.
    if (sky.light < this.comfort.nightFloor) { const k = this.comfort.nightFloor / Math.max(0.05, sky.light), all = sky.key.intensity + sky.hemi.intensity; sky = { ...sky, light: this.comfort.nightFloor, hemi: { ...sky.hemi, intensity: sky.hemi.intensity + all * (k - 1) } }; }
    this.sky = this.skySet && dt > 0 && dt < 1 ? blendSky(this.sky, sky, 1 - Math.exp(-dt / 0.3)) : sky;
    this.skySet = true;
    this.rim.frame(this.sky, Math.max(this.air.cave, zones?.air.cave ?? 0));
    this.own.fog.near = clear.fogNear;
    this.own.fog.far = clear.fogFar;
  }

  /** A game's own weather may change from one frame to the next. What falls and covers the sky does so within seconds. */
  private calm(to: WeatherState, dt: number): WeatherState {
    const from = this.eased;
    if (!from || !(dt < 1)) return (this.eased = { ...to });
    const k = 1 - Math.exp(-dt / 1.2);
    for (const n of EASED) from[n] += (to[n] - from[n]) * k;
    // Ground soaks and whitens slower than rain starts.
    const slow = 1 - Math.exp(-dt / 4);
    for (const n of LEFT) from[n] += (to[n] - from[n]) * slow;
    return { ...to, ...Object.fromEntries([...EASED, ...LEFT].map((n) => [n, from[n]])) };
  }
  private eased: WeatherState | null = null;

  /**
   * Draw the game's scene: shadows, reflections and post-processing around one render of it.
   * In place of renderer.render(scene, camera), in the same viewport. Renderer state is put back.
   */
  render(): RenderStats {
    const r = this.backend.renderer, rect = this.viewport();
    const saved = { autoReset: r.info?.autoReset, autoClear: r.autoClear, scissor: r.getScissorTest?.(), box: r.getScissor?.(new this.THREE.Vector4()), target: r.getRenderTarget?.() ?? null };
    // Extra passes count towards the frame, as they cost it. A game that resets by hand keeps its count.
    if (saved.autoReset) {
      r.info.autoReset = false;
      r.info.reset();
    }
    try {
      for (const [name, slot] of this.slots) if (slot.system?.before && !slot.report.paused) this.guard(name, slot, (s) => s.before!(rect, this.last.time));
      let drawn = false;
      const post = this.slots.get("post")!;
      if (post.system?.draw && !post.report.paused) {
        this.guard("post", post, (s) => s.draw!(rect));
        drawn = !!post.system;
      }
      if (!drawn) {
        if (this.dome) this.dome.position.copy(this.camera.position);
        r.render(this.scene, this.camera);
      }
    } finally {
      if (saved.target !== (r.getRenderTarget?.() ?? null)) r.setRenderTarget(saved.target);
      r.setViewport?.(rect[0], rect[1], rect[2], rect[3]);
      if (saved.box) r.setScissor(saved.box);
      r.setScissorTest?.(saved.scissor);
      r.autoClear = saved.autoClear;
      if (r.info) r.info.autoReset = saved.autoReset;
    }
    const i = r.info?.render ?? {};
    return { calls: i.drawCalls ?? i.calls ?? 0, triangles: i.triangles ?? 0 };
  }

  /** What runs, why, and what it costs: for a panel, a log or a bug report. */
  report(): { renderer: string; three: string; level: number; quality: string; budgetMs: number; frames: number; framesOverBudget: number; maxMs: number; workers: number; systems: Record<HostSystemName, SystemReport> } {
    const systems = {} as Record<HostSystemName, SystemReport>;
    for (const [name, slot] of this.slots) systems[name] = { ...slot.report, reason: (slot.report.on ? slot.system?.reason : undefined) ?? slot.report.reason, ms: +slot.report.ms.toFixed(3), maxMs: +slot.report.maxMs.toFixed(2), stats: slot.system?.stats?.() ?? {} };
    return {
      renderer: this.backend.reason, three: String(this.THREE.REVISION), level: this.level, quality: this.quality, budgetMs: this.budgetMs,
      frames: this.stats.frames, framesOverBudget: this.stats.over, maxMs: +this.stats.maxMs.toFixed(2), workers: this.pool?.workersAlive ?? 0, systems,
    };
  }

  /** Take everything down and leave the game's renderer, scene and lights as they were. */
  dispose(): void {
    if (this.disposed) return;
    for (const gate of this.gates) gate.cancel();
    this.gates.clear();
    for (const name of [...HOST_SYSTEMS].reverse()) this.set(name, false, "The host was closed.");
    this.disposed = true;
    this.rim.dispose();
    this.backend.dispose();
  }
}
