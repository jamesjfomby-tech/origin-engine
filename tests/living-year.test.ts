import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { skyAt } from "../packages/lighting/src/index.ts";
import { moonAt, moonPhase } from "../packages/lighting/src/moon.ts";
import { seasonLook, seasonMix, seasonalWeather } from "../packages/lighting/src/season.ts";
import { steadyWeather } from "../packages/lighting/src/weather.ts";
import { apart, combatReadability, confusing, FlashLimit, SIGNALS } from "../packages/lighting/src/comfort.ts";
import { checkBudget, DEVICE_BUDGETS } from "../packages/host/src/budget.ts";
import { checkAssets, type AssetRecord } from "../packages/assets/src/licence.ts";

/** The hour the moon comes up, to a tenth. */
function rises(phase: number): number {
  for (let h = 0; h < 24; h += 0.1) if (moonAt(h, phase).elevation <= 0 && moonAt(h + 0.1, phase).elevation > 0) return h;
  return NaN;
}

test("A full moon rises as the sun sets, a new moon goes with the sun, and each night the moon rises later", () => {
  assert.ok(Math.abs(rises(0.5) - 18) < 0.2);
  assert.ok(Math.abs(rises(0) - 6) < 0.2);
  assert.ok(Math.abs(rises(0.25) - 12) < 0.2, "the first quarter is high at sunset");
  const day = 1 / 30;
  for (let p = 0.3; p < 0.7; p += day) {
    const later = rises(p + day) - rises(p);
    assert.ok(Math.abs(later - 0.8) < 0.25, `${later} hours later`);
  }
  assert.equal(moonAt(0, 0.5).lit, 1);
  assert.ok(moonAt(0, 0).lit < 1e-9);
  assert.equal(moonPhase(45, 30), 0.5);
});

test("A night under a full moon is clearly brighter than one without, and none falls under the floor", () => {
  const full = skyAt(0, { moon: 0.5 }), none = skyAt(0, { moon: 0 });
  assert.ok(full.light > none.light * 1.4, `${full.light} against ${none.light}`);
  assert.ok(full.key.intensity > none.key.intensity * 4, "shadows by moonlight");
  for (let p = 0; p < 1; p += 1 / 30) for (let h = 0; h < 24; h += 0.25) assert.ok(skyAt(h, { moon: p }).light >= 0.5, `phase ${p}, hour ${h}`);
});

/** What reaches level ground, with the colour of the light counted as an eye does. */
function seen(s: ReturnType<typeof skyAt>): number {
  const lum = (c: string) => [0.2126, 0.7152, 0.0722].reduce((n, k, i) => n + k * (parseInt(c.slice(1 + i * 2, 3 + i * 2), 16) / 255) ** 2.2, 0);
  return lum(s.key.color) * s.key.intensity * Math.max(0, s.keyDirection[1]) + lum(s.hemi.sky) * s.hemi.intensity;
}
test("The darkest night still lights the ground as a plain night does, and a full moon does more", () => {
  const plain = seen(skyAt(0));
  for (let p = 0; p < 1; p += 1 / 30) for (const h of [20, 22, 0, 2, 4]) assert.ok(seen(skyAt(h, { moon: p })) > plain * 0.95, `phase ${p.toFixed(2)} at ${h}: ${seen(skyAt(h, { moon: p })).toFixed(2)} against ${plain.toFixed(2)}`);
  assert.ok(seen(skyAt(0, { moon: 0.5 })) > 1.4 * seen(skyAt(0, { moon: 0 })));
});

test("The light of the night turns without a jump through a whole cycle, and noon does not know the moon", () => {
  const unit = (v: readonly number[]) => Math.hypot(...v);
  // At dusk the light swings from the sun to the night through the zenith: 0.3 in three minutes, moon or none.
  for (let p = 0; p < 1; p += 0.1) {
    let was = skyAt(0, { moon: p });
    for (let h = 0.05; h < 24; h += 0.05) {
      const s = skyAt(h, { moon: p });
      assert.ok(Math.abs(unit(s.keyDirection) - 1) < 1e-6);
      const step = Math.hypot(...s.keyDirection.map((v, i) => v - was.keyDirection[i]!));
      assert.ok(step < 0.45, `phase ${p.toFixed(1)}, hour ${h.toFixed(2)}: the light moved ${step}`);
      assert.ok(Math.abs(s.light - was.light) < 0.05, `phase ${p.toFixed(1)}, hour ${h.toFixed(2)}: ${was.light} to ${s.light}`);
      was = s;
    }
  }
  assert.equal(skyAt(12, { moon: 0.5 }).light, skyAt(12).light);
  assert.equal(skyAt(2).moon, undefined, "a game that does not keep a moon has the night it had");
});

test("Snow lies all winter in the north, melts within a day in the south and never falls in a desert", () => {
  const winter = seasonMix("winter"), snow = steadyWeather("snow", 100);
  const north = seasonLook(winter, 0.6, { winter: "lasting" }), south = seasonLook(winter, 0.6, { winter: "passing" }), desert = seasonLook(winter, 0.6, { winter: "none" });
  assert.ok(north.cover > 0.7);
  assert.equal(south.cover, 0);
  assert.ok(seasonalWeather(snow, south).snow > 0.3, "it still snows there");
  const dry = seasonalWeather(snow, desert);
  assert.equal(dry.snow, 0);
  assert.equal(dry.cover, 0);
  assert.equal(dry.kind, "clear");
  // Early winter: the mountain is white before the valley.
  const early = seasonMix(0.72);
  assert.ok(seasonLook(early, 0.6, { winter: "lasting", height: 1 }).cover > seasonLook(early, 0.6, { winter: "lasting" }).cover);
});

test("A year turns without a jump in any climate, and leaves fall in autumn only", () => {
  for (const climate of [undefined, { winter: "lasting" }, { winter: "lasting", height: 1 }, { winter: "passing" }, { winter: "none" }] as const) {
    let was = seasonLook(seasonMix(0), 0.6, climate);
    for (let i = 1; i <= 2000; i++) {
      const s = seasonLook(seasonMix(i / 2000), 0.6, climate);
      for (const [a, b] of [[s.cover, was.cover], [s.growth, was.growth], [s.forest.autumn, was.forest.autumn], [s.forest.bare, was.forest.bare], [s.falling, was.falling]]) assert.ok(Math.abs(a! - b!) < 0.03, `day ${i}`);
      was = s;
    }
  }
  assert.ok(seasonLook(seasonMix("autumn")).falling > 0.9);
  assert.equal(seasonLook(seasonMix("summer")).falling, 0);
  assert.equal(seasonLook(seasonMix("winter")).falling, 0);
  assert.equal(seasonLook(seasonMix("spring")).falling, 0);
});

test("No second holds more than three flashes, however fast lightning strikes", () => {
  const limit = new FlashLimit(), starts: number[] = [];
  let lit = false;
  for (let t = 0; t < 20; t += 1 / 120) {
    const f = limit.at(t, Math.sin(t * 60) > 0 ? 1 : 0, 0.8);
    assert.ok(f <= 0.8);
    if (f > 0 && !lit) starts.push(t);
    lit = f > 0;
  }
  assert.ok(starts.length > 10);
  for (const s of starts) assert.ok(starts.filter((x) => x >= s && x < s + 1).length <= 3);
});

test("The signal colours stay apart for every kind of sight, and a confusing pair is found", () => {
  assert.deepEqual(confusing(SIGNALS), []);
  assert.ok(apart("#c04030", "#5c7a1e") < apart("#c04030", "#5c7a1e", ["full"]), "red and green run together for some");
  assert.equal(confusing({ good: "#6f7f2f", bad: "#a8642f" }, 25).length, 1);
});

test("A fight stays readable with bloom, haze, snow and the darkest night together", () => {
  const night = skyAt(0, { moon: 0 });
  assert.ok(combatReadability({ light: night.light, weather: 0.75, bloom: 4, haze: 2, snow: 1 }) >= 0.5);
});

test("A budget reports what is over, what was not measured and what nobody has decided", () => {
  const r = checkBudget({ frameP95Ms: 20, memoryMB: 700 }, { ...DEVICE_BUDGETS.desktop, memoryMB: 800, loadSeconds: 10 });
  assert.equal(r.pass, false);
  assert.deepEqual(r.over, ["frameP95Ms: 20 over 16.8"]);
  assert.deepEqual(r.unmeasured, ["loadSeconds"]);
  assert.deepEqual(r.unset, ["downloadMB"]);
  assert.equal(checkBudget({ frameP95Ms: 16.7 }, DEVICE_BUDGETS.desktop).pass, true);
});

test("An asset without an allowed licence, an author, a source or a record is refused", () => {
  const good: AssetRecord = { file: "a.glb", kind: "model", licence: "CC0-1.0", author: "Someone", source: "https://example.org/a" };
  assert.equal(checkAssets([good], { files: ["a.glb"] }).pass, true);
  for (const licence of ["CC-BY-NC-4.0", "GPL-3.0", "", "toString"]) assert.equal(checkAssets([{ ...good, licence }]).pass, false, licence);
  assert.equal(checkAssets([{ ...good, author: " " }]).pass, false);
  assert.equal(checkAssets([good], { files: ["a.glb", "b.glb"] }).refused[0]!.file, "b.glb");
  assert.equal(checkAssets([good, good]).pass, false);
  assert.equal(checkAssets([{ ...good, licence: "CC-BY-4.0" }]).credits.length, 1);
  assert.equal(checkAssets([{ ...good, bytes: 11 }], { maxBytes: 10 }).pass, false);
  // The engine's own models pass the rule it gives to games.
  const own = JSON.parse(readFileSync("packages/animation/models/models.json", "utf8")).models as any[];
  assert.equal(checkAssets(own.map((m) => ({ file: m.file, kind: "model", licence: m.licence, author: m.author, source: m.original.page, sha256: m.sha256 }))).pass, true);
});
