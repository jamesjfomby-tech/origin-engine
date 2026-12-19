import assert from "node:assert/strict";
import test from "node:test";
import { Ambience, layerLevels, stepInterval, type AudioContextLike } from "../packages/experience/src/ambience.ts";

// A fake Web Audio context: records every node it creates and every scheduled source.
function fakeContext() {
  const log = { sources: 0, oscillators: 0, filters: [] as { type: string; f: number }[], closed: false };
  const param = (v = 0) => ({
    value: v,
    setValueAtTime(x: number) { this.value = x; },
    linearRampToValueAtTime() {},
    setTargetAtTime(x: number) { this.value = x; },
  });
  const node = () => ({ connect() {}, disconnect() {} });
  const ctx: AudioContextLike & { t: number } = {
    t: 0,
    get currentTime() { return this.t; },
    sampleRate: 8000,
    destination: {},
    resume() {},
    close() { log.closed = true; },
    createGain: () => ({ ...node(), gain: param(1) }),
    createOscillator: () => { log.oscillators++; return { ...node(), type: "sine", frequency: param(440), detune: param(), start() {}, stop() {} }; },
    createBiquadFilter: () => {
      const f = { ...node(), type: "lowpass", frequency: param(350), Q: param(1) };
      return new Proxy(f, { set(o: any, k, v) { o[k] = v; if (k === "type") log.filters.push({ type: v, f: o.frequency.value }); return true; } });
    },
    createBufferSource: () => { log.sources++; return { ...node(), buffer: null, loop: false, playbackRate: param(1), start() {}, stop() {} }; },
    createBuffer: (_c: number, len: number) => { const d = new Float32Array(len); return { getChannelData: () => d }; },
  };
  return { ctx, log };
}

function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function run(a: Ambience, state: Parameters<Ambience["update"]>[0], seconds: number) {
  for (let i = 0; i < seconds * 60; i++) a.update(state, 1 / 60);
}

test("footsteps follow ground speed, become hoofbeats at a gallop, and stop in the air", () => {
  const { ctx } = fakeContext();
  const a = new Ambience({ context: () => ctx, random: seeded() });
  assert.equal(a.start(), true);
  run(a, { speed: 0, altitude: 1.8 }, 5);
  assert.equal(a.stats.steps, 0, "standing still makes no footsteps");
  run(a, { speed: 5, altitude: 1.8 }, 10);
  const walk = a.stats.steps;
  assert.ok(walk >= 20 && walk <= 30, `walking at 5 m/s: ${walk} steps in 10 s`);
  run(a, { speed: 24, altitude: 2.4 }, 10);
  assert.ok(a.stats.hoofbeats > walk, `galloping is faster: ${a.stats.hoofbeats} hoofbeats`);
  const before = a.stats.steps + a.stats.hoofbeats;
  run(a, { speed: 90, altitude: 150 }, 10);
  assert.equal(a.stats.steps + a.stats.hoofbeats, before, "no footsteps while flying");
  assert.ok(stepInterval(2) > stepInterval(8) && stepInterval(8) > stepInterval(30));
});

test("flight, wind and rain layers follow altitude, speed and weather", () => {
  const ground = layerLevels({ speed: 5, altitude: 1.8 });
  const air = layerLevels({ speed: 90, altitude: 150 });
  assert.equal(ground.flight, 0);
  assert.ok(air.flight > 0.9 && air.wind > ground.wind);
  assert.equal(layerLevels({ speed: 0, altitude: 2, weather: "clear" }).rain, 0);
  assert.ok(layerLevels({ speed: 0, altitude: 2, weather: "storm" }).rain > layerLevels({ speed: 0, altitude: 2, weather: "rain" }).rain);
});

test("rain drips only in rain, thunder only in storms, birds only on calm clear days", () => {
  const { ctx } = fakeContext();
  const a = new Ambience({ context: () => ctx, random: seeded(3) });
  a.start();
  run(a, { speed: 2, altitude: 1.8, weather: "clear", daylight: 1 }, 20);
  assert.equal(a.stats.drips, 0);
  assert.equal(a.stats.thunders, 0);
  assert.ok(a.stats.chirps > 0, "birds sing on a clear day");
  const chirps = a.stats.chirps;
  run(a, { speed: 2, altitude: 1.8, weather: "rain", daylight: 1 }, 20);
  assert.ok(a.stats.drips > 50);
  assert.equal(a.stats.thunders, 0, "no thunder in plain rain");
  assert.equal(a.stats.chirps, chirps, "no birds in the rain");
  run(a, { speed: 2, altitude: 1.8, weather: "storm", daylight: 1 }, 40);
  assert.ok(a.stats.thunders >= 1, `thunder in a storm: ${a.stats.thunders}`);
  run(a, { speed: 2, altitude: 1.8, weather: "clear", daylight: 0 }, 20);
  assert.equal(a.stats.chirps, chirps, "no birds at night");
});

test("mute is a pin: nothing new plays until unmuted", () => {
  const { ctx, log } = fakeContext();
  const a = new Ambience({ context: () => ctx, random: seeded() });
  a.start();
  a.setMuted(true);
  const sources = log.sources;
  run(a, { speed: 5, altitude: 1.8, weather: "storm" }, 20);
  a.trigger("dig");
  assert.equal(log.sources, sources, "no sounds scheduled while muted");
  a.setMuted(false);
  a.trigger("dig");
  assert.ok(log.sources > sources);
});

test("no audio device, or one that fails to start, is silent and never throws", () => {
  const none = new Ambience({ context: () => null });
  assert.equal(none.start(), false);
  assert.equal(none.enabled, false);
  none.update({ speed: 5, altitude: 1.8, weather: "storm" }, 1 / 60);
  none.trigger("teleport");
  none.setMuted(true);
  none.dispose();

  const { ctx, log } = fakeContext();
  const broken = new Ambience({ context: () => ({ ...ctx, createBuffer: () => { throw new Error("no memory"); } }) as AudioContextLike });
  assert.equal(broken.start(), false);
  assert.equal(broken.enabled, false);
  assert.equal(log.closed, true, "a half-built context is closed");
  broken.update({ speed: 5, altitude: 1.8 }, 1 / 60);

  const throwing = new Ambience({ context: () => { throw new Error("blocked"); } });
  assert.equal(throwing.start(), false);
});

test("one-shots: digging, teleport and arrival schedule sounds", () => {
  const { ctx, log } = fakeContext();
  const a = new Ambience({ context: () => ctx, random: seeded() });
  a.start();
  const s0 = log.sources, o0 = log.oscillators;
  a.trigger("dig");
  assert.equal(log.sources - s0, 3);
  a.trigger("teleport");
  assert.ok(log.oscillators - o0 >= 2);
  a.trigger("arrive");
  assert.equal(a.stats.oneShots, 3);
});

test("snow crunches and water splashes underfoot, at a walk and at a gallop; dry ground does neither", () => {
  const { ctx } = fakeContext();
  const a = new Ambience({ context: () => ctx, random: seeded() });
  a.start();
  run(a, { speed: 5, altitude: 1.8, surface: "grass" }, 5);
  assert.equal(a.stats.crunches + a.stats.splashes, 0);
  const dry = a.stats.steps;
  run(a, { speed: 5, altitude: 1.8, surface: "snow" }, 5);
  assert.equal(a.stats.crunches, a.stats.steps - dry);
  assert.ok(a.stats.crunches >= 8);
  run(a, { speed: 24, altitude: 2.4, surface: "water" }, 5);
  assert.equal(a.stats.splashes, a.stats.hoofbeats);
  const before = { ...a.stats };
  run(a, { speed: 0, altitude: 1.8, surface: "snow" }, 5);
  run(a, { speed: 60, altitude: 90, surface: "snow" }, 5);
  assert.equal(a.stats.crunches, before.crunches, "silent standing still and in the air");
});

test("each weather has its own sound: hail ticks, a downpour is louder than rain, snow is quiet, a blizzard howls", () => {
  const rain = (weather: any) => layerLevels({ speed: 0, altitude: 1.8, weather }).rain;
  assert.ok(rain("drizzle") < rain("rain") && rain("rain") < rain("storm") && rain("storm") < rain("downpour"));
  assert.equal(rain("snow") + rain("blizzard") + rain("fog") + rain("clear"), 0);
  const wind = (weather: any) => layerLevels({ speed: 0, altitude: 1.8, weather }).wind;
  assert.ok(wind("blizzard") > wind("snow") + 0.3);
  const { ctx } = fakeContext();
  const a = new Ambience({ context: () => ctx, random: seeded() });
  a.start();
  run(a, { speed: 0, altitude: 1.8, weather: "hail" }, 4);
  assert.ok(a.stats.hailHits > 90 && a.stats.hailHits < 110, `${a.stats.hailHits}`);
  const hits = a.stats.hailHits;
  run(a, { speed: 0, altitude: 1.8, weather: "snow" }, 4);
  assert.equal(a.stats.hailHits, hits);
  assert.equal(a.stats.thunders, 0);
});
