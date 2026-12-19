/**
 * The systems a host can attach (slice 53), each a small adapter from one drawing view to the
 * host's frame. What a system needs is data (its config); how the view works stays in
 * packages/renderer.
 */
import { HorizonLadder } from "../../terrain/src/horizon.ts";
import { GrassField, tuftInstances } from "../../vegetation/src/field.ts";
import { FloraField, type FloraSpecies } from "../../vegetation/src/flora.ts";
import { canopyShell, PLANT_KINDS, PlantField, type ForestSpec } from "../../vegetation/src/plants.ts";
import { WaterMap, type WaterSpec } from "../../water/src/index.ts";
import { WEATHER_LEVELS, CHARACTER_LEVELS, FLORA_LEVELS, PLANT_LEVELS, POST_LEVELS, SHADOW_LEVELS, WATER_LEVELS, type EffectLevel, type PlantLevel } from "../../renderer/src/visual.ts";
import { CanopyView, PlantView } from "../../renderer/src/plants.ts";
import type { TreeModel } from "../../renderer/src/trees.ts";
import { shedding } from "../../workers/src/jobs.ts";
import { FloraView, grassTufts, MeadowLook, type FloraModel } from "../../renderer/src/meadow.ts";
import { WaterView, type WaterSource, type WaterViewOptions } from "../../renderer/src/water.ts";
import { WeatherView } from "../../renderer/src/weather.ts";
import { CharacterView } from "../../renderer/src/characters.ts";
import { applySky, SunShadows } from "../../renderer/src/look.ts";
import { PostStack, type PostOptions } from "../../renderer/src/post.ts";
import type { ThreeWorld } from "../../renderer/src/three.ts";
import type { CharacterInput } from "../../animation/src/characters.ts";
import type { Rig } from "../../animation/src/rigs.ts";
import type { WeatherCycle, WeatherKind, WeatherState } from "../../lighting/src/weather.ts";
import type { HostFrame, HostSystemName, OriginHost } from "./host.ts";

/** One attached system. Everything but dispose() is optional. */
export interface HostSystem {
  /** What it draws with, when that is not the best path. */
  reason?: string;
  /** Streaming and placement, before the draw. `ms` is what is left of the host's budget. */
  frame?(f: HostFrame, ms: number): void;
  /** Extra renders, right before the draw. */
  before?(rect: [number, number, number, number], time: number): void;
  /** Draws the whole scene in place of renderer.render(). Only post-processing has this. */
  draw?(rect: [number, number, number, number]): void;
  level?(level: number): void;
  /** Build for a place the player is about to jump to, beside the one they are in. */
  stage?(x: number, z: number, radius: number): void;
  /** How much of a place is built, 0 to 1. */
  staged?(x: number, z: number, radius: number): number;
  unstage?(): void;
  /** Compile what only this system draws (post-processing passes). */
  warm?(): void;
  /** The target the scene is drawn into, when it is not the screen. */
  target?(): any;
  stats?(): Record<string, unknown>;
  dispose(): void;
}

const NO_FOREST: ForestSpec = { seed: 1 };

export interface SystemConfigs {
  /** Ground to the horizon. The defaults reach 2 km. */
  terrain?: { levels?: number; gridCells?: number; baseSpacing?: number; /** A lit material with vertex colours; default Lambert. */ material?: any };
  /** Resident grass. */
  meadow?: {
    radius?: number; cellSize?: number; bladesPerCell?: number; seed?: number;
    /**
     * The plants between the blades, by name: what they look like and, unless the surface has a
     * flora() of its own, where they grow. MEADOW_FLORA holds the built-in ones.
     */
    species?: Record<string, FloraModel & Partial<Omit<FloraSpecies, "name">>>;
    /** How far from the traveler they are kept, m. */
    floraRadius?: number;
    /** False where a game draws its own blades or wants none. */
    blades?: boolean;
  };
  /** Trees, bushes and ferns. A surface with trees() places its own trees; cellSize is then its cell. */
  plants?: { forest?: ForestSpec; radius?: number; cellSize?: number; perCell?: { trees: number; bushes: number; ferns: number }; exclude?: (x: number, z: number) => boolean; /** The ground with digs applied, where a game has them. */ ground?: (x: number, z: number) => number; /** Tree models by name: the engine's "conifer" and "broadleaf" replaced, or kinds of the game's own for its trees() to name. */ models?: Record<string, TreeModel> };
  /** The forest beyond the plant models: from the same forest field, or from the game's density of "tree". */
  canopy?: { forest?: ForestSpec; exclude?: (x: number, z: number) => boolean; levels?: number; baseSpacing?: number; /** Where it starts while the plants are off, m. */ from?: number };
  water?: { source: WaterSource | WaterSpec } & Omit<WaterViewOptions, "nearDetail">;
  /** Takes over the game's sun, sky light, fog and background until it is switched off. */
  sky?: { peak?: number; azimuth?: number; radius?: number; disc?: string; fog?: { near: number; far: number } };
  /** A kind of weather, a cycle, or the game's own state for a time in seconds. */
  weather?: { state: WeatherKind | WeatherCycle | ((time: number) => WeatherState); surface?: (x: number, z: number) => number };
  characters?: { rigs: readonly Rig[]; list: () => readonly CharacterInput[]; capacity?: number; ground?: (x: number, z: number) => number };
  shadows?: { margin?: number; bias?: number; normalBias?: number; /** At most this many cascades, for a game whose own scene is dear to draw again. */ cascades?: number; /** Shadows reach no further than this, m. */ far?: number };
  post?: PostOptions;
}

const at = <L extends EffectLevel>(levels: readonly L[], n: number): L => levels[Math.min(levels.length - 1, n)]!;
/** Share of the blades drawn beyond a distance, per detail level. Near grass is never thinned. */
export const MEADOW_LEVELS = [undefined, { radius: 64, keep: 0.7 }, { radius: 48, keep: 0.5 }, { radius: 32, keep: 0.35 }, { radius: 24, keep: 0.2 }] as const;

export interface TerrainSystem extends HostSystem { ladder: HorizonLadder }
export interface MeadowSystem extends HostSystem {
  field: GrassField;
  flora: FloraField | null;
  floraView: FloraView | null;
  /** Wind, wet, night, season tint and the places kept clear: a game sets these as it likes. */
  look: MeadowLook;
}
export interface PlantsSystem extends HostSystem { field: PlantField; view: PlantView }
export interface CanopySystem extends HostSystem { ladder: HorizonLadder; view: CanopyView }
export interface WaterSystem extends HostSystem { map: WaterSource; view: WaterView }
export interface WeatherSystem extends HostSystem { view: WeatherView }
export interface CharactersSystem extends HostSystem { view: CharacterView }

/** A group's meshes take part in shadows: lit ones receive, marked ones cast. */
function shade(group: any, on: boolean): void {
  group?.traverse((o: any) => {
    if (!o.isMesh || o.userData.overlay) return;
    const m = Array.isArray(o.material) ? o.material[0] : o.material;
    o.receiveShadow = on && !!(m?.isMeshLambertMaterial || m?.isMeshStandardMaterial);
    o.castShadow = on && !!o.userData.casts;
  });
}

export const BUILDERS: Record<HostSystemName, (host: OriginHost, world: ThreeWorld) => HostSystem> = {
  terrain(host, world): TerrainSystem {
    const c = host.config.terrain!, s = host.surface, p = host.last;
    const ladder = new HorizonLadder(p.x, p.z, {
      levels: c.levels ?? 6, gridCells: c.gridCells ?? 64, baseSpacing: c.baseSpacing ?? 2, height: s.height, color: s.color,
      builder: host.pool?.ladderBuilder(host.surfaceRef),
    });
    const view = host.backend.ladderView(world, ladder, c.material);
    return {
      ladder,
      frame(f, ms) {
        ladder.update(f.x, f.z, { maxVertices: 4096, maxMs: ms });
        view.sync();
      },
      stage: (x, z) => { if (ladder.detailAt(x, z) !== 0) ladder.stage(x, z); },
      staged: (x, z) => (ladder.detailAt(x, z) === 0 ? 1 : ladder.hasStaged ? ladder.stagedShare() : 0),
      unstage: () => ladder.unstage(),
      stats: () => ({ horizon: ladder.horizon(), surprised: ladder.surprised, verticesBuilt: ladder.verticesBuilt, offThread: ladder.verticesOffThread, uploads: view.uploads }),
      dispose() {
        for (const m of view.meshes) m.geometry.dispose();
        if (!c.material) view.meshes[0]?.material.dispose();
      },
    };
  },

  canopy(host, world): CanopySystem {
    const c = host.config.canopy!, r = host.backend.renderer, clipping = r.localClippingEnabled;
    const shell = canopyShell(c.forest ?? ((x, z) => host.surface.species("tree", x, z)), host.surface.height, c.exclude, undefined, shedding(host.surface, c.forest), c.forest ? null : host.surface.canopy), p = host.last;
    const ladder = new HorizonLadder(p.x, p.z, { height: shell.height, color: shell.color, levels: c.levels ?? 4, gridCells: 64, baseSpacing: c.baseSpacing ?? 16,
      // A worker does not know the game's excluded places, so with those the shell is built here.
      builder: c.exclude ? undefined : host.pool?.canopyBuilder(host.surfaceRef, c.forest),
    });
    const view = new CanopyView(host.backend, world, ladder, host.forest);
    return {
      ladder, view,
      frame(f, ms) {
        ladder.update(f.x, f.z, { maxVertices: 2048, maxMs: ms });
        view.sync();
        const plants = host.system<PlantsSystem>("plants");
        view.setHole(f.x, f.z, plants?.view.level?.trees ?? c.from ?? 320);
      },
      stage: (x, z) => { if (ladder.detailAt(x, z) !== 0) ladder.stage(x, z); },
      staged: (x, z) => (ladder.detailAt(x, z) === 0 ? 1 : ladder.hasStaged ? ladder.stagedShare() : 0),
      unstage: () => ladder.unstage(),
      stats: () => ({ horizon: ladder.horizon(), verticesBuilt: ladder.verticesBuilt, offThread: ladder.verticesOffThread }),
      dispose() {
        for (const m of view.view.meshes) m.geometry.dispose();
        view.view.meshes[0]?.material.dispose();
        r.localClippingEnabled = clipping;
      },
    };
  },

  meadow(host, world): MeadowSystem {
    const c = host.config.meadow!, s = host.surface, cellSize = c.cellSize ?? 16, seed = c.seed ?? 1;
    const field = new GrassField({
      radius: c.radius ?? 96, cellSize, bladesPerCell: c.bladesPerCell ?? 160, seed, height: s.height, density: s.density,
      builder: host.pool?.grassBuilder(host.surfaceRef, cellSize, seed, host.backend.tintPalette, true),
    });
    const look = new MeadowLook(host.THREE), blades = c.blades !== false, tufts = grassTufts(host.THREE, look, host.backend.backend === "webgpu");
    const view = host.backend.grassView(world, field, {
      blade: tufts.blade, material: tufts.material, far: { blade: tufts.far, beyond: 34 },
      instances: (cell) => tuftInstances(cell.blades, cell.count, s.color, host.backend.tintPalette),
    });
    look.uniforms.mBlades!.value = field.radius;
    const given = Object.entries(c.species ?? {}), names = given.map(([n]) => n);
    // With a flora() of its own the game says where; the species then only say how they look.
    const species: FloraSpecies[] = s.flora ? [] : given.filter(([, d]) => d.perCell && d.height).map(([name, { geometry: _g, material: _m, casts: _c, faceSun: _f, ...d }]) => ({ name, ...d }) as FloraSpecies);
    const recipe = { cellSize, seed, species, names };
    const flora = names.length && (s.flora || species.length)
      ? new FloraField({ ...recipe, height: s.height, density: s.density, sites: s.flora }, c.floraRadius ?? 96, host.pool?.floraBuilder(host.surfaceRef, recipe))
      : null;
    const floraView = flora ? new FloraView(host.backend, world, flora, c.species!, look) : null;
    let drawn = 0, level = 0;
    return {
      field, flora, floraView, look,
      get reason() { return floraView?.mode === "plain" ? floraView.reason : undefined; },
      frame(f, ms) {
        const left = Math.min(ms, 1.5), start = performance.now();
        if (blades) {
          field.update(f.x, f.z, { maxCells: 6, maxMs: flora ? left * 0.6 : left }, f.vx, f.vz);
          drawn = view.sync(f.x, f.z, cellSize, at(MEADOW_LEVELS as any, level) as any);
        }
        const sun = host.lights.sun.position, to = host.lights.sun.target.position;
        look.frame(f, { yaw: Math.atan2(sun.x - to.x, sun.z - to.z), elevation: host.on("sky") ? host.sky.elevation : undefined });
        if (!flora) return;
        flora.update(f.x, f.z, { maxCells: 6, maxMs: Math.max(0.2, left - (performance.now() - start)) });
        floraView!.sync(f.x, f.z);
      },
      stage(x, z, r) { if (blades) field.stage(x, z, Math.min(r, field.radius)); flora?.stage(x, z, Math.min(r, flora.radius)); },
      staged: (x, z, r) => Math.min(blades ? field.coverage(x, z, Math.min(r, field.radius)) : 1, flora ? flora.coverage(x, z, Math.min(r, flora.radius)) : 1),
      unstage() { field.unstage(); flora?.unstage(); },
      level(n) { level = n; floraView?.setLevel(at(FLORA_LEVELS, n)); },
      stats: () => ({ ...field.stats(), drawn, offThread: field.generatedOffThread, flora: flora && { ...flora.stats(), offThread: flora.madeOffThread, instances: floraView!.instances() } }),
      dispose() {
        for (const m of view.meshes.values()) m.dispose();
        view.meshes.clear();
        for (const x of [tufts.blade, tufts.far, tufts.material]) x.dispose();
        floraView?.dispose();
      },
    };
  },

  plants(host, world): PlantsSystem {
    const c = host.config.plants!, s = host.surface, forest = c.forest ?? NO_FOREST, cellSize = c.cellSize ?? 32;
    // Without a forest of the engine's, only what the game's surface places grows.
    const perCell = c.perCell ?? { trees: c.forest ? 18 : 0, bushes: 8, ferns: 20 };
    const game = "game" in host.surfaceRef, kinds = [...PLANT_KINDS, ...Object.keys(c.models ?? {}).filter((k) => !(PLANT_KINDS as readonly string[]).includes(k))];
    const field = new PlantField({
      forest, radius: c.radius ?? 320, cellSize, perCell, height: s.height, exclude: c.exclude, ground: c.ground,
      sites: s.trees ?? undefined, species: game ? s.species : undefined, kinds,
      builder: host.pool?.plantBuilder(host.surfaceRef, { forest, cellSize, perCell, kinds }),
    });
    const view = new PlantView(host.backend, world, field, { casts: true, models: c.models, look: host.forest });
    view.setLevel(PLANT_LEVELS[0]!);
    return {
      field, view,
      frame(f, ms) {
        field.update(f.x, f.z, { maxCells: 6, maxMs: Math.min(ms, 1) });
        view.sync(f.x, f.z);
        view.time.value = f.time;
      },
      stage: (x, z, r) => field.stage(x, z, Math.min(r, field.radius)),
      staged: (x, z, r) => field.coverage(x, z, Math.min(r, field.radius)),
      unstage: () => field.unstage(),
      level: (n) => view.setLevel(at(PLANT_LEVELS as PlantLevel[], n)),
      stats: () => ({ ...field.stats(), offThread: field.madeOffThread, uploads: view.stats.uploads }),
      dispose: () => view.dispose(),
    };
  },

  water(host, world): WaterSystem {
    const { source, ...options } = host.config.water!;
    const map = "mesh" in source ? source : new WaterMap(host.surface.height, source);
    const view = new WaterView(host.backend, world, map, { ...options, nearDetail: () => (["meadow", "plants", "characters"] as const).map((n) => host.group(n)).filter(Boolean) });
    return {
      map, view,
      get reason() { return view.mode === "plain" ? view.reason : undefined; },
      frame(f) {
        if (f.n % 6 === 0 || f.n < 3) view.setSky(host.sky);
        if (host.weather) view.flood(host.weather.state.flood);
      },
      before: (rect, time) => void view.update(host.camera, rect, time),
      level: (n) => view.setLevel(at(WATER_LEVELS, n)),
      stats: () => ({ bodies: map.bodies.length, ...view.stats }),
      dispose: () => view.dispose(),
    };
  },

  characters(host, world): CharactersSystem {
    const c = host.config.characters!, view = new CharacterView(host.backend, world, c.rigs, { capacity: c.capacity, casts: true });
    const look = new host.THREE.Vector3(), ground = c.ground ?? host.surface.height;
    return {
      view,
      get reason() { return view.mode === "plain" ? view.reason : undefined; },
      frame(f) {
        const p = host.camera.position;
        host.camera.getWorldDirection(look);
        view.update(c.list(), { x: p.x, y: p.y, z: p.z, fx: look.x, fz: look.z }, f.dtMs / 1000, { ground });
      },
      level: (n) => view.setLevel(at(CHARACTER_LEVELS, n)),
      stats: () => ({ ...view.stats }),
      dispose: () => view.dispose(),
    };
  },

  sky(host, world): HostSystem {
    const c = host.config.sky!, scene = host.scene, { sun, sky: hemi } = host.lights, own = host.own;
    const bg = scene.background, fog = scene.fog, T = host.THREE;
    const before = {
      bg: bg?.isColor ? bg.clone() : null, fog: fog?.isFog ? { color: fog.color.clone(), near: fog.near, far: fog.far } : null,
      sun: { color: sun.color.clone(), intensity: sun.intensity, position: sun.position.clone() },
      hemi: { color: hemi.color.clone(), ground: hemi.groundColor.clone(), intensity: hemi.intensity },
    };
    // A shadow map reaches as far as the game set its light back: keep that distance.
    const back = sun.position.distanceTo(sun.target.position) || 600;
    const lent = [sun, hemi].filter((l) => !l.parent);
    for (const l of lent) world.root.add(l);
    const dome = host.backend.skyDome({ top: "#3d6fb6", mid: "#86acd8", horizon: "#d6e4ee", radius: c.radius ?? Math.min(3500, host.camera.far * 0.9), disc: c.disc ?? "#fff6e0" });
    dome.name = "sky dome";
    world.root.add(dome);
    host.dome = dome;
    if (!before.fog) scene.fog = own.fog;
    if (!before.bg) scene.background = new T.Color();
    const dir = new T.Vector3(), target = new T.Vector3();
    return {
      frame(f) {
        // The dome is repainted six times less often than it is drawn; the light below never lags.
        if (f.n % 6 === 1) applySky(host.backend, { ...world, sky: dome, scene: { background: null } } as ThreeWorld, host.sky);
        own.hemi.intensity = host.sky.hemi.intensity;
        dir.copy(own.sun.position).normalize();
        sun.target.updateWorldMatrix?.(true, false);
        target.setFromMatrixPosition(sun.target.matrixWorld);
        sun.position.copy(target).addScaledVector(dir, back);
        sun.color.copy(own.sun.color);
        sun.intensity = own.sun.intensity;
        hemi.color.copy(own.hemi.color);
        hemi.groundColor.copy(own.hemi.groundColor);
        hemi.intensity = own.hemi.intensity;
        if (scene.fog !== own.fog && scene.fog?.isFog) {
          scene.fog.color.copy(own.fog.color);
          scene.fog.near = own.fog.near;
          scene.fog.far = own.fog.far;
        }
        if (scene.background?.isColor) scene.background.copy(own.fog.color);
      },
      stats: () => ({ elevation: +host.sky.elevation.toFixed(1), cloud: host.sky.cloud ?? 0 }),
      dispose() {
        dome.traverse((o: any) => { o.geometry?.dispose(); o.material?.dispose(); });
        host.dome = null;
        for (const l of lent) l.parent?.remove(l);
        sun.color.copy(before.sun.color);
        sun.intensity = before.sun.intensity;
        sun.position.copy(before.sun.position);
        hemi.color.copy(before.hemi.color);
        hemi.groundColor.copy(before.hemi.ground);
        hemi.intensity = before.hemi.intensity;
        if (before.fog) { fog.color.copy(before.fog.color); fog.near = before.fog.near; fog.far = before.fog.far; }
        scene.fog = fog;
        if (before.bg) bg.copy(before.bg);
        scene.background = bg;
      },
    };
  },

  weather(host, world): WeatherSystem {
    const c = host.config.weather!;
    const top = c.surface ?? ((x: number, z: number) => {
      const level = (host.system<WaterSystem>("water")?.map as WaterMap | undefined)?.levelAt?.(x, z), y = host.surface.height(x, z);
      return level === null || level === undefined ? y : Math.max(level, y);
    });
    const part = (o: any, name: HostSystemName) => { const g = host.group(name); for (let p = o; p && g; p = p.parent) if (p === g) return true; return false; };
    world.root.userData.overlay = true;
    const view = new WeatherView(host.backend, world, {
      surface: top,
      wet: (o) => (part(o, "terrain") ? "ground" : part(o, "plants") || part(o, "canopy") ? "foliage" : null),
    });
    return {
      view,
      get reason() { return view.mode === "plain" ? view.reason : undefined; },
      frame(f) {
        const w = host.weather;
        if (!w) return;
        view.update(host.camera, w.state, w.look, host.sky, f.time, host.viewport()[3] * (host.backend.renderer.getPixelRatio?.() ?? 1));
        // Lightning lifts the sky's light, if the sky is the host's to light.
        if (host.on("sky")) {
          host.lights.sky.intensity = host.own.hemi.intensity;
          if (host.scene.fog?.isFog) { host.scene.fog.near = host.own.fog.near; host.scene.fog.far = host.own.fog.far; }
        }
      },
      level: (n) => view.setLevel(at(WEATHER_LEVELS, n)),
      stats: () => ({ ...view.stats }),
      dispose: () => view.dispose(),
    };
  },

  shadows(host, world): HostSystem {
    const r = host.backend.renderer, sm = r.shadowMap, sun = host.lights.sun;
    const before = { enabled: sm?.enabled, type: sm?.type, casts: sun.castShadow };
    const rig = new SunShadows(host.backend, { ...world, sky: null, sunLight: sun } as ThreeWorld, host.camera, { ...host.config.shadows, keepFlags: true });
    if (rig.mode === "cascades") sun.castShadow = false;
    const groups = () => [...(["terrain", "canopy", "plants", "characters"] as const).map((n) => host.group(n)), host.system<MeadowSystem>("meadow")?.floraView?.group];
    let on = false;
    return {
      reason: rig.mode === "cascades" ? undefined : rig.reason,
      frame(f) {
        // New meshes and materials join twice a second, the game's included.
        if (f.n % 30 === 1 && on) { for (const g of groups()) shade(g, true); rig.adopt(); }
        rig.update();
      },
      level(n) {
        const c = host.config.shadows!, best = at(SHADOW_LEVELS, n);
        const l = { ...best, cascades: Math.min(best.cascades, c.cascades ?? 9), far: Math.min(best.far, c.far ?? Infinity) };
        on = l.cascades > 0;
        for (const g of groups()) shade(g, on);
        rig.setLevel(l);
      },
      stats: () => rig.stats(),
      dispose() {
        rig.dispose();
        for (const g of groups()) shade(g, false);
        sun.castShadow = before.casts;
        if (sm) { sm.enabled = before.enabled; sm.type = before.type; sm.needsUpdate = true; }
      },
    };
  },

  post(host, world): HostSystem {
    const stack = new PostStack(host.backend, host.config.post);
    return {
      get reason() { return stack.mode === "off" ? stack.reason : undefined; },
      frame: (f) => { if (f.n % 6 === 1) stack.setSky(host.sky); },
      draw: (rect) => void stack.render(world, host.camera, rect),
      level: (n) => stack.setLevel(at(POST_LEVELS, n)),
      warm() { const v = host.viewport(), k = host.backend.renderer.getPixelRatio?.() ?? 1; stack.warm(Math.max(1, Math.round(v[2] * k)), Math.max(1, Math.round(v[3] * k))); },
      target: () => stack.sceneTarget(),
      stats: () => ({ passes: stack.lastPasses.length, programs: stack.compiled() }),
      dispose: () => stack.dispose(),
    };
  },
};
