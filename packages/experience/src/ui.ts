/**
 * UI layer: menus that work the same with a keyboard, a gamepad, touch and a screen reader
 * (spec slice 38).
 *
 * A screen is a list of widgets built from game state. The layer keeps a stack of screens,
 * moves focus from InputMap actions (so a gamepad drives menus with no extra code), and draws
 * real DOM controls: <button>, role="switch", <input type="range">, with ARIA, so assistive
 * technology follows the focus. It re-renders only when something changed.
 *
 * Rules:
 *  - Input drives menus through actions, never raw keys. While a menu is open the game gets
 *    no input (`captures`), and the frame a menu closes is swallowed too, so the press that
 *    closed it does not also jump or dig.
 *  - Nothing a widget does can break the menu. A callback that throws is caught, reported in
 *    the status line, and counted; the menu stays usable.
 *  - Works without a DOM (tests, workers, servers): the model navigates and activates, and
 *    health says there is no view. A root element removed by someone else is put back.
 *  - Honours accessibility settings: uiScale and reduced motion.
 */
import { platform } from "../../core/src/platform.ts";
import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";
import type { Binding, InputFrame, InputMap } from "./input.ts";

export type Widget =
  | { kind: "label"; id: string; text: string; tone?: "normal" | "dim" | "warn" }
  | { kind: "button"; id: string; label: string; detail?: string; disabled?: boolean; onActivate: () => void }
  | { kind: "toggle"; id: string; label: string; value: boolean; onChange: (v: boolean) => void }
  | { kind: "slider"; id: string; label: string; value: number; min: number; max: number; step: number; format?: (v: number) => string; onChange: (v: number) => void }
  | { kind: "choice"; id: string; label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }
  | { kind: "row"; id: string; label: string; detail?: string; buttons: { id: string; label: string; aria?: string; disabled?: boolean; onActivate: () => void }[] };

export interface Screen {
  id: string;
  title: string;
  build(): Widget[];
  /** Called when the player goes back from this screen. Return false to stay. */
  onBack?(): boolean | void;
}

/** One thing focus can land on: a widget, or one button of a row. */
interface Focusable {
  id: string;
  widget: Widget;
  button?: Extract<Widget, { kind: "row" }>["buttons"][number];
}

export interface UiStats {
  renders: number;
  renderMs: number;
  maxRenderMs: number;
  /** Navigation and activation steps taken. */
  actions: number;
  /** Widget callbacks that threw. */
  errors: number;
}

export interface UiOptions {
  /** Where the menu is drawn. Without one (or without a document), the layer runs headless. */
  host?: { appendChild(n: any): any; ownerDocument?: any } | null;
  doc?: any;
  now?: () => number;
  /** Hold time before a held direction repeats, and the repeat interval, in seconds. */
  repeatDelay?: number;
  repeatEvery?: number;
  /** Accessibility: text scale 1–1.6 and reduced motion. */
  uiScale?: number;
  reducedMotion?: boolean;
}

type Nav = "up" | "down" | "left" | "right" | "activate" | "back";

const AXIS = 0.5;

export class UiLayer {
  private stack: Screen[] = [];
  private widgets: Widget[] = [];
  private focusables: Focusable[] = [];
  private focusId: string | null = null;
  private dirty = true;
  private message = "";
  private held: { nav: Nav; since: number; last: number } | null = null;
  private swallow = false;
  /** False right after a menu opens: input held at that moment acts only once released. */
  private armed = false;
  /** The top screen's widgets must be built again from game state. */
  private stale = false;
  private lastActivate = { id: "", t: -1 };
  private readonly doc: any;
  private readonly host: UiOptions["host"];
  private root: any = null;
  readonly now: () => number;
  private readonly repeatDelay: number;
  private readonly repeatEvery: number;
  uiScale: number;
  reducedMotion: boolean;
  readonly stats: UiStats = { renders: 0, renderMs: 0, maxRenderMs: 0, actions: 0, errors: 0 };

  constructor(o: UiOptions = {}) {
    this.doc = o.doc ?? (o.host as any)?.ownerDocument ?? (platform().document as any) ?? null;
    this.host = o.host ?? null;
    const perf = (globalThis as any).performance;
    this.now = o.now ?? (perf && typeof perf.now === "function" ? () => perf.now() : () => Date.now());
    this.repeatDelay = o.repeatDelay ?? 0.4;
    this.repeatEvery = o.repeatEvery ?? 0.12;
    this.uiScale = Math.min(1.6, Math.max(1, o.uiScale ?? 1));
    this.reducedMotion = !!o.reducedMotion;
  }

  /** True when there is a view to draw into. */
  get hasView(): boolean {
    return !!(this.doc && this.host);
  }

  get isOpen(): boolean {
    return this.stack.length > 0;
  }

  /** While a menu is open, or in the frame one closed, the game should ignore input. */
  get captures(): boolean {
    return this.isOpen || this.swallow;
  }

  get top(): Screen | null {
    return this.stack[this.stack.length - 1] ?? null;
  }

  get focused(): string | null {
    return this.focusId;
  }

  get status(): string {
    return this.message;
  }

  /** The widgets of the top screen, as last built. */
  get current(): readonly Widget[] {
    return this.widgets;
  }

  open(screen: Screen): void {
    this.stack = [screen];
    this.armed = false;
    this.rebuild(true);
  }

  push(screen: Screen): void {
    this.stack.push(screen);
    this.armed = false;
    this.rebuild(true);
  }

  /** Back one screen; closes the menu from the first. */
  back(): void {
    const top = this.top;
    if (!top) return;
    let stay: boolean | void = undefined;
    try { stay = top.onBack?.(); } catch (e) { this.fail(e); }
    if (stay === false) return;
    this.stack.pop();
    if (!this.stack.length) { this.close(); return; }
    this.rebuild(true);
  }

  close(): void {
    this.stack = [];
    this.widgets = [];
    this.focusables = [];
    this.focusId = null;
    this.message = "";
    this.held = null;
    this.swallow = true;
    this.dirty = true;
  }

  /** Widgets changed (game state moved): rebuild on the next update. */
  invalidate(): void {
    this.stale = true;
    this.dirty = true;
  }

  setStatus(text: string): void {
    this.message = text;
    this.dirty = true;
  }

  focus(id: string): void {
    if (this.focusables.some((f) => f.id === id)) { this.focusId = id; this.dirty = true; }
  }

  private rebuild(resetFocus: boolean): void {
    const top = this.top;
    this.widgets = [];
    if (top) {
      try { this.widgets = top.build(); } catch (e) { this.fail(e); this.widgets = [{ kind: "label", id: "error", text: "This menu could not be shown.", tone: "warn" }]; }
    }
    this.focusables = [];
    for (const w of this.widgets) {
      if (w.kind === "label") continue;
      if (w.kind === "row") { for (const b of w.buttons) if (!b.disabled) this.focusables.push({ id: b.id, widget: w, button: b }); continue; }
      if (w.kind === "button" && w.disabled) continue;
      this.focusables.push({ id: w.id, widget: w });
    }
    if (resetFocus || !this.focusables.some((f) => f.id === this.focusId)) this.focusId = this.focusables[0]?.id ?? null;
    this.dirty = true;
  }

  // ---------- input ----------

  /** Turn an input frame into menu steps. Call once a frame; `dt` in seconds. */
  handle(frame: InputFrame | null, dt: number): void {
    if (!frame) return;
    if (!this.isOpen) {
      this.held = null;
      return;
    }
    const a = frame.actions;
    const v = (id: string) => a[id]?.value ?? 0;
    const p = (id: string) => !!a[id]?.pressed;
    const y = v("move-z") || v("pitch");
    const x = v("move-x") || v("turn");
    const dir: Nav | null = y > AXIS ? "up" : y < -AXIS ? "down" : x > AXIS ? "right" : x < -AXIS ? "left" : null;
    if (!this.armed) {
      // Whatever opened the menu (or was held then) must be let go first.
      if (!dir && !a.jump?.down && !a.menu?.down) this.armed = true;
      return;
    }
    if (p("menu")) { this.step("back"); return; }
    if (p("jump")) { this.step("activate"); return; }
    if (!dir) { this.held = null; return; }
    if (!this.held || this.held.nav !== dir) {
      this.held = { nav: dir, since: 0, last: 0 };
      this.step(dir);
      return;
    }
    this.held.since += dt;
    if (this.held.since >= this.repeatDelay && this.held.since - this.held.last >= this.repeatEvery) {
      this.held.last = this.held.since;
      this.step(dir);
    }
  }

  /** One menu step. Exposed for tests and for on-screen controls. */
  step(nav: Nav): void {
    if (!this.isOpen) return;
    this.stats.actions++;
    if (nav === "back") { this.back(); return; }
    const i = this.focusables.findIndex((f) => f.id === this.focusId);
    const f = this.focusables[i];
    if (nav === "activate") { if (f) this.activate(f); return; }
    if (!this.focusables.length) return;
    if (nav === "up" || nav === "down") {
      const n = this.focusables.length;
      // Up and down move between widgets; within a row they skip to the next row.
      let j = i < 0 ? 0 : i;
      const from = f?.widget;
      do { j = (j + (nav === "down" ? 1 : -1) + n) % n; } while (this.focusables[j]!.widget === from && j !== i);
      this.focusId = this.focusables[j]!.id;
      this.dirty = true;
      return;
    }
    // Left and right adjust a value, or move between the buttons of a row.
    const w = f?.widget;
    if (!w) return;
    const sign = nav === "right" ? 1 : -1;
    if (w.kind === "slider") return this.call(() => w.onChange(clampStep(w.value + sign * w.step, w.min, w.max, w.step)));
    if (w.kind === "toggle") return this.call(() => w.onChange(nav === "right"));
    if (w.kind === "choice") {
      const k = w.options.findIndex((o) => o.value === w.value);
      const next = w.options[(k + sign + w.options.length) % w.options.length];
      if (next) this.call(() => w.onChange(next.value));
      return;
    }
    if (w.kind === "row") {
      const inRow = this.focusables.filter((x) => x.widget === w);
      const k = inRow.findIndex((x) => x.id === this.focusId);
      const next = inRow[k + sign];
      if (next) { this.focusId = next.id; this.dirty = true; }
    }
  }

  /** Activate by id, as a pointer or a test would. */
  activateId(id: string): void {
    const f = this.focusables.find((x) => x.id === id);
    if (!f) return;
    // A browser may still click a button that a key press just activated: act once. Pointer
    // clicks in a row all count.
    if (this.lastActivate.id === id && this.now() - this.lastActivate.t < 150) return;
    this.focusId = id;
    this.activate(f, false);
  }

  private activate(f: Focusable, fromKeys = true): void {
    // Remember key activations, so a click the browser adds right after is ignored (activateId).
    const t = this.now();
    if (fromKeys) this.lastActivate = { id: f.id, t };
    const w = f.widget;
    if (f.button) return this.call(f.button.onActivate);
    if (w.kind === "button") return this.call(w.onActivate);
    if (w.kind === "toggle") return this.call(() => w.onChange(!w.value));
    if (w.kind === "choice") {
      const k = w.options.findIndex((o) => o.value === w.value);
      const next = w.options[(k + 1) % w.options.length];
      if (next) this.call(() => w.onChange(next.value));
    }
  }

  private call(fn: () => void): void {
    try { fn(); } catch (e) { this.fail(e); }
    if (this.isOpen) this.rebuild(false);
  }

  private fail(e: unknown): void {
    this.stats.errors++;
    this.message = `That did not work: ${String((e as Error)?.message ?? e).slice(0, 120)}`;
    this.dirty = true;
  }

  // ---------- frame ----------

  /**
   * Draw if anything changed. Each frame: handle(), then the game (which checks `captures`),
   * then update().
   */
  update(): void {
    // The frame a menu closed in ends here: the next frame's input belongs to the game again.
    if (!this.isOpen) this.swallow = false;
    if (this.stale) { this.stale = false; if (this.isOpen) this.rebuild(false); }
    if (!this.dirty) return;
    this.dirty = false;
    if (!this.hasView) return;
    const t0 = this.now();
    try {
      this.render();
    } catch (e) {
      // A broken view must not take the game with it: drop the root and build it afresh next time.
      this.fail(e);
      try { this.root?.remove?.(); } catch { /* already gone */ }
      this.root = null;
    }
    const ms = this.now() - t0;
    this.stats.renders++;
    this.stats.renderMs = ms;
    if (ms > this.stats.maxRenderMs) this.stats.maxRenderMs = ms;
  }

  private render(): void {
    const d = this.doc;
    if (!this.root || !this.root.isConnected) {
      this.root = d.createElement("div");
      this.root.setAttribute("data-origin-ui", "");
      this.root.addEventListener("click", (e: any) => {
        const id = e.target?.closest?.("[data-id]")?.getAttribute("data-id");
        if (id) this.activateId(id);
      });
      // "change", not "input": a re-render mid-drag would replace the slider under the pointer.
      this.root.addEventListener("change", (e: any) => {
        const id = e.target?.getAttribute?.("data-id");
        const f = this.focusables.find((x) => x.id === id);
        if (f && f.widget.kind === "slider") { const w = f.widget; this.call(() => w.onChange(Number(e.target.value))); }
      });
      this.root.addEventListener("keydown", (e: any) => {
        // Keys reach the menu as actions (Space is jump, which activates). Stop the browser
        // also clicking the focused button, which would act twice. Enter is not an action, so
        // it activates here.
        // A focused slider would also move itself on arrow keys; the menu already does that.
        if (e.target?.tagName === "INPUT" && /^Arrow/.test(e.code ?? "")) e.preventDefault?.();
        if (e.code === "Space" || e.code === "Enter" || e.code === "NumpadEnter") {
          if (e.target?.tagName !== "INPUT") e.preventDefault?.();
          if (e.code !== "Space" && !e.repeat) this.step("activate");
        }
      });
      this.root.addEventListener("focusin", (e: any) => {
        const id = e.target?.getAttribute?.("data-id");
        if (id && id !== this.focusId && this.focusables.some((x) => x.id === id)) this.focusId = id;
      });
      this.host!.appendChild(this.root);
    }
    const root = this.root;
    root.textContent = "";
    if (!this.isOpen) {
      root.hidden = true;
      root.removeAttribute("role");
      return;
    }
    root.hidden = false;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "origin-ui-title");
    root.style.fontSize = `${this.uiScale}em`;
    root.classList.toggle("reduced-motion", this.reducedMotion);
    const el = (tag: string, attrs: Record<string, string> = {}, text?: string) => {
      const n = d.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text !== undefined) n.textContent = text;
      return n;
    };
    const panel = el("div", { class: "ui-panel" });
    panel.appendChild(el("h2", { id: "origin-ui-title" }, this.top!.title));
    let focusEl: any = null;
    const mark = (n: any, id: string) => { n.setAttribute("data-id", id); if (id === this.focusId) { n.classList.add("focused"); focusEl = n; } };
    for (const w of this.widgets) {
      if (w.kind === "label") { panel.appendChild(el("p", { class: `ui-label ${w.tone ?? "normal"}` }, w.text)); continue; }
      if (w.kind === "button") {
        const b = el("button", { type: "button", class: "ui-button" }, w.label);
        if (w.disabled) b.setAttribute("disabled", "");
        if (w.detail) b.appendChild(el("small", {}, w.detail));
        mark(b, w.id);
        panel.appendChild(b);
        continue;
      }
      if (w.kind === "toggle") {
        const b = el("button", { type: "button", class: "ui-toggle", role: "switch", "aria-checked": String(w.value) });
        b.appendChild(el("span", {}, w.label));
        b.appendChild(el("b", {}, w.value ? "On" : "Off"));
        mark(b, w.id);
        panel.appendChild(b);
        continue;
      }
      if (w.kind === "choice") {
        const cur = w.options.find((o) => o.value === w.value)?.label ?? w.value;
        const b = el("button", { type: "button", class: "ui-choice", "aria-label": `${w.label}: ${cur}` });
        b.appendChild(el("span", {}, w.label));
        b.appendChild(el("b", {}, `‹ ${cur} ›`));
        mark(b, w.id);
        panel.appendChild(b);
        continue;
      }
      if (w.kind === "slider") {
        const wrap = el("label", { class: "ui-slider" });
        wrap.appendChild(el("span", {}, w.label));
        const text = w.format ? w.format(w.value) : String(w.value);
        const input = el("input", { type: "range", min: String(w.min), max: String(w.max), step: String(w.step), value: String(w.value), "aria-valuetext": text });
        mark(input, w.id);
        wrap.appendChild(input);
        wrap.appendChild(el("b", {}, text));
        panel.appendChild(wrap);
        continue;
      }
      if (w.kind === "row") {
        const row = el("div", { class: "ui-row", role: "group", "aria-label": w.label });
        const head = el("div", { class: "ui-row-text" });
        head.appendChild(el("span", {}, w.label));
        if (w.detail) head.appendChild(el("small", {}, w.detail));
        row.appendChild(head);
        for (const b of w.buttons) {
          const n = el("button", { type: "button", class: "ui-button small", "aria-label": b.aria ?? `${b.label} ${w.label}` }, b.label);
          if (b.disabled) n.setAttribute("disabled", "");
          mark(n, b.id);
          row.appendChild(n);
        }
        panel.appendChild(row);
      }
    }
    panel.appendChild(el("p", { class: "ui-status", role: "status", "aria-live": "polite" }, this.message));
    root.appendChild(panel);
    try { focusEl?.focus?.({ preventScroll: true }); } catch { /* focus is a courtesy */ }
  }

  dispose(): void {
    try { this.root?.remove?.(); } catch { /* already gone */ }
    this.root = null;
    this.stack = [];
  }
}

function clampStep(v: number, min: number, max: number, step: number): number {
  const s = Math.round((v - min) / step) * step + min;
  return Math.min(max, Math.max(min, +s.toFixed(6)));
}

/** The UI layer as an engine service (section 5): handles input and draws once a frame. */
export class UiService implements EngineService {
  readonly id = "ui";
  readonly ui: UiLayer;
  private readonly input: () => InputFrame | null;
  private total = 0;
  private frames = 0;
  private disposed = false;

  constructor(ui: UiLayer, input: () => InputFrame | null) {
    this.ui = ui;
    this.input = input;
  }

  async initialize(): Promise<void> {}

  update(frame?: FrameContext): void {
    const t0 = this.ui.now();
    this.ui.handle(this.input(), frame?.delta ?? 1 / 60);
    this.ui.update();
    this.total += this.ui.now() - t0;
    this.frames++;
  }

  getHealth(): ServiceHealth {
    if (this.disposed) return { status: "disposed" };
    if (!this.ui.hasView) return { status: "degraded", message: "No document to draw into: menus run without a view." };
    if (this.ui.stats.errors) return { status: "degraded", message: `${this.ui.stats.errors} menu action(s) failed and were reported.` };
    return { status: "healthy" };
  }

  getMetrics(): ServiceMetrics {
    return { id: this.id, lastMs: this.ui.stats.renderMs, avgMs: this.frames ? this.total / this.frames : 0, budgetMs: 0.25, invocations: this.frames };
  }

  async dispose(): Promise<void> {
    this.ui.dispose();
    this.disposed = true;
  }
}

// ---------- controls screen ----------

const PAD_BUTTONS = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Back", "Start", "Left stick press", "Right stick press", "D-pad up", "D-pad down", "D-pad left", "D-pad right", "Home"];
const KEY_NAMES: Record<string, string> = {
  Space: "Space", Escape: "Esc", Enter: "Enter", Tab: "Tab", Backspace: "Backspace",
  ShiftLeft: "Left Shift", ShiftRight: "Right Shift", ControlLeft: "Left Ctrl", ControlRight: "Right Ctrl",
  AltLeft: "Left Alt", AltRight: "Right Alt", MetaLeft: "Left Cmd", MetaRight: "Right Cmd",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
};

/** A binding as a player reads it: "W", "Left Shift", "A", "Left stick". */
export function bindingName(b: Binding): string {
  switch (b.device) {
    case "key": return KEY_NAMES[b.code] ?? b.code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad/, "Num ");
    case "pad-button": return PAD_BUTTONS[b.index] ?? `Button ${b.index}`;
    case "pad-axis": return b.index === 0 || b.index === 1 ? "Left stick" : b.index === 2 || b.index === 3 ? "Right stick" : `Axis ${b.index}`;
    case "touch": return b.control.startsWith("move") ? "Touch stick" : "Touch drag";
    case "virtual": return `On-screen ${b.id}`;
  }
}

/** Rows of the controls screen: buttons once, axes once per direction. */
const DIRECTIONS: Record<string, [string, string]> = {
  "move-z": ["Move forward", "Move back"],
  "move-x": ["Move right", "Move left"],
  turn: ["Turn right", "Turn left"],
  pitch: ["Look up", "Look down"],
};

export interface ControlsOptions {
  /** Save the bindings (e.g. InputService.persist). Return false if that failed. */
  persist?: () => boolean;
  /** How long to wait for a press, ms. */
  timeoutMs?: number;
}

/**
 * A screen to rebind every action from the keyboard or a gamepad. Choosing Key or Pad waits for
 * the next press (Esc cancels); the new binding replaces the old one of that kind and direction.
 * Every change is a pin with a reason, and Reset undoes it.
 */
export function controlsScreen(ui: UiLayer, map: InputMap, o: ControlsOptions = {}): Screen {
  let waiting: string | null = null;
  let cancel: (() => void) | null = null;
  const save = (what: string) => {
    const ok = o.persist ? o.persist() : true;
    ui.setStatus(ok ? what : `${what} It could not be saved, so it lasts until you leave.`);
  };
  const rows: { action: string; sign: 1 | -1; label: string }[] = [];
  for (const a of map.actions) {
    if (a.kind === "axis") {
      const [pos, neg] = DIRECTIONS[a.id] ?? [`${a.label} (+)`, `${a.label} (−)`];
      rows.push({ action: a.id, sign: 1, label: pos }, { action: a.id, sign: -1, label: neg });
    } else rows.push({ action: a.id, sign: 1, label: a.label });
  }
  const names = (action: string, sign: 1 | -1, pad: boolean) => {
    const kind = map.actions.find((a) => a.id === action)?.kind;
    const list = map.bindingsFor(action).filter((b) => {
      const isPad = b.device === "pad-button" || b.device === "pad-axis";
      if (isPad !== pad || b.device === "touch" || b.device === "virtual") return false;
      return kind !== "axis" || b.device === "pad-axis" || (b.sign ?? 1) === sign;
    });
    return list.length ? [...new Set(list.map(bindingName))].join(", ") : "none";
  };
  const start = (row: { action: string; sign: 1 | -1; label: string }, want: "key" | "pad") => {
    cancel?.();
    waiting = `${row.action}:${row.sign}:${want}`;
    ui.setStatus(want === "key" ? `Press a key for “${row.label}”. Esc cancels.` : `Press a gamepad button or push a stick for “${row.label}”. Esc cancels.`);
    ui.invalidate();
    cancel = map.capture((b) => {
      waiting = null;
      cancel = null;
      if (!b) { ui.setStatus("No change."); ui.invalidate(); return; }
      const isPad = b.device === "pad-button" || b.device === "pad-axis";
      if (isPad !== (want === "pad")) { ui.setStatus(want === "key" ? "That was a gamepad press; choose Pad for that." : "That was a key; choose Key for that."); ui.invalidate(); return; }
      const sign = (b.device === "pad-axis" ? row.sign * (b.sign ?? 1) : row.sign) as 1 | -1;
      try {
        map.replace(row.action, { ...b, sign }, `“${row.label}” set to ${bindingName(b)} by the player.`);
        save(`${row.label}: ${bindingName(b)}.`);
      } catch (e) {
        ui.setStatus(`That did not work: ${(e as Error).message}`);
      }
      ui.invalidate();
    }, o.timeoutMs ?? 10000);
  };
  return {
    id: "controls",
    title: "Controls",
    onBack() {
      if (waiting) { cancel?.(); return false; } // Esc while waiting cancels the wait, not the screen
    },
    build() {
      const pinned = new Set(map.explain().map((p) => p.action));
      const ws: Widget[] = [{ kind: "label", id: "intro", text: "Choose Key or Pad, then press what you want to use. Changes are saved on this device.", tone: "dim" }];
      for (const r of rows) {
        const key = `${r.action}:${r.sign}`;
        ws.push({
          kind: "row",
          id: `row-${key}`,
          label: r.label,
          detail: `Keys: ${names(r.action, r.sign, false)} · Gamepad: ${names(r.action, r.sign, true)}`,
          buttons: [
            { id: `key-${key}`, label: waiting === `${key}:key` ? "Press…" : "Key", aria: `Change the key for ${r.label}`, onActivate: () => start(r, "key") },
            { id: `pad-${key}`, label: waiting === `${key}:pad` ? "Press…" : "Pad", aria: `Change the gamepad control for ${r.label}`, onActivate: () => start(r, "pad") },
            { id: `reset-${key}`, label: "Reset", aria: `Reset ${r.label} to the default`, disabled: !pinned.has(r.action), onActivate: () => { map.reset(r.action); save(`${r.label} reset.`); } },
          ],
        });
      }
      ws.push({ kind: "button", id: "reset-all", label: "Reset all controls", disabled: pinned.size === 0, onActivate: () => { map.reset(); save("All controls reset."); } });
      ws.push({ kind: "button", id: "back", label: "Back", onActivate: () => ui.back() });
      return ws;
    },
  };
}
