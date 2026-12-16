/**
 * Input mapping: keyboard, gamepad and touch mapped to named game actions (spec slice 38).
 *
 * Game code asks for actions ("move", "jump", "dig"), never for keys or buttons, so the same
 * game runs on a keyboard, a gamepad or a phone, and a player can rebind any action.
 *
 * Rules:
 *  - Deterministic. Device events are queued and applied once a frame in sample(), so game
 *    logic sees one consistent snapshot per frame. A press and release inside one frame
 *    still reports `pressed` for that frame: a quick tap is never lost.
 *  - Nothing sticks. Losing window focus, a gamepad disconnecting or a touch being cancelled
 *    releases every action that source held, so the player never keeps walking on their own.
 *  - Rebinding is a pin: rebind() records why and reset() restores the defaults.
 *  - Saved bindings carry a schema version. Data that is corrupt, from an unknown version or
 *    names unknown actions falls back to the defaults with a reason, and never throws.
 *  - No device is required. No Gamepad API, no touch screen or no DOM at all just means
 *    fewer sources; sample() still returns a valid frame.
 */

import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export type ActionKind = "button" | "axis";

export interface ActionDef {
  id: string;
  kind: ActionKind;
  /** Plain-language description, shown when the player rebinds. */
  label: string;
}

/** One way to drive an action. Axis bindings carry a sign: a key held on `-1` pushes the axis negative. */
export type Binding =
  | { device: "key"; code: string; sign?: 1 | -1 }
  | { device: "pad-button"; index: number; sign?: 1 | -1 }
  | { device: "pad-axis"; index: number; sign?: 1 | -1 }
  | { device: "touch"; control: "move-x" | "move-y" | "look-x" | "look-y"; sign?: 1 | -1 }
  | { device: "virtual"; id: string; sign?: 1 | -1 };

export type DeviceKind = "keyboard" | "gamepad" | "touch" | "none";

export interface ActionState {
  /** Buttons: 0 or 1. Axes: -1 to 1 after the dead zone. */
  value: number;
  down: boolean;
  /** Became down this frame (also true for a tap that went down and up within the frame). */
  pressed: boolean;
  /** Became up this frame. */
  released: boolean;
}

export interface InputFrame {
  frame: number;
  actions: Record<string, ActionState>;
  /** Pointer or touch drag since the last frame, in CSS pixels (for camera look). */
  look: { dx: number; dy: number };
  /** The device that produced the most recent input. */
  device: DeviceKind;
  /** Events applied in this frame. */
  events: number;
}

export interface InputStats {
  frames: number;
  events: number;
  /** Time spent in sample(), last and worst, in ms. */
  sampleMs: number;
  maxSampleMs: number;
  /** Queue time of the oldest event applied in the last frame, in ms (event to sample). */
  latencyMs: number;
  maxLatencyMs: number;
  /** Actions released because their source went away (blur, disconnect, cancel). */
  forcedReleases: number;
  /** Events refused because the queue was full. */
  dropped: number;
}

export interface GamepadLike {
  index: number;
  connected: boolean;
  mapping?: string;
  axes: readonly number[];
  buttons: readonly ({ pressed: boolean; value: number } | number)[];
}

/** The parts of a DOM event target this module uses. */
export interface InputTarget {
  addEventListener(type: string, fn: (e: any) => void, opts?: unknown): unknown;
  removeEventListener(type: string, fn: (e: any) => void, opts?: unknown): unknown;
}

export interface InputOptions {
  actions?: readonly ActionDef[];
  bindings?: Record<string, readonly Binding[]>;
  /** Returns connected gamepads. Defaults to navigator.getGamepads when it exists. */
  gamepads?: () => readonly (GamepadLike | null)[];
  /** Clock in ms. Defaults to performance.now(). */
  now?: () => number;
  /** Stick dead zone, 0 to 1. */
  deadZone?: number;
  /** Touch stick radius in CSS pixels: a drag this far is full deflection. */
  stickRadius?: number;
  /** Events kept between samples before new ones are refused. */
  maxQueue?: number;
}

export const INPUT_SCHEMA = 1;

export const DEFAULT_ACTIONS: readonly ActionDef[] = [
  { id: "move-x", kind: "axis", label: "Move left and right" },
  { id: "move-z", kind: "axis", label: "Move forward and back" },
  { id: "turn", kind: "axis", label: "Turn left and right" },
  { id: "pitch", kind: "axis", label: "Look up and down" },
  { id: "jump", kind: "button", label: "Jump or fly up" },
  { id: "sprint", kind: "button", label: "Run" },
  { id: "dig", kind: "button", label: "Dig the block ahead" },
  { id: "build", kind: "button", label: "Place a block ahead" },
  { id: "menu", kind: "button", label: "Open or close the menu" },
];

/** Standard gamepad layout (W3C "standard" mapping): left stick 0/1, right stick 2/3, A=0, B=1, X=2, Y=3, Start=9, L3=10. */
export const DEFAULT_BINDINGS: Readonly<Record<string, readonly Binding[]>> = {
  "move-x": [
    { device: "key", code: "KeyA", sign: -1 }, { device: "key", code: "KeyD", sign: 1 },
    { device: "pad-axis", index: 0 }, { device: "touch", control: "move-x" },
  ],
  "move-z": [
    { device: "key", code: "KeyW", sign: 1 }, { device: "key", code: "KeyS", sign: -1 },
    { device: "pad-axis", index: 1, sign: -1 }, { device: "touch", control: "move-y", sign: -1 },
  ],
  turn: [
    { device: "key", code: "ArrowLeft", sign: -1 }, { device: "key", code: "ArrowRight", sign: 1 },
    { device: "key", code: "KeyQ", sign: -1 }, { device: "key", code: "KeyE", sign: 1 },
    { device: "pad-axis", index: 2 },
  ],
  pitch: [
    { device: "key", code: "ArrowUp", sign: 1 }, { device: "key", code: "ArrowDown", sign: -1 },
    { device: "pad-axis", index: 3, sign: -1 },
  ],
  jump: [{ device: "key", code: "Space" }, { device: "pad-button", index: 0 }, { device: "virtual", id: "jump" }],
  sprint: [{ device: "key", code: "ShiftLeft" }, { device: "key", code: "ShiftRight" }, { device: "pad-button", index: 10 }, { device: "virtual", id: "sprint" }],
  dig: [{ device: "key", code: "KeyF" }, { device: "pad-button", index: 2 }, { device: "virtual", id: "dig" }],
  build: [{ device: "key", code: "KeyR" }, { device: "pad-button", index: 3 }, { device: "virtual", id: "build" }],
  menu: [{ device: "key", code: "Escape" }, { device: "pad-button", index: 9 }, { device: "virtual", id: "menu" }],
};

type Event =
  | { t: number; kind: "key"; code: string; down: boolean }
  | { t: number; kind: "virtual"; id: string; down: boolean }
  | { t: number; kind: "blur" }
  | { t: number; kind: "touch-move"; x: number; y: number }
  | { t: number; kind: "touch-end" }
  | { t: number; kind: "look"; dx: number; dy: number };

export interface BindingPin {
  action: string;
  bindings: Binding[];
  reason: string;
}

export interface LoadResult {
  ok: boolean;
  reason: string;
}

const clamp1 = (v: number) => (v > 1 ? 1 : v < -1 ? -1 : v);

function sameBinding(a: Binding, b: Binding): boolean {
  if (a.device !== b.device) return false;
  switch (a.device) {
    case "key": return a.code === (b as typeof a).code;
    case "pad-button":
    case "pad-axis": return a.index === (b as typeof a).index;
    case "touch": return a.control === (b as typeof a).control;
    case "virtual": return a.id === (b as typeof a).id;
  }
}

export function describeBinding(b: Binding): string {
  const sign = b.sign === -1 ? " (−)" : "";
  switch (b.device) {
    case "key": return `key ${b.code}${sign}`;
    case "pad-button": return `gamepad button ${b.index}${sign}`;
    case "pad-axis": return `gamepad axis ${b.index}${b.sign === -1 ? " (inverted)" : ""}`;
    case "touch": return `touch ${b.control}${b.sign === -1 ? " (inverted)" : ""}`;
    case "virtual": return `on-screen ${b.id}`;
  }
}

/** True when the value is a well-formed binding. Used to validate saved data. */
export function isBinding(v: unknown): v is Binding {
  if (!v || typeof v !== "object") return false;
  const b = v as Record<string, unknown>;
  if (b.sign !== undefined && b.sign !== 1 && b.sign !== -1) return false;
  switch (b.device) {
    case "key": return typeof b.code === "string" && b.code.length > 0 && b.code.length < 40;
    case "pad-button":
    case "pad-axis": return Number.isInteger(b.index) && (b.index as number) >= 0 && (b.index as number) < 64;
    case "touch": return b.control === "move-x" || b.control === "move-y" || b.control === "look-x" || b.control === "look-y";
    case "virtual": return typeof b.id === "string" && b.id.length > 0 && b.id.length < 40;
    default: return false;
  }
}

export class InputMap {
  readonly actions: readonly ActionDef[];
  private readonly defaults: Record<string, Binding[]>;
  private bindings: Record<string, Binding[]>;
  private readonly pins = new Map<string, BindingPin>();
  private readonly queue: Event[] = [];
  private readonly keys = new Set<string>();
  private readonly virtuals = new Set<string>();
  /** Keys and virtual buttons that went down at some point since the last sample. */
  private readonly tapped = new Set<string>();
  private touch: { x: number; y: number } | null = null;
  private look = { dx: 0, dy: 0 };
  private prev: Record<string, ActionState> = {};
  private padsDown = new Map<number, Set<string>>();
  private device: DeviceKind = "none";
  private frame = 0;
  private readonly gamepads: () => readonly (GamepadLike | null)[];
  /** Poll the Gamepad API. Off after attach() until a pad connects, since polling costs time every frame. */
  private pollPads = true;
  private attached = false;
  private readonly now: () => number;
  private readonly deadZone: number;
  private readonly stickRadius: number;
  private readonly maxQueue: number;
  /** A pending capture(): the next raw key, pad button or stick push becomes a binding. */
  private capturing: { done: (b: Binding | null) => void; until: number; keys: Set<string>; pads: Set<string> } | null = null;
  readonly stats: InputStats = { frames: 0, events: 0, sampleMs: 0, maxSampleMs: 0, latencyMs: 0, maxLatencyMs: 0, forcedReleases: 0, dropped: 0 };

  constructor(o: InputOptions = {}) {
    this.actions = o.actions ?? DEFAULT_ACTIONS;
    const src = o.bindings ?? DEFAULT_BINDINGS;
    this.defaults = {};
    for (const a of this.actions) this.defaults[a.id] = (src[a.id] ?? []).map((b) => ({ ...b }));
    this.bindings = structuredCloneBindings(this.defaults);
    const nav = (globalThis as any).navigator;
    this.gamepads = o.gamepads ?? (nav && typeof nav.getGamepads === "function" ? () => nav.getGamepads() : () => []);
    const perf = (globalThis as any).performance;
    this.now = o.now ?? (perf && typeof perf.now === "function" ? () => perf.now() : () => Date.now());
    this.deadZone = o.deadZone ?? 0.15;
    this.stickRadius = o.stickRadius ?? 60;
    this.maxQueue = o.maxQueue ?? 256;
    for (const a of this.actions) this.prev[a.id] = { value: 0, down: false, pressed: false, released: false };
  }

  // ---------- device events (queued; applied in sample) ----------

  private push(e: Event): void {
    if (this.queue.length >= this.maxQueue) { this.stats.dropped++; return; }
    this.queue.push(e);
  }

  keyDown(code: string): void { this.push({ t: this.now(), kind: "key", code, down: true }); }
  keyUp(code: string): void { this.push({ t: this.now(), kind: "key", code, down: false }); }
  /** An on-screen button (the UI layer drives these). */
  virtual(id: string, down: boolean): void { this.push({ t: this.now(), kind: "virtual", id, down }); }
  /** The window lost focus: every key and on-screen button is released. */
  blur(): void { this.push({ t: this.now(), kind: "blur" }); }
  /** Touch stick deflection from where the touch started, in CSS pixels. */
  touchMove(dx: number, dy: number): void { this.push({ t: this.now(), kind: "touch-move", x: dx, y: dy }); }
  touchEnd(): void { this.push({ t: this.now(), kind: "touch-end" }); }
  /** A mouse or touch drag used to look around, in CSS pixels. */
  lookBy(dx: number, dy: number): void { this.push({ t: this.now(), kind: "look", dx, dy }); }

  // ---------- frame sample ----------

  sample(): InputFrame {
    const t0 = this.now();
    const events = this.queue.length;
    let oldest = Infinity;
    for (const e of this.queue) {
      if (e.t < oldest) oldest = e.t;
      switch (e.kind) {
        case "key":
          if (e.down && this.capturing && !this.capturing.keys.has(e.code)) {
            this.finishCapture(e.code === "Escape" ? null : { device: "key", code: e.code });
            this.keys.add(e.code); // held, but not tapped: the press that was captured does not act
            break;
          }
          if (e.down) { this.keys.add(e.code); this.tapped.add("k:" + e.code); } else this.keys.delete(e.code);
          this.device = "keyboard";
          break;
        case "virtual":
          if (e.down) { this.virtuals.add(e.id); this.tapped.add("v:" + e.id); } else this.virtuals.delete(e.id);
          this.device = "touch";
          break;
        case "blur":
          this.stats.forcedReleases += this.keys.size + this.virtuals.size + (this.touch ? 1 : 0);
          this.keys.clear(); this.virtuals.clear(); this.touch = null;
          break;
        case "touch-move": this.touch = { x: e.x, y: e.y }; this.device = "touch"; break;
        case "touch-end": this.touch = null; break;
        case "look": this.look.dx += e.dx; this.look.dy += e.dy; break;
      }
    }
    this.queue.length = 0;

    const pads = this.readPads();
    if (this.capturing) {
      const c = this.capturing;
      for (const p of pads) {
        p.buttons.forEach((b, i) => { if (this.capturing === c && buttonValue(b) >= 0.5 && !c.pads.has(`${p.index}b${i}`)) this.finishCapture({ device: "pad-button", index: i }); });
        p.axes.forEach((v, i) => { if (this.capturing === c && Math.abs(v) >= 0.5 && !c.pads.has(`${p.index}a${i}`)) this.finishCapture({ device: "pad-axis", index: i, sign: v < 0 ? -1 : 1 }); });
      }
      if (this.capturing === c && t0 >= c.until) this.finishCapture(null);
    }
    // While capturing, and after it until every key and pad input is let go, actions read idle,
    // so the press that was captured does not also act when the frame after it reads it held.
    if (this.hush && this.keys.size === 0 && this.virtuals.size === 0 && !this.touch && [...this.padsDown.values()].every((h) => h.size === 0)) this.hush = false;
    const quiet = this.capturing !== null || this.hush;
    const actions: Record<string, ActionState> = {};
    for (const a of this.actions) {
      let value = 0;
      let tapped = false;
      // A key pressed and let go between two samples still moves an axis for one frame.
      let tapAxis = 0;
      for (const b of this.bindings[a.id] ?? []) {
        const v = this.read(b, pads);
        if (a.kind === "button") { if (v > value) value = v; } else value += v;
        if (b.device === "key" && this.tapped.has("k:" + b.code)) { tapped = true; if (!this.keys.has(b.code)) tapAxis += b.sign ?? 1; }
        if (b.device === "virtual" && this.tapped.has("v:" + b.id)) tapped = true;
      }
      if (a.kind === "axis" && value === 0) value = tapAxis;
      value = quiet ? 0 : a.kind === "axis" ? clamp1(value) : value >= 0.5 ? 1 : 0;
      if (quiet) tapped = false;
      const down = a.kind === "button" ? value === 1 : value !== 0;
      const was = this.prev[a.id]!.down;
      actions[a.id] = { value, down, pressed: (down && !was) || (tapped && !was), released: !down && (was || tapped) };
    }
    this.tapped.clear();
    this.prev = actions;
    const look = this.look;
    this.look = { dx: 0, dy: 0 };
    this.frame++;

    const ms = this.now() - t0;
    this.stats.frames++;
    this.stats.events += events;
    this.stats.sampleMs = ms;
    if (ms > this.stats.maxSampleMs) this.stats.maxSampleMs = ms;
    this.stats.latencyMs = events ? Math.max(0, t0 - oldest) : 0;
    if (this.stats.latencyMs > this.stats.maxLatencyMs) this.stats.maxLatencyMs = this.stats.latencyMs;
    return { frame: this.frame, actions, look, device: this.device, events };
  }

  private readPads(): GamepadLike[] {
    if (!this.pollPads) return [];
    let list: readonly (GamepadLike | null)[] = [];
    try { list = this.gamepads() ?? []; } catch { list = []; }
    const pads: GamepadLike[] = [];
    const seen = new Set<number>();
    for (const p of list) {
      if (!p || !p.connected) continue;
      pads.push(p);
      seen.add(p.index);
    }
    // A pad that vanished while holding buttons counts as forced releases.
    for (const [index, held] of this.padsDown) {
      if (!seen.has(index)) { this.stats.forcedReleases += held.size; this.padsDown.delete(index); }
    }
    if (this.attached && pads.length === 0) this.pollPads = false;
    for (const p of pads) {
      const held = new Set<string>();
      p.buttons.forEach((b, i) => { if (buttonValue(b) >= 0.5) held.add("b" + i); });
      p.axes.forEach((v, i) => { if (Math.abs(v) > this.deadZone) held.add("a" + i); });
      if (held.size) this.device = "gamepad";
      this.padsDown.set(p.index, held);
    }
    return pads;
  }

  private read(b: Binding, pads: readonly GamepadLike[]): number {
    const s = b.sign ?? 1;
    switch (b.device) {
      case "key": return this.keys.has(b.code) ? s : 0;
      case "virtual": return this.virtuals.has(b.id) ? s : 0;
      case "pad-button": {
        let v = 0;
        for (const p of pads) v = Math.max(v, buttonValue(p.buttons[b.index] ?? 0));
        return v * s;
      }
      case "pad-axis": {
        let v = 0;
        for (const p of pads) { const a = p.axes[b.index] ?? 0; if (Math.abs(a) > Math.abs(v)) v = a; }
        return this.dead(v) * s;
      }
      case "touch": {
        if (!this.touch) return 0;
        const r = this.stickRadius;
        const raw = b.control === "move-x" ? this.touch.x / r : b.control === "move-y" ? this.touch.y / r : 0;
        return this.dead(clamp1(raw)) * s;
      }
    }
  }

  /** Rescales so the dead zone edge is 0 and full deflection is still 1. */
  private dead(v: number): number {
    const m = Math.abs(v);
    if (m <= this.deadZone) return 0;
    return Math.sign(v) * Math.min(1, (m - this.deadZone) / (1 - this.deadZone));
  }

  // ---------- rebinding ----------

  bindingsFor(action: string): readonly Binding[] {
    return this.bindings[action] ?? [];
  }

  /** Bind `binding` to `action`, replacing nothing. A binding used by another action moves here; the reason says so. */
  rebind(action: string, binding: Binding, reason = "Chosen by the player."): BindingPin {
    const def = this.actions.find((a) => a.id === action);
    if (!def) throw new Error(`Unknown action "${action}".`);
    if (!isBinding(binding)) throw new Error("That is not a valid binding.");
    const moved: string[] = [];
    for (const a of this.actions) {
      if (a.id === action) continue;
      const list = this.bindings[a.id]!;
      const kept = list.filter((b) => !sameBinding(b, binding));
      if (kept.length !== list.length) { this.bindings[a.id] = kept; moved.push(a.id); this.pinRecord(a.id, `${describeBinding(binding)} moved to "${action}".`); }
    }
    const list = this.bindings[action]!.filter((b) => !sameBinding(b, binding));
    list.push({ ...binding });
    this.bindings[action] = list;
    const why = moved.length ? `${reason} It was taken from ${moved.map((m) => `"${m}"`).join(", ")}.` : reason;
    return this.pinRecord(action, why);
  }

  /**
   * Wait for the next key, gamepad button or stick push and hand it over as a binding (stick
   * pushes carry the direction as sign). Escape or the timeout hands over null. Keys and pad
   * inputs already held when capture starts are ignored. Until it ends, and then until every
   * input is let go, every action reads idle, so the captured press does not also act.
   * Returns a cancel function.
   */
  capture(done: (b: Binding | null) => void, timeoutMs = 10000): () => void {
    this.finishCapture(null);
    const pads = new Set<string>();
    let list: readonly (GamepadLike | null)[] = [];
    try { list = this.gamepads() ?? []; } catch { list = []; }
    for (const p of list) {
      if (!p || !p.connected) continue;
      p.buttons.forEach((b, i) => { if (buttonValue(b) >= 0.5) pads.add(`${p.index}b${i}`); });
      p.axes.forEach((v, i) => { if (Math.abs(v) >= 0.5) pads.add(`${p.index}a${i}`); });
    }
    this.pollPads = true; // a pad that connects mid-capture must be seen
    const c = { done, until: this.now() + timeoutMs, keys: new Set(this.keys), pads };
    this.capturing = c;
    return () => { if (this.capturing === c) this.finishCapture(null); };
  }

  get isCapturing(): boolean {
    return this.capturing !== null;
  }

  private hush = false;
  private finishCapture(b: Binding | null): void {
    const c = this.capturing;
    if (!c) return;
    this.capturing = null;
    this.hush = true;
    try { c.done(b); } catch { /* a failing callback must not break input */ }
  }

  /**
   * Replace this action's bindings of the same kind and direction (keys, gamepad buttons, a
   * stick axis, touch or on-screen) with `binding`. Changing Jump from Space to J keeps the
   * gamepad's A button.
   */
  replace(action: string, binding: Binding, reason = "Changed by the player."): BindingPin {
    if (!this.bindings[action]) throw new Error(`Unknown action "${action}".`);
    if (!isBinding(binding)) throw new Error("That is not a valid binding.");
    const sign = binding.sign ?? 1;
    // A stick axis drives both directions of an axis action, so it replaces the old axis whatever its sign.
    const bothWays = binding.device === "pad-axis";
    this.bindings[action] = this.bindings[action]!.filter((b) => b.device !== binding.device || (!bothWays && (b.sign ?? 1) !== sign));
    return this.rebind(action, binding, reason);
  }

  /** Remove one binding from an action. */
  unbind(action: string, binding: Binding, reason = "Removed by the player."): BindingPin {
    if (!this.bindings[action]) throw new Error(`Unknown action "${action}".`);
    this.bindings[action] = this.bindings[action]!.filter((b) => !sameBinding(b, binding));
    return this.pinRecord(action, reason);
  }

  private pinRecord(action: string, reason: string): BindingPin {
    const pin = { action, bindings: this.bindings[action]!.map((b) => ({ ...b })), reason };
    this.pins.set(action, pin);
    return pin;
  }

  /** Every rebound action and why. */
  explain(): BindingPin[] {
    return [...this.pins.values()];
  }

  /** Back to the default bindings for one action, or all of them. */
  reset(action?: string): void {
    if (action) {
      if (!this.defaults[action]) return;
      this.bindings[action] = this.defaults[action]!.map((b) => ({ ...b }));
      this.pins.delete(action);
    } else {
      this.bindings = structuredCloneBindings(this.defaults);
      this.pins.clear();
    }
  }

  // ---------- save and load (versioned) ----------

  /** Only the actions the player changed are saved. */
  save(): string {
    const pins: Record<string, { bindings: Binding[]; reason: string }> = {};
    for (const p of this.pins.values()) pins[p.action] = { bindings: p.bindings, reason: p.reason };
    return JSON.stringify({ schema: INPUT_SCHEMA, pins });
  }

  /** Apply saved bindings. Anything wrong falls back to the defaults and says why. */
  load(text: string | null | undefined): LoadResult {
    if (!text) return { ok: true, reason: "No saved bindings; using the defaults." };
    let data: any;
    try { data = JSON.parse(text); } catch { this.reset(); return { ok: false, reason: "Saved bindings were not valid JSON; using the defaults." }; }
    if (!data || typeof data !== "object" || typeof data.schema !== "number") { this.reset(); return { ok: false, reason: "Saved bindings had no schema version; using the defaults." }; }
    if (data.schema > INPUT_SCHEMA) { this.reset(); return { ok: false, reason: `Saved bindings use schema ${data.schema}, newer than ${INPUT_SCHEMA}; using the defaults.` }; }
    const pins = data.pins && typeof data.pins === "object" ? data.pins : {};
    const next = structuredCloneBindings(this.defaults);
    const nextPins = new Map<string, BindingPin>();
    for (const [action, p] of Object.entries<any>(pins)) {
      if (!next[action]) { this.reset(); return { ok: false, reason: `Saved bindings name an unknown action "${action}"; using the defaults.` }; }
      if (!p || !Array.isArray(p.bindings) || !p.bindings.every(isBinding)) { this.reset(); return { ok: false, reason: `Saved bindings for "${action}" are malformed; using the defaults.` }; }
      next[action] = p.bindings.map((b: Binding) => ({ ...b }));
      nextPins.set(action, { action, bindings: next[action]!.map((b) => ({ ...b })), reason: typeof p.reason === "string" ? p.reason.slice(0, 200) : "Saved." });
    }
    this.bindings = next;
    this.pins.clear();
    for (const [k, v] of nextPins) this.pins.set(k, v);
    return { ok: true, reason: nextPins.size ? `Restored ${nextPins.size} rebound action(s).` : "Saved bindings match the defaults." };
  }

  /** True when some action uses this key, so the browser's default (scrolling) is suppressed. */
  isBoundKey(code: string): boolean {
    for (const list of Object.values(this.bindings)) for (const b of list) if (b.device === "key" && b.code === code) return true;
    return false;
  }

  // ---------- DOM ----------

  /**
   * Listen to a window (keys, focus) and optionally an element for touch and pointer drag.
   * Touches on the left half of `surface` drive the move stick; elsewhere, and mouse drags, look.
   * Returns a function that removes every listener.
   */
  attach(win: InputTarget, surface?: InputTarget & { getBoundingClientRect?(): { left: number; width: number } }): () => void {
    this.attached = true;
    const offs: (() => void)[] = [];
    const on = (t: InputTarget, type: string, fn: (e: any) => void, opts?: unknown) => {
      t.addEventListener(type, fn, opts);
      offs.push(() => t.removeEventListener(type, fn, opts));
    };
    on(win, "keydown", (e) => {
      if (e.repeat) return;
      if (isTyping(e.target)) return;
      this.keyDown(e.code);
      if (this.isBoundKey(e.code) && e.code !== "Escape" && typeof e.preventDefault === "function") e.preventDefault();
    });
    on(win, "keyup", (e) => this.keyUp(e.code));
    on(win, "blur", () => this.blur());
    // Polling waits for a pad: a page with none never pays for getGamepads(). It stops again
    // once the last pad has gone and its held actions were released.
    const hasPad = () => { try { return [...(this.gamepads() ?? [])].some((p) => p && p.connected); } catch { return false; } };
    this.pollPads = hasPad();
    on(win, "gamepadconnected", () => { this.pollPads = true; this.device = "gamepad"; });
    on(win, "gamepaddisconnected", () => { this.pollPads = true; });
    on(win, "visibilitychange", () => { if ((globalThis as any).document?.hidden) this.blur(); });
    if (surface) {
      let stick: { id: number; x: number; y: number } | null = null;
      let drag: { id: number; x: number; y: number } | null = null;
      on(surface, "pointerdown", (e) => {
        const r = surface.getBoundingClientRect?.() ?? { left: 0, width: Infinity };
        const leftHalf = e.clientX - r.left < r.width / 2;
        if (e.pointerType === "touch" && leftHalf && !stick) stick = { id: e.pointerId, x: e.clientX, y: e.clientY };
        else if (!drag) drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      });
      on(surface, "pointermove", (e) => {
        if (stick && e.pointerId === stick.id) this.touchMove(e.clientX - stick.x, e.clientY - stick.y);
        else if (drag && e.pointerId === drag.id) { this.lookBy(e.clientX - drag.x, e.clientY - drag.y); drag.x = e.clientX; drag.y = e.clientY; }
      });
      const end = (e: any) => {
        if (stick && e.pointerId === stick.id) { stick = null; this.touchEnd(); }
        if (drag && e.pointerId === drag.id) drag = null;
      };
      on(surface, "pointerup", end);
      on(surface, "pointercancel", end);
    }
    return () => { for (const off of offs.splice(0)) off(); this.attached = false; this.pollPads = true; };
  }
}

function buttonValue(b: { pressed: boolean; value: number } | number): number {
  if (typeof b === "number") return b;
  return b.pressed ? Math.max(1, b.value) : b.value;
}

const NOT_TEXT = new Set(["range", "checkbox", "radio", "button", "submit", "reset", "color"]);

function isTyping(target: any): boolean {
  if (!target) return false;
  const tag = String(target.tagName ?? "").toUpperCase();
  // Sliders, checkboxes and buttons take no text: keys on them still drive actions (and menus).
  if (tag === "INPUT") return !NOT_TEXT.has(String(target.type ?? "text").toLowerCase());
  return tag === "TEXTAREA" || tag === "SELECT" || !!target.isContentEditable;
}

function structuredCloneBindings(src: Record<string, readonly Binding[]>): Record<string, Binding[]> {
  const out: Record<string, Binding[]> = {};
  for (const [k, v] of Object.entries(src)) out[k] = v.map((b) => ({ ...b }));
  return out;
}

/** InputMap as an engine service (section 5). Essential: input is never starved by the scheduler. */
export class InputService implements EngineService {
  readonly id = "input";
  readonly essential = true;
  readonly map: InputMap;
  last: InputFrame | null = null;
  private status: "starting" | "healthy" | "degraded" | "failed" | "disposed" = "starting";
  private message = "";
  private detach: (() => void) | null = null;
  private total = 0;
  private readonly storage: { getItem(k: string): string | null; setItem(k: string, v: string): void } | null;
  private readonly key: string;

  constructor(o: InputOptions & { target?: InputTarget; surface?: InputTarget; storage?: { getItem(k: string): string | null; setItem(k: string, v: string): void } | null; storageKey?: string } = {}) {
    this.map = new InputMap(o);
    this.storage = o.storage ?? null;
    this.key = o.storageKey ?? "origin.input";
    if (o.target) this.detach = this.map.attach(o.target, o.surface);
  }

  async initialize(): Promise<void> {
    let saved: string | null = null;
    try { saved = this.storage?.getItem(this.key) ?? null; } catch { saved = null; }
    const r = this.map.load(saved);
    this.status = r.ok ? "healthy" : "degraded";
    this.message = r.reason;
  }

  update(_frame?: FrameContext): void {
    this.last = this.map.sample();
    this.total += this.map.stats.sampleMs;
  }

  /** Write the player's bindings to storage. Returns false (and stays running) if storage refuses. */
  persist(): boolean {
    try { this.storage?.setItem(this.key, this.map.save()); return true; } catch (e) { this.status = "degraded"; this.message = `Bindings could not be saved: ${(e as Error).message}`; return false; }
  }

  getHealth(): ServiceHealth {
    return { status: this.status, message: this.message };
  }

  getMetrics(): ServiceMetrics {
    const n = this.map.stats.frames;
    return { id: this.id, lastMs: this.map.stats.sampleMs, avgMs: n ? this.total / n : 0, budgetMs: 0.05, invocations: n };
  }

  async dispose(): Promise<void> {
    this.detach?.();
    this.detach = null;
    this.status = "disposed";
  }
}
