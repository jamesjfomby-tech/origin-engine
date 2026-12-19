import assert from "node:assert/strict";
import test from "node:test";
import { InputMap, InputService, INPUT_SCHEMA, isBinding, type GamepadLike, type InputTarget } from "../packages/experience/src/input.ts";

import { budgetMs } from "./support/timing.ts";
function clock() {
  let t = 0;
  return { now: () => t, advance(ms: number) { t += ms; } };
}

function pad(index: number, axes: number[] = [0, 0, 0, 0], pressed: number[] = []): GamepadLike {
  return { index, connected: true, mapping: "standard", axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })) };
}

/** A fake window or element: records listeners and lets tests fire events. */
function fakeTarget(rect = { left: 0, width: 800 }) {
  const ls = new Map<string, Set<(e: any) => void>>();
  return {
    addEventListener(t: string, fn: (e: any) => void) { (ls.get(t) ?? ls.set(t, new Set()).get(t)!).add(fn); },
    removeEventListener(t: string, fn: (e: any) => void) { ls.get(t)?.delete(fn); },
    fire(t: string, e: any = {}) { for (const fn of ls.get(t) ?? []) fn({ preventDefault() { this.prevented = true; }, ...e }); },
    count() { let n = 0; for (const s of ls.values()) n += s.size; return n; },
    getBoundingClientRect: () => rect,
  } satisfies InputTarget & Record<string, unknown>;
}

test("keyboard drives move axes and buttons with pressed and released edges", () => {
  const m = new InputMap({ gamepads: () => [] });
  m.keyDown("KeyW"); m.keyDown("KeyD"); m.keyDown("Space");
  let f = m.sample();
  assert.equal(f.actions["move-z"]!.value, 1);
  assert.equal(f.actions["move-x"]!.value, 1);
  assert.deepEqual([f.actions.jump!.down, f.actions.jump!.pressed, f.actions.jump!.released], [true, true, false]);
  assert.equal(f.device, "keyboard");
  f = m.sample();
  assert.equal(f.actions.jump!.pressed, false, "pressed only on the first frame");
  m.keyUp("Space"); m.keyDown("KeyA");
  f = m.sample();
  assert.equal(f.actions.jump!.released, true);
  assert.equal(f.actions["move-x"]!.value, 0, "A and D cancel");
});

test("a tap inside one frame is not lost", () => {
  const m = new InputMap({ gamepads: () => [] });
  m.keyDown("KeyF"); m.keyUp("KeyF");
  const f = m.sample();
  assert.equal(f.actions.dig!.pressed, true);
  assert.equal(f.actions.dig!.released, true);
  assert.equal(f.actions.dig!.down, false);
  assert.equal(m.sample().actions.dig!.pressed, false);
});

test("events apply at sample time, not when they arrive", () => {
  const m = new InputMap({ gamepads: () => [] });
  m.sample();
  m.keyDown("KeyW");
  assert.equal(m.sample().actions["move-z"]!.value, 1);
});

test("gamepad sticks use a rescaled dead zone and buttons map to actions", () => {
  let pads: GamepadLike[] = [pad(0, [0.1, -1, 0.5, 0], [0, 2])];
  const m = new InputMap({ gamepads: () => pads, deadZone: 0.2 });
  const f = m.sample();
  assert.equal(f.actions["move-x"]!.value, 0, "inside the dead zone");
  assert.equal(f.actions["move-z"]!.value, 1, "stick up is forward");
  assert.ok(Math.abs(f.actions.turn!.value - 0.375) < 1e-9, "rescaled past the dead zone");
  assert.equal(f.actions.jump!.down, true);
  assert.equal(f.actions.dig!.down, true);
  assert.equal(f.device, "gamepad");
  pads = [pad(0)];
  assert.equal(m.sample().actions.jump!.released, true);
});

test("a gamepad that disconnects mid-press releases its actions (nothing sticks)", () => {
  let pads: (GamepadLike | null)[] = [pad(0, [0, -1, 0, 0], [0])];
  const m = new InputMap({ gamepads: () => pads });
  assert.equal(m.sample().actions["move-z"]!.value, 1);
  pads = [null];
  const f = m.sample();
  assert.equal(f.actions["move-z"]!.value, 0);
  assert.equal(f.actions.jump!.released, true);
  assert.equal(m.stats.forcedReleases, 2);
});

test("a failing or missing Gamepad API leaves keyboard input working", () => {
  const m = new InputMap({ gamepads: () => { throw new Error("SecurityError"); } });
  m.keyDown("KeyW");
  assert.equal(m.sample().actions["move-z"]!.value, 1);
  const none = new InputMap({ gamepads: () => undefined as any });
  assert.equal(none.sample().actions.jump!.down, false);
});

test("losing focus releases held keys, on-screen buttons and the touch stick", () => {
  const m = new InputMap({ gamepads: () => [] });
  m.keyDown("KeyW"); m.virtual("jump", true); m.touchMove(60, 0);
  let f = m.sample();
  assert.equal(f.actions["move-z"]!.value, 1);
  assert.equal(f.actions["move-x"]!.value, 1);
  m.blur();
  f = m.sample();
  assert.equal(f.actions["move-z"]!.value, 0);
  assert.equal(f.actions["move-x"]!.value, 0);
  assert.equal(f.actions.jump!.released, true);
  assert.equal(m.stats.forcedReleases, 3);
});

test("the touch stick scales by its radius and dead zone; screen-down is backward", () => {
  const m = new InputMap({ gamepads: () => [], stickRadius: 50, deadZone: 0 });
  m.touchMove(25, 50);
  const f = m.sample();
  assert.equal(f.actions["move-x"]!.value, 0.5);
  assert.equal(f.actions["move-z"]!.value, -1);
  m.touchMove(500, 0);
  assert.equal(m.sample().actions["move-x"]!.value, 1, "clamped");
  m.touchEnd();
  assert.equal(m.sample().actions["move-x"]!.value, 0);
});

test("look drags accumulate within a frame and reset after", () => {
  const m = new InputMap({ gamepads: () => [] });
  m.lookBy(3, 1); m.lookBy(4, -2);
  assert.deepEqual(m.sample().look, { dx: 7, dy: -1 });
  assert.deepEqual(m.sample().look, { dx: 0, dy: 0 });
});

test("rebinding is a pin: it moves a taken key, explains itself and reset() undoes it", () => {
  const m = new InputMap({ gamepads: () => [] });
  const pin = m.rebind("dig", { device: "key", code: "Space" });
  assert.match(pin.reason, /taken from "jump"/);
  m.keyDown("Space");
  let f = m.sample();
  assert.equal(f.actions.dig!.down, true);
  assert.equal(f.actions.jump!.down, false);
  assert.deepEqual(m.explain().map((p) => p.action).sort(), ["dig", "jump"]);
  m.reset();
  f = m.sample();
  assert.equal(f.actions.jump!.down, true, "Space is jump again");
  assert.equal(f.actions.dig!.down, false);
  assert.equal(m.explain().length, 0);
  assert.throws(() => m.rebind("fly", { device: "key", code: "KeyZ" }), /Unknown action/);
  assert.throws(() => m.rebind("dig", { device: "mouse" } as any), /not a valid binding/);
});

test("reset of one action leaves other pins alone", () => {
  const m = new InputMap({ gamepads: () => [] });
  m.rebind("dig", { device: "key", code: "KeyZ" });
  m.rebind("build", { device: "key", code: "KeyX" });
  m.reset("dig");
  assert.deepEqual(m.explain().map((p) => p.action), ["build"]);
});

test("save and load round-trip only the player's changes, with a schema version", () => {
  const a = new InputMap({ gamepads: () => [] });
  a.rebind("jump", { device: "key", code: "KeyJ" }, "Left-handed layout.");
  const text = a.save();
  const data = JSON.parse(text);
  assert.equal(data.schema, INPUT_SCHEMA);
  assert.deepEqual(Object.keys(data.pins), ["jump"]);
  const b = new InputMap({ gamepads: () => [] });
  const r = b.load(text);
  assert.equal(r.ok, true);
  b.keyDown("KeyJ");
  assert.equal(b.sample().actions.jump!.down, true);
  assert.equal(b.explain()[0]!.reason, "Left-handed layout.");
});

test("corrupt, future or hostile saved bindings fall back to the defaults with a reason", () => {
  const cases: [string, RegExp][] = [
    ["{not json", /not valid JSON/],
    [JSON.stringify({ pins: {} }), /no schema/],
    [JSON.stringify({ schema: INPUT_SCHEMA + 1, pins: {} }), /newer/],
    [JSON.stringify({ schema: 1, pins: { teleport: { bindings: [] } } }), /unknown action/],
    [JSON.stringify({ schema: 1, pins: { jump: { bindings: [{ device: "key", code: "" }] } } }), /malformed/],
    [JSON.stringify({ schema: 1, pins: { jump: { bindings: [{ device: "pad-button", index: 1e9 }] } } }), /malformed/],
    [JSON.stringify({ schema: 1, pins: { jump: { bindings: [{ device: "key", code: "KeyJ", sign: 7 }] } } }), /malformed/],
  ];
  for (const [text, why] of cases) {
    const m = new InputMap({ gamepads: () => [] });
    m.rebind("jump", { device: "key", code: "KeyJ" });
    const r = m.load(text);
    assert.equal(r.ok, false, text);
    assert.match(r.reason, why);
    assert.equal(m.explain().length, 0, "defaults restored");
    m.keyDown("Space");
    assert.equal(m.sample().actions.jump!.down, true);
  }
  assert.equal(new InputMap().load(null).ok, true);
});

test("isBinding accepts each device and rejects junk", () => {
  assert.ok(isBinding({ device: "touch", control: "look-x", sign: -1 }));
  assert.ok(isBinding({ device: "virtual", id: "jump" }));
  assert.ok(!isBinding({ device: "touch", control: "fly" }));
  assert.ok(!isBinding(null));
  assert.ok(!isBinding({ device: "pad-axis", index: -1 }));
});

test("the event queue is bounded: a flood is counted, not grown without limit", () => {
  const m = new InputMap({ gamepads: () => [], maxQueue: 8 });
  for (let i = 0; i < 100; i++) m.lookBy(1, 0);
  assert.equal(m.stats.dropped, 92);
  assert.equal(m.sample().look.dx, 8);
});

test("stats record sample cost and event-to-sample latency", () => {
  const c = clock();
  const m = new InputMap({ gamepads: () => [], now: c.now });
  m.keyDown("KeyW");
  c.advance(12);
  m.keyUp("KeyW");
  c.advance(4);
  const f = m.sample();
  assert.equal(f.events, 2);
  assert.equal(m.stats.latencyMs, 16);
  m.sample();
  assert.equal(m.stats.latencyMs, 0);
  assert.equal(m.stats.maxLatencyMs, 16);
});

test("integration: DOM listeners drive actions, ignore key repeat and text fields, and detach cleanly", () => {
  const win = fakeTarget();
  const surface = fakeTarget({ left: 0, width: 800 });
  const m = new InputMap({ gamepads: () => [], deadZone: 0, stickRadius: 100 });
  const detach = m.attach(win, surface);
  const down = { code: "KeyW" } as any;
  win.fire("keydown", down);
  win.fire("keydown", { code: "KeyW", repeat: true });
  win.fire("keydown", { code: "KeyF", target: { tagName: "input" } });
  let f = m.sample();
  assert.equal(f.actions["move-z"]!.value, 1);
  assert.equal(f.events, 1, "repeat and typing ignored");
  // Touch on the left half is the stick, a mouse drag anywhere looks.
  surface.fire("pointerdown", { pointerId: 1, pointerType: "touch", clientX: 100, clientY: 400 });
  surface.fire("pointermove", { pointerId: 1, clientX: 150, clientY: 400 });
  surface.fire("pointerdown", { pointerId: 2, pointerType: "mouse", clientX: 600, clientY: 300 });
  surface.fire("pointermove", { pointerId: 2, clientX: 610, clientY: 295 });
  f = m.sample();
  assert.equal(f.actions["move-x"]!.value, 0.5);
  assert.deepEqual(f.look, { dx: 10, dy: -5 });
  surface.fire("pointercancel", { pointerId: 1 });
  win.fire("blur");
  f = m.sample();
  assert.equal(f.actions["move-x"]!.value, 0);
  assert.equal(f.actions["move-z"]!.value, 0, "blur released W");
  detach();
  assert.equal(win.count() + surface.count(), 0, "every listener removed");
});

test("bound keys suppress the browser default; rebinding a new key takes effect at once", () => {
  const win = fakeTarget();
  const m = new InputMap({ gamepads: () => [] });
  m.attach(win);
  const space: any = { code: "Space" };
  win.fire("keydown", space);
  const z: any = { code: "KeyZ" };
  m.rebind("dig", { device: "key", code: "KeyZ" });
  let prevented = false;
  win.fire("keydown", { ...z, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});

test("InputService: loads saved bindings, reports health, survives storage failure and disposes listeners", async () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const win = fakeTarget();
  const s = new InputService({ gamepads: () => [], storage, target: win });
  await s.initialize();
  assert.equal(s.getHealth().status, "healthy");
  s.map.rebind("jump", { device: "key", code: "KeyJ" });
  assert.equal(s.persist(), true);
  const s2 = new InputService({ gamepads: () => [], storage });
  await s2.initialize();
  s2.map.keyDown("KeyJ");
  s2.update();
  assert.equal(s2.last!.actions.jump!.down, true);
  assert.equal(s2.getMetrics().invocations, 1);
  store.set("origin.input", "garbage");
  const s3 = new InputService({ gamepads: () => [], storage });
  await s3.initialize();
  assert.equal(s3.getHealth().status, "degraded");
  const broken = new InputService({ gamepads: () => [], storage: { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); } } });
  await broken.initialize();
  assert.equal(broken.getHealth().status, "healthy");
  assert.equal(broken.persist(), false);
  assert.match(broken.getHealth().message!, /quota/);
  assert.ok(win.count() > 0);
  await s.dispose();
  assert.equal(win.count(), 0);
  assert.equal(s.getHealth().status, "disposed");
});

test("sampling stays cheap: a pad and keys well under the 0.05 ms budget per frame", () => {
  const pads = [pad(0, [0.4, -0.7, 0.2, 0], [0])];
  const m = new InputMap({ gamepads: () => pads });
  // Best of five batches: the suite runs files in parallel, and contention only ever adds time.
  let per = Infinity;
  for (let batch = 0; batch < 5; batch++) {
    const t0 = performance.now(); // timing: budget
    for (let i = 0; i < 2000; i++) { if (i % 7 === 0) m.keyDown("KeyW"); if (i % 11 === 0) m.keyUp("KeyW"); m.sample(); }
    per = Math.min(per, (performance.now() - t0) / 2000);
  }
  assert.ok(per < budgetMs(0.05), `${per.toFixed(4)} ms per sample (budget ${budgetMs(0.05).toFixed(3)})`);
});

test("attached to a page with no gamepad, the Gamepad API is not polled until a pad connects", () => {
  let calls = 0;
  let pads: (GamepadLike | null)[] = [];
  const win = fakeTarget();
  const m = new InputMap({ gamepads: () => { calls++; return pads; } });
  m.attach(win);
  calls = 0;
  for (let i = 0; i < 100; i++) m.sample();
  assert.equal(calls, 0, "no polling without a pad");
  pads = [pad(0, [0, -1, 0, 0])];
  win.fire("gamepadconnected", { gamepad: pads[0] });
  assert.equal(m.sample().actions["move-z"]!.value, 1);
  pads = [];
  win.fire("gamepaddisconnected", {});
  assert.equal(m.sample().actions["move-z"]!.value, 0, "released when the pad left");
  assert.equal(m.stats.forcedReleases, 1);
  calls = 0;
  for (let i = 0; i < 100; i++) m.sample();
  assert.equal(calls, 0, "polling stops once no pad is left");
});

test("an axis key pressed and let go between two frames still moves for one frame", () => {
  const m = new InputMap({ gamepads: () => [] });
  m.keyDown("ArrowDown"); m.keyUp("ArrowDown");
  let f = m.sample();
  assert.equal(f.actions.pitch!.value, -1);
  assert.equal(f.actions.pitch!.pressed, true);
  f = m.sample();
  assert.equal(f.actions.pitch!.value, 0, "only for that frame");
  assert.equal(f.actions.pitch!.released, true);
  // Held keys are not doubled by the tap.
  m.keyDown("KeyW");
  f = m.sample();
  assert.equal(f.actions["move-z"]!.value, 1);
});

test("keys typed into a text field are ignored, but keys on a slider or button still act", () => {
  const win = fakeTarget();
  const m = new InputMap({ gamepads: () => [] });
  m.attach(win as any);
  win.fire("keydown", { code: "KeyW", target: { tagName: "INPUT", type: "text" } });
  assert.equal(m.sample().actions["move-z"]!.value, 0, "typing W in a text field does not move");
  win.fire("keydown", { code: "ArrowDown", target: { tagName: "INPUT", type: "range" } });
  assert.equal(m.sample().actions.pitch!.value, -1, "arrows on a slider still reach the menu");
  win.fire("keydown", { code: "Space", target: { tagName: "BUTTON" } });
  assert.equal(m.sample().actions.jump!.pressed, true);
});
