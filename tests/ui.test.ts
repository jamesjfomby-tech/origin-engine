import assert from "node:assert/strict";
import test from "node:test";
import { InputMap, type GamepadLike } from "../packages/experience/src/input.ts";
import { UiLayer, UiService, bindingName, controlsScreen, type Screen, type Widget } from "../packages/experience/src/ui.ts";

import { budgetMs } from "./support/timing.ts";
/** Just enough DOM for the layer: elements, attributes, children, events, focus. */
function fakeDoc() {
  let focused: any = null;
  class El {
    tagName: string; attrs = new Map<string, string>(); children: El[] = []; parent: El | null = null;
    listeners = new Map<string, ((e: any) => void)[]>(); hidden = false; style: Record<string, string> = {};
    private text = ""; private classes = new Set<string>();
    constructor(tag: string) { this.tagName = tag.toUpperCase(); }
    setAttribute(k: string, v: string) { this.attrs.set(k, v); if (k === "class") { this.classes = new Set(v.split(/\s+/).filter(Boolean)); } }
    getAttribute(k: string) { return this.attrs.get(k) ?? null; }
    removeAttribute(k: string) { this.attrs.delete(k); }
    get classList() { const c = this.classes; return { add: (x: string) => c.add(x), contains: (x: string) => c.has(x), toggle: (x: string, on: boolean) => (on ? c.add(x) : c.delete(x)) }; }
    appendChild(n: El) { n.parent = this; this.children.push(n); return n; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this.parent = null; }
    set textContent(v: string) { this.children = []; this.text = v; }
    get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(""); }
    get isConnected(): boolean { let n: El | null = this; while (n) { if (n === body) return true; n = n.parent; } return false; }
    addEventListener(t: string, fn: (e: any) => void) { (this.listeners.get(t) ?? this.listeners.set(t, []).get(t)!).push(fn); }
    dispatch(t: string, e: any = {}) { const ev = { target: this, prevented: false, preventDefault() { this.prevented = true; }, ...e }; let n: El | null = this; while (n) { for (const fn of n.listeners.get(t) ?? []) fn(ev); n = n.parent; } return ev; }
    closest(sel: string): El | null { const k = sel.slice(1, -1); let n: El | null = this; while (n) { if (n.attrs.has(k)) return n; n = n.parent; } return null; }
    focus() { focused = this; }
    all(): El[] { return [this, ...this.children.flatMap((c) => c.all())]; }
    find(id: string) { return this.all().find((x) => x.getAttribute("data-id") === id) ?? null; }
  }
  const body = new El("body");
  return { doc: { createElement: (t: string) => new El(t) }, body, focused: () => focused };
}

function clock() { let t = 0; return { now: () => t, advance(ms: number) { t += ms; } }; }

function pad(axes = [0, 0, 0, 0], pressed: number[] = []): GamepadLike {
  return { index: 0, connected: true, mapping: "standard", axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })) };
}

function settings(log: string[] = []) {
  const s = { vol: 0.5, sub: false, q: "auto" };
  const screen: Screen = {
    id: "settings", title: "Settings",
    build: (): Widget[] => [
      { kind: "label", id: "l", text: "Hello" },
      { kind: "slider", id: "vol", label: "Volume", value: s.vol, min: 0, max: 1, step: 0.1, onChange: (v) => { s.vol = v; } },
      { kind: "toggle", id: "sub", label: "Subtitles", value: s.sub, onChange: (v) => { s.sub = v; } },
      { kind: "choice", id: "q", label: "Quality", value: s.q, options: [{ value: "auto", label: "Auto" }, { value: "low", label: "Low" }], onChange: (v) => { s.q = v; } },
      { kind: "button", id: "off", label: "Disabled", disabled: true, onActivate: () => log.push("off") },
      { kind: "button", id: "go", label: "Go", onActivate: () => log.push("go") },
    ],
  };
  return { s, screen };
}

/** Run one frame of the menu with the given keys down, as the game loop would. */
function frame(map: InputMap, ui: UiLayer, keys: string[] = []) {
  for (const k of keys) map.keyDown(k);
  const f = map.sample();
  ui.handle(f, 1 / 60);
  const captured = ui.captures;
  ui.update();
  for (const k of keys) map.keyUp(k);
  return { f, captured };
}

test("focus skips labels and disabled widgets, wraps, and arrows adjust values", () => {
  const ui = new UiLayer();
  const { s, screen } = settings();
  ui.open(screen);
  assert.equal(ui.focused, "vol");
  ui.step("right"); ui.step("right");
  assert.ok(Math.abs(s.vol - 0.7) < 1e-9, `volume ${s.vol}`);
  for (let i = 0; i < 10; i++) ui.step("right");
  assert.equal(s.vol, 1, "clamped to max");
  ui.step("down"); assert.equal(ui.focused, "sub");
  ui.step("activate"); assert.equal(s.sub, true);
  ui.step("left"); assert.equal(s.sub, false, "left turns a toggle off");
  ui.step("down"); ui.step("right"); assert.equal(s.q, "low");
  ui.step("right"); assert.equal(s.q, "auto", "choices cycle");
  ui.step("down"); assert.equal(ui.focused, "go", "the disabled button is skipped");
  ui.step("down"); assert.equal(ui.focused, "vol", "wraps to the top");
  ui.step("up"); assert.equal(ui.focused, "go", "and to the bottom");
});

test("keyboard and gamepad drive the menu through actions, with hold-to-repeat", () => {
  let pads = [pad()];
  const map = new InputMap({ gamepads: () => pads });
  const log: string[] = [];
  const ui = new UiLayer({ repeatDelay: 0.4, repeatEvery: 0.1 });
  const { screen } = settings(log);
  ui.open(screen);
  frame(map, ui); // arm: nothing held
  frame(map, ui, ["KeyS"]); assert.equal(ui.focused, "sub");
  frame(map, ui, ["ArrowUp"]); assert.equal(ui.focused, "vol");
  // Hold the stick down for one second: one step, then repeats after the delay.
  const before = ui.stats.actions;
  pads = [pad([0, 1, 0, 0])];
  for (let i = 0; i < 60; i++) frame(map, ui);
  pads = [pad()];
  frame(map, ui);
  // One step at once, then one every 0.1 s from 0.4 s: 7 in a second, give or take the boundary frame.
  const steps = ui.stats.actions - before;
  assert.ok(steps >= 6 && steps <= 8, `stepped ${steps} times`);
  // Pad A activates.
  while (ui.focused !== "go") ui.step("down");
  pads = [pad([0, 0, 0, 0], [0])];
  frame(map, ui);
  pads = [pad()];
  frame(map, ui);
  assert.deepEqual(log, ["go"]);
});

test("the press that opens or closes a menu does not also act", () => {
  const map = new InputMap({ gamepads: () => [] });
  const log: string[] = [];
  const ui = new UiLayer();
  const { screen } = settings(log);
  ui.open(screen);
  // Space was already held when the menu opened (say it jumped): no activation until let go.
  map.keyDown("Space");
  frame(map, ui);
  frame(map, ui);
  map.keyUp("Space");
  frame(map, ui);
  assert.equal(log.length, 0);
  // Escape closes; the game must not see that frame's input.
  const r = frame(map, ui, ["Escape"]);
  assert.equal(ui.isOpen, false);
  assert.equal(r.captured, true, "the closing frame is swallowed");
  const next = frame(map, ui, ["KeyW"]);
  assert.equal(next.captured, false, "the frame after belongs to the game");
  assert.equal(next.f.actions["move-z"]!.value, 1);
});

test("screens stack, Back returns, and onBack can keep a screen open", () => {
  const ui = new UiLayer();
  let block = true;
  const a: Screen = { id: "a", title: "A", build: () => [{ kind: "button", id: "x", label: "x", onActivate: () => {} }] };
  const b: Screen = { id: "b", title: "B", build: () => [{ kind: "button", id: "y", label: "y", onActivate: () => {} }], onBack: () => (block ? false : undefined) };
  ui.open(a); ui.push(b);
  assert.equal(ui.top?.id, "b");
  ui.back(); assert.equal(ui.top?.id, "b", "onBack false keeps it");
  block = false; ui.back(); assert.equal(ui.top?.id, "a");
  ui.back(); assert.equal(ui.isOpen, false);
});

test("a widget that throws is reported and the menu stays usable", () => {
  const ui = new UiLayer();
  let n = 0;
  ui.open({ id: "s", title: "S", build: () => [
    { kind: "button", id: "bad", label: "Bad", onActivate: () => { throw new Error("disk full"); } },
    { kind: "button", id: "ok", label: "OK", onActivate: () => { n++; } },
  ] });
  ui.step("activate");
  assert.equal(ui.stats.errors, 1);
  assert.match(ui.status, /disk full/);
  ui.step("down"); ui.step("activate");
  assert.equal(n, 1);
  // A screen whose build throws shows a message instead of nothing.
  ui.push({ id: "broken", title: "Broken", build: () => { throw new Error("no"); } });
  assert.equal(ui.current[0]?.kind, "label");
  assert.equal(ui.stats.errors, 2);
  ui.back(); assert.equal(ui.top?.id, "s");
});

test("renders accessible DOM controls, follows pointer and Tab focus, and rebuilds a removed root", () => {
  const { doc, body, focused } = fakeDoc();
  const c = clock();
  const ui = new UiLayer({ doc, host: body, now: c.now, uiScale: 1.3 });
  const { s, screen } = settings();
  ui.open(screen);
  ui.update();
  const root = body.children[0]!;
  assert.equal(root.getAttribute("role"), "dialog");
  assert.equal(root.getAttribute("aria-modal"), "true");
  assert.equal(root.style.fontSize, "1.3em");
  const sub = root.find("sub")!;
  assert.equal(sub.getAttribute("role"), "switch");
  assert.equal(sub.getAttribute("aria-checked"), "false");
  assert.equal(root.find("vol")!.tagName, "INPUT");
  assert.equal(root.find("off")!.getAttribute("disabled"), "");
  assert.equal(focused(), root.find("vol"), "DOM focus follows menu focus");
  // Pointer click on the toggle.
  sub.dispatch("click", { detail: 1 });
  assert.equal(s.sub, true);
  ui.update();
  assert.equal(body.children[0]!.find("sub")!.getAttribute("aria-checked"), "true");
  // Tab moved focus natively: the layer follows.
  body.children[0]!.find("go")!.dispatch("focusin");
  assert.equal(ui.focused, "go");
  // Space and Enter on a button: no double click from the browser; Enter activates once.
  c.advance(1000);
  const ev = body.children[0]!.find("go")!.dispatch("keydown", { code: "Space" });
  assert.equal(ev.prevented, true);
  // A slider changed by pointer.
  const vol = body.children[0]!.find("vol")!;
  (vol as any).value = "0.2";
  vol.dispatch("change");
  assert.equal(s.vol, 0.2);
  // Someone removed the root: the next render puts it back.
  body.children[0]!.remove();
  ui.invalidate(); ui.update();
  assert.equal(body.children.length, 1);
  assert.ok(body.children[0]!.find("vol"));
  // Closing hides it.
  ui.close(); ui.update();
  assert.equal(body.children[0]!.hidden, true);
  // Nothing changed: no render.
  const n = ui.stats.renders;
  ui.update(); ui.update();
  assert.equal(ui.stats.renders, n);
});

test("Enter activates the focused control once, even if a click follows", () => {
  const { doc, body } = fakeDoc();
  const c = clock();
  const log: string[] = [];
  const ui = new UiLayer({ doc, host: body, now: c.now });
  const { screen } = settings(log);
  ui.open(screen);
  ui.focus("go"); ui.update();
  const go = body.children[0]!.find("go")!;
  const ev = go.dispatch("keydown", { code: "Enter" });
  assert.equal(ev.prevented, true);
  go.dispatch("click", { detail: 0 }); // a browser that clicks anyway
  assert.deepEqual(log, ["go"]);
});

test("without a DOM the layer still navigates, and the service reports degraded", () => {
  const ui = new UiLayer({ doc: null, host: null });
  const map = new InputMap({ gamepads: () => [] });
  const svc = new UiService(ui, () => map.sample());
  const { s, screen } = settings();
  ui.open(screen);
  svc.update();
  ui.step("right");
  assert.ok(s.vol > 0.5);
  assert.equal(ui.hasView, false);
  assert.equal(svc.getHealth().status, "degraded");
  assert.equal(svc.getMetrics().invocations, 1);
});

test("a view that throws while drawing is dropped and rebuilt, not fatal", () => {
  const { doc, body } = fakeDoc();
  let broken = true;
  const bad = { createElement: (t: string) => { if (broken && t === "h2") throw new Error("gpu lost"); return doc.createElement(t); } };
  const ui = new UiLayer({ doc: bad, host: body });
  ui.open(settings().screen);
  ui.update();
  assert.equal(ui.stats.errors, 1);
  broken = false;
  ui.invalidate(); ui.update();
  assert.ok(body.children.some((c) => c.find("vol")));
});

test("binding names read the way players say them", () => {
  assert.equal(bindingName({ device: "key", code: "KeyW" }), "W");
  assert.equal(bindingName({ device: "key", code: "ShiftLeft" }), "Left Shift");
  assert.equal(bindingName({ device: "key", code: "Digit3" }), "3");
  assert.equal(bindingName({ device: "pad-button", index: 0 }), "A");
  assert.equal(bindingName({ device: "pad-axis", index: 3 }), "Right stick");
});

test("controls screen: rebind a key, keep the pad binding, save, reset", () => {
  const map = new InputMap({ gamepads: () => [] });
  const ui = new UiLayer();
  let saves = 0;
  ui.open(controlsScreen(ui, map, { persist: () => { saves++; return true; } }));
  frame(map, ui); // arm
  const row = ui.current.find((w) => w.id === "row-jump:1")!;
  assert.equal(row.kind, "row");
  assert.match((row as any).detail, /Keys: Space · Gamepad: A/);
  ui.activateId("key-jump:1");
  assert.equal(map.isCapturing, true);
  assert.match(ui.status, /Press a key/);
  frame(map, ui, ["KeyJ"]);
  assert.equal(map.isCapturing, false);
  const after = ui.current.find((w) => w.id === "row-jump:1") as any;
  assert.match(after.detail, /Keys: J · Gamepad: A/, "the pad binding is kept");
  assert.equal(saves, 1);
  assert.equal(map.explain().length, 1, "the change is a pin");
  // J pressed during capture must not jump, now or on the next frame while still held.
  map.keyDown("KeyJ");
  let f = map.sample();
  assert.equal(f.actions.jump!.pressed, false);
  map.keyUp("KeyJ"); map.sample();
  map.keyDown("KeyJ");
  f = map.sample();
  assert.equal(f.actions.jump!.pressed, true, "a fresh press of J now jumps");
  map.keyUp("KeyJ"); map.sample();
  // Space no longer jumps.
  map.keyDown("Space"); f = map.sample(); map.keyUp("Space"); map.sample();
  assert.equal(f.actions.jump!.pressed, false);
  // Reset the row.
  ui.activateId("reset-jump:1");
  assert.equal(map.explain().length, 0);
  assert.match((ui.current.find((w) => w.id === "row-jump:1") as any).detail, /Keys: Space/);
});

test("controls screen: axis directions, gamepad capture, Escape cancels, wrong device refused", () => {
  let pads = [pad()];
  const map = new InputMap({ gamepads: () => pads });
  const ui = new UiLayer();
  ui.open(controlsScreen(ui, map));
  frame(map, ui);
  // Move left is the negative half of move-x.
  ui.activateId("key-move-x:-1");
  frame(map, ui, ["KeyJ"]);
  let f = (map.keyDown("KeyJ"), map.sample());
  map.keyUp("KeyJ"); map.sample();
  f = (map.keyDown("KeyJ"), map.sample());
  assert.equal(f.actions["move-x"]!.value, -1, "J moves left");
  map.keyUp("KeyJ"); map.sample();
  map.keyDown("KeyD"); f = map.sample(); map.keyUp("KeyD"); map.sample();
  assert.equal(f.actions["move-x"]!.value, 1, "D still moves right");
  // Escape cancels a wait without closing the screen.
  ui.activateId("key-jump:1");
  frame(map, ui, ["Escape"]);
  assert.equal(map.isCapturing, false);
  assert.equal(ui.top?.id, "controls");
  assert.match(ui.status, /No change/);
  // A key when Pad was chosen is refused.
  ui.activateId("pad-jump:1");
  frame(map, ui, ["KeyK"]);
  assert.match(ui.status, /That was a key/);
  // Pad capture: press B for jump.
  for (let i = 0; i < 3; i++) frame(map, ui); // let go of everything
  ui.activateId("pad-jump:1");
  pads = [pad([0, 0, 0, 0], [1])];
  frame(map, ui);
  pads = [pad()];
  frame(map, ui);
  assert.match((ui.current.find((w) => w.id === "row-jump:1") as any).detail, /Gamepad: B/);
  // Pad capture of a stick for look up: the right stick pushed up (negative y) reads as up.
  ui.activateId("pad-pitch:1");
  pads = [pad([0, 0, 0, -1])];
  frame(map, ui);
  pads = [pad()];
  for (let i = 0; i < 2; i++) frame(map, ui);
  pads = [pad([0, 0, 0, -1])];
  f = map.sample();
  assert.equal(f.actions.pitch!.value, 1, "stick up looks up");
});

test("controls screen: a save that fails says so, and capture times out", () => {
  const c = clock();
  const map = new InputMap({ gamepads: () => [], now: c.now });
  const ui = new UiLayer({ now: c.now });
  ui.open(controlsScreen(ui, map, { persist: () => false, timeoutMs: 500 }));
  frame(map, ui);
  ui.activateId("key-dig:1");
  frame(map, ui, ["KeyG"]);
  assert.match(ui.status, /could not be saved/);
  ui.activateId("key-dig:1");
  c.advance(600);
  frame(map, ui);
  assert.equal(map.isCapturing, false);
  assert.match(ui.status, /No change/);
});

test("handling a frame and drawing stay cheap", () => {
  const { doc, body } = fakeDoc();
  const map = new InputMap({ gamepads: () => [] });
  const ui = new UiLayer({ doc, host: body });
  ui.open(controlsScreen(ui, map));
  // Best of five batches, as in the input test: parallel test files only add time.
  let idle = Infinity;
  for (let b = 0; b < 5; b++) {
    const t0 = performance.now(); // timing: budget
    for (let i = 0; i < 2000; i++) { ui.handle(map.sample(), 1 / 60); ui.update(); }
    idle = Math.min(idle, (performance.now() - t0) / 2000);
  }
  assert.ok(idle < budgetMs(0.05), `${idle.toFixed(4)} ms a frame with nothing changing (budget ${budgetMs(0.05).toFixed(3)})`);
});
