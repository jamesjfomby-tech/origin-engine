/**
 * Touch input through the browser's own touch pipeline (slice 38). The Node tests drive
 * InputMap with fake events; this opens dist/voxel.html in Chromium as a phone (touch
 * screen, mobile viewport) and sends real multi-touch through the DevTools protocol
 * (Input.dispatchTouchEvent), so the page receives the touch and pointer events a finger
 * would: hit testing, touch-action, pointer capture and cancellation included.
 *
 *   npm run bench:touch -- [--label touch]
 *
 * Checks, each recorded in benchmarks/browser/<label>.json:
 *  1. A tap starts the tour; a finger held on the left half moves the player forward and
 *     hands control to touch.
 *  2. A second finger dragging on the right half turns the view while the first holds.
 *  3. A cancelled touch (the system taking the touch away) releases the stick: the player
 *     stops, nothing stays held.
 *  4. No console errors.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { serve } from "./main.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : fallback;
}

type Point = { x: number; y: number; id: number };

export async function runTouch(label: string) {
  if (!existsSync(join(root, "dist/voxel.html"))) throw new Error("dist/voxel.html is missing. Run npm run build:browser first.");
  const { chromium } = require("playwright");
  const { url, close } = await serve();
  const browser = await chromium.launch({
    headless: true,
    channel: "chromium",
    args: ["--ignore-gpu-blocklist", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", ...(os.platform() === "darwin" ? ["--use-angle=metal"] : [])],
  });
  const W = 844, H = 390;
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  page.on("console", (m: any) => { if (m.type() === "error" && !/GPU stall due to ReadPixels/.test(m.text())) errors.push(m.text().slice(0, 300)); });
  const cdp = await context.newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", touchPoints: Point[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: touchPoints.map((p) => ({ x: p.x, y: p.y, id: p.id, radiusX: 4, radiusY: 4, force: 1 })) });
  const frames = (n: number) => page.evaluate((k: number) => new Promise<void>((r) => { let i = 0; const f = () => (++i >= k ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
  const state = () => page.evaluate(() => {
    const o = (window as any).__origin;
    const a = o.INPUT.last?.actions ?? {};
    return { x: o.tour.x, z: o.tour.z, yaw: o.tour.yaw, drive: o.drive.on, device: o.INPUT.last?.device ?? null, moveZ: a["move-z"]?.value ?? 0, moveX: a["move-x"]?.value ?? 0, cancelled: o.INPUT.map.stats?.forcedReleases ?? null };
  });
  const checks: { name: string; pass: boolean; detail: any }[] = [];
  const check = (name: string, pass: boolean, detail: any) => { checks.push({ name, pass, detail }); console.log(`${pass ? "pass" : "FAIL"}  ${name}  ${JSON.stringify(detail)}`); };
  let browserVersion = "unknown";
  try {
    browserVersion = browser.version();
    await page.goto(`${url}/dist/voxel.html`);
    await page.waitForFunction(() => !(document.getElementById("start") as HTMLButtonElement)?.disabled, null, { timeout: 180000 });
    // A real tap on the start button.
    const box = await page.locator("#start").boundingBox();
    await touch("touchStart", [{ x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }]);
    await touch("touchEnd", []);
    await page.waitForFunction(() => (window as any).__origin, null, { timeout: 10000 });
    check("a tap on Start starts the tour", true, {});
    await frames(30);
    // Fingers go where no panel covers the canvas: the elements at those points must be the canvas.
    const stickAt = { x: Math.round(W * 0.22), y: Math.round(H * 0.6) }, lookAt = { x: Math.round(W * 0.78), y: Math.round(H * 0.6) };
    const hit = await page.evaluate(([a, b]) => [document.elementFromPoint(a.x, a.y)?.id, document.elementFromPoint(b.x, b.y)?.id], [stickAt, lookAt]);
    check("both touch points land on the canvas", hit[0] === "c" && hit[1] === "c", { stick: hit[0], look: hit[1] });

    // 1. Left-half stick, pushed up 50 px (out of the 60 px stick radius) and held.
    const s0 = await state();
    await touch("touchStart", [{ ...stickAt, id: 1 }]);
    for (let k = 1; k <= 10; k++) { await touch("touchMove", [{ x: stickAt.x, y: stickAt.y - 5 * k, id: 1 }]); await frames(1); }
    await frames(60);
    const s1 = await state();
    const moved = Math.hypot(s1.x - s0.x, s1.z - s0.z);
    check("the left-half stick moves the player and gives touch control", s1.drive && s1.device === "touch" && s1.moveZ > 0.5 && moved > 2, { drive: s1.drive, device: s1.device, moveZ: +s1.moveZ.toFixed(2), movedM: +moved.toFixed(2) });

    // 2. A second finger drags 200 px left on the right half while the stick is held.
    const held = { x: stickAt.x, y: stickAt.y - 50, id: 1 };
    await touch("touchStart", [held, { ...lookAt, id: 2 }]);
    for (let k = 1; k <= 20; k++) { await touch("touchMove", [held, { x: lookAt.x - 10 * k, y: lookAt.y, id: 2 }]); await frames(1); }
    const s2 = await state();
    check("a second finger on the right half turns the view while the stick holds", Math.abs(s2.yaw - s1.yaw) > 0.3 && s2.moveZ > 0.5, { yawChange: +(s2.yaw - s1.yaw).toFixed(2), moveZ: +s2.moveZ.toFixed(2) });
    // Lift only the second finger (in this protocol a point left out of a move is released;
    // touchEnd releases them all): the stick must still be held.
    await touch("touchMove", [held]);
    await frames(10);
    const s2b = await state();
    check("lifting the look finger leaves the stick held", s2b.moveZ > 0.5 && s2b.device === "touch", { moveZ: +s2b.moveZ.toFixed(2) });

    // 3. The system cancels the touch: the stick must let go.
    await touch("touchCancel", []);
    await frames(10);
    const s3 = await state();
    await frames(40);
    const s4 = await state();
    const drift = Math.hypot(s4.x - s3.x, s4.z - s3.z);
    check("a cancelled touch releases the stick and the player stops", s3.moveZ === 0 && s3.moveX === 0 && drift < 0.05, { moveZ: s3.moveZ, driftM: +drift.toFixed(3) });

    // How much of a phone screen the panels leave for touch, held either way. (The landscape
    // phone once got the desktop panels, which covered 95% of the screen.)
    const openShare = (p: any, w: number, h: number) => p.evaluate(([w, h]: number[]) => { let open = 0, n = 0; for (let y = 5; y < h; y += 10) for (let x = 5; x < w; x += 10) { n++; if (document.elementFromPoint(x, y)?.id === "c") open++; } return +(open / n).toFixed(2); }, [w, h]);
    const land = await openShare(page, W, H);
    const portrait = await context.newPage();
    await portrait.setViewportSize({ width: H, height: W });
    await portrait.goto(`${url}/dist/voxel.html`);
    await portrait.waitForFunction(() => !(document.getElementById("start") as HTMLButtonElement)?.disabled, null, { timeout: 180000 });
    await portrait.tap("#start");
    await portrait.waitForTimeout(1000);
    const port = await openShare(portrait, H, W);
    await portrait.close();
    check("the panels leave most of a phone screen open for touch, either way up", land >= 0.6 && port >= 0.6, { landscape: land, portrait: port });

    check("no console errors", errors.length === 0, { errors });
  } finally {
    await browser.close();
    close();
  }
  const out = {
    label, when: new Date().toISOString(), browser: `Chromium ${browserVersion}`, renderer: os.platform() === "darwin" ? "ANGLE Metal" : "default",
    host: `${os.cpus()[0]?.model ?? "unknown"} (${os.platform()})`,
    method: "Chromium touch emulation (844×390, mobile, touch screen); touches sent with the DevTools protocol Input.dispatchTouchEvent, not a physical screen.",
    passed: checks.filter((c) => c.pass).length, of: checks.length, checks, errors,
  };
  await mkdir(join(root, "benchmarks/browser"), { recursive: true });
  await writeFile(join(root, `benchmarks/browser/${label}.json`), JSON.stringify(out, null, 2) + "\n");
  console.log(`wrote benchmarks/browser/${label}.json: ${out.passed} of ${out.of}`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runTouch(arg("label", "touch")).then((r) => process.exit(r.passed === r.of ? 0 : 1), (e) => { console.error(e); process.exit(1); });
}
