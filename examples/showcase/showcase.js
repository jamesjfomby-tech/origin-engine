// Origin Engine showcase. Two halves, one camera path, one per-frame build budget:
// left is the streaming pattern most engines ship, right is Origin Engine.
//
// URL parameters (all optional):
//   backend=webgl2|webgpu   render backend (default: the selector's qualified default)
//   weather=clear|rain|storm
//   budget=tight|medium|loose
//   exec=workers|main       where Origin's terrain and grass are generated (default workers)
//   ctl=adaptive|rule|static which controller chooses how grass is drawn (default: the one
//                           the section 14 comparison kept, see benchmarks/browser/section14.json)
//   throttle=1|mid          simulate a slower device for the grass draw (mid: from the Fly phase on)
//   bench=1                 benchmark mode: starts at once, steps the tour at a fixed 1/60 s
//                           per frame so every run covers the identical route, records every
//                           frame and publishes window.__originBench when the tour ends.
(async () => {
const $ = (id) => document.getElementById(id);
const K = window.OriginEngineKit;
const Q = new URLSearchParams(location.search);
const BENCH = Q.has('bench');
const note = (t) => { $('note').textContent = t; };
if (!K) { note('The engine kit did not load. Run npm run build:browser.'); return; }

// ---------- three.js, loaded locally for the chosen backend ----------
function loadThree(backend) {
  const global = backend === 'webgpu' ? 'THREE_WEBGPU' : 'THREE';
  if (window[global]) return Promise.resolve(window[global]);
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    const inline = document.getElementById('src-three-' + backend);
    el.src = inline ? URL.createObjectURL(new Blob([inline.textContent], { type: 'text/javascript' })) : '../../dist/three-' + backend + '.js';
    el.onload = () => (window[global] ? resolve(window[global]) : reject(new Error('three.js did not define ' + global)));
    el.onerror = () => reject(new Error('three.js for ' + backend + ' could not load'));
    document.head.appendChild(el);
  });
}

const MOBILE = K.detectHardwareClass() === 'mobile';
let B;
try {
  B = await K.ThreeBackend.create({
    canvas: $('c'),
    requested: Q.get('backend') || 'auto',
    load: loadThree,
    antialias: !MOBILE && !BENCH,
    pixelRatio: BENCH ? 1 : Math.min(devicePixelRatio, MOBILE ? 1.25 : 1.75),
  });
} catch (e) {
  note('No renderer could start: ' + e.message);
  window.__originBench = { error: String(e.message) };
  return;
}
const canvas = B.canvas;
note(`Origin Engine ${K.version} · three.js on ${B.backend === 'webgpu' ? 'WebGPU' : 'WebGL 2'}.`);
$('rnote').textContent = `Renderer: ${B.backend === 'webgpu' ? 'WebGPU' : 'WebGL 2'}. ${B.reason}`;
[...$('backendSeg').children].forEach((b) => b.classList.toggle('on', b.dataset.b === B.backend));
$('backendSeg').onclick = (e) => {
  const b = e.target.closest('button'); if (!b || b.dataset.b === B.backend) return;
  Q.set('backend', b.dataset.b); location.search = Q.toString();
};

// ---------- the world, described as data so any thread can rebuild it ----------
const SURFACE_SPEC = { seed: 7 };
const SURF = K.makeSurface(SURFACE_SPEC);
const H = SURF.height;
const WORLD = {
  fog: '#e39a7a', fogNear: 220, fogFar: 2300,
  sky: { top: '#2a1d4d', mid: '#a2588a', horizon: '#ffb08a' },
  sun: { color: '#ffb27a', intensity: 2.8, position: [-300, 180, -600], disc: '#ffe2b8' },
  hemi: { sky: '#ffd2b0', ground: '#3a2a4a', intensity: 2.6 },
};
const BUDGETS = { tight: { name: 'Tight', verts: 140, cells: 1 }, medium: { name: 'Medium', verts: 600, cells: 2 }, loose: { name: 'Loose', verts: 2400, cells: 6 } };
let budgetKey = BUDGETS[Q.get('budget')] ? Q.get('budget') : 'tight';
let budget = BUDGETS[budgetKey];
const GRASS = { cellSize: 12, radius: MOBILE ? 52 : 68, bladesPerCell: MOBILE ? 150 : 240, height: H, density: SURF.density, seed: SURFACE_SPEC.seed };
const D_CHECK = 1300; // ground must exist out to here on both sides

// ---------- worker pool for Origin's generation ----------
// Same per-frame build budget either way; only where the work runs changes. If Workers
// are unavailable or all of them fail, the ladder and the field build on the main thread.
const POOL = K.GenerationPool.browser(K.source, { size: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 2)) });
let exec = Q.get('exec') === 'main' || !POOL.healthy ? 'main' : 'workers';
const ladderBuilder = POOL.ladderBuilder(SURFACE_SPEC);
const grassBuilder = POOL.grassBuilder(SURFACE_SPEC, 12, SURFACE_SPEC.seed, B.tintPalette);
function applyExec() {
  if (exec === 'workers' && !POOL.healthy) exec = 'main';
  if (R) { R.ladder.builder = exec === 'workers' ? ladderBuilder : undefined; R.field.builder = exec === 'workers' ? grassBuilder : undefined; }
  [...$('execSeg').children].forEach((b) => b.classList.toggle('on', b.dataset.e === exec));
  $('execSeg').title = POOL.healthy ? `${POOL.workersAlive} worker${POOL.workersAlive > 1 ? 's' : ''}` : 'Workers are unavailable here; generation runs on the main thread.';
}
$('execSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; exec = b.dataset.e; applyExec(); };

function makeSide(kind, x, z) {
  const s = { kind, world: B.createWorld(WORLD), calls: 0, groundPct: 1, grassPct: 1, groundBlank: 0, grassBlank: 0, fill: null, streamMs: 0 };
  if (kind === 'origin') {
    s.ladder = new K.HorizonLadder(x, z, { height: H, color: SURF.color, levels: 6, gridCells: MOBILE ? 48 : 64, baseSpacing: 2 });
    s.groundView = B.ladderView(s.world, s.ladder);
    s.field = new K.GrassField(GRASS);
    s.field.update(x, z, { maxCells: 1e9 });
    s.grassView = B.grassView(s.world, s.field);
  } else {
    s.chunks = new K.ChunkStreamer({ height: H, color: SURF.color, chunkSize: 128, resolution: 4, viewChunks: 11 });
    s.chunks.update(x, z, { maxVertices: 1e9 });
    s.groundView = B.chunkView(s.world, s.chunks);
    s.naive = new K.RebuildingGrass(new K.GrassField(GRASS), 4);
    s.naive.update(x, z, { maxCells: 1e9 });
    s.grassView = B.grassView(s.world, s.naive);
  }
  return s;
}
const grassCoverage = (s, x, z) => (s.kind === 'origin' ? s.field.coverage(x, z, 40) : s.naive.coverage(x, z, 40));

// ---------- weather from the lighting service's plan ----------
let weather = ['clear', 'rain', 'storm'].includes(Q.get('weather')) ? Q.get('weather') : 'clear';
function applyWeather() {
  const plan = K.lightPlan(weather, false);
  for (const s of [L, R]) if (s) B.applyLightPlan(s.world, plan);
  [...$('weatherSeg').children].forEach((b) => b.classList.toggle('on', b.dataset.w === weather));
}
$('weatherSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; weather = b.dataset.w; applyWeather(); };

// ---------- tour ----------
// ?route=short runs every phase at 40% of its length: the CI performance gate's route (spec 25.3).
const ROUTE_SCALE = Q.get('route') === 'short' ? 0.4 : 1;
const PHASES = [
  { name: 'Walk', dur: 10, speed: 7, alt: 1.8 },
  { name: 'Stop', dur: 7, speed: 0, alt: 1.8, stop: true },
  { name: 'Gallop', dur: 9, speed: 24, alt: 2.6 },
  { name: 'Fly', dur: 13, speed: 95, alt: 150 },
  { name: 'Dive', dur: 7, speed: 60, alt: 3 },
  { name: 'Land', dur: 7, speed: 0, alt: 1.8, stop: true },
].map((p) => ({ ...p, dur: p.dur * ROUTE_SCALE }));
const tour = { i: 0, t: 0, x: 0, z: 0, yaw: 0, alt: 1.8, speed: 0, paused: false, dist: 0, laps: 0 };
$('phases').innerHTML = PHASES.map((p, i) => `<button type="button" data-i="${i}">${p.name}<i></i></button>`).join('');
$('phases').onclick = (e) => { const b = e.target.closest('button'); if (!b || BENCH) return; tour.i = +b.dataset.i; tour.t = 0; startPhase(); };
$('budget').innerHTML = Object.entries(BUDGETS).map(([k, b]) => `<button type="button" data-k="${k}" class="${k === budgetKey ? 'on' : ''}">${b.name}</button>`).join('');
const bnote = () => ($('bnote').textContent = `${budget.verts} terrain vertices and ${budget.cells} grass cell${budget.cells > 1 ? 's' : ''} per frame, for each side. Typical chunks are a uniform 4 m grid; the ladder's finest ring is 2 m.`);
bnote();
$('budget').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; budgetKey = b.dataset.k; budget = BUDGETS[budgetKey]; [...$('budget').children].forEach((x) => x.classList.toggle('on', x === b)); bnote(); };
let throttle = Q.get('throttle') === '1';
const throttleFromPhase = Q.get('throttle') === 'mid' ? 3 : -1;
$('throttle').classList.toggle('on', throttle);
$('throttle').onclick = () => { throttle = !throttle; $('throttle').classList.toggle('on', throttle); };
$('pause').onclick = () => { tour.paused = !tour.paused; $('pause').textContent = tour.paused ? 'Resume' : 'Pause'; };
$('brainBtn').onclick = () => $('brain').classList.toggle('show');

let L = null, R = null;
const camera = new B.THREE.PerspectiveCamera(62, 1, 0.5, 5200);
function startPhase() {
  const p = PHASES[tour.i];
  [...$('phases').children].forEach((b, i) => b.classList.toggle('on', i === tour.i));
  if (running) stamp(p.name, '#fff');
  if (p.stop && L) { L.fill = { t0: clock, done: null }; R.fill = { t0: clock, done: null }; }
  else if (L) { L.fill = null; R.fill = null; }
}

// ---------- grass drawing control (section 14 comparison) ----------
// Strategies ordered richest first. The goal for every controller is the same: the most
// grass detail whose measured cost (grass upkeep + Origin's render CPU time) fits the
// vegetation budget from the spec's control-center figures (1 ms).
const GRASS_BUDGET_MS = 1;
const learner = new K.AdaptiveLearner({ features: 2, limitMs: 16.7 });
const audit = K.auditRoute([...Array(10).keys()].map((k) => ({ x: k, z: 0, coverage: k < 6 ? 0 : 1 })));
const STRATS = ['grass.full', 'grass.lod', 'grass.cull-near'];
const disq = { 'grass.cull-near': audit.ok ? null : audit.defects[0] };
const allowed = STRATS.filter((s) => !disq[s]);
const DECISION = K.controllerDecision && K.controllerDecision.grass;
const CTL = ['adaptive', 'rule', 'static'].includes(Q.get('ctl')) ? Q.get('ctl') : DECISION ? DECISION.controller : 'adaptive';
const controllers = {
  adaptive: {
    name: 'adaptive',
    observe: (id, ms) => learner.observe({ workload: 'scene', strategyId: id, features: feat, frameMs: ms, qualityOk: true }),
    choose: () => learner.chooseWithin('scene', allowed, feat, GRASS_BUDGET_MS),
  },
  rule: new K.RuleController({ ladder: allowed, budgetMs: GRASS_BUDGET_MS }),
  static: new K.StaticController('grass.full'),
};
const controller = controllers[CTL];
let current = 'grass.full', lastChoice = { reason: 'Measuring each strategy.' }, win = { ms: 0, n: 0 }, feat = [0, 0];
$('brain').querySelector('h2').textContent = { adaptive: 'Adaptive learner', rule: 'Deterministic controller', static: 'Static baseline' }[CTL] + ' · grass drawing';

// ---------- memory: learning carries over between visits (spec 24.4 groundwork) ----------
// The device's signing key lives in IndexedDB; the signed learner state lives in localStorage.
// Any failure (private mode, blocked storage) just means this visit starts fresh. Benchmark runs
// never load or save, so every measured run starts from the same state.
const DEVICE = K.detectHardwareClass();
let memory = null, memNote = '';
const ls = {
  getItem: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  removeItem: (k) => { try { localStorage.removeItem(k); } catch {} },
};
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('origin-engine', 1); r.onupgradeneeded = () => r.result.createObjectStore('keys'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function deviceKeys() {
  try {
    const db = await idb();
    const get = () => new Promise((res, rej) => { const q = db.transaction('keys').objectStore('keys').get('device'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    let k = await get(); if (k) return k;
    k = await K.generateSigningKeys();
    await new Promise((res, rej) => { const t = db.transaction('keys', 'readwrite'); t.objectStore('keys').put(k, 'device'); t.oncomplete = res; t.onerror = () => rej(t.error); });
    return k;
  } catch { return null; }
}
async function remember() {
  if (BENCH) return;
  // The section 14 decision picks the rule controller for grass, which keeps no learned state.
  // Memory applies when the adaptive learner is in charge (?ctl=adaptive).
  if (CTL !== 'adaptive') { memNote = 'The deterministic controller keeps no learned state, so there is nothing to remember.'; return; }
  const keys = await deviceKeys();
  if (!keys) { memNote = 'Memory unavailable in this browser. Learning starts fresh each visit.'; return; }
  memory = new K.LearnerMemory(ls, keys);
  try {
    const r = await memory.load(learner, DEVICE);
    memNote = r.applied ? `Remembered ${r.models} learned models from your last visit on this ${DEVICE}. No re-measuring.` : r.reason;
  } catch { memNote = 'Saved learning could not be read. Starting fresh.'; }
}
async function saveMemory() { if (memory) try { await memory.save(learner, DEVICE); } catch {} }
setInterval(saveMemory, 15000); addEventListener('pagehide', saveMemory);

// ---------- pixel-measured ground coverage ----------
const probe = new K.CoverageProbe(B, { width: 120, maxDistance: D_CHECK });

// ---------- layout ----------
let W = 0, Hh = 0, split = 'x';
function layout() {
  W = innerWidth; Hh = innerHeight; B.setSize(W, Hh); split = W >= Hh * 1.05 ? 'x' : 'y';
  const hl = $('hl').style, hr = $('hr').style, dv = $('divider').style, st = $('stamp').style;
  if (split === 'x') {
    Object.assign(hl, { left: '0', top: '0', width: W / 2 + 'px' }); Object.assign(hr, { left: W / 2 + 'px', top: '0', width: W / 2 + 'px' });
    Object.assign(dv, { left: W / 2 - 1 + 'px', top: '0', width: '2px', height: Hh + 'px' }); camera.aspect = W / 2 / Hh;
  } else {
    Object.assign(hl, { left: '0', top: '0', width: W + 'px' }); Object.assign(hr, { left: '0', top: Hh / 2 + 'px', width: W + 'px' });
    Object.assign(dv, { left: '0', top: Hh / 2 - 1 + 'px', width: W + 'px', height: '2px' }); camera.aspect = W / (Hh / 2);
  }
  Object.assign(st, { left: '0', width: W + 'px', top: Hh * 0.4 + 'px' });
  camera.updateProjectionMatrix(); probe.resize(camera.aspect);
  $('brainBtn').hidden = W > 760 && W >= Hh;
}
addEventListener('resize', layout);

// ---------- benchmark record ----------
const rec = { frameMs: [], streamMsL: [], streamMsR: [], learnerMs: [], groundL: [], groundR: [], grassL: [], grassR: [], fillL: [], fillR: [], phase: [], choices: {}, windows: [], detail: [], genMsR: [], handlerMsR: [], noiseMs: [], heapMB: [], workMs: [] };
let lastFrameAt = 0;

// ---------- main loop ----------
let pendingHandlerMs = 0, lastHandlerMs = 0, fullBlades = 0, lastVisible = 0, noiseSink = 0;
function noteHandlerTime() { pendingHandlerMs += POOL.stats.handlerMs - lastHandlerMs; lastHandlerMs = POOL.stats.handlerMs; }
let clock = 0, last = 0, frame = 0, running = false;
function renderSide(s, rect) { const st = B.render(s.world, camera, rect); s.calls = st.calls; }
function step(dt) {
  clock += dt; frame++; B.setWindTime(clock);
  const p = PHASES[tour.i]; tour.t += dt;
  if (tour.t >= p.dur) {
    tour.i = (tour.i + 1) % PHASES.length; if (tour.i === 0) tour.laps++; tour.t = 0; startPhase();
    if (tour.i === throttleFromPhase && !throttle) { throttle = true; $('throttle').classList.add('on'); stamp('Device slows down', '#ffb86b'); }
  }
  const P = PHASES[tour.i];
  tour.speed += (P.speed - tour.speed) * Math.min(1, dt * (P.speed > tour.speed ? 1.2 : 2.5));
  tour.alt += (P.alt - tour.alt) * Math.min(1, dt * (P.alt > tour.alt ? 0.45 : 0.9));
  tour.yaw = 0.35 * Math.sin(tour.dist * 0.0012) + 0.2 * Math.sin(tour.dist * 0.004);
  const fx = -Math.sin(tour.yaw), fz = -Math.cos(tour.yaw);
  tour.x += fx * tour.speed * dt; tour.z += fz * tour.speed * dt; tour.dist += tour.speed * dt;
  const gy = Math.max(H(tour.x, tour.z), H(tour.x + fx * 6, tour.z + fz * 6));
  camera.position.set(tour.x, gy + tour.alt, tour.z);
  const pitch = tour.alt > 40 ? -0.2 : -0.06;
  camera.lookAt(tour.x + fx * 40, gy + tour.alt + pitch * 40, tour.z + fz * 40);
  const vx = fx * tour.speed, vz = fz * tour.speed;
  // ---- same build budget for both sides; main-thread streaming time is measured ----
  let t0 = performance.now();
  L.chunks.update(tour.x, tour.z, { maxVertices: budget.verts });
  L.naive.update(tour.x, tour.z, { maxCells: budget.cells });
  L.groundView.sync();
  L.grassView.sync(tour.x, tour.z, GRASS.cellSize);
  L.streamMs = performance.now() - t0;
  t0 = performance.now();
  noteHandlerTime();
  POOL.tick();
  if (exec === 'workers' && !POOL.healthy) applyExec();
  R.ladder.update(tour.x, tour.z, { maxVertices: budget.verts });
  R.field.update(tour.x, tour.z, { maxCells: budget.cells }, vx, vz);
  const gen = performance.now() - t0;
  R.groundView.sync();
  const g0 = performance.now();
  const visible = R.grassView.sync(tour.x, tour.z, GRASS.cellSize, current === 'grass.lod' ? { radius: 40, keep: 0.3 } : undefined);
  fullBlades = R.grassView.lastFull;
  // The simulated slower device: extra cost only on the full-density draw.
  let simulated = 0;
  if (throttle && current === 'grass.full') { const w0 = performance.now(), until = w0 + visible * 0.00011; while (performance.now() < until) {} simulated = performance.now() - w0; }
  const grassMs = performance.now() - g0;
  // Message handling for finished worker jobs happens between frames; it is main-thread
  // streaming time too, so it is added in.
  R.streamMs = performance.now() - t0 - simulated + pendingHandlerMs;
  if (BENCH) {
    rec.genMsR.push(+gen.toFixed(2)); rec.handlerMsR.push(+pendingHandlerMs.toFixed(2));
    // Noise floor: a fixed, tiny piece of work timed the same way. On a busy machine the
    // OS can pause the thread inside any timed section; this shows how much of a spike is that.
    // It runs about as long as a typical streaming update, so preemption is as likely to land in it.
    const n0 = performance.now(); let acc = 0; for (let i = 0; i < 40000; i++) acc += Math.sqrt(i); rec.noiseMs.push(+(performance.now() - n0).toFixed(2)); noiseSink = acc;
  }
  pendingHandlerMs = 0;

  lastVisible = visible;
  for (const s of [L, R]) {
    if (s.fill && s.fill.done == null && grassCoverage(s, tour.x, tour.z) >= 0.999) s.fill.done = clock - s.fill.t0;
  }
  return grassMs;
}

// ---------- sound: procedural ambience (footsteps, wind, flight, rain, thunder, birds) ----------
// Generated in code, no audio files. Starts with the Start button (a user gesture); off in benchmarks.
const SND = new K.Ambience(BENCH ? { context: () => null } : {});
function soundLabel() { const b = $('soundBtn'); b.textContent = !SND.enabled ? 'Sound' : SND.muted ? 'Sound' : 'Mute'; b.setAttribute('aria-pressed', String(SND.enabled && !SND.muted)); }
$('soundBtn').onclick = () => { if (!SND.enabled) { if (!SND.start()) { $('soundBtn').textContent = 'No sound here'; return; } SND.setMuted(false); } else SND.setMuted(!SND.muted); soundLabel(); };
function loop(now) {
  requestAnimationFrame(loop);
  const realDt = Math.min(0.05, (now - last) / 1000 || 0); last = now;
  if (!running) return;
  const stepping = !tour.paused;
  const grassMs = stepping ? step(BENCH ? 1 / 60 : realDt) : 0;
  if (stepping) SND.update({ speed: tour.speed, altitude: tour.alt, weather }, BENCH ? 1 / 60 : realDt);
  const half = split === 'x' ? [[0, 0, W / 2, Hh], [W / 2, 0, W / 2, Hh]] : [[0, Hh / 2, W, Hh / 2], [0, 0, W, Hh / 2]];
  renderSide(L, half[0]);
  const r0 = performance.now(); renderSide(R, half[1]); const rRender = performance.now() - r0;
  if (stepping) {
    const dt = BENCH ? 1 / 60 : realDt;
    // Learner sample: Origin's grass upkeep plus its render CPU time, averaged over 12 frames.
    win.ms += grassMs + rRender; win.n++;
    let learnMs = 0;
    if (win.n >= 12) {
      const ms = win.ms / win.n; win = { ms: 0, n: 0 };
      const l0 = performance.now();
      // The learner predicts from the scene features; the rule and static controllers ignore them.
      feat = [fullBlades / 50000, Math.min(1, tour.alt / 150)];
      controller.observe(current, ms);
      lastChoice = controller.choose(); current = lastChoice.strategyId;
      learnMs = performance.now() - l0;
      if (BENCH) rec.windows.push([allowed.indexOf(current), +ms.toFixed(3), ms > GRASS_BUDGET_MS ? 1 : 0, fullBlades]);
    }
    if (frame % 8 === 0) {
      probe.measure(L.world, camera).then((v) => { L.groundPct = v; if (BENCH) rec.groundL.push(v); });
      probe.measure(R.world, camera).then((v) => { R.groundPct = v; if (BENCH) rec.groundR.push(v); });
    }
    for (const s of [L, R]) {
      if (s.groundPct < 0.995) s.groundBlank += dt;
      s.grassPct = grassCoverage(s, tour.x, tour.z);
      if (s.grassPct < 0.95 && tour.alt < 10) s.grassBlank += dt;
    }
    if (BENCH) record(now, learnMs);
  }
  if (frame % 6 === 0) hud();
}
function record(now, learnMs) {
  // Main-thread work this frame: from the frame's start to now. A vsync cap hides added work
  // in the interval between frames until it overflows the frame; this shows it at once.
  rec.workMs.push(+(performance.now() - now).toFixed(2));
  if (lastFrameAt) rec.frameMs.push(now - lastFrameAt);
  lastFrameAt = now;
  rec.streamMsL.push(L.streamMs); rec.streamMsR.push(R.streamMs); rec.learnerMs.push(learnMs);
  rec.phase.push(tour.i);
  if (tour.alt < 10) { rec.grassL.push(L.grassPct); rec.grassR.push(R.grassPct); }
  rec.choices[current] = (rec.choices[current] || 0) + 1;
  if (fullBlades > 0) rec.detail.push(+(lastVisible / fullBlades).toFixed(4));
  // JS heap once a second where the browser reports it (Chromium's performance.memory).
  if (frame % 60 === 0 && performance.memory) rec.heapMB.push(+(performance.memory.usedJSHeapSize / 1048576).toFixed(2));
  if (tour.laps >= 1) finish();
}
function finish() {
  running = false;
  fillWatch();
  window.__originBench = {
    version: K.version, backend: B.backend, backendReason: B.reason, budget: budgetKey, throttle, weather, exec,
    workers: { mode: exec, size: POOL.size, alive: POOL.workersAlive, stats: { ...POOL.stats }, events: POOL.events.slice(-10),
      ladderVerticesOffThread: R.ladder.verticesOffThread, ladderVerticesTotal: R.ladder.verticesBuilt, grassCellsOffThread: R.field.generatedOffThread },
    viewport: [W, Hh], userAgent: navigator.userAgent,
    renderer: rendererName(), frames: rec.frameMs.length, simulatedSeconds: clock,
    controller: CTL, grassBudgetMs: GRASS_BUDGET_MS, throttleMode: Q.get('throttle') || 'off', route: ROUTE_SCALE === 1 ? 'full' : 'short',
    rec, learnerEvents: learner.events.slice(-20), ruleEvents: controllers.rule.events.slice(-20),
    groundBlankSeconds: { typical: L.groundBlank, origin: R.groundBlank },
    grassBlankSeconds: { typical: L.grassBlank, origin: R.grassBlank },
  };
  stamp('Benchmark complete', '#5ff0d0');
}
function rendererName() {
  try {
    if (B.backend === 'webgpu') return 'WebGPU ' + JSON.stringify(B.renderer.backend.device?.adapterInfo || {});
    const gl = B.renderer.getContext(); const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  } catch { return 'unknown'; }
}
// Fill stopwatches are recorded as they finish.
const fillWatch = () => { for (const [s, k] of [[L, 'fillL'], [R, 'fillR']]) if (s.fill && s.fill.done != null && !s.fill.logged) { s.fill.logged = true; rec[k].push(+s.fill.done.toFixed(3)); } };

function pct(v) { return (v * 100).toFixed(v > 0.999 ? 0 : 1) + '%'; }
function hud() {
  if (BENCH) fillWatch();
  for (const [s, p] of [[L, 'l'], [R, 'r']]) {
    const g = $(p + 'g'); g.textContent = pct(s.groundPct); g.className = s.groundPct < 0.995 ? 'bad' : 'good';
    $(p + 'gs').textContent = `blank ${s.groundBlank.toFixed(1)} s total`;
    const r = $(p + 'r'); r.textContent = tour.alt > 10 ? '—' : pct(s.grassPct); r.className = tour.alt > 10 ? '' : s.grassPct < 0.95 ? 'bad' : 'good';
    $(p + 'rs').textContent = s.fill ? (s.fill.done != null ? `filled in ${s.fill.done.toFixed(1)} s` : `filling… ${(clock - s.fill.t0).toFixed(1)} s`) : `missing ${s.grassBlank.toFixed(1)} s total`;
    $(p + 'd').textContent = s.calls;
    $(p + 'v').textContent = s.kind === 'origin'
      ? `${Math.round((R.ladder.levels * R.ladder.stride ** 2) / 1000)}k ground verts · stream ${s.streamMs.toFixed(2)} ms`
      : `${Math.round((L.chunks.loaded.size * L.chunks.side ** 2) / 1000)}k ground verts · stream ${s.streamMs.toFixed(2)} ms`;
  }
  const P = PHASES[tour.i];
  [...$('phases').children].forEach((b, i) => (b.querySelector('i').style.width = (i === tour.i ? (tour.t / P.dur) * 100 : 0) + '%'));
  $('strats').innerHTML = STRATS.map((id) => {
    if (disq[id]) return `<div class="s"><code>${id}</code><span class="chip bad">disqualified</span></div>`;
    const chip = `<span class="chip ${id === current ? 'win' : ''}">${id === current ? 'chosen' : CTL === 'adaptive' ? learner.predict('scene', id, feat).samples + ' samples' : 'standby'}</span>`;
    if (CTL !== 'adaptive') return `<div class="s"><code>${id}</code><span>${chip}</span></div>`;
    const p = learner.predict('scene', id, feat);
    return `<div class="s"><code>${id}</code><span>${p.samples >= 3 ? p.ms.toFixed(2) + ' ms predicted' : 'measuring'} ${chip}</span></div>`;
  }).join('');
  const ev = learner.events.filter((e) => e.kind === 'drift').slice(-1)[0];
  $('mem').textContent = memNote;
  $('ev').textContent = (ev ? `Drift on ${ev.strategyId}: ${ev.detail} ` : '') + (disq['grass.cull-near'] ? 'cull-near failed the route audit (' + disq['grass.cull-near'] + '). ' : '') + lastChoice.reason + (DECISION && !Q.get('ctl') ? ` (${DECISION.reason})` : '');
}
function stamp(text, color) { const s = $('stamp'); s.textContent = text; s.style.color = color; s.style.opacity = 1; clearTimeout(stamp.t); stamp.t = setTimeout(() => (s.style.opacity = 0), 1800); }

// The tour starts in a meadow (grass grows below 12 m), so grass is on screen from frame one.
const START = { x: -260, z: 0 };
function start() {
  $('intro').style.display = 'none';
  tour.x = START.x; tour.z = START.z;
  L = makeSide('typical', START.x, START.z); R = makeSide('origin', START.x, START.z);
  layout(); L.groundView.sync(); R.groundView.sync(); applyWeather(); applyExec();
  running = true; startPhase();
  // Inspection handle for the benchmark harness and for debugging in devtools.
  window.__origin = { K, B, L, R, camera, tour, probe, POOL };
}
$('start').onclick = async () => { SND.start(); soundLabel(); await remember(); start(); };
requestAnimationFrame(loop);
if (BENCH) start();
})();
