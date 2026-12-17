import assert from "node:assert/strict";
import test from "node:test";
import { SpatialAudio, SpatialAudioService, distanceGain, natureSounds, stereoPan, toListener, type SoundDef, type SpatialContextLike } from "../packages/experience/src/spatial.ts";

import { budgetMs } from "./support/timing.ts";
// A fake Web Audio context that records the nodes spatial audio makes.
function fakeContext(opts: { panner?: boolean; stereo?: boolean } = {}) {
  const log = { panners: 0, stereos: 0, gains: 0, sources: 0 };
  const param = (v = 0) => ({
    value: v,
    setValueAtTime(x: number) { this.value = x; },
    linearRampToValueAtTime(x: number) { this.value = x; },
    setTargetAtTime(x: number) { this.value = x; },
  });
  const node = () => ({ connect() {}, disconnect() {} });
  const ctx: SpatialContextLike & { t: number } = {
    t: 0,
    get currentTime() { return this.t; },
    sampleRate: 8000,
    destination: {},
    resume() {},
    close() {},
    createGain: () => { log.gains++; return { ...node(), gain: param(1) }; },
    createOscillator: () => ({ ...node(), type: "sine", frequency: param(440), detune: param(), start() { log.sources++; }, stop() {} }),
    createBiquadFilter: () => ({ ...node(), type: "lowpass", frequency: param(350), Q: param(1) }),
    createBufferSource: () => ({ ...node(), buffer: null, loop: false, playbackRate: param(1), start() { log.sources++; }, stop() {} }),
    createBuffer: (_c: number, len: number) => { const d = new Float32Array(len); return { getChannelData: () => d }; },
  };
  if (opts.panner !== false) ctx.createPanner = () => { log.panners++; return { ...node(), panningModel: "equalpower", distanceModel: "inverse", refDistance: 1, rolloffFactor: 1, maxDistance: 1e4, positionX: param(), positionY: param(), positionZ: param() }; };
  if (opts.stereo !== false) ctx.createStereoPanner = () => { log.stereos++; return { ...node(), pan: param() }; };
  return { ctx, log };
}

// One synth call counter, so tests can see which emitters made sound nodes.
function counted(def: Partial<SoundDef> = {}) {
  const calls = { n: 0, stopped: 0 };
  const sound: SoundDef = { ref: 2, range: 50, duration: 0.5, ...def, synth: () => { calls.n++; return { stop: () => { calls.stopped++; } }; } };
  return { sound, calls };
}

const L = (x = 0, z = 0, yaw = 0) => ({ x, y: 0, z, yaw });
const steps = (a: SpatialAudio, l = L(), n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) a.update(l, dt); };

test("distance law: full inside ref, ref/d beyond, silent past range with a fade, never above 1", () => {
  assert.equal(distanceGain(1, 4, 80), 1);
  assert.equal(distanceGain(8, 4, 80), 0.5);
  assert.equal(distanceGain(80, 4, 80), 0);
  assert.equal(distanceGain(200, 4, 80), 0);
  assert.ok(distanceGain(70, 4, 80) < 4 / 70, "the last part of the range fades to zero");
  assert.equal(distanceGain(Number.NaN, 4, 80), 0, "a broken position is silent, not loud");
  for (let d = 0; d < 100; d += 0.5) assert.ok(distanceGain(d) <= 1 && distanceGain(d) >= 0);
});

test("directions are in the listener's frame: right is right, behind is behind, turning swaps them", () => {
  // Facing -z (yaw 0): +x is to the right, +z is behind.
  const right = toListener(L(), { x: 5, y: 0, z: 0 });
  assert.ok(right.x > 4.99 && Math.abs(right.z) < 1e-9);
  assert.ok(stereoPan(right) > 0.99);
  const ahead = toListener(L(), { x: 0, y: 0, z: -5 });
  assert.ok(ahead.z < -4.99, "ahead is -z in Web Audio's frame");
  // Turned half way round, the same point is on the left.
  const turned = toListener(L(0, 0, Math.PI), { x: 5, y: 0, z: 0 });
  assert.ok(stereoPan(turned) < -0.99);
  // Turned a quarter left (yaw +90°, now facing -x), a point at -x is straight ahead.
  const quarter = toListener(L(0, 0, Math.PI / 2), { x: -5, y: 2, z: 0 });
  assert.ok(Math.abs(quarter.x) < 1e-9 && quarter.z < -4.99 && quarter.y === 2);
  assert.equal(stereoPan({ x: 0, y: 3, z: 0 }), 0, "straight above is centred");
});

test("the pool: only the loudest emitters get voices, the rest are virtual and cost no nodes", () => {
  const { ctx, log } = fakeContext();
  const bell = counted({ loop: true, ref: 2, range: 200 });
  const a = new SpatialAudio({ context: () => ctx, sounds: { bell: bell.sound }, voices: 8, random: () => 0.5 });
  assert.equal(a.start(), true);
  const voiceNodes = log.panners;
  assert.equal(voiceNodes, 12, "the voice pool (8 and 4 spare for fades) is made once, up front");
  const ids: number[] = [];
  for (let i = 0; i < 40; i++) ids.push(a.loop("bell", { x: 3 + i * 4, y: 0, z: 0 }));
  steps(a);
  assert.equal(a.stats.voiced, 8);
  assert.equal(a.stats.virtual, 32);
  assert.equal(bell.calls.n, 8, "only voiced emitters synthesise anything");
  const voiced = a.inspect().filter((e) => e.voiced).map((e) => e.x);
  assert.deepEqual(voiced.sort((p, q) => p - q), [3, 7, 11, 15, 19, 23, 27, 31], "the nearest eight");
  // Walk to the far end: the voices follow.
  steps(a, L(160, 0), 2);
  const far = a.inspect().filter((e) => e.voiced).map((e) => e.x);
  assert.deepEqual(far.sort((p, q) => p - q), [131, 135, 139, 143, 147, 151, 155, 159], "the eight nearest the listener now");
  assert.equal(log.panners, voiceNodes, "no new voice nodes were made");
  assert.ok(bell.calls.stopped >= 8, "loops that lost their voice were stopped");
  // Walk back: the first ones come back as resumed loops.
  steps(a, L(), 10);
  assert.ok(a.stats.resumed >= 8);
  for (const id of ids) a.remove(id);
  steps(a);
  assert.equal(a.stats.emitters, 0);
  assert.equal(a.stats.voiced, 0);
});

test("one-shots: out of range or outranked are dropped, a louder priority sound takes a quiet one's voice", () => {
  const { ctx } = fakeContext();
  const bell = counted({ loop: true, ref: 2, range: 100 });
  const dig = counted({ ref: 6, range: 120, priority: 3, duration: 0.5 });
  const a = new SpatialAudio({ context: () => ctx, sounds: { bell: bell.sound, dig: dig.sound }, voices: 4 });
  a.start();
  for (let i = 0; i < 4; i++) a.loop("bell", { x: 10 + i, y: 0, z: 0 });
  steps(a);
  assert.equal(a.stats.voiced, 4);
  a.play("dig", { x: 0, y: 0, z: -12 });
  steps(a);
  assert.equal(dig.calls.n, 1, "the dig was heard");
  assert.equal(a.stats.stolen, 1, "by taking the quietest bell's voice");
  assert.equal(a.stats.dropped, 0);
  a.play("dig", { x: 0, y: 0, z: -500 });
  steps(a);
  assert.equal(a.stats.dropped, 1, "a dig out of range never plays");
  assert.equal(a.stats.droppedQuiet, 1);
  // Four louder sounds hold all four voices: a quiet call far off is outranked, not unheard.
  const b = new SpatialAudio({ context: () => fakeContext().ctx, sounds: { bell: bell.sound, dig: dig.sound }, voices: 4 });
  b.start();
  for (let i = 0; i < 4; i++) b.loop("bell", { x: 1, y: 0, z: i * 0.1 });
  steps(b);
  b.play("dig", { x: 0, y: 0, z: -110 });
  steps(b);
  assert.equal(b.stats.droppedOutranked, 1);
  assert.equal(b.stats.droppedQuiet, 0);
  assert.equal(dig.calls.n, 1);
  // The dig ends after its duration and the bell gets its voice back.
  steps(a, L(), 40);
  assert.equal(a.inspect().filter((e) => e.sound === "dig").length, 0);
  assert.equal(a.stats.voiced, 4);
  assert.ok(a.stats.resumed >= 1);
  assert.equal(a.play("nope", { x: 0, y: 0, z: 0 }), 0, "an unknown sound is refused, not thrown");
});

test("occlusion: a sound behind terrain is quieter and muffled, and rays are rationed per frame", () => {
  const { ctx } = fakeContext();
  const call = counted({ loop: true, ref: 2, range: 100 });
  let rays = 0;
  const wall = (from: { x: number }, to: { x: number }) => { rays++; return to.x > 0 !== from.x > 0; }; // a wall along x = 0
  const a = new SpatialAudio({ context: () => ctx, sounds: { call: call.sound }, voices: 32, raysPerFrame: 3, occluded: wall });
  a.start();
  const open = a.loop("call", { x: -4, y: 0, z: 0 });
  const hidden = a.loop("call", { x: 4, y: 0, z: 0 });
  steps(a, L(-0.5, 0));
  const info = (id: number) => a.inspect().find((e) => e.id === id)!;
  assert.equal(info(hidden).occluded, true);
  assert.equal(info(open).occluded, false);
  // Same distance (3.5 and 4.5 m): the hidden one is much quieter.
  assert.ok(info(hidden).heard < info(open).heard * 0.5, `${info(hidden).heard} vs ${info(open).heard}`);
  // 20 more emitters: never more than 3 rays a frame, and new ones are tested first.
  for (let i = 0; i < 20; i++) a.loop("call", { x: 10 + i, y: 0, z: 0 });
  rays = 0;
  steps(a, L(-0.5, 0));
  assert.equal(rays, 3);
  steps(a, L(-0.5, 0), 10);
  assert.ok(a.inspect().every((e) => e.x <= 0 || e.occluded), "every emitter was tested within a few frames");
  // A test that throws is counted and treated as open: the sound still plays.
  const b = new SpatialAudio({ context: () => fakeContext().ctx, sounds: { call: call.sound }, occluded: () => { throw new Error("no collision"); } });
  b.start();
  b.loop("call", { x: 3, y: 0, z: 0 });
  steps(b);
  assert.equal(b.stats.voiced, 1);
  assert.ok(b.stats.errors >= 1 && b.stats.lastError === "no collision");
});

test("fallbacks: HRTF panner, then stereo pan, then centred; no device is silent but still tracked", () => {
  const sounds = { call: counted({ loop: true }).sound };
  const full = new SpatialAudio({ context: () => fakeContext().ctx, sounds });
  full.start();
  assert.equal(full.stats.panning, "hrtf");
  const stereo = fakeContext({ panner: false });
  const s = new SpatialAudio({ context: () => stereo.ctx, sounds });
  s.start();
  assert.equal(s.stats.panning, "stereo");
  assert.equal(stereo.log.panners, 0);
  const centre = new SpatialAudio({ context: () => fakeContext({ panner: false, stereo: false }).ctx, sounds });
  centre.start();
  assert.equal(centre.stats.panning, "centre");
  centre.loop("call", { x: 1, y: 0, z: 0 });
  steps(centre);
  assert.equal(centre.stats.voiced, 1, "with no panner at all the sound is still heard, centred");
  // A panner that cannot be made falls back to stereo.
  const broken = fakeContext();
  broken.ctx.createPanner = () => { throw new Error("no HRTF"); };
  const bp = new SpatialAudio({ context: () => broken.ctx, sounds });
  bp.start();
  assert.equal(bp.stats.panning, "stereo");
  // No audio device: start() says so, and the mix bookkeeping still runs (for tests and overlays).
  const none = new SpatialAudio({ context: () => null, sounds, voices: 2 });
  assert.equal(none.start(), false);
  assert.equal(none.enabled, false);
  for (let i = 0; i < 5; i++) none.loop("call", { x: i, y: 0, z: 0 });
  steps(none);
  assert.equal(none.stats.voiced, 2);
  assert.equal(none.stats.virtual, 3);
  // A context that throws while building: false, counted, silent.
  const bad = new SpatialAudio({ context: () => { throw new Error("device lost"); }, sounds });
  assert.equal(bad.start(), false);
  assert.equal(bad.stats.lastError, "device lost");
  assert.equal(bad.stats.panning, "silent");
});

test("a synth that throws is isolated: the emitter goes unheard, others play, health reports it", () => {
  const ok = counted({ loop: true });
  const a = new SpatialAudio({ context: () => fakeContext().ctx, sounds: { ok: ok.sound, bad: { loop: true, synth: () => { throw new Error("synth broke"); } } } });
  a.start();
  a.loop("bad", { x: 1, y: 0, z: 0 });
  a.loop("ok", { x: 2, y: 0, z: 0 });
  const svc = new SpatialAudioService(a, () => L());
  svc.update();
  assert.equal(ok.calls.n, 1);
  assert.equal(a.stats.voiced, 1);
  assert.equal(svc.getHealth().status, "degraded");
  assert.match(svc.getHealth().message!, /synth broke/);
  a.remove(1);
  for (let i = 0; i < 301; i++) svc.update();
  assert.equal(svc.getHealth().status, "healthy", "health recovers once errors stop");
  assert.equal(svc.getMetrics().id, "spatial-audio");
  assert.equal(svc.essential, false, "the game runs the same without sound");
});

test("over budget the voice cap steps down with a reason; a pin holds it; reset undoes it", () => {
  let t = 0;
  const slow = { ms: 1 };
  const a = new SpatialAudio({ context: () => null, sounds: { call: counted({ loop: true }).sound }, voices: 12, minVoices: 6, budgetMs: 0.3, now: () => (t += slow.ms / 2) });
  for (let i = 0; i < 20; i++) a.loop("call", { x: i, y: 0, z: 0 });
  steps(a, L(), 29);
  assert.equal(a.voiceCap, 12);
  steps(a);
  assert.equal(a.voiceCap, 10);
  assert.match(a.decisions.at(-1)!.reason, /over 0.3 ms/);
  steps(a, L(), 200);
  assert.equal(a.voiceCap, 6, "never below the floor");
  slow.ms = 0.1;
  steps(a, L(), 300);
  assert.equal(a.voiceCap, 8, "room again: a pair back");
  a.pinVoices(4);
  slow.ms = 0.05;
  steps(a, L(), 900);
  assert.equal(a.voiceCap, 4, "a pin is not adapted");
  assert.equal(a.stats.voiced, 4);
  a.reset();
  assert.equal(a.voiceCap, 12);
  assert.match(a.decisions.at(-1)!.reason, /Reset/);
});

test("mute silences the mix and the built-in sounds synthesise without errors", () => {
  const { ctx, log } = fakeContext();
  const a = new SpatialAudio({ context: () => ctx, sounds: natureSounds(), volume: 0.8 });
  a.start();
  for (const name of ["call", "hoof", "dig", "arrive"]) a.play(name, { x: 2, y: 0, z: 0 });
  a.loop("bell", { x: -2, y: 0, z: 0 });
  steps(a);
  assert.equal(a.stats.errors, 0, a.stats.lastError);
  assert.equal(a.stats.voiced, 5);
  assert.ok(log.sources >= 10, "they made real nodes");
  a.setMuted(true);
  assert.equal(a.muted, true);
  a.dispose();
  assert.equal(a.enabled, false);
  steps(a);
  assert.equal(a.stats.emitters, 0);
});

test("cost: 500 emitters with a 16-voice pool mix in well under a millisecond", () => {
  // The pool's budget reads an injected clock that charges every mix 0.05 ms (under its 0.3 ms
  // budget), so the cap cannot step down on a slow runner (section 25.3). The cost itself is
  // still measured on the real clock below.
  let fake = 0;
  const now = () => (fake += 0.05);
  const a = new SpatialAudio({ context: () => fakeContext().ctx, sounds: { call: counted({ loop: true, range: 120 }).sound }, voices: 16, occluded: () => false, raysPerFrame: 6, now });
  a.start();
  for (let i = 0; i < 500; i++) a.loop("call", { x: Math.cos(i) * (5 + i / 4), y: 0, z: Math.sin(i) * (5 + i / 4) });
  steps(a, L(), 30);
  let best = Infinity;
  for (let b = 0; b < 5; b++) {
    const t0 = performance.now(); // timing: budget
    for (let i = 0; i < 60; i++) a.update(L(Math.sin(i) * 10, Math.cos(i) * 10, i * 0.05), 1 / 60);
    best = Math.min(best, (performance.now() - t0) / 60);
  }
  assert.equal(a.voiceCap, 16, "the cap held: the injected clock kept every mix under budget");
  assert.equal(a.stats.voiced, 16);
  assert.ok(Math.abs(a.stats.lastMs - 0.05) < 1e-9, "the pool read the injected clock, not the real one");
  assert.ok(best < budgetMs(0.5), `${best.toFixed(3)} ms a frame (budget ${budgetMs(0.5).toFixed(2)})`);
});
