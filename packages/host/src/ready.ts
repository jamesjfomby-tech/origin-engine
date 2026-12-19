/**
 * Readiness (slices 56 and 57): nothing is shown before it can be drawn whole.
 *
 *   origin.materials.register(material, { variants: ["shadows", "instanced"] });
 *   const gate = origin.prepare({ x, z, textures, levels: "all" });
 *   ... origin.frame() works on it, a little each frame, while a loading screen or a journey plays ...
 *   if (gate.ready) openTheDoor();
 *
 * A gate waits for four things: textures decoded and on the graphics card, the ground built, the
 * grass and plants near the place built, and the shaders linked. The old place keeps drawing.
 *
 * A gate is a promise to the player, not a trap: after `limitMs` it opens anyway and says what
 * was missing (`late`), so a texture that never loads cannot lock anybody out.
 */
import { SceneWarmer } from "../../renderer/src/warm.ts";
import type { HostSystemName, OriginHost } from "./host.ts";

export type MaterialVariant = "plain" | "shadows" | "instanced" | "instanced-color" | "skinned";

export interface PrepareOptions {
  /** Where the player will stand. Left out: where they are. */
  x?: number;
  z?: number;
  /** Textures this place shows. Their images may still be loading. */
  textures?: readonly any[];
  /** Objects whose textures and materials this place needs, in the scene or not yet. */
  objects?: readonly any[];
  /** Grass and plants to wait for, m. The rest of their range fills after arrival. */
  meadowRadius?: number;
  plantRadius?: number;
  /** Compile for the current detail level, for every level the governor can choose, or not at all. */
  levels?: "current" | "all" | "none";
  /** Open anyway after this long. */
  limitMs?: number;
  /** Time a frame may spend on it, when more than the host's budget leaves: behind a loading screen nothing has to be smooth. */
  budgetMs?: number;
}

const clock = () => performance.now();
const list = (m: any): any[] => (Array.isArray(m) ? m : m ? [m] : []);
const isTexture = (v: any) => !!v?.isTexture && !v.isRenderTargetTexture && !v.isDataTexture && !v.isDataArrayTexture;

/** Has this texture pixels to show? Canvases and bitmaps have; an image has once it is decoded. */
export function textureDecoded(t: any): boolean {
  const images = Array.isArray(t.image) ? t.image : [t.image ?? t.source?.data];
  return images.length > 0 && images.every((i: any) => !!i && (i.complete === undefined || (i.complete && i.naturalWidth > 0)) && (i.width ?? i.videoWidth ?? 1) > 0);
}

/** Every texture a material can sample, its own maps and those in its uniforms. */
export function materialTextures(material: any): any[] {
  const out = new Set<any>();
  for (const m of list(material)) {
    for (const v of Object.values(m)) if (isTexture(v)) out.add(v);
    for (const u of Object.values(m.uniforms ?? {}) as any[]) if (isTexture(u?.value)) out.add(u.value);
  }
  return [...out];
}

/** The game's own materials, compiled before anything uses them. */
export class HostMaterials {
  private host: OriginHost;
  /** Kinds of object already compiled, by level and target. */
  readonly compiled = new Set<string>();
  private entries = new Map<any, { variants: MaterialVariant[]; geometry: any }>();
  constructor(host: OriginHost) {
    this.host = host;
  }

  /** `geometry`: one the material is used with, because its attributes are part of the shader. */
  register(material: any, options: { variants?: MaterialVariant[]; geometry?: any } = {}): void {
    this.entries.set(material, { variants: options.variants?.length ? options.variants : ["plain"], geometry: options.geometry });
  }

  forget(material: any): void {
    this.entries.delete(material);
  }

  get size(): number {
    return this.entries.size;
  }

  /** One object for each way a registered material is drawn. They are never added to the scene. */
  proxies(): any[] {
    const T = this.host.THREE, out: any[] = [];
    let plain: any = null;
    for (const [material, { variants, geometry }] of this.entries) {
      const g = geometry ?? (plain ??= sample(T));
      const shadowed = variants.includes("shadows") ? [false, true] : [false];
      const kinds = variants.filter((v) => v !== "shadows");
      for (const kind of kinds.length ? kinds : (["plain"] as const)) for (const receive of shadowed) {
        let o: any;
        if (kind === "instanced" || kind === "instanced-color") {
          o = new T.InstancedMesh(g, material, 1);
          if (kind === "instanced-color") o.instanceColor = new T.InstancedBufferAttribute(new Float32Array([1, 1, 1]), 3);
        } else {
          o = new T.Mesh(g, material);
          if (kind === "skinned") o.isSkinnedMesh = true;
        }
        o.receiveShadow = receive;
        out.push(o);
      }
    }
    return out;
  }
}

function sample(T: any): any {
  const g = new T.BufferGeometry(), a = (n: number) => new T.BufferAttribute(new Float32Array(n * 3), n);
  for (const [name, n] of [["position", 3], ["normal", 3], ["uv", 2], ["color", 3]] as const) g.setAttribute(name, a(n));
  return g;
}

export class Readiness {
  readonly place: { x: number; z: number } | null;
  ready = false;
  /** What was still missing when the gate opened on its time limit. Empty: everything was there. */
  late: string[] = [];
  readonly startedAt = clock();
  ms = 0;
  /** The dearest step this gate took inside one frame, ms. */
  maxStepMs = 0;
  /** Resolves when the gate opens, whichever way. */
  readonly opened: Promise<Readiness>;
  private open!: (r: Readiness) => void;
  private host: OriginHost;
  private o: PrepareOptions;
  private limitMs: number;
  private textures: Set<any>;
  private levels: number[];
  private home: number;
  private shaders: { warmer: SceneWarmer; objects: any[]; target: any; screen: boolean } | null = null;
  private linked = new Set<any>();
  private compiled = false;

  constructor(host: OriginHost, o: PrepareOptions = {}) {
    this.host = host;
    this.o = o;
    this.limitMs = o.limitMs ?? 15000;
    this.place = o.x === undefined || o.z === undefined ? null : { x: o.x, z: o.z };
    this.opened = new Promise((r) => (this.open = r));
    this.textures = new Set(o.textures ?? []);
    for (const root of o.objects ?? []) root.traverse?.((c: any) => { for (const t of materialTextures(c.material)) this.textures.add(t); });
    this.home = host.level;
    const n = host.names.levels;
    this.levels = o.levels === "none" ? [] : o.levels === "all" ? Array.from({ length: n }, (_, i) => (host.level + i) % n) : [host.level];
    const { x, z } = this.place ?? host.last;
    for (const name of STAGED) host.system(name)?.stage?.(x, z, this.radius(name));
  }

  private radius(name: HostSystemName): number {
    return name === "meadow" ? (this.o.meadowRadius ?? 48) : (this.o.plantRadius ?? 160);
  }

  /** What is not there yet, in words, for a loading screen or a bug report. */
  waiting(): string[] {
    const { x, z } = this.place ?? this.host.last, out: string[] = [];
    if (this.textures.size) out.push(`${this.textures.size} texture${this.textures.size > 1 ? "s" : ""}`);
    for (const name of STAGED) {
      const share = this.host.system(name)?.staged?.(x, z, this.radius(name)) ?? 1;
      if (share < 1) out.push(`${name} ${Math.floor(share * 100)}%`);
    }
    if (!this.compiled) out.push(this.levels.length ? `shaders for ${this.levels.length} level${this.levels.length > 1 ? "s" : ""}` : "shaders");
    return out;
  }

  /** Called by host.frame(). Spends about `ms`, always moves forward. */
  step(ms: number): boolean {
    if (this.ready) return true;
    const t0 = clock();
    ms = Math.max(ms, this.o.budgetMs ?? 0);
    this.upload(ms);
    if (!this.compiled) this.compiled = this.warm(Math.max(0.5, ms - (clock() - t0)));
    const waiting = this.waiting();
    this.ms = clock() - this.startedAt;
    this.maxStepMs = Math.max(this.maxStepMs, clock() - t0);
    if (waiting.length && this.ms < this.limitMs) return false;
    this.finish(waiting);
    return true;
  }

  /** The journey was called off. */
  cancel(): void {
    if (this.ready) return;
    for (const name of STAGED) this.host.system(name)?.unstage?.();
    this.finish(["called off"]);
  }

  private finish(late: string[]): void {
    this.late = late;
    this.ready = true;
    if (this.host.level !== this.home && !this.compiled) this.host.setLevel(this.home);
    this.open(this);
  }

  private upload(ms: number): void {
    const t0 = clock(), r = this.host.backend.renderer;
    for (const t of this.textures) {
      if (!textureDecoded(t)) continue;
      // A context that was lost, or a texture the card refuses: it is tried again when it is drawn.
      try { r.initTexture?.(t); } catch { /* drawn later */ }
      this.textures.delete(t);
      if (clock() - t0 >= ms) return;
    }
  }

  /** One level at a time: compile what it draws, to the screen and to the post-processing target, then link. */
  private warm(ms: number): boolean {
    const host = this.host, r = host.backend.renderer;
    if (typeof r?.compile !== "function") return true;
    if (!this.shaders) {
      const level = this.levels[0];
      if (level === undefined) return this.link(ms);
      if (host.level !== level) host.setLevel(level);
      host.system("shadows")?.frame?.({ ...host.last, n: 1 }, ms); // new materials join the cascades
      host.system("post")?.warm?.();
      this.shaders = { warmer: this.warmer(level, "target"), objects: [...host.materials.proxies(), ...(this.o.objects ?? [])], target: host.system("post")?.target?.() ?? null, screen: false };
      return false;
    }
    const s = this.shaders, roots = { traverse: (f: (o: any) => void) => { host.scene.traverse(f); for (const o of s.objects) o.traverse(f); } };
    const before = r.getRenderTarget?.() ?? null;
    r.setRenderTarget?.(s.screen ? null : s.target);
    let done = false;
    try {
      done = s.warmer.step(roots, host.camera, ms, host.scene);
    } finally {
      r.setRenderTarget?.(before);
    }
    if (!done) return false;
    // With post-processing the scene is drawn into its target; the plain screen path is the fallback.
    if (s.target && !s.screen) {
      s.screen = true;
      s.warmer = this.warmer(this.levels[0]!, "screen");
      return false;
    }
    this.shaders = null;
    this.levels.shift();
    if (!this.levels.length && host.level !== this.home) host.setLevel(this.home);
    return false;
  }

  /** What one gate compiled, the next does not look at again. */
  private warmer(level: number, target: string): SceneWarmer {
    return new SceneWarmer(this.host.backend.renderer, undefined, this.host.materials.compiled, `${level}|${target}|`);
  }

  /** Programs link in the driver's own threads: ask for each one's uniforms only when it is done. */
  private link(ms: number): boolean {
    const t0 = clock();
    let all = true;
    for (const p of this.host.backend.renderer.info?.programs ?? []) {
      if (this.linked.has(p)) continue;
      if (p.isReady?.() === false) { all = false; continue; }
      try { p.getUniforms?.(); p.getAttributes?.(); } catch { /* reported when it is drawn */ }
      this.linked.add(p);
      if (clock() - t0 >= ms) return false;
    }
    return all;
  }
}

/** The systems that build something for a place. */
const STAGED = ["terrain", "canopy", "meadow", "plants"] as const;
