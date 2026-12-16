/*! Origin Engine 0.5.0 — browser kit. Apache-2.0. Built from packages/ by tools/build-browser. */
(function originEngineKit() {
"use strict";
const __m = {};
__m["packages/terrain/src/index.ts"] = (() => {
             
                
               
                
                 
               
                                 

/** Deterministic value noise. Continuous in world space — no tile-local UVs. */
function sampleHeight(x        , z        , seed = 1)         {
  const continental = ridge(x * 0.0017, z * 0.0017, seed) * 42;
  const hills = ridge(x * 0.008, z * 0.008, seed + 19) * 8;
  const detail = ridge(x * 0.03, z * 0.03, seed + 41) * 1.4;
  const basin = Math.sin(x * 0.002 + seed) * Math.cos(z * 0.0016) * 3;
  return continental + hills + detail + basin;
}

function ridge(x        , z        , seed        )         {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smooth(x - x0);
  const tz = smooth(z - z0);
  const a = hash(x0, z0, seed);
  const b = hash(x0 + 1, z0, seed);
  const c = hash(x0, z0 + 1, seed);
  const d = hash(x0 + 1, z0 + 1, seed);
  return lerp(lerp(a, b, tx), lerp(c, d, tx), tz) * 2 - 1;
}

function smooth(t        )         {
  return t * t * (3 - 2 * t);
}

function lerp(a        , b        , t        )         {
  return a + (b - a) * t;
}

function hash(x        , z        , seed        )         {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(seed | 0, 1440671);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

                              
                     
             
             
                  
                 
                     
                          
                       
                       
                                        
 

                               
                     
                  
                 
 

const STRATEGIES                               = {
  "terrain.tiles": { strategyId: "terrain.tiles", spacing: 5, radius: 150 },
  "terrain.worker": { strategyId: "terrain.worker", spacing: 4, radius: 176 },
  "terrain.clipmap": { strategyId: "terrain.clipmap", spacing: 3, radius: 198 },
};

function buildTerrain(
  centerX        ,
  centerZ        ,
  strategyId        ,
  seed        ,
  generation        ,
  colorAt                                                                    ,
)              {
  const spec = STRATEGIES[strategyId] ?? STRATEGIES["terrain.clipmap"] ;
  const snap = spec.spacing;
  const cx = Math.round(centerX / snap) * snap;
  const cz = Math.round(centerZ / snap) * snap;
  const cells = Math.ceil((spec.radius * 2) / spec.spacing);
  const stride = cells + 1;
  const positions = new Float32Array(stride * stride * 3);
  const colors = new Float32Array(stride * stride * 3);
  let vertex = 0;
  for (let row = 0; row < stride; row++) {
    for (let col = 0; col < stride; col++) {
      const x = cx + (col - cells / 2) * spec.spacing;
      const z = cz + (row - cells / 2) * spec.spacing;
      const y = sampleHeight(x, z, seed);
      positions[vertex * 3] = x;
      positions[vertex * 3 + 1] = y;
      positions[vertex * 3 + 2] = z;
      const [r, g, b] = colorAt(x, y, z);
      colors[vertex * 3] = r;
      colors[vertex * 3 + 1] = g;
      colors[vertex * 3 + 2] = b;
      vertex += 1;
    }
  }
  const indices = new Uint32Array(cells * cells * 6);
  let index = 0;
  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      const i = row * stride + col;
      indices[index++] = i;
      indices[index++] = i + stride;
      indices[index++] = i + 1;
      indices[index++] = i + 1;
      indices[index++] = i + stride;
      indices[index++] = i + stride + 1;
    }
  }
  const radius = (cells / 2) * spec.spacing;
  return {
    generation,
    cx,
    cz,
    spacing: spec.spacing,
    radius,
    strategyId: spec.strategyId,
    positions,
    colors,
    indices,
    covers(x        , z        ) {
      return Math.abs(x - cx) <= radius && Math.abs(z - cz) <= radius;
    },
  };
}

function coverageAlong(
  points                                     ,
  meshFor                                       ,
)         {
  if (!points.length) return 1;
  let hit = 0;
  for (const point of points) {
    const mesh = meshFor(point.x, point.z);
    const finite = Number.isFinite(sampleHeight(point.x, point.z));
    if (finite && mesh.covers(point.x, point.z)) hit += 1;
  }
  return hit / points.length;
}

class TerrainService                          {
           id = "terrain";
           dependencies = ["observability"]         ;
          health                = { status: "starting" };
          metrics                 = {
    id: "terrain",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 2,
    invocations: 0,
  };
  seed = 35;
  strategyId = "terrain.clipmap";
  pose               = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, vx: 0, vz: 0 };
  mesh                     = null;
          generation = 0;
  colorAt                                                                     = (_x, height) => {
    const t = Math.max(0, Math.min(1, (height + 8) / 48));
    return [0.28 + t * 0.35, 0.34 + (1 - t) * 0.25, 0.18];
  };

  async initialize()                {
    this.rebuild(true);
    this.health = { status: "healthy" };
  }

  setStrategy(id        )       {
    if (this.strategyId === id) return;
    this.strategyId = id;
    this.rebuild(true);
  }

  setPose(pose              )       {
    this.pose = pose;
  }

  heightAt(x        , z        )         {
    return sampleHeight(x, z, this.seed);
  }

          rebuild(force         )       {
    const snap = (STRATEGIES[this.strategyId] ?? STRATEGIES["terrain.clipmap"] ).spacing;
    const cx = Math.round(this.pose.x / snap) * snap;
    const cz = Math.round(this.pose.z / snap) * snap;
    if (!force && this.mesh && this.mesh.cx === cx && this.mesh.cz === cz && this.mesh.strategyId === this.strategyId) {
      return;
    }
    const next = buildTerrain(this.pose.x, this.pose.z, this.strategyId, this.seed, this.generation + 1, this.colorAt);
    this.generation = next.generation;
    this.mesh = next;
  }

  update(frame              )       {
    const start = globalThis.performance?.now?.() ?? Date.now();
    this.rebuild(false);
    const ms = (globalThis.performance?.now?.() ?? Date.now()) - start;
    frame.signal.throwIfAborted?.();
    this.metrics.invocations += 1;
    this.metrics.lastMs = ms;
    this.metrics.avgMs =
      (this.metrics.avgMs * (this.metrics.invocations - 1) + ms) / this.metrics.invocations;
  }

  getHealth()                {
    return this.health;
  }

  getMetrics()                 {
    return { ...this.metrics };
  }

  async dispose()                {
    this.mesh = null;
    this.health = { status: "disposed" };
  }
}

return { sampleHeight, buildTerrain, coverageAlong, TerrainService };
})();

__m["packages/terrain/src/horizon.ts"] = (() => {
/**
 * HorizonLadder: a distance that is never blank.
 *
 * The failure this removes: far terrain that is missing for a while because chunks out of
 * range are unloaded before their replacements exist, and the far end of a scan-order
 * queue is reached last.
 *
 * The ladder is a set of nested square grids (a geometry clipmap). Every level has the
 * same vertex count; each one is twice as wide and half as detailed as the one inside it.
 * Rules:
 *  1. The coarsest level is built synchronously at start-up. It is essential and is never
 *     removed, so there is always ground to the horizon.
 *  2. A level that has to move is rebuilt into a pending buffer, a few rows per update,
 *     inside a vertex and/or millisecond budget. The old grid keeps drawing until the new
 *     one is complete, then the two swap. Nothing is unloaded before its replacement.
 *  3. Work that is still useful is never thrown away. If the traveler moves again while a
 *     level is rebuilding, that rebuild finishes first.
 *  4. The coarsest level goes first when it has to move; after that the most out-of-date
 *     level goes first, so detail follows the traveler.
 */

                                
                  
                                            
                     
                       
                                           
                                                                        
                                                                                  
                          
 

/**
 * Something that builds a complete level elsewhere (a worker pool). The ladder keeps every
 * rule: it asks coarsest first, spends the same vertex budget per frame as the main-thread
 * path, swaps a level only when its finished grid arrives, and if the builder stops being
 * healthy or loses a job, the ladder builds that level itself.
 */
                                
                            
                                                                                                           
                                                                                                                               
                                                        
 

                               
                       
                 
 

                              
                
                  
               
             
             
                          
                       
                                                                                          
                        
                                                                                  
                  
 

                   
             
             
              
                                                             
                      
                          
                       
                        
 

/**
 * Normals of a finished (stride x stride) grid from neighbouring heights, one-sided at the
 * edges. Shared by the main-thread path and the worker so both produce identical output.
 */
function gridNormals(positions              , stride        , spacing        , out              )               {
  for (let r = 0; r < stride; r++) {
    const r0 = r > 0 ? r - 1 : r;
    const r1 = r < stride - 1 ? r + 1 : r;
    for (let c = 0; c < stride; c++) {
      const c0 = c > 0 ? c - 1 : c;
      const c1 = c < stride - 1 ? c + 1 : c;
      const dx = (positions[(r * stride + c1) * 3 + 1]  - positions[(r * stride + c0) * 3 + 1] ) / ((c1 - c0) * spacing);
      const dz = (positions[(r1 * stride + c) * 3 + 1]  - positions[(r0 * stride + c) * 3 + 1] ) / ((r1 - r0) * spacing);
      const inv = 1 / Math.hypot(dx, 1, dz);
      const i = (r * stride + c) * 3;
      out[i] = -dx * inv;
      out[i + 1] = inv;
      out[i + 2] = -dz * inv;
    }
  }
  return out;
}

/**
 * Fill rows [from, to) of a ladder grid centred on (cx, cz). The single source of truth for
 * ladder vertices: HorizonLadder uses it row by row, the worker uses it for a whole level.
 */
function fillLadderRows(
  grid                                                                           ,
  level        ,
  gridCells        ,
  spacing        ,
  from        ,
  to        ,
  height                                  ,
  color                                                               ,
)       {
  const stride = gridCells + 1;
  const n2 = gridCells / 2;
  // Outer levels sit a little lower so the finer level inside always wins the depth test.
  const sink = level * 0.04 * spacing;
  for (let r = from; r < to; r++) {
    for (let c = 0; c < stride; c++) {
      const x = grid.cx + (c - n2) * spacing;
      const z = grid.cz + (r - n2) * spacing;
      const y = height(x, z);
      const i = (r * stride + c) * 3;
      grid.positions[i] = x;
      grid.positions[i + 1] = y - sink;
      grid.positions[i + 2] = z;
      const [cr, cg, cb] = color(x, y, z);
      grid.colors[i] = cr;
      grid.colors[i + 1] = cg;
      grid.colors[i + 2] = cb;
    }
  }
}

const now = () => (globalThis.performance ? performance.now() : Date.now());

class HorizonLadder {
           levels        ;
           gridCells        ;
           baseSpacing        ;
           stride        ;
           indices             ;
           displayed                = [];
          pending                     = [];
          height                                  ;
          color                                                               ;
  swaps = 0;
  verticesBuilt = 0;
  /** Vertices built off the main thread (included in verticesBuilt). */
  verticesOffThread = 0;
  builder                ;
          credit = 0;

  constructor(x        , z        , options               ) {
    this.levels = options.levels ?? 6;
    this.gridCells = options.gridCells ?? 64;
    if (this.gridCells % 2) throw new Error("gridCells must be even");
    this.baseSpacing = options.baseSpacing ?? 2;
    this.height = options.height;
    this.color = options.color ?? (() => [0.3, 0.5, 0.3]);
    this.builder = options.builder;
    this.stride = this.gridCells + 1;
    const n = this.gridCells;
    this.indices = new Uint32Array(n * n * 6);
    let k = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const i = r * this.stride + c;
        this.indices[k++] = i;
        this.indices[k++] = i + this.stride;
        this.indices[k++] = i + 1;
        this.indices[k++] = i + 1;
        this.indices[k++] = i + this.stride;
        this.indices[k++] = i + this.stride + 1;
      }
    }
    // Every level starts built so the first frame is whole. Coarsest first: it is essential.
    for (let l = this.levels - 1; l >= 0; l--) {
      const [cx, cz] = this.target(l, x, z);
      const p = this.allocate(cx, cz);
      this.fillRows(l, p, this.stride);
      this.displayed[l] = this.toLevel(l, p, 1);
      this.pending[l] = null;
    }
  }

  spacing(level        )         {
    return this.baseSpacing * 2 ** level;
  }

  /** Half-width of a level's grid in world units. */
  half(level        )         {
    return (this.gridCells / 2) * this.spacing(level);
  }

  /** Radius around the traveler that is guaranteed covered by the coarsest level. */
  horizon()         {
    const top = this.levels - 1;
    return this.half(top) - 2 * this.spacing(top);
  }

          target(level        , x        , z        )                   {
    const snap = this.spacing(level) * 2;
    return [Math.round(x / snap) * snap, Math.round(z / snap) * snap];
  }

          allocate(cx        , cz        )          {
    const count = this.stride * this.stride;
    return {
      cx,
      cz,
      row: 0,
      positions: new Float32Array(count * 3),
      colors: new Float32Array(count * 3),
      normals: new Float32Array(count * 3),
    };
  }

          fillRows(level        , p         , rows        )         {
    const to = Math.min(this.stride, p.row + rows);
    const done = to - p.row;
    fillLadderRows(p, level, this.gridCells, this.spacing(level), p.row, to, this.height, this.color);
    p.row = to;
    this.verticesBuilt += done * this.stride;
    if (p.row === this.stride) gridNormals(p.positions, this.stride, this.spacing(level), p.normals);
    return done;
  }

          toLevel(level        , p         , version        )              {
    return {
      level,
      spacing: this.spacing(level),
      half: this.half(level),
      cx: p.cx,
      cz: p.cz,
      positions: p.positions,
      colors: p.colors,
      normals: p.normals,
      version,
    };
  }

  /** Advance rebuilds inside the budget. Returns the levels swapped in during this call. */
  update(x        , z        , budget               = { maxVertices: 4096 })           {
    const start = now();
    const maxV = budget.maxVertices ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    let spent = 0;
    const swapped           = [];
    // Start rebuilds for levels whose snapped centre moved (unless one is already running).
    for (let l = 0; l < this.levels; l++) {
      if (this.pending[l]) continue;
      const [cx, cz] = this.target(l, x, z);
      const d = this.displayed[l] ;
      if (cx !== d.cx || cz !== d.cz) this.pending[l] = this.allocate(cx, cz);
    }
    // The coarsest level is essential: when it must move, it goes first, so the horizon
    // margin is never used up. The rest go most out-of-date first, in their own grid steps.
    const top = this.levels - 1;
    const order = [...Array(this.levels).keys()]
      .filter((l) => this.pending[l])
      .sort((a, b) => (a === top ? -1 : b === top ? 1 : this.staleness(b, x, z) - this.staleness(a, x, z)));
    if (this.builder?.healthy) return this.updateOffThread(order, maxV, swapped);
    for (const l of order) {
      const p = this.pending[l] ;
      p.requested = false; // a builder that died leaves its levels to the main thread
      while (p.row < this.stride) {
        if (spent + this.stride > maxV) return swapped;
        if (spent > 0 && now() - start >= maxMs) return swapped;
        this.fillRows(l, p, 1);
        spent += this.stride;
      }
      this.displayed[l] = this.toLevel(l, p, this.displayed[l] .version + 1);
      this.pending[l] = null;
      this.swaps++;
      swapped.push(l);
    }
    return swapped;
  }

  /**
   * Off-thread path: integrate finished levels, hand back lost ones, then request levels in
   * priority order as the per-frame vertex budget accrues (unspent budget carries over, so
   * a level larger than one frame's budget is requested once enough has built up). The same
   * vertex budget as the main-thread path, so coverage is comparable; only where the work
   * runs differs.
   */
          updateOffThread(order          , maxV        , swapped          )           {
    const b = this.builder ;
    const levelVerts = this.stride * this.stride;
    for (const r of b.collect()) {
      const p = this.pending[r.level];
      if (!p || !p.requested || p.cx !== r.cx || p.cz !== r.cz) continue;
      p.positions = r.positions;
      p.colors = r.colors;
      p.normals = r.normals;
      p.row = this.stride;
      this.displayed[r.level] = this.toLevel(r.level, p, this.displayed[r.level] .version + 1);
      this.pending[r.level] = null;
      this.swaps++;
      this.verticesBuilt += levelVerts;
      this.verticesOffThread += levelVerts;
      swapped.push(r.level);
    }
    for (const f of b.failed()) {
      const p = this.pending[f.level];
      if (p && p.cx === f.cx && p.cz === f.cz) p.requested = false;
    }
    this.credit = Math.min(this.credit + maxV, Math.max(maxV, levelVerts * 2));
    for (const l of order) {
      const p = this.pending[l];
      if (!p || p.requested) continue;
      if (this.credit < levelVerts) break;
      if (!b.healthy) break;
      b.request(l, p.cx, p.cz, this.spacing(l), this.gridCells, this.levels);
      p.requested = true;
      this.credit -= levelVerts;
    }
    return swapped;
  }

          staleness(level        , x        , z        )         {
    const d = this.displayed[level] ;
    return Math.hypot(d.cx - x, d.cz - z) / this.spacing(level);
  }

  /** True if some displayed level covers the point. */
  covers(x        , z        )          {
    for (const d of this.displayed) {
      if (Math.abs(x - d.cx) <= d.half && Math.abs(z - d.cz) <= d.half) return true;
    }
    return false;
  }

  /** Finest displayed level covering a point (lower is more detailed), or -1. */
  detailAt(x        , z        )         {
    for (const d of this.displayed) {
      if (Math.abs(x - d.cx) <= d.half && Math.abs(z - d.cz) <= d.half) return d.level;
    }
    return -1;
  }

  pendingLevels()           {
    return this.pending.map((p, l) => (p ? l : -1)).filter((l) => l >= 0);
  }
}

/**
 * The typical pattern, kept only as a benchmark baseline. Do not ship it.
 * Fixed-size chunks in a view radius; chunks that leave range are unloaded at once;
 * missing chunks are queued in scan order and built inside the same vertex budget.
 */
class ChunkStreamer {
           chunkSize        ;
           resolution        ;
           viewChunks        ;
           loaded = new Map                                                                                   ();
          queue                                            = [];
          queued = new Set        ();
          height                                  ;
          color                                                               ;
  verticesBuilt = 0;
          credit = 0;

  constructor(options   
                       
                        
                        
                                             
                                                                          
   ) {
    this.chunkSize = options.chunkSize ?? 64;
    this.resolution = options.resolution ?? 4;
    this.viewChunks = options.viewChunks ?? 8;
    this.height = options.height;
    this.color = options.color ?? (() => [0.3, 0.5, 0.3]);
  }

  get side()         {
    return Math.round(this.chunkSize / this.resolution) + 1;
  }

  update(x        , z        , budget               = { maxVertices: 4096 })       {
    const ox = Math.floor(x / this.chunkSize);
    const oz = Math.floor(z / this.chunkSize);
    const v = this.viewChunks;
    for (const [key, c] of this.loaded) {
      if (Math.abs(c.cx - ox) > v || Math.abs(c.cz - oz) > v) this.loaded.delete(key);
    }
    this.queue = this.queue.filter((q) => {
      const keep = Math.abs(q.cx - ox) <= v && Math.abs(q.cz - oz) <= v;
      if (!keep) this.queued.delete(q.key);
      return keep;
    });
    for (let dz = -v; dz <= v; dz++) {
      for (let dx = -v; dx <= v; dx++) {
        const cx = ox + dx;
        const cz = oz + dz;
        const key = `${cx},${cz}`;
        if (!this.loaded.has(key) && !this.queued.has(key)) {
          this.queued.add(key);
          this.queue.push({ cx, cz, key });
        }
      }
    }
    // Same budget as the ladder: unspent vertex budget carries over, so a chunk larger than
    // one frame's budget is built once enough has accrued. Neither side gets extra work.
    const start = now();
    const maxV = budget.maxVertices ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    const per = this.side * this.side;
    this.credit = Math.min(this.credit + maxV, Math.max(per * 4, maxV));
    let built = 0;
    while (this.queue.length && this.credit >= per) {
      if (built > 0 && now() - start >= maxMs) break;
      const q = this.queue.shift() ;
      this.queued.delete(q.key);
      this.loaded.set(q.key, this.build(q.cx, q.cz));
      this.credit -= per;
      built++;
    }
    if (!this.queue.length) this.credit = Math.min(this.credit, per);
  }

          build(cx        , cz        ) {
    const n = this.side;
    const positions = new Float32Array(n * n * 3);
    const colors = new Float32Array(n * n * 3);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const x = cx * this.chunkSize + c * this.resolution;
        const z = cz * this.chunkSize + r * this.resolution;
        const y = this.height(x, z);
        const i = (r * n + c) * 3;
        positions[i] = x;
        positions[i + 1] = y;
        positions[i + 2] = z;
        const [cr, cg, cb] = this.color(x, y, z);
        colors[i] = cr;
        colors[i + 1] = cg;
        colors[i + 2] = cb;
      }
    }
    this.verticesBuilt += n * n;
    return { cx, cz, positions, colors };
  }

  covers(x        , z        )          {
    return this.loaded.has(`${Math.floor(x / this.chunkSize)},${Math.floor(z / this.chunkSize)}`);
  }
}

return { gridNormals, fillLadderRows, HorizonLadder, ChunkStreamer };
})();

__m["packages/terrain/src/surface.ts"] = (() => {
/**
 * Surface: a world's ground described as plain data.
 *
 * Height, ground colour and grass density used to be closures written by the game. A
 * closure cannot be sent to a Web Worker, so the world is described by a small serializable
 * spec instead, and the same functions are rebuilt from it on whichever thread needs them.
 * Main thread and worker therefore produce identical vertices and blades.
 */
const { sampleHeight } = __m["packages/terrain/src/index.ts"];

                              
               
                                           
                                                                                   
                                                                                                 
                                                                            
 

const DEFAULT_PALETTE = { low: "#3f6b34", mid: "#7c8f3e", gold: "#b39a52", rock: "#6d5c66", snow: "#e9e2ea" };
const DEFAULT_GRASS = { sparseAbove: 12, bareAbove: 20, sparseDensity: 0.4 };

/** sRGB hex to linear RGB, the space renderers expect for vertex colours. */
function hexToLinear(hex        )                           {
  const v = parseInt(hex.replace("#", ""), 16);
  const ch = (c        ) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [ch((v >> 16) & 255), ch((v >> 8) & 255), ch(v & 255)];
}

const clamp01 = (v        ) => (v < 0 ? 0 : v > 1 ? 1 : v);

function surfaceHeight(spec             )                                   {
  const seed = spec.seed;
  return (x, z) => sampleHeight(x, z, seed);
}

function surfaceColor(spec             )                                                                {
  const p = spec.palette ?? DEFAULT_PALETTE;
  const low = hexToLinear(p.low);
  const mid = hexToLinear(p.mid);
  const gold = hexToLinear(p.gold);
  const rock = hexToLinear(p.rock);
  const snow = hexToLinear(p.snow);
  return (x, y, z) => {
    const n = Math.sin(x * 0.05 + z * 0.031) * 2 + Math.sin(x * 0.17 - z * 0.13);
    const t1 = clamp01((y + 18 + n) / 26);
    const t2 = clamp01((y - 4 + n) / 14);
    const t3 = clamp01((y - 18 + n) / 10);
    const t4 = clamp01((y - 32 + n) / 8);
    const out                           = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      let c = low[i]  + (mid[i]  - low[i] ) * t1;
      c += (gold[i]  - c) * t2;
      c += (rock[i]  - c) * t3;
      c += (snow[i]  - c) * t4;
      out[i] = c;
    }
    return out;
  };
}

function surfaceGrassDensity(spec             )                                   {
  const g = spec.grass ?? DEFAULT_GRASS;
  const height = surfaceHeight(spec);
  return (x, z) => {
    const y = height(x, z);
    return y > g.bareAbove ? 0 : y > g.sparseAbove ? g.sparseDensity : 1;
  };
}

function makeSurface(spec             ) {
  return { spec, height: surfaceHeight(spec), color: surfaceColor(spec), density: surfaceGrassDensity(spec) };
}

return { DEFAULT_PALETTE, DEFAULT_GRASS, hexToLinear, surfaceHeight, surfaceColor, surfaceGrassDensity, makeSurface };
})();

__m["packages/webgpu/src/index.ts"] = (() => {
                                             

/** Use WebGPU only when the runtime actually exposes it. Otherwise stay on WebGL. */
function selectBackend(gpu          )                                           {
  if (gpu) return { backend: "webgpu", reason: "A GPU device was provided by the host." };
  return { backend: "webgl", reason: "No WebGPU device. The studio draws with the WebGL terrain view." };
}

                                                
                                                    

                              
                  
                  
 

                                  
                         
                            
                 
 

/**
 * The render backend selector. WebGL 2 is the qualified default: it is the backend with
 * browser measurements behind it. WebGPU is used when it is requested and the device
 * exposes an adapter, or when it is the only backend available. A request that cannot be
 * met falls back and says why. Throws only when neither backend exists.
 */
function decideBackend(requested                , caps             )                  {
  if (!caps.webgl2 && !caps.webgpu) {
    throw new Error("This browser exposes neither WebGL 2 nor WebGPU, so nothing can be drawn.");
  }
  if (requested === "webgpu") {
    if (caps.webgpu) return { backend: "webgpu", requested, reason: "WebGPU was requested and an adapter is available." };
    return { backend: "webgl2", requested, reason: "WebGPU was requested but no adapter is available. Drawing with WebGL 2." };
  }
  if (requested === "webgl2") {
    if (caps.webgl2) return { backend: "webgl2", requested, reason: "WebGL 2 was requested." };
    return { backend: "webgpu", requested, reason: "WebGL 2 was requested but is unavailable. Drawing with WebGPU." };
  }
  if (caps.webgl2) return { backend: "webgl2", requested, reason: "WebGL 2 is the qualified default backend." };
  return { backend: "webgpu", requested, reason: "WebGL 2 is unavailable; WebGPU is the only backend." };
}

/** Browser capability probe. Uses throwaway canvases so the real canvas stays unclaimed. */
async function probeBackends(env                                      = globalThis       )                       {
  let webgl2 = false;
  try {
    const c = env.document?.createElement("canvas");
    const gl = c?.getContext("webgl2");
    webgl2 = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webgl2 = false;
  }
  let webgpu = false;
  try {
    webgpu = !!(env.navigator?.gpu && (await env.navigator.gpu.requestAdapter()));
  } catch {
    webgpu = false;
  }
  return { webgl2, webgpu };
}

return { selectBackend, decideBackend, probeBackends };
})();

__m["packages/vegetation/src/field.ts"] = (() => {
/**
 * GrassField: grass that stays resident.
 *
 * The failure this removes: grass that only fills in after the player stops, sometimes
 * taking tens of seconds. That happens when a field is rebuilt around the player, the
 * rebuild queue is restarted on every move, and cells are generated in a fixed scan order.
 *
 * Here grass lives in world-anchored cells. A cell is generated once, from its world
 * coordinates only, and kept while it is in range. The fill queue is re-ordered nearest
 * first each update but never thrown away, so moving never costs work already done, and
 * a cell that is still wanted is never cancelled. Work is capped by a cell count and/or a
 * millisecond budget, so the frame is protected.
 */

                            
              
             
             
                                                              
                       
                
                                                                                          
               
     
                                                                                       
                                                                                        
     
                          
                                                                              
                       
 

                                    
                    
                                                            
                  
                         
                                                                                             
                      
                
                                           
                                                                                  
                                             
                                                                              
                         
 

/**
 * Something that generates cells elsewhere (a worker pool). The field still decides which
 * cells to fill and in what order, spends the same cell budget per frame, and keeps a cell
 * only if it is still in range and was built at the current density when it arrives. Cells
 * a builder loses, or every cell once it is unhealthy, go back to the main-thread queue.
 */
                               
                            
                                                                                  
                                                                                                                                                     
                                         
 

                             
                    
                 
 

                             
                   
                 
                 
                                                    
                   
                              
                         
                       
                   
 

function hash3(x        , z        , i        , seed        )         {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(i | 0, 1103515245) ^ Math.imul(seed | 0, 1440671);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

const now = () => (globalThis.performance ? performance.now() : Date.now());

/**
 * Blades of one world cell. Depends only on the cell's coordinates, size, seed and blade
 * count, so the main thread and a worker produce identical cells.
 */
function generateGrassBlades(
  cx        ,
  cz        ,
  cellSize        ,
  bladesPerCell        ,
  seed        ,
  height                                  ,
  density                                  ,
)                                          {
  const s = cellSize;
  const out = new Float32Array(bladesPerCell * 5);
  let count = 0;
  for (let i = 0; i < bladesPerCell; i++) {
    const x = (cx + hash3(cx, cz, i * 3, seed)) * s;
    const z = (cz + hash3(cx, cz, i * 3 + 1, seed)) * s;
    const r = hash3(cx, cz, i * 3 + 2, seed);
    if (r > density(x, z)) continue;
    const o = count * 5;
    out[o] = x;
    out[o + 1] = height(x, z);
    out[o + 2] = z;
    out[o + 3] = 0.6 + r * 0.8;
    out[o + 4] = r * Math.PI * 2;
    count++;
  }
  return { blades: out.slice(0, count * 5), count };
}

/** Per-blade tint chosen from a small palette by blade phase (linear RGB triples). */
function bladeTints(blades              , count        , palette                                , out = new Float32Array(count * 3))               {
  const n = palette.length;
  for (let i = 0; i < count; i++) {
    const t = palette[Math.min(n - 1, ((blades[i * 5 + 4]  * n) / (Math.PI * 2)) | 0)] ;
    out[i * 3] = t[0] ;
    out[i * 3 + 1] = t[1] ;
    out[i * 3 + 2] = t[2] ;
  }
  return out;
}

/**
 * Instance transforms for packed blades: rotation by phase about Y, width and height from
 * scale, translation to the blade root. 16 floats per blade, column-major (three.js order).
 */
function bladeMatrices(blades              , count        , out = new Float32Array(count * 16))               {
  for (let i = 0; i < count; i++) {
    const b = i * 5;
    const sc = blades[b + 3] ;
    const ph = blades[b + 4] ;
    const cs = Math.cos(ph);
    const sn = Math.sin(ph);
    const w = 0.13 * sc;
    const h = 0.55 * sc + 0.25;
    const o = i * 16;
    out[o] = cs * w; out[o + 1] = 0; out[o + 2] = -sn * w; out[o + 3] = 0;
    out[o + 4] = 0; out[o + 5] = h; out[o + 6] = 0; out[o + 7] = 0;
    out[o + 8] = sn * w; out[o + 9] = 0; out[o + 10] = cs * w; out[o + 11] = 0;
    out[o + 12] = blades[b] ; out[o + 13] = blades[b + 1]  - 0.05; out[o + 14] = blades[b + 2] ; out[o + 15] = 1;
  }
  return out;
}

class GrassField {
           cellSize        ;
  radius        ;
  bladesPerCell        ;
           hysteresis        ;
           seed        ;
          height                                  ;
          density                                  ;
           cells = new Map                   ();
          queue                                            = [];
          queued = new Set        ();
          inflight = new Map                                    ();
  builder               ;
  generatedOffThread = 0;
          generatedTotal = 0;
          evictedTotal = 0;
          born = 0;
          lastStats             = {
    resident: 0, wanted: 0, queued: 0, inflight: 0, generatedThisUpdate: 0, generatedTotal: 0, evictedTotal: 0, coverage: 0,
  };

  constructor(options                   ) {
    this.cellSize = options.cellSize ?? 16;
    this.radius = options.radius ?? 96;
    this.bladesPerCell = options.bladesPerCell ?? 160;
    this.hysteresis = options.hysteresis ?? this.cellSize * 1.5;
    this.seed = options.seed ?? 1;
    this.height = options.height;
    this.density = options.density ?? (() => 1);
    this.builder = options.builder;
  }

  static key(cx        , cz        )         {
    return `${cx},${cz}`;
  }

  /** Deterministic: depends only on the cell's world coordinates, seed and blade count. */
  generateCell(cx        , cz        )            {
    const { blades, count } = generateGrassBlades(cx, cz, this.cellSize, this.bladesPerCell, this.seed, this.height, this.density);
    return { key: GrassField.key(cx, cz), cx, cz, blades, count, born: ++this.born };
  }

          wantedAround(x        , z        , radius        )                                                        {
    const s = this.cellSize;
    const r = Math.ceil(radius / s);
    const ox = Math.floor(x / s);
    const oz = Math.floor(z / s);
    const list                                                        = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = ox + dx;
        const cz = oz + dz;
        const mx = (cx + 0.5) * s - x;
        const mz = (cz + 0.5) * s - z;
        const d2 = mx * mx + mz * mz;
        if (d2 <= (radius + s * 0.71) ** 2) list.push({ key: GrassField.key(cx, cz), cx, cz, d2 });
      }
    }
    return list;
  }

  /**
   * Keep the field filled around (x, z). Returns stats for this update.
   * vx/vz (optional) bias the order toward where the traveler is heading.
   */
  update(x        , z        , budget             = { maxCells: 4 }, vx = 0, vz = 0)             {
    const start = now();
    const s = this.cellSize;
    // Look ahead: order by distance to a point slightly in front of the traveler.
    const lead = Math.min(1.5, Math.hypot(vx, vz) * 0.08);
    const ax = x + vx * lead;
    const az = z + vz * lead;
    const wanted = this.wantedAround(x, z, this.radius);
    const offThread = !!this.builder?.healthy;
    let made = 0;
    if (this.builder) made += this.integrate(x, z);
    if (!offThread && this.inflight.size) {
      // The builder stopped: everything it held goes back to the main-thread queue.
      for (const [key, c] of this.inflight) this.enqueue(key, c.cx, c.cz);
      this.inflight.clear();
    }
    for (const cell of wanted) {
      if (!this.cells.has(cell.key) && !this.queued.has(cell.key) && !this.inflight.has(cell.key)) {
        this.queued.add(cell.key);
        this.queue.push({ key: cell.key, cx: cell.cx, cz: cell.cz });
      }
    }
    // Drop queued work only when it has truly left range; never restart the queue.
    const keepR2 = (this.radius + this.hysteresis) ** 2;
    const dist2 = (cx        , cz        , px        , pz        ) =>
      ((cx + 0.5) * s - px) ** 2 + ((cz + 0.5) * s - pz) ** 2;
    this.queue = this.queue.filter((q) => {
      const keep = dist2(q.cx, q.cz, x, z) <= keepR2;
      if (!keep) this.queued.delete(q.key);
      return keep;
    });
    this.queue.sort((a, b) => dist2(b.cx, b.cz, ax, az) - dist2(a.cx, a.cz, ax, az)); // nearest last → pop()
    const maxCells = budget.maxCells ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    let started = 0;
    while (this.queue.length && started < maxCells) {
      if (started > 0 && now() - start >= maxMs) break;
      const next = this.queue.pop() ;
      this.queued.delete(next.key);
      if (offThread) {
        this.inflight.set(next.key, { cx: next.cx, cz: next.cz });
        this.builder .request(next.cx, next.cz, this.bladesPerCell, dist2(next.cx, next.cz, ax, az));
      } else {
        this.cells.set(next.key, this.generateCell(next.cx, next.cz));
        made++;
      }
      started++;
    }
    for (const [key, cell] of this.cells) {
      if (dist2(cell.cx, cell.cz, x, z) > keepR2) {
        this.cells.delete(key);
        this.evictedTotal++;
      }
    }
    this.generatedTotal += made;
    let ready = 0;
    for (const cell of wanted) if (this.cells.has(cell.key)) ready++;
    this.lastStats = {
      resident: this.cells.size,
      wanted: wanted.length,
      queued: this.queue.length,
      inflight: this.inflight.size,
      generatedThisUpdate: made,
      generatedTotal: this.generatedTotal,
      evictedTotal: this.evictedTotal,
      coverage: wanted.length ? ready / wanted.length : 1,
    };
    return this.lastStats;
  }

          enqueue(key        , cx        , cz        )       {
    if (this.queued.has(key)) return;
    this.queued.add(key);
    this.queue.push({ key, cx, cz });
  }

  /** Take finished cells from the builder. Returns cells made resident. */
          integrate(x        , z        )         {
    const b = this.builder ;
    const s = this.cellSize;
    const keepR2 = (this.radius + this.hysteresis) ** 2;
    let made = 0;
    const requeue = (cx        , cz        ) => this.enqueue(GrassField.key(cx, cz), cx, cz);
    for (const r of b.collect()) {
      const key = GrassField.key(r.cx, r.cz);
      if (!this.inflight.delete(key)) continue; // abandoned when the builder failed
      if (((r.cx + 0.5) * s - x) ** 2 + ((r.cz + 0.5) * s - z) ** 2 > keepR2) continue;
      if (r.bladesPerCell !== this.bladesPerCell) {
        requeue(r.cx, r.cz);
        continue;
      }
      const cell            = { key, cx: r.cx, cz: r.cz, blades: r.blades, count: r.count, born: ++this.born };
      if (r.matrices) cell.matrices = r.matrices;
      if (r.tints) cell.tints = r.tints;
      this.cells.set(key, cell);
      this.generatedOffThread++;
      made++;
    }
    for (const f of b.failed()) {
      if (this.inflight.delete(GrassField.key(f.cx, f.cz))) requeue(f.cx, f.cz);
    }
    return made;
  }

  /** Fraction of wanted cells within `radius` of (x, z) that are resident. */
  coverage(x        , z        , radius = this.radius)         {
    const wanted = this.wantedAround(x, z, radius);
    if (!wanted.length) return 1;
    let ready = 0;
    for (const cell of wanted) if (this.cells.has(cell.key)) ready++;
    return ready / wanted.length;
  }

  stats()             {
    return { ...this.lastStats };
  }

  /** Change blade density. Existing cells stay drawn until their replacement is generated. */
  setBladesPerCell(count        )       {
    if (count === this.bladesPerCell) return;
    this.bladesPerCell = count;
    for (const cell of this.cells.values()) {
      if (!this.queued.has(cell.key)) {
        this.queued.add(cell.key);
        this.queue.push({ key: cell.key, cx: cell.cx, cz: cell.cz });
      }
    }
  }
}

return { generateGrassBlades, bladeTints, bladeMatrices, GrassField };
})();

__m["packages/renderer/src/three.ts"] = (() => {
/**
 * ThreeBackend: the real render backend, on three.js.
 *
 * One class draws the engine's world systems on either WebGL 2 (three's WebGLRenderer, the
 * qualified default) or WebGPU (three's WebGPURenderer), chosen by decideBackend().
 *
 *  - LadderView draws a HorizonLadder: one mesh per level, re-uploaded only when the level's
 *    version changes. Positions, colours and normals arrive finished (from the ladder or a
 *    worker), so the main thread does not compute anything per vertex.
 *  - GrassView draws anything with a `cells` map of GrassCell (GrassField, RebuildingGrass):
 *    one instanced mesh per world cell, wind on the GPU, optional far-cell thinning.
 *  - TerrainMeshView draws a TerrainService mesh. ChunkView draws the ChunkStreamer
 *    baseline for comparisons.
 *  - applyLightPlan() maps LightingService's plan (key light, fog) onto the scene.
 *  - CoverageProbe measures ground coverage from rendered pixels: every pixel whose ray
 *    must hit land within a distance and still shows sky is a hole.
 *
 * three.js is passed in, never imported, so this module runs under Node for tests and the
 * browser kit stays free of a bundler. The page decides how three is loaded.
 */
const { bladeMatrices, bladeTints } = __m["packages/vegetation/src/field.ts"];
const { decideBackend, probeBackends } = __m["packages/webgpu/src/index.ts"];

                 

                               
               
                   
                  
                                                                       
                                                                                                
                                                            
 

                             
             
              
             
                  
                
                 
                                                      
 

                              
                
                    
 

                                
              
                             
                                                                                                        
                                                   
                     
                      
                      
                                                                                        
                          
 

class ThreeBackend {
           THREE       ;
           renderer     ;
           backend               ;
           reason        ;
  canvas     ;
          windTime     ;
          grassMaterial     ;
          bladeGeometry     ;
           tintPalette            ;
  /** Set when the GPU device is lost, with the browser's reason. */
  lost                = null;

          constructor(THREE       , renderer     , backend               , reason        , canvas     ) {
    this.THREE = THREE;
    this.renderer = renderer;
    this.backend = backend;
    this.reason = reason;
    this.canvas = canvas;
    this.tintPalette = ["#8fae55", "#a8b35c", "#c9b46a", "#7f9e4a"].map((h) => {
      const c = new THREE.Color(h);
      return [c.r, c.g, c.b];
    });
    this.bladeGeometry = this.makeBlade();
    const wind = this.makeGrassMaterial();
    this.grassMaterial = wind.material;
    this.windTime = wind.time;
  }

  /**
   * Pick a backend, load three for it and start the renderer. If WebGPU fails to start,
   * the canvas is replaced (a canvas that asked for WebGPU cannot give WebGL) and WebGL 2
   * is used, with the reason recorded.
   */
  static async create(options               )                        {
    const caps = options.caps ?? (await probeBackends());
    const decision = decideBackend(options.requested ?? "auto", caps);
    let canvas = options.canvas;
    if (decision.backend === "webgpu") {
      try {
        const T = await options.load("webgpu");
        const renderer = new T.WebGPURenderer({ canvas, antialias: options.antialias ?? true, powerPreference: "high-performance" });
        await renderer.init();
        if (!renderer.backend?.isWebGPUBackend) throw new Error("three.js started its WebGL fallback instead of WebGPU");
        renderer.setPixelRatio(options.pixelRatio ?? 1);
        // Present one frame and give the device time to fail. Some drivers and headless
        // browsers hand out a device that is destroyed as soon as the canvas presents.
        let lost                = null;
        let backendRef                      = null;
        renderer.backend.device?.lost?.then((info     ) => {
          lost = `${info?.reason ?? "unknown"}: ${info?.message ?? ""}`;
          if (backendRef) backendRef.lost = lost;
          console.error(`WebGPU device lost (${lost})`);
        });
        renderer.render(new T.Scene(), new T.PerspectiveCamera());
        await new Promise((r) => setTimeout(r, options.startupCheckMs ?? 250));
        if (lost) {
          try {
            renderer.dispose();
          } catch {
            // The device is already gone; nothing left to release.
          }
          throw new Error(`the device was lost on its first frame (${lost})`);
        }
        backendRef = new ThreeBackend(T, renderer, "webgpu", decision.reason, canvas);
        return backendRef;
      } catch (error) {
        if (!caps.webgl2) throw error;
        const fresh = canvas.ownerDocument?.createElement("canvas");
        if (fresh && canvas.parentNode) {
          fresh.id = canvas.id;
          fresh.className = canvas.className;
          canvas.replaceWith(fresh);
          canvas = fresh;
        }
        decision.reason = `WebGPU failed to start (${(error         ).message}). Drawing with WebGL 2.`;
        decision.backend = "webgl2";
      }
    }
    const T = await options.load("webgl2");
    const renderer = new T.WebGLRenderer({ canvas, antialias: options.antialias ?? true, powerPreference: "high-performance" });
    renderer.setPixelRatio(options.pixelRatio ?? 1);
    return new ThreeBackend(T, renderer, "webgl2", decision.reason, canvas);
  }

          makeBlade()      {
    const T = this.THREE;
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, -0.3, 0.5, 0, 0.3, 0.5, 0, 0, 1, 0], 3));
    g.setAttribute("color", new T.Float32BufferAttribute([0.42, 0.4, 0.3, 0.42, 0.4, 0.3, 0.75, 0.72, 0.5, 0.75, 0.72, 0.5, 1, 0.96, 0.72], 3));
    g.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
    g.computeVertexNormals();
    return g;
  }

  /** Grass material with wind applied after instancing, so both backends sway the same way. */
          makeGrassMaterial()                                             {
    const T = this.THREE;
    if (this.backend === "webgpu") {
      const { positionLocal, positionGeometry, sin, vec3, uniform } = T.TSL;
      const time = uniform(0);
      const h2 = positionGeometry.y.mul(positionGeometry.y);
      const w = sin(time.mul(1.6).add(positionLocal.x.mul(0.19)).add(positionLocal.z.mul(0.13)))
        .mul(0.3)
        .add(sin(time.mul(2.9).add(positionLocal.x.mul(0.6))).mul(0.08));
      const material = new T.MeshLambertNodeMaterial({ vertexColors: true, side: T.DoubleSide });
      material.positionNode = positionLocal.add(vec3(w.mul(h2).mul(0.35), 0, w.mul(h2).mul(0.15)));
      return { material, time };
    }
    const time = { value: 0 };
    const material = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide });
    material.onBeforeCompile = (shader     ) => {
      shader.uniforms.uTime = time;
      shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace(
        "#include <project_vertex>",
        `vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
  float hh = position.y * position.y;
  float ww = sin(uTime * 1.6 + mvPosition.x * 0.19 + mvPosition.z * 0.13) * 0.3 + sin(uTime * 2.9 + mvPosition.x * 0.6) * 0.08;
  mvPosition.x += ww * hh * 0.35;
  mvPosition.z += ww * hh * 0.15;
  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;`,
      );
    };
    return { material, time };
  }

  setWindTime(seconds        )       {
    this.windTime.value = seconds;
  }

  setSize(width        , height        )       {
    this.renderer.setSize(width, height, false);
  }

  createWorld(options               = {})             {
    const T = this.THREE;
    const scene = new T.Scene();
    const fogColor = new T.Color(options.fog ?? "#e39a7a");
    scene.fog = new T.Fog(fogColor, options.fogNear ?? 220, options.fogFar ?? 2300);
    scene.background = fogColor;
    const h = options.hemi ?? { sky: "#ffd2b0", ground: "#3a2a4a", intensity: 2.6 };
    const hemiLight = new T.HemisphereLight(h.sky, h.ground, h.intensity);
    scene.add(hemiLight);
    const s = options.sun ?? { color: "#ffb27a", intensity: 2.8, position: [-300, 180, -600]                             };
    const sunLight = new T.DirectionalLight(s.color, s.intensity);
    sunLight.position.set(...s.position);
    scene.add(sunLight);
    let sky = null;
    if (options.sky) {
      const radius = options.sky.radius ?? 3500;
      const geo = new T.SphereGeometry(radius, 24, 16);
      const top = new T.Color(options.sky.top);
      const mid = new T.Color(options.sky.mid);
      const hor = new T.Color(options.sky.horizon);
      const cols           = [];
      const c = new T.Color();
      const clamp = (v        ) => (v < 0 ? 0 : v > 1 ? 1 : v);
      for (let i = 0; i < geo.attributes.position.count; i++) {
        const y = geo.attributes.position.getY(i) / radius;
        if (y > 0.08) c.copy(mid).lerp(top, clamp((y - 0.08) / 0.5));
        else c.copy(hor).lerp(mid, clamp((y + 0.02) / 0.1));
        cols.push(c.r, c.g, c.b);
      }
      geo.setAttribute("color", new T.Float32BufferAttribute(cols, 3));
      sky = new T.Mesh(geo, new T.MeshBasicMaterial({ vertexColors: true, side: T.BackSide, fog: false, depthWrite: false }));
      sky.renderOrder = -1;
      sky.frustumCulled = false;
      if (s.disc) {
        const disc = new T.Mesh(new T.CircleGeometry(radius * 0.043, 32), new T.MeshBasicMaterial({ color: s.disc, fog: false }));
        disc.position.set(s.position[0] * 4, s.position[1] * 2.3, s.position[2] * 5);
        disc.lookAt(0, 0, 0);
        sky.add(disc);
      }
      scene.add(sky);
    }
    const ground = new T.Group();
    const grass = new T.Group();
    scene.add(ground, grass);
    return { scene, ground, grass, sky, sunLight, hemiLight, base: { sun: s.intensity, hemi: h.intensity, fogFar: scene.fog.far } };
  }

  /** LightingService plan: key light scales both lights; fog density shortens the fog. */
  applyLightPlan(world            , plan                              )       {
    world.sunLight.intensity = world.base.sun * plan.key;
    world.hemiLight.intensity = world.base.hemi * Math.max(0.5, plan.key);
    world.scene.fog.far = Math.max(world.scene.fog.near + 50, world.base.fogFar * Math.min(1, 0.04 / Math.max(0.04, plan.fog)));
  }

  render(world            , camera     , rect                                   )              {
    const r = this.renderer;
    if (world.sky) world.sky.position.copy(camera.position);
    if (rect) {
      r.setViewport(rect[0], rect[1], rect[2], rect[3]);
      r.setScissor(rect[0], rect[1], rect[2], rect[3]);
      r.setScissorTest(true);
    } else r.setScissorTest(false);
    r.info.autoReset = false;
    r.info.reset();
    r.render(world.scene, camera);
    const info = r.info.render;
    return { calls: info.drawCalls ?? info.calls ?? 0, triangles: info.triangles ?? 0 };
  }

  ladderView(world            , ladder                                                                                                                                  , material      )             {
    return new LadderView(this, world, ladder, material);
  }

  /** Draws a VoxelWorld's (or a baseline streamer's) chunk meshes. */
  voxelView(world            , source                                         )            {
    return new VoxelView(this, world, source);
  }

  /**
   * Ground material with a square hole: nothing inside [x0, z0, x1, z1] is drawn. The voxel
   * horizon impostor uses it so it is drawn only beyond the voxel levels. null: no hole.
   */
  holedGroundMaterial()                                                                                    {
    const T = this.THREE;
    const material = this.groundMaterial();
    const planes = [new T.Plane(new T.Vector3(-1, 0, 0), 0), new T.Plane(new T.Vector3(1, 0, 0), 0), new T.Plane(new T.Vector3(0, 0, -1), 0), new T.Plane(new T.Vector3(0, 0, 1), 0)];
    material.clipIntersection = true;
    if ("localClippingEnabled" in this.renderer) this.renderer.localClippingEnabled = true;
    let last = "";
    return {
      material,
      setHole: (sq) => {
        const key = sq ? sq.join(",") : "";
        if (key === last) return;
        last = key;
        if (!sq) {
          material.clippingPlanes = null;
        } else {
          // A plane keeps points where n·p + c ≥ 0; with clipIntersection only points cut by all four are dropped.
          planes[0] .constant = sq[0];
          planes[1] .constant = -sq[2];
          planes[2] .constant = sq[1];
          planes[3] .constant = -sq[3];
          material.clippingPlanes = planes;
        }
        material.needsUpdate = true;
      },
    };
  }

  grassView(world            , source                                   )            {
    return new GrassView(this, world, source, this.bladeGeometry, this.grassMaterial);
  }

  terrainMeshView(world            )                  {
    return new TerrainMeshView(this, world);
  }

  chunkView(world            , streamer                                                                                          )            {
    return new ChunkView(this, world, streamer);
  }

  groundMaterial()      {
    return new this.THREE.MeshLambertMaterial({ vertexColors: true });
  }

  dispose()       {
    this.renderer.dispose();
  }
}

class LadderView {
           meshes       ;
  uploads = 0;
          ladder                                             ;

  constructor(b              , world            , ladder                                                                                                                                  , material = b.groundMaterial()) {
    const T = b.THREE;
    this.ladder = ladder;
    const index = new T.BufferAttribute(ladder.indices, 1);
    this.meshes = ladder.displayed.map((d) => {
      const g = new T.BufferGeometry();
      g.setIndex(index);
      g.setAttribute("position", new T.BufferAttribute(d.positions, 3));
      g.setAttribute("color", new T.BufferAttribute(d.colors, 3));
      g.setAttribute("normal", new T.BufferAttribute(d.normals, 3));
      const m = new T.Mesh(g, material);
      m.frustumCulled = false;
      m.userData.version = d.version;
      world.ground.add(m);
      return m;
    });
  }

  /** Point each level's attributes at its newest arrays. Returns levels re-uploaded. */
  sync()         {
    let n = 0;
    this.ladder.displayed.forEach((d, i) => {
      const m = this.meshes[i];
      if (m.userData.version === d.version) return;
      const a = m.geometry.attributes;
      a.position.array = d.positions;
      a.color.array = d.colors;
      a.normal.array = d.normals;
      a.position.needsUpdate = a.color.needsUpdate = a.normal.needsUpdate = true;
      m.userData.version = d.version;
      n++;
    });
    this.uploads += n;
    return n;
  }
}

class GrassView {
           meshes = new Map             ();
          b              ;
          world            ;
          source                                   ;
          blade     ;
          material     ;
  created = 0;
  /** Blades the last sync would draw at full density (the thinning-independent load). */
  lastFull = 0;

  constructor(b              , world            , source                                   , blade     , material     ) {
    this.b = b;
    this.world = world;
    this.source = source;
    this.blade = blade;
    this.material = material;
  }

  /**
   * Match the drawn cells to the source. A replaced cell (new `born`) swaps in the same
   * update its old mesh leaves, so nothing is blank in between. `thin` draws only a share
   * of blades beyond a radius (the grass.lod strategy). Returns blades drawn.
   */
  sync(px        , pz        , cellSize        , thin                                   )         {
    const T = this.b.THREE;
    const cells = this.source.cells;
    for (const [key, m] of this.meshes) {
      const c = cells.get(key);
      if (!c || c.born !== m.userData.born) {
        this.world.grass.remove(m);
        m.dispose();
        this.meshes.delete(key);
      }
    }
    let visible = 0;
    let full = 0;
    const r2 = thin ? thin.radius * thin.radius : Infinity;
    for (const [key, c] of cells) {
      if (!c.count) continue;
      let m = this.meshes.get(key);
      if (!m) {
        m = new T.InstancedMesh(this.blade, this.material, c.count);
        const matrices = c.matrices ?? bladeMatrices(c.blades, c.count);
        const tints = c.tints ?? bladeTints(c.blades, c.count, this.b.tintPalette);
        m.instanceMatrix = new T.InstancedBufferAttribute(matrices, 16);
        m.instanceColor = new T.InstancedBufferAttribute(tints, 3);
        m.userData.born = c.born;
        m.userData.full = c.count;
        m.frustumCulled = false;
        this.world.grass.add(m);
        this.meshes.set(key, m);
        this.created++;
      }
      const dx = (c.cx + 0.5) * cellSize - px;
      const dz = (c.cz + 0.5) * cellSize - pz;
      m.count = dx * dx + dz * dz > r2 ? Math.max(1, (m.userData.full * thin .keep) | 0) : m.userData.full;
      visible += m.count;
      full += m.userData.full;
    }
    this.lastFull = full;
    return visible;
  }
}

/** Draws the latest TerrainService mesh; re-uploads when its generation changes. */
class TerrainMeshView {
          mesh      = null;
          generation = -1;
          b              ;
          world            ;
  constructor(b              , world            ) {
    this.b = b;
    this.world = world;
  }
  sync(source                                                                                             )          {
    if (source.generation === this.generation) return false;
    const T = this.b.THREE;
    const g = new T.BufferGeometry();
    g.setIndex(new T.BufferAttribute(source.indices, 1));
    g.setAttribute("position", new T.BufferAttribute(source.positions, 3));
    g.setAttribute("color", new T.BufferAttribute(source.colors, 3));
    g.computeVertexNormals();
    const next = new T.Mesh(g, this.b.groundMaterial());
    next.frustumCulled = false;
    // Add the new mesh before removing the old one: the ground is never absent.
    this.world.ground.add(next);
    if (this.mesh) {
      this.world.ground.remove(this.mesh);
      this.mesh.geometry.dispose();
    }
    this.mesh = next;
    this.generation = source.generation;
    return true;
  }
}

/** Baseline only: draws ChunkStreamer's chunks exactly as they load and unload. */
class ChunkView {
           meshes = new Map             ();
          b              ;
          world            ;
          streamer                                                                                          ;
          index     ;
          material     ;
  constructor(b              , world            , streamer                                                                                          ) {
    this.b = b;
    this.world = world;
    this.streamer = streamer;
    const n = streamer.side;
    const ix           = [];
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const i = r * n + c;
        ix.push(i, i + n, i + 1, i + 1, i + n, i + n + 1);
      }
    }
    this.index = new b.THREE.Uint16BufferAttribute(ix, 1);
    this.material = b.groundMaterial();
  }
  sync()       {
    const T = this.b.THREE;
    for (const [key, m] of this.meshes) {
      if (!this.streamer.loaded.has(key)) {
        this.world.ground.remove(m);
        m.geometry.dispose();
        this.meshes.delete(key);
      }
    }
    for (const [key, c] of this.streamer.loaded) {
      if (this.meshes.has(key)) continue;
      const g = new T.BufferGeometry();
      g.setIndex(this.index);
      g.setAttribute("position", new T.BufferAttribute(c.positions, 3));
      g.setAttribute("color", new T.BufferAttribute(c.colors, 3));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      const m = new T.Mesh(g, this.material);
      this.world.ground.add(m);
      this.meshes.set(key, m);
    }
  }
}

/**
 * Ground coverage from rendered pixels. The scene is drawn in white on black, without sky,
 * fog or grass, into a small target. A pixel whose view ray must hit land (it meets a plane
 * below the lowest terrain within maxDistance) but reads black is a hole.
 */
                                 
              
                                                                                                                             
                   
                   
 

/**
 * One three.js mesh per chunk. A chunk's mesh object is replaced only when the source has a
 * complete new mesh (its revision changed), and removed only when the source drops the
 * chunk, so the view never shows less than the source decided to draw.
 */
class VoxelView {
           group     ;
          b              ;
          source                                         ;
          meshes = new Map             ();
          material     ;
  uploads = 0;

  constructor(b              , world            , source                                         ) {
    this.b = b;
    this.source = source;
    this.material = b.groundMaterial();
    this.group = new b.THREE.Group();
    world.ground.add(this.group);
  }

  /** Returns chunk meshes uploaded this call. */
  sync()         {
    const T = this.b.THREE;
    let n = 0;
    for (const [k, m] of this.meshes) {
      const c = this.source.chunks.get(k);
      if (!c || !c.mesh || !c.mesh.count) {
        this.group.remove(m);
        m.geometry.dispose();
        this.meshes.delete(k);
      }
    }
    for (const c of this.source.chunks.values()) {
      if (!c.mesh || !c.mesh.count) continue;
      let m = this.meshes.get(c.key);
      if (!m || m.userData.revision !== c.revision) {
        const g = new T.BufferGeometry();
        g.setAttribute("position", new T.BufferAttribute(c.mesh.positions, 3));
        g.setAttribute("normal", new T.BufferAttribute(c.mesh.normals, 3));
        g.setAttribute("color", new T.BufferAttribute(c.mesh.colors, 3));
        g.setIndex(new T.BufferAttribute(c.mesh.indices, 1));
        g.computeBoundingSphere();
        if (m) {
          m.geometry.dispose();
          m.geometry = g;
        } else {
          m = new T.Mesh(g, this.material);
          this.group.add(m);
          this.meshes.set(c.key, m);
        }
        m.userData.revision = c.revision;
        n++;
      }
      m.visible = c.visible;
    }
    this.uploads += n;
    return n;
  }

  get count()         {
    return this.meshes.size;
  }
}

class CoverageProbe {
          b              ;
          target      = null;
          width        ;
          height = 0;
          expect           = [];
          black     ;
           planeY        ;
           maxDistance        ;
  last = 1;

  /** Optional exact expectation: does a ray from the camera hit ground within maxDistance? */
  hits                                                                                                           ;
  /**
   * Optional expectation computed elsewhere (a worker): resolves to a width × height mask,
   * row 0 at the bottom, 1 where the pixel must show ground. The mask is drawn meanwhile.
   */
  expectAsync                                                                                                                                                                                                                                                              ;

  constructor(b              , options                                                                                                                                    ) {
    this.b = b;
    this.hits = options.hits;
    this.expectAsync = options.expectAsync;
    this.width = options.width ?? 120;
    this.planeY = options.planeY ?? -60;
    this.maxDistance = options.maxDistance;
    this.black = new b.THREE.Color(0x000000);
  }

          whites = new Map          ();
          whiteFor(material     )      {
    let w = this.whites.get(material);
    if (!w) {
      w = new this.b.THREE.MeshBasicMaterial({ color: 0xffffff });
      this.whites.set(material, w);
    }
    if (w.clippingPlanes !== material.clippingPlanes || w.clipIntersection !== material.clipIntersection) {
      w.clippingPlanes = material.clippingPlanes;
      w.clipIntersection = material.clipIntersection;
      w.needsUpdate = true;
    }
    return w;
  }

  resize(aspect        )       {
    const T = this.b.THREE;
    this.height = Math.max(30, Math.round(this.width / aspect));
    this.target?.dispose();
    const Target = T.WebGLRenderTarget && this.b.backend === "webgl2" ? T.WebGLRenderTarget : T.RenderTarget;
    this.target = new Target(this.width, this.height, { type: T.UnsignedByteType });
  }

          computeExpect(camera     )       {
    const T = this.b.THREE;
    const v = new T.Vector3();
    this.expect.length = 0;
    for (let j = 0; j < this.height; j++) {
      for (let i = 0; i < this.width; i++) {
        v.set(((i + 0.5) / this.width) * 2 - 1, ((j + 0.5) / this.height) * 2 - 1, 0.5).unproject(camera).sub(camera.position).normalize();
        if (this.hits) {
          const p = camera.position;
          if (this.hits(p.x, p.y, p.z, v.x, v.y, v.z, this.maxDistance)) this.expect.push(j * this.width + i);
          continue;
        }
        if (v.y >= 0) continue;
        const t = (camera.position.y - this.planeY) / -v.y;
        if (t * Math.hypot(v.x, v.z) <= this.maxDistance) this.expect.push(j * this.width + i);
      }
    }
  }

  /** Coverage in [0, 1]. Resolves at once on WebGL 2; WebGPU reads back asynchronously. */
  async measure(world            , camera     )                  {
    if (!this.target) this.resize(camera.aspect);
    let expectation                                    = null;
    if (this.expectAsync) {
      camera.updateMatrixWorld();
      const e = camera.matrixWorld.elements;
      const axis = (k        )                           => {
        const l = Math.hypot(e[k], e[k + 1], e[k + 2]);
        return [e[k] / l, e[k + 1] / l, e[k + 2] / l];
      };
      const cam = {
        origin: [camera.position.x, camera.position.y, camera.position.z]                            ,
        right: axis(0),
        up: axis(4),
        back: axis(8),
        tanY: Math.tan((camera.fov * Math.PI) / 360),
        aspect: camera.aspect,
      };
      expectation = this.expectAsync(cam, this.width, this.height, this.maxDistance);
    } else {
      this.computeExpect(camera);
      if (!this.expect.length) return (this.last = 1);
    }
    const r = this.b.renderer;
    const scene = world.scene;
    const saved = { bg: scene.background, fog: scene.fog, sky: world.sky?.visible, grass: world.grass.visible };
    scene.background = this.black;
    scene.fog = null;
    if (world.sky) world.sky.visible = false;
    world.grass.visible = false;
    // Every ground mesh is drawn plain white, keeping its own clipping (the voxel impostor
    // has a hole), so the mask shows exactly what the frame shows.
    const swapped               = [];
    world.ground.traverse((o     ) => {
      if (!o.isMesh) return;
      swapped.push([o, o.material]);
      o.material = this.whiteFor(o.material);
    });
    r.setScissorTest(false);
    r.setRenderTarget(this.target);
    r.setViewport(0, 0, this.width, this.height);
    r.clear();
    r.render(scene, camera);
    // The read is issued now; the scene is restored before waiting on it, so a frame drawn
    // while a WebGPU read-back is in flight sees the normal scene.
    let pending                                    = null;
    let pixels                    = new Uint8Array(0);
    const flip = this.b.backend === "webgpu";
    if (flip) pending = r.readRenderTargetPixelsAsync(this.target, 0, 0, this.width, this.height);
    else {
      const buf = new Uint8Array(this.width * this.height * 4);
      r.readRenderTargetPixels(this.target, 0, 0, this.width, this.height, buf);
      pixels = buf;
    }
    r.setRenderTarget(null);
    scene.background = saved.bg;
    scene.fog = saved.fog;
    if (world.sky) world.sky.visible = saved.sky;
    world.grass.visible = saved.grass;
    for (const [o, m] of swapped) o.material = m;
    if (pending) pixels = await pending;
    let expect = this.expect.slice();
    if (expectation) {
      const mask = await expectation;
      expect = [];
      for (let k = 0; k < mask.length; k++) if (mask[k]) expect.push(k);
      if (!expect.length) return (this.last = 1);
    }
    const width = this.width;
    const height = this.height;
    // WebGPU rows run top to bottom and may be padded to 256 bytes.
    const rowBytes = pixels.length / height;
    let holes = 0;
    for (const k of expect) {
      const i = k % width;
      const j = (k / width) | 0;
      const row = flip ? height - 1 - j : j;
      if (pixels[row * rowBytes + i * 4]  < 128) holes++;
    }
    return (this.last = 1 - holes / expect.length);
  }
}

return { ThreeBackend, LadderView, GrassView, TerrainMeshView, ChunkView, VoxelView, CoverageProbe };
})();

__m["packages/lighting/src/index.ts"] = (() => {
                                                                                                          

                                                 

                            
              
              
                                
                    
 

/** Weather may dim the scene. Combat readability never drops below 0.5. */
function lightPlan(weather         , dynamicShadows         )            {
  const requested = weather === "storm" ? 0.35 : weather === "rain" ? 0.62 : 1;
  const key = Math.max(0.5, requested);
  return {
    key,
    fog: weather === "clear" ? 0.04 : weather === "rain" ? 0.18 : 0.28,
    shadows: dynamicShadows ? "dynamic" : "cached",
    readable: key >= 0.5,
  };
}

class LightingService                          {
           id = "lighting";
           dependencies = ["observability"]         ;
  weather          = "clear";
  dynamicShadows = false;
  plan            = lightPlan("clear", false);
          health                = { status: "starting" };
          metrics                 = {
    id: "lighting",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.4,
    invocations: 0,
  };

  async initialize()                {
    this.plan = lightPlan(this.weather, this.dynamicShadows);
    this.health = { status: "healthy" };
  }

  setWeather(weather         )       {
    this.weather = weather;
    this.plan = lightPlan(weather, this.dynamicShadows);
  }

  update(frame              )       {
    void frame;
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.02;
  }

  getHealth()                {
    return this.health;
  }

  getMetrics()                 {
    return { ...this.metrics };
  }

  async dispose()                {
    this.health = { status: "disposed" };
  }
}

return { lightPlan, LightingService };
})();

__m["packages/voxel/src/field.ts"] = (() => {
/**
 * Voxel field: the world as a signed density, described by plain data.
 *
 * OrigOath is a voxel game: ground can be dug, built on and tunnelled through, so a height
 * function is not enough. The field is positive inside solid ground and negative in air, and
 * close to a signed distance in world units near the surface, which keeps meshes smooth and
 * collision exact.
 *
 *   density = min(column height − y, caves)      then each edit in order:
 *     remove sphere:  min(d, |p − c| − r)
 *     add sphere:     max(d, r − |p − c|)
 *
 * Like SurfaceSpec, a VoxelSpec is serializable, so a Web Worker rebuilds the same field and
 * meshes bit-identical chunks. Collision (`solidAt`, `groundY`) reads the field itself, never
 * a mesh, so gameplay never depends on which level of detail happens to be drawn.
 */
const { makeSurface, hexToLinear } = __m["packages/terrain/src/surface.ts"];

                           
                                                                             
                
                                                
                
                                                                       
                   
                                                       
                   
 

                            
               
                        
                          
 

                            
            
            
            
            
                       
 

const DEFAULT_CAVES           = { scale: 34, width: 0.16, minDepth: 5, maxDepth: 40 };

const fract = (v        ) => v - Math.floor(v);
const smooth = (t        ) => t * t * (3 - 2 * t);

function hash3(x        , y        , z        , seed        )         {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ Math.imul(seed, 0x165667b1);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  h ^= h >>> 15;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

/** Smooth value noise in [−1, 1]. Deterministic for a seed. */
function noise3(x        , y        , z        , seed        )         {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const u = smooth(x - xi), v = smooth(y - yi), w = smooth(z - zi);
  const c000 = hash3(xi, yi, zi, seed), c100 = hash3(xi + 1, yi, zi, seed);
  const c010 = hash3(xi, yi + 1, zi, seed), c110 = hash3(xi + 1, yi + 1, zi, seed);
  const c001 = hash3(xi, yi, zi + 1, seed), c101 = hash3(xi + 1, yi, zi + 1, seed);
  const c011 = hash3(xi, yi + 1, zi + 1, seed), c111 = hash3(xi + 1, yi + 1, zi + 1, seed);
  const x00 = c000 + (c100 - c000) * u, x10 = c010 + (c110 - c010) * u;
  const x01 = c001 + (c101 - c001) * u, x11 = c011 + (c111 - c011) * u;
  const y0 = x00 + (x10 - x00) * v, y1 = x01 + (x11 - x01) * v;
  return y0 + (y1 - y0) * w;
}

                             
                  
                                                                                                  
                                       
                                                                          
                                                           
                                                        
                                                                              
                                                                                  
                                                                           
 

const clamp01 = (v        ) => (v < 0 ? 0 : v > 1 ? 1 : v);

function makeVoxelField(spec           )             {
  const surface = makeSurface(spec.surface ?? { seed: spec.seed });
  const caves = spec.caves === undefined ? DEFAULT_CAVES : spec.caves;
  const seed = spec.seed | 0;
  const dirt = hexToLinear("#6b4a35");
  const rock = hexToLinear("#5a5058");
  const deep = hexToLinear("#3d3542");

  const base = (x        , y        , z        , h        )         => {
    const ground = h - y;
    if (!caves || ground < 0.5) return ground;
    const depth = ground;
    if (depth > caves.maxDepth + 2) return ground;
    // Entrances: where this slow 2D noise is high, tunnels may reach the surface.
    const entrance = noise3(x / 90, 0.5, z / 90, seed + 7) > 0.45;
    const top = entrance ? 0 : caves.minDepth;
    const fade = clamp01((depth - top) / 3) * clamp01((caves.maxDepth - depth) / 3);
    if (fade <= 0) return ground;
    const s = 1 / caves.scale;
    const a = noise3(x * s, y * s * 1.6, z * s, seed + 101);
    const b = noise3(x * s + 31.7, y * s * 1.6, z * s - 12.3, seed + 211);
    const t = Math.sqrt(a * a + b * b);
    const tunnel = (t - caves.width * fade) * caves.scale * 0.6;
    return tunnel < ground ? tunnel : ground;
  };

  const color = (x        , y        , z        , h        )                           => {
    const depth = h - y;
    const top = surface.color(x, y, z);
    if (depth < 1.2) return top;
    const t = clamp01((depth - 1.2) / 4);
    const u = clamp01((depth - 8) / 20);
    const out                           = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      let c = top[i]  + (dirt[i]  - top[i] ) * t;
      c += (rock[i]  - c) * clamp01((depth - 4) / 6);
      c += (deep[i]  - c) * u;
      out[i] = c;
    }
    const n = fract(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453) * 0.06 - 0.03;
    return [Math.max(0, out[0] + n), Math.max(0, out[1] + n), Math.max(0, out[2] + n)];
  };

  const bounds = (x0        , z0        , x1        , z1        )                   => {
    const steps = 8;
    const dx = (x1 - x0) / steps, dz = (z1 - z0) / steps;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const h = surface.height(x0 + i * dx, z0 + j * dz);
        if (h < lo) lo = h;
        if (h > hi) hi = h;
      }
    }
    // Height changes at most ~1.5 units per unit: allow for peaks between samples.
    const margin = 1.5 * Math.max(dx, dz) * 0.75 + 1;
    return [lo - margin - (caves ? caves.maxDepth + 4 : 0), hi + margin];
  };

  return { spec, height: surface.height, base, color, bounds };
}

/** Apply edits (in order) to a density. Edits are CSG spheres. */
function applyEdits(d        , x        , y        , z        , edits                      )         {
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i] ;
    const dist = Math.sqrt((x - e.x) ** 2 + (y - e.y) ** 2 + (z - e.z) ** 2);
    if (e.op === "remove") {
      const v = dist - e.r;
      if (v < d) d = v;
    } else {
      const v = e.r - dist;
      if (v > d) d = v;
    }
  }
  return d;
}

/** Edits whose sphere touches an axis-aligned box (with a margin). */
function editsInBox(edits                      , min                          , max                          , margin = 0)              {
  return edits.filter(
    (e) =>
      e.x + e.r >= min[0] - margin && e.x - e.r <= max[0] + margin &&
      e.y + e.r >= min[1] - margin && e.y - e.r <= max[1] + margin &&
      e.z + e.r >= min[2] - margin && e.z - e.r <= max[2] + margin,
  );
}

/**
 * Authoritative collision queries. They read the field and every edit, so they are exact
 * at once after an edit, whatever mesh is on screen.
 */
class VoxelCollision {
           field            ;
  edits                      ;

  constructor(field            , edits                       = []) {
    this.field = field;
    this.edits = edits;
  }

  density(x        , y        , z        )         {
    const h = this.field.height(x, z);
    return applyEdits(this.field.base(x, y, z, h), x, y, z, editsInBox(this.edits, [x, y, z], [x, y, z]));
  }

  solidAt(x        , y        , z        )          {
    return this.density(x, y, z) > 0;
  }

  /** Highest solid surface below `fromY` in this column (to 0.05 units), or null if none. */
  groundY(x        , z        , fromY         )                {
    const h = this.field.height(x, z);
    let top = fromY ?? h + 2 + this.edits.reduce((m, e) => (e.op === "add" ? Math.max(m, e.y + e.r - h) : m), 0);
    const bottom = h - 80;
    let prev = this.density(x, top, z);
    if (prev > 0) return null; // starting inside solid ground: no ground below to stand on
    for (let y = top - 0.5; y >= bottom; y -= 0.5) {
      const d = this.density(x, y, z);
      if (d > 0) {
        let lo = y, hi = y + 0.5;
        for (let i = 0; i < 4; i++) {
          const mid = (lo + hi) / 2;
          if (this.density(x, mid, z) > 0) lo = mid;
          else hi = mid;
        }
        return (lo + hi) / 2;
      }
      prev = d;
      top = y;
    }
    void prev;
    return null;
  }

  /** First solid hit along a ray within maxDistance, or null. Steps at most `step` units. */
  raycast(ox        , oy        , oz        , dx        , dy        , dz        , maxDistance        , step = 1)                {
    let t = 0;
    while (t < maxDistance) {
      const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
      const d = this.density(x, y, z);
      if (d > 0) return t;
      // The density is close to a distance near the surface; far above it, move faster.
      t += Math.max(step * 0.5, Math.min(-d * 0.6, step * 8));
    }
    return null;
  }
}

/**
 * The ground's top surface with digs applied, as a height function for coverage
 * expectations. Away from digs it is the field's own height; within a dig's footprint it is
 * the collision ground of that column, never above the original surface. Builds are left out
 * on purpose: they are optional detail a coarse level may not show, and a ray that would
 * hit one ends on ground behind it anyway. Digs are indexed by 4 m cells, so a lookup far
 * from any dig costs one map probe.
 */
function editedHeight(field            , edits                      )                                   {
  const digs = edits.filter((e) => e.op === "remove");
  if (!digs.length) return field.height;
  const CELL = 4;
  const key = (cx        , cz        ) => (cx + 32768) * 65536 + (cz + 32768);
  const cells = new Map                     ();
  for (const e of digs) {
    for (let cx = Math.floor((e.x - e.r) / CELL); cx <= Math.floor((e.x + e.r) / CELL); cx++)
      for (let cz = Math.floor((e.z - e.r) / CELL); cz <= Math.floor((e.z + e.r) / CELL); cz++) {
        const k = key(cx, cz);
        const list = cells.get(k);
        if (list) list.push(e);
        else cells.set(k, [e]);
      }
  }
  const col = new VoxelCollision(field, digs);
  return (x        , z        ) => {
    const near = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    const h = field.height(x, z);
    if (!near || !near.some((e) => Math.hypot(x - e.x, z - e.z) < e.r)) return h;
    return Math.min(h, col.groundY(x, z, h + 0.5) ?? h - 80);
  };
}

/**
 * Does a ray hit the ground within maxDistance? Used as the expectation for pixel coverage:
 * a ray that must hit land but shows sky is a hole. With the unedited height, caves and digs
 * do not change the answer while the camera is above them, because a ray that enters one
 * still ends on ground. A camera inside a dug pit needs the edited height (editedHeight):
 * from below the original surface every ray would count as a hit, sky included.
 */
function heightRayHits(
  height                                  ,
  ox        , oy        , oz        ,
  dx        , dy        , dz        ,
  maxDistance        ,
)          {
  let t = 0.5;
  while (t < maxDistance) {
    const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
    const above = y - height(x, z);
    if (above <= 0) return true;
    // Slopes stay under ~1.5, so the surface is at least above/1.6 away.
    t += Math.max(0.75, above * 0.6);
  }
  return false;
}

/** A perspective camera as plain numbers: position, right/up/back axes, tan(fovY/2), aspect. */
                            
                                   
                                  
                               
                                 
               
                 
 

/**
 * Which pixels of a width × height grid must show ground (1) within maxDistance, row 0 at
 * the bottom (the order WebGL reads pixels). Pure, so a worker can compute it.
 */
function expectedGroundMask(height                                  , cam           , width        , rows        , maxDistance        )             {
  const out = new Uint8Array(width * rows);
  const [ox, oy, oz] = cam.origin;
  for (let j = 0; j < rows; j++) {
    const v = (((j + 0.5) / rows) * 2 - 1) * cam.tanY;
    for (let i = 0; i < width; i++) {
      const u = (((i + 0.5) / width) * 2 - 1) * cam.tanY * cam.aspect;
      let dx = cam.right[0] * u + cam.up[0] * v - cam.back[0];
      let dy = cam.right[1] * u + cam.up[1] * v - cam.back[1];
      let dz = cam.right[2] * u + cam.up[2] * v - cam.back[2];
      const l = Math.hypot(dx, dy, dz);
      dx /= l;
      dy /= l;
      dz /= l;
      if (heightRayHits(height, ox, oy, oz, dx, dy, dz, maxDistance)) out[j * width + i] = 1;
    }
  }
  return out;
}

return { DEFAULT_CAVES, noise3, makeVoxelField, applyEdits, editsInBox, VoxelCollision, editedHeight, heightRayHits, expectedGroundMask };
})();

__m["packages/voxel/src/mesh.ts"] = (() => {
/**
 * Surface-nets meshing of one voxel chunk.
 *
 * A chunk is `cells` voxels per side at voxel size `voxel`, with its corner at
 * (cx, cy, cz) × cells × voxel. Samples run one voxel past each face, so every chunk's mesh
 * overlaps its neighbours by one voxel. Neighbours at the same level produce identical
 * triangles in the overlap; at a change of level the overlap covers the seam, so no sky
 * shows through between chunks of different detail.
 *
 * The work is resumable: `step(deadline)` samples the field in slabs and stops when the
 * deadline passes, so the main-thread fallback can build a chunk across several frames
 * inside its budget. A worker simply runs it to the end. Both produce identical arrays.
 */
const { applyEdits, editsInBox, makeVoxelField } = __m["packages/voxel/src/field.ts"];

                           
                
             
             
             
 

                            
                          
                        
                       
                       
                                                          
                
 

                                                
                
                
 

const clock = () => (globalThis.performance ? performance.now() : Date.now());

const fields = new Map                    ();
/** One field per spec, shared by every chunk built on this thread. */
function fieldFor(spec           )             {
  const key = JSON.stringify(spec);
  let f = fields.get(key);
  if (!f) {
    f = makeVoxelField(spec);
    fields.set(key, f);
  }
  return f;
}

function chunkOrigin(c              )                           {
  const size = c.cells * c.voxel;
  return [c.cx * size, c.cy * size, c.cz * size];
}

class ChunkMesher {
           job              ;
          field            ;
          edits             ;
          n        ; // samples per side
          d              ;
          h              ;
          k = 0; // next slab
          waits = 0;
          signs = 0; // bit 1: saw solid, bit 2: saw air
  /** Running estimate of the meshing pass, which is not split: it starts only if it fits. */
  static meshEstimateMs = 0.4;
  result                   = null;
  sampleMs = 0;
  meshMs = 0;

  constructor(field            , job              , edits                      ) {
    this.field = field;
    this.job = job;
    const [ox, oy, oz] = chunkOrigin(job);
    const span = job.cells * job.voxel;
    this.edits = editsInBox(edits, [ox, oy, oz], [ox + span, oy + span, oz + span], 2 * job.voxel);
    this.n = job.cells + 3;
    this.d = new Float32Array(this.n * this.n * this.n);
    this.h = new Float32Array(this.n * this.n);
  }

  get done()          {
    return this.result !== null;
  }

  /** Work until `deadline` (a performance.now() time). Returns true when the mesh is ready. */
  step(deadline = Infinity)          {
    if (this.result) return true;
    const { n, d, h, job, field, edits } = this;
    const [ox, oy, oz] = chunkOrigin(job);
    const v = job.voxel;
    const t0 = clock();
    if (this.k === 0) {
      for (let k = 0; k < n; k++) {
        for (let i = 0; i < n; i++) h[k * n + i] = field.height(ox + (i - 1) * v, oz + (k - 1) * v);
      }
    }
    while (this.k < n) {
      const k = this.k++;
      const z = oz + (k - 1) * v;
      for (let j = 0; j < n; j++) {
        const y = oy + (j - 1) * v;
        for (let i = 0; i < n; i++) {
          const x = ox + (i - 1) * v;
          let s = field.base(x, y, z, h[k * n + i] );
          if (edits.length) s = applyEdits(s, x, y, z, edits);
          d[(k * n + j) * n + i] = s;
          this.signs |= s > 0 ? 1 : 2;
        }
      }
      if (clock() >= deadline) break;
    }
    this.sampleMs += clock() - t0;
    if (this.k < n) return false;
    // Wait at most one call for a frame with room; a pass larger than the whole budget runs anyway.
    if (deadline !== Infinity && clock() + ChunkMesher.meshEstimateMs > deadline && this.waits++ < 1) return false;
    const t1 = clock();
    this.result = this.signs === 3 ? this.mesh() : { positions: new Float32Array(0), normals: new Float32Array(0), colors: new Float32Array(0), indices: new Uint32Array(0), count: 0 };
    this.meshMs = clock() - t1;
    if (this.signs === 3) ChunkMesher.meshEstimateMs = ChunkMesher.meshEstimateMs * 0.9 + this.meshMs * 0.1;
    return true;
  }

          mesh()            {
    const { n, d, job, field } = this;
    const [ox, oy, oz] = chunkOrigin(job);
    const v = job.voxel;
    const at = (i        , j        , k        ) => d[(k * n + j) * n + i] ;
    const cellsPerSide = n - 1; // cells from sample index 0..n-2
    const vertexOf = new Int32Array(cellsPerSide * cellsPerSide * cellsPerSide).fill(-1);
    const pos           = [];
    const nor           = [];
    const col           = [];
    const corner = new Float32Array(8);
    for (let k = 0; k < cellsPerSide; k++) {
      for (let j = 0; j < cellsPerSide; j++) {
        for (let i = 0; i < cellsPerSide; i++) {
          let mask = 0;
          for (let c = 0; c < 8; c++) {
            const s = at(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1));
            corner[c] = s;
            if (s > 0) mask |= 1 << c;
          }
          if (mask === 0 || mask === 255) continue;
          // Average of the zero crossings on the cell's twelve edges.
          let sx = 0, sy = 0, sz = 0, count = 0;
          for (let a = 0; a < 8; a++) {
            for (const bit of [1, 2, 4]) {
              const b = a | bit;
              if (b === a) continue;
              const da = corner[a] , db = corner[b] ;
              if (da > 0 === db > 0) continue;
              const t = da / (da - db);
              const ax = a & 1, ay = (a >> 1) & 1, az = (a >> 2) & 1;
              sx += ax + (bit === 1 ? t : 0);
              sy += ay + (bit === 2 ? t : 0);
              sz += az + (bit === 4 ? t : 0);
              count++;
            }
          }
          const lx = sx / count, ly = sy / count, lz = sz / count;
          // Gradient of the trilinear density at the vertex; the outward normal is −∇d.
          const c0 = corner;
          const gx = (1 - ly) * (1 - lz) * (c0[1]  - c0[0] ) + ly * (1 - lz) * (c0[3]  - c0[2] ) + (1 - ly) * lz * (c0[5]  - c0[4] ) + ly * lz * (c0[7]  - c0[6] );
          const gy = (1 - lx) * (1 - lz) * (c0[2]  - c0[0] ) + lx * (1 - lz) * (c0[3]  - c0[1] ) + (1 - lx) * lz * (c0[6]  - c0[4] ) + lx * lz * (c0[7]  - c0[5] );
          const gz = (1 - lx) * (1 - ly) * (c0[4]  - c0[0] ) + lx * (1 - ly) * (c0[5]  - c0[1] ) + (1 - lx) * ly * (c0[6]  - c0[2] ) + lx * ly * (c0[7]  - c0[3] );
          const gl = Math.hypot(gx, gy, gz) || 1;
          const x = ox + (i - 1 + lx) * v, y = oy + (j - 1 + ly) * v, z = oz + (k - 1 + lz) * v;
          vertexOf[(k * cellsPerSide + j) * cellsPerSide + i] = pos.length / 3;
          pos.push(x, y, z);
          nor.push(-gx / gl, -gy / gl, -gz / gl);
          const [r, g, b] = field.color(x, y, z, field.height(x, z));
          col.push(r, g, b);
        }
      }
    }
    const idx           = [];
    const cell = (i        , j        , k        ) => vertexOf[(k * cellsPerSide + j) * cellsPerSide + i] ;
    const quad = (a        , b        , c        , e        , solidLow         , axis           ) => {
      if (a < 0 || b < 0 || c < 0 || e < 0) return;
      // Wind so the face points from solid to air along the edge's axis.
      const p = pos;
      const ux = p[b * 3]  - p[a * 3] , uy = p[b * 3 + 1]  - p[a * 3 + 1] , uz = p[b * 3 + 2]  - p[a * 3 + 2] ;
      const wx = p[c * 3]  - p[a * 3] , wy = p[c * 3 + 1]  - p[a * 3 + 1] , wz = p[c * 3 + 2]  - p[a * 3 + 2] ;
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const along = axis === 0 ? nx : axis === 1 ? ny : nz;
      const flip = solidLow ? along < 0 : along > 0;
      if (flip) idx.push(a, c, b, a, e, c);
      else idx.push(a, b, c, a, c, e);
    };
    // Edges between samples (i, j, k) and the next sample along each axis. The four cells
    // around an edge share it; one quad joins their vertices.
    for (let k = 1; k < cellsPerSide; k++) {
      for (let j = 1; j < cellsPerSide; j++) {
        for (let i = 0; i < cellsPerSide; i++) {
          const s0 = at(i, j, k), s1 = at(i + 1, j, k);
          if (s0 > 0 !== s1 > 0) quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k), s0 > 0, 0);
        }
      }
    }
    for (let k = 1; k < cellsPerSide; k++) {
      for (let j = 0; j < cellsPerSide; j++) {
        for (let i = 1; i < cellsPerSide; i++) {
          const s0 = at(i, j, k), s1 = at(i, j + 1, k);
          if (s0 > 0 !== s1 > 0) quad(cell(i - 1, j, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i - 1, j, k), s0 > 0, 1);
        }
      }
    }
    for (let k = 0; k < cellsPerSide; k++) {
      for (let j = 1; j < cellsPerSide; j++) {
        for (let i = 1; i < cellsPerSide; i++) {
          const s0 = at(i, j, k), s1 = at(i, j, k + 1);
          if (s0 > 0 !== s1 > 0) quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k), s0 > 0, 2);
        }
      }
    }
    return {
      positions: new Float32Array(pos),
      normals: new Float32Array(nor),
      colors: new Float32Array(col),
      indices: new Uint32Array(idx),
      count: pos.length / 3,
    };
  }
}

/** Build a chunk to completion (worker path, tests). */
function meshChunk(spec           , job              , edits                      )                             {
  const t0 = clock();
  const m = new ChunkMesher(fieldFor(spec), job, edits);
  m.step();
  return { ...m.result , ms: clock() - t0 };
}

return { fieldFor, chunkOrigin, ChunkMesher, meshChunk };
})();

__m["packages/voxel/src/world.ts"] = (() => {
/**
 * VoxelWorld: a voxel clipmap that applies the horizon-ladder rules to chunks.
 *
 * Levels 0..levels−1. Level L has voxels of baseVoxel × 2^L and chunks of `cells` voxels, and
 * wants the chunks within `radius` chunks of the traveler (horizontally) whose height range
 * can hold the surface. Rules, the same ones that keep the heightfield horizon whole:
 *
 *  1. Coarsest first. A chunk whose area nothing covers yet is built before anything else,
 *     coarse levels before fine ones, so the distance is never blank.
 *  2. Swap only when complete. A coarse chunk is hidden only when every child that holds
 *     surface is built. A chunk that leaves its level's range stays drawn until the coarser
 *     chunk over it is built. The top level moves as a whole: its old region stays until
 *     the new one is complete.
 *  3. Edits never open a hole. An edited chunk keeps its old mesh on screen until the new
 *     one is built. Collision reads the field directly (VoxelCollision) and is exact at once.
 *  4. Budgeted. On the main thread, meshing runs in slabs inside a per-frame time budget.
 *     With a worker builder, whole chunks are meshed elsewhere and only integrated here.
 *     If the workers fail, their chunks are built on the main thread instead.
 *
 * Beyond the top level, a horizon impostor (a HorizonLadder over the field's column height)
 * draws the far distance; `coverSquare()` is the region the voxel levels cover, where the
 * impostor is not drawn.
 */
const { editsInBox } = __m["packages/voxel/src/field.ts"];
const { ChunkMesher, fieldFor } = __m["packages/voxel/src/mesh.ts"];

                                                     
                  
                     
                  
 

                                                                   
                  
             
 

/** Builds whole chunks elsewhere (packages/workers). */
                               
                            
                            
                                                      
                                
                                                 
                            
                                                       
 

                                    
                  
                  
                 
                     
                  
                         
                                                                                           
                                                          
 

                              
                                             
             
                                                  
                       
 

                                                  
              
                         
                                                                    
                  
               
                                                           
                   
                   
                   
                               
                          
                                                                      
                    
 

                             
                  
                
                  
                    
                                                                              
                      
                
                    
                         
                   
                 
 

const clock = () => (globalThis.performance ? performance.now() : Date.now());
const chunkKey = (level        , cx        , cy        , cz        ) => `${level}:${cx}:${cy}:${cz}`;

                 
             
            
            
            
 

class VoxelWorld {
           spec           ;
           levels        ;
           cells        ;
           baseVoxel        ;
           radius        ;
  builder               ;
  attention                                              ;
           chunks = new Map                    ();
  edits              = [];
  editVersion = 0;
           stats             = { desired: 0, ready: 0, visible: 0, uncovered: 0, missingNear: 0, stale: 0, builtMain: 0, builtOffThread: 0, inflight: 0, lastMs: 0 };
          field;
          columnBounds = new Map                          ();
          focus        = { id: "traveler", x: 0, y: 0, z: 0 };
          prepared = new Map               ();
          topRegion                          = null;
          want = new Map                      ();
          wantSig = "";
          wantedColumns = new Set        ();
  /**
   * Finest level drawn away from protected points (0 = all detail). Optional detail: a
   * coarser level still covers everything, so the ground stays complete.
   */
  minLevel = 0;
  /** Points whose surroundings keep every level (player, targets), radius in world units. */
  protect                                        = [];
          dirty = true;

  constructor(options                   ) {
    this.spec = options.spec;
    this.levels = options.levels ?? 5;
    this.cells = options.cells ?? 16;
    this.baseVoxel = options.baseVoxel ?? 1;
    this.radius = options.radius ?? 2;
    this.builder = options.builder;
    this.attention = options.attention;
    this.field = fieldFor(this.spec);
  }

  voxel(level        )         {
    return this.baseVoxel * 2 ** level;
  }

  chunkSize(level        )         {
    return this.cells * this.voxel(level);
  }

  /** [x0, z0, x1, z1] the voxel levels cover completely, or null before the top level is built. */
  coverSquare()                                          {
    if (!this.topRegion) return null;
    const s = this.chunkSize(this.levels - 1);
    const [cx, cz] = this.topRegion;
    return [(cx - this.radius) * s, (cz - this.radius) * s, (cx + this.radius + 1) * s, (cz + this.radius + 1) * s];
  }

          bounds(level        , cx        , cz        )                   {
    const k = `${level}:${cx}:${cz}`;
    let b = this.columnBounds.get(k);
    if (!b) {
      const s = this.chunkSize(level);
      const v = this.voxel(level);
      b = this.field.bounds(cx * s - v, cz * s - v, (cx + 1) * s + v, (cz + 1) * s + v);
      this.columnBounds.set(k, b);
      if (this.columnBounds.size > 20000) this.columnBounds.clear();
    }
    let [lo, hi] = b;
    if (this.edits.length) {
      const s = this.chunkSize(level);
      for (const e of editsInBox(this.edits, [cx * s, -1e9, cz * s], [(cx + 1) * s, 1e9, (cz + 1) * s])) {
        if (e.op === "add") hi = Math.max(hi, e.y + e.r);
        else lo = Math.min(lo, e.y - e.r);
      }
    }
    return [lo, hi];
  }

  /**
   * Chunk range [cx0, cx1, cz0, cz1] a level covers around a focus. The top level covers
   * ±radius chunks. Every finer level covers exactly the children of the 3 × 3 parent chunks
   * around the focus, so levels nest on chunk boundaries: a coarse chunk is either fully
   * replaced by its children or not at all, and the levels form clean rings.
   */
  region(level        , f                          )                                   {
    const top = this.levels - 1;
    if (level === top) {
      const s = this.chunkSize(top);
      const cx = Math.floor(f.x / s), cz = Math.floor(f.z / s);
      return [cx - this.radius, cx + this.radius, cz - this.radius, cz + this.radius];
    }
    const s = this.chunkSize(level + 1);
    const px = Math.floor(f.x / s), pz = Math.floor(f.z / s);
    return [2 * (px - 1), 2 * (px + 1) + 1, 2 * (pz - 1), 2 * (pz + 1) + 1];
  }

  /** Chunk keys a focus point wants at a level. */
          wanted(level        , f       , out                           )       {
    const s = this.chunkSize(level);
    const [x0, x1, z0, z1] = this.region(level, f);
    const v = this.voxel(level);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        // Below minLevel, fine detail is kept only around protected points (the player,
        // targets): the periphery is reduced first.
        if (level < this.minLevel && !this.protects(cx * s, cz * s, (cx + 1) * s, (cz + 1) * s)) continue;
        this.wantedColumns.add(`${level}:${cx}:${cz}`);
        const [lo, hi] = this.bounds(level, cx, cz);
        const y0 = Math.floor((lo - v) / s), y1 = Math.floor((hi + v) / s);
        for (let cy = y0; cy <= y1; cy++) out.set(chunkKey(level, cx, cy, cz), { level, cx, cy, cz, cells: this.cells, voxel: v });
      }
    }
  }

  /** The finest level wanted around a chunk's position (0 near protected points). */
          minLevelNear(c              )         {
    if (this.minLevel === 0) return 0;
    const s = this.chunkSize(c.level);
    return this.protects(c.cx * s, c.cz * s, (c.cx + 1) * s, (c.cz + 1) * s) ? 0 : this.minLevel;
  }

          protects(x0        , z0        , x1        , z1        )          {
    for (const p of this.protect) {
      const dx = Math.max(x0 - p.x, 0, p.x - x1), dz = Math.max(z0 - p.z, 0, p.z - z1);
      if (dx * dx + dz * dz <= p.r * p.r) return true;
    }
    return false;
  }

          inRegion(level        , f                          , cx        , cz        )          {
    const [x0, x1, z0, z1] = this.region(level, f);
    return cx >= x0 && cx <= x1 && cz >= z0 && cz <= z1;
  }

  /** Something else draws this chunk's area: a built coarser chunk, or the horizon impostor. */
          covered(c              )          {
    if (this.ancestorHasMesh(c)) return true;
    const sq = this.coverSquare();
    const s = this.chunkSize(c.level);
    // The impostor is drawn everywhere outside the cover square.
    return !sq || (c.cx + 1) * s <= sq[0] || c.cx * s >= sq[2] || (c.cz + 1) * s <= sq[1] || c.cz * s >= sq[3];
  }

          ancestorHasMesh(c              )          {
    let { level, cx, cy, cz } = c;
    while (level < this.levels - 1) {
      level++;
      cx = Math.floor(cx / 2);
      cy = Math.floor(cy / 2);
      cz = Math.floor(cz / 2);
      const p = this.chunks.get(chunkKey(level, cx, cy, cz));
      if (p?.mesh) return true;
    }
    return false;
  }

  /** Start preparing an area before the traveler gets there (teleport, boss arena, city). */
  prepare(id        , x        , y        , z        )       {
    this.prepared.set(id, { id, x, y, z });
    this.dirty = true;
  }

  cancelPrepare(id        )       {
    this.prepared.delete(id);
    this.dirty = true;
  }

  /** Share of the chunks an area wants that are built (1 = ready to arrive). */
  readiness(x        , y        , z        )         {
    const want = new Map                      ();
    for (let l = 0; l < this.levels; l++) this.wanted(l, { id: "probe", x, y, z }, want);
    let ok = 0;
    for (const k of want.keys()) {
      const c = this.chunks.get(k);
      if (c?.mesh && c.version >= c.want) ok++;
    }
    return want.size ? ok / want.size : 1;
  }

  /** Dig (remove) or build (add) a sphere. Chunks it touches rebuild; their old meshes stay until then. */
  edit(e           )         {
    this.edits = [...this.edits, { ...e }];
    this.editVersion++;
    for (const c of this.chunks.values()) {
      const s = this.chunkSize(c.level);
      const v = c.voxel * 2;
      if (
        e.x + e.r >= c.cx * s - v && e.x - e.r <= (c.cx + 1) * s + v &&
        e.y + e.r >= c.cy * s - v && e.y - e.r <= (c.cy + 1) * s + v &&
        e.z + e.r >= c.cz * s - v && e.z - e.r <= (c.cz + 1) * s + v
      ) {
        c.want = this.editVersion;
        c.building = null;
      }
    }
    return this.editVersion;
  }

          job(c            )                {
    const s = this.chunkSize(c.level);
    const m = 2 * c.voxel;
    const edits = editsInBox(this.edits, [c.cx * s - m, c.cy * s - m, c.cz * s - m], [(c.cx + 1) * s + m, (c.cy + 1) * s + m, (c.cz + 1) * s + m]);
    return { spec: this.spec, edits, version: c.want, level: c.level, cx: c.cx, cy: c.cy, cz: c.cz, cells: c.cells, voxel: c.voxel };
  }

          install(c            , mesh           , version        )       {
    if (version < c.version) return;
    c.mesh = mesh;
    c.version = version;
    c.revision++;
  }

  /** Advance streaming for a traveler at (x, y, z). Returns chunks whose mesh changed. */
  update(x        , y        , z        , budget              = { ms: 1.5 })         {
    const t0 = clock();
    const deadline = t0 + budget.ms;
    this.focus = { id: "traveler", x, y, z };
    const top = this.levels - 1;

    // 1. What every focus wants.
    // The wanted set changes only when a region moves, an edit lands or a preparation
    // starts or ends, so it is rebuilt only then.
    const foci = [this.focus, ...this.prepared.values()];
    let sig = `${this.editVersion}|${this.minLevel}`;
    if (this.minLevel > 0) for (const p of this.protect) sig += `|p${Math.floor(p.x / this.chunkSize(0))},${Math.floor(p.z / this.chunkSize(0))},${p.r}`;
    for (const f of foci) for (let l = top; l >= 0; l--) sig += `|${this.region(l, f).join(",")}`;
    let dirty = this.dirty;
    if (sig !== this.wantSig) {
      dirty = true;
      this.wantSig = sig;
      this.want = new Map();
      this.wantedColumns = new Set();
      for (let l = top; l >= 0; l--) for (const f of foci) this.wanted(l, f, this.want);
    }
    const want = this.want;
    for (const c of this.chunks.values()) c.desired = false;
    for (const [k, spec] of want) {
      let c = this.chunks.get(k);
      if (!c) {
        c = { ...spec, key: k, mesh: null, version: -1, want: this.editVersion, revision: 0, desired: true, visible: false, building: null, buildingVersion: -1, requested: -1, mainOnly: false };
        this.chunks.set(k, c);
      }
      c.desired = true;
    }

    // 2. Integrate finished off-thread builds; take back failed ones.
    let changed = 0;
    if (this.builder) {
      for (const r of this.builder.collect()) {
        const c = this.chunks.get(chunkKey(r.level, r.cx, r.cy, r.cz));
        if (!c) continue;
        if (c.requested === r.version) c.requested = -1;
        if (r.version >= c.version) {
          this.install(c, r, r.version);
          this.stats.builtOffThread++;
          changed++;
        }
      }
      for (const j of this.builder.failed()) {
        const c = this.chunks.get(chunkKey(j.level, j.cx, j.cy, j.cz));
        if (c && c.requested === j.version) {
          c.requested = -1;
          // A chunk a worker could not build is built here instead, inside the budget.
          c.mainOnly = true;
        }
      }
    }

    // 3. The top level moves as a whole: adopt the new region only when it is complete.
    const sTop = this.chunkSize(top);
    const region                   = [Math.floor(x / sTop), Math.floor(z / sTop)];
    let topComplete = true;
    for (const [k, spec] of want) {
      if (spec.level !== top || !this.inRegion(top, this.focus, spec.cx, spec.cz)) continue;
      if (!this.chunks.get(k) .mesh) {
        topComplete = false;
        break;
      }
    }
    if (topComplete && (!this.topRegion || this.topRegion[0] !== region[0] || this.topRegion[1] !== region[1])) {
      this.topRegion = region;
      dirty = true;
    }

    // 4. Drop chunks nothing needs: not wanted, and covered by a coarser built chunk (or, at
    //    the top, outside the region the impostor is cut out of).
    for (const [k, c] of this.chunks) {
      if (c.desired) continue;
      let drop         ;
      if (c.level === top) {
        const tr = this.topRegion;
        drop = !tr || Math.abs(c.cx - tr[0]) > this.radius || Math.abs(c.cz - tr[1]) > this.radius;
      } else drop = !c.mesh || this.ancestorHasMesh(c);
      if (drop) {
        this.chunks.delete(k);
        dirty = true;
      }
    }

    // 5. Build: uncovered areas coarse-first, then nearest (weighted by attention), and
    //    edited chunks near the traveler before far ones.
    const todo                                 = [];
    for (const c of this.chunks.values()) {
      if (!c.desired || (c.mesh && c.version >= c.want)) continue;
      const s = this.chunkSize(c.level);
      const mx = (c.cx + 0.5) * s, my = (c.cy + 0.5) * s, mz = (c.cz + 0.5) * s;
      let dist = Infinity;
      for (const f of foci) {
        const d = Math.hypot(mx - f.x, my - f.y, mz - f.z) / s + (f === this.focus ? 0 : 4);
        if (d < dist) dist = d;
      }
      // Build order ignores the impostor: voxel chunks with nothing coarser built go first.
      const uncovered = !c.mesh && !this.ancestorHasMesh(c);
      const weight = this.attention ? Math.max(0.05, this.attention(mx, my, mz)) : 1;
      const p = uncovered ? -1e6 + (top - c.level) * 1e4 + dist : dist / weight + (c.mesh ? 0.5 : 0);
      todo.push({ c, p });
    }
    todo.sort((a, b) => a.p - b.p);

    const offThread = this.builder?.healthy ?? false;
    if (offThread) {
      const cap = budget.maxInFlight ?? 6;
      let inflight = this.builder .inflight;
      for (const { c, p } of todo) {
        if (inflight >= cap) break;
        if (c.mainOnly || c.requested === c.want) continue;
        this.builder .request(this.job(c), p);
        c.requested = c.want;
        inflight++;
      }
    }
    for (const { c } of todo) {
      if (offThread && !c.mainOnly) continue;
      if (clock() >= deadline) break;
      if (!c.building || c.buildingVersion !== c.want) {
        c.building = new ChunkMesher(this.field, c, this.job(c).edits);
        c.buildingVersion = c.want;
      }
      if (c.building.step(deadline)) {
        this.install(c, c.building.result , c.buildingVersion);
        c.building = null;
        this.stats.builtMain++;
        changed++;
      }
    }

    if (changed) dirty = true;
    this.dirty = false;
    if (!dirty) {
      this.stats.lastMs = clock() - t0;
      return 0;
    }
    // 6. Visibility: a chunk is hidden only when every child that holds surface is built
    //    and the children's level covers its whole footprint.
    for (const c of this.chunks.values()) {
      if (!c.mesh) {
        c.visible = false;
        continue;
      }
      c.visible = !(c.desired && c.level > 0 && this.childrenCover(c, want));
    }

    // 7. Stats.
    let ready = 0, visible = 0, uncovered = 0, missingNear = 0, stale = 0;
    for (const [k, spec] of want) {
      const c = this.chunks.get(k) ;
      if (c.mesh) ready++;
      if (c.mesh && c.version < c.want) stale++;
      if (!c.mesh && !this.covered(c)) {
        uncovered++;
        if (spec.level === this.minLevelNear(spec) && this.inRegion(spec.level, this.focus, spec.cx, spec.cz)) missingNear++;
      }
    }
    for (const c of this.chunks.values()) if (c.visible) visible++;
    Object.assign(this.stats, { desired: want.size, ready, visible, uncovered, missingNear, stale, inflight: this.builder?.inflight ?? 0, lastMs: clock() - t0 });
    return changed;
  }

          childrenCover(c            , want                           )          {
    const l = c.level - 1;
    for (let dz = 0; dz < 2; dz++) {
      for (let dx = 0; dx < 2; dx++) {
        const cx = c.cx * 2 + dx, cz = c.cz * 2 + dz;
        if (!this.wantedColumns.has(`${l}:${cx}:${cz}`)) return false;
        for (let dy = 0; dy < 2; dy++) {
          const k = chunkKey(l, cx, c.cy * 2 + dy, cz);
          if (!want.has(k)) continue;
          if (!this.chunks.get(k)?.mesh) return false;
        }
      }
    }
    return true;
  }

  /** Visible chunk meshes, for renderers. */
  drawn()               {
    const out               = [];
    for (const c of this.chunks.values()) if (c.visible) out.push(c);
    return out;
  }
}

return { chunkKey, VoxelWorld };
})();

__m["packages/voxel/src/baseline.ts"] = (() => {
/**
 * The usual voxel streaming pattern, kept only as a benchmark baseline.
 *
 * One level of detail, chunks within a fixed view distance, nearest first, unloaded as soon
 * as they leave the view distance, and an edited chunk's mesh is thrown away and rebuilt.
 * It uses the same mesher and the same per-frame budget as VoxelWorld, so the difference
 * on screen comes from the streaming rules alone: blank distance beyond the view distance,
 * holes ahead of a moving traveler, and a flash of missing ground after each edit.
 */
const { editsInBox } = __m["packages/voxel/src/field.ts"];
const { ChunkMesher, fieldFor } = __m["packages/voxel/src/mesh.ts"];
const { chunkKey } = __m["packages/voxel/src/world.ts"];

class TypicalVoxelStreamer {
           spec           ;
           cells        ;
           voxel        ;
           viewChunks        ;
  builder               ;
           chunks = new Map                    ();
  edits              = [];
  editVersion = 0;
           stats = { desired: 0, ready: 0, missingNear: 0, lastMs: 0 };
          field;
          bounds = new Map                          ();

  constructor(options                                                                                                  ) {
    this.spec = options.spec;
    this.cells = options.cells ?? 16;
    this.voxel = options.voxel ?? 2;
    this.viewChunks = options.viewChunks ?? 8;
    this.builder = options.builder;
    this.field = fieldFor(this.spec);
  }

  get size()         {
    return this.cells * this.voxel;
  }

  edit(e           )       {
    this.edits = [...this.edits, { ...e }];
    this.editVersion++;
    const s = this.size;
    for (const [k, c] of this.chunks) {
      if (editsInBox([e], [c.cx * s, c.cy * s, c.cz * s], [(c.cx + 1) * s, (c.cy + 1) * s, (c.cz + 1) * s], 2 * this.voxel).length) {
        // The usual pattern: discard the mesh and rebuild from scratch.
        this.chunks.delete(k);
      }
    }
  }

  update(x        , _y        , z        , budget              = { ms: 1.5 })       {
    const t0 = performance.now();
    const deadline = t0 + budget.ms;
    const s = this.size;
    const v = this.voxel;
    const cx0 = Math.floor(x / s), cz0 = Math.floor(z / s);
    const r = this.viewChunks;
    const want = new Set        ();
    const todo                                                                 = [];
    for (let cz = cz0 - r; cz <= cz0 + r; cz++) {
      for (let cx = cx0 - r; cx <= cx0 + r; cx++) {
        if ((cx - cx0) ** 2 + (cz - cz0) ** 2 > r * r) continue;
        const bk = `${cx}:${cz}`;
        let b = this.bounds.get(bk);
        if (!b) this.bounds.set(bk, (b = this.field.bounds(cx * s - v, cz * s - v, (cx + 1) * s + v, (cz + 1) * s + v)));
        let [lo, hi] = b;
        for (const e of editsInBox(this.edits, [cx * s, -1e9, cz * s], [(cx + 1) * s, 1e9, (cz + 1) * s])) {
          if (e.op === "add") hi = Math.max(hi, e.y + e.r);
          else lo = Math.min(lo, e.y - e.r);
        }
        for (let cy = Math.floor((lo - v) / s); cy <= Math.floor((hi + v) / s); cy++) {
          const k = chunkKey(0, cx, cy, cz);
          want.add(k);
          if (!this.chunks.get(k)?.mesh) todo.push({ k, cx, cy, cz, d: (cx - cx0) ** 2 + (cz - cz0) ** 2 });
        }
      }
    }
    // Unload as soon as a chunk leaves the view distance.
    for (const k of this.chunks.keys()) if (!want.has(k)) this.chunks.delete(k);
    todo.sort((a, b) => a.d - b.d);
    const get = (t                       ) => {
      let c = this.chunks.get(t.k);
      if (!c) {
        c = { key: t.k, level: 0, cx: t.cx, cy: t.cy, cz: t.cz, cells: this.cells, voxel: v, mesh: null, version: -1, want: this.editVersion, revision: 0, desired: true, visible: false, building: null, buildingVersion: -1, requested: -1, mainOnly: false };
        this.chunks.set(t.k, c);
      }
      return c;
    };
    const install = (c            , m           ) => {
      c.mesh = m;
      c.revision++;
      c.visible = true;
    };
    if (this.builder?.healthy) {
      for (const r of this.builder.collect()) {
        const c = this.chunks.get(chunkKey(0, r.cx, r.cy, r.cz));
        if (c && r.version === this.editVersion) install(c, r);
        else if (c) c.requested = -1;
      }
      for (const j of this.builder.failed()) {
        const c = this.chunks.get(chunkKey(0, j.cx, j.cy, j.cz));
        if (c) c.mainOnly = true;
      }
      let inflight = this.builder.inflight;
      for (const t of todo) {
        if (inflight >= (budget.maxInFlight ?? 6)) break;
        const c = get(t);
        if (c.mainOnly || c.requested === this.editVersion) continue;
        const e = editsInBox(this.edits, [t.cx * s, t.cy * s, t.cz * s], [(t.cx + 1) * s, (t.cy + 1) * s, (t.cz + 1) * s], 2 * v);
        this.builder.request({ spec: this.spec, edits: e, version: this.editVersion, level: 0, cx: t.cx, cy: t.cy, cz: t.cz, cells: this.cells, voxel: v }, t.d);
        c.requested = this.editVersion;
        inflight++;
      }
    }
    for (const t of todo) {
      if (performance.now() >= deadline) break;
      const c = get(t);
      if (this.builder?.healthy && !c.mainOnly) continue;
      if (!c.building) c.building = new ChunkMesher(this.field, c, this.edits);
      if (c.building.step(deadline)) {
        install(c, c.building.result );
        c.building = null;
      }
    }
    let ready = 0;
    for (const c of this.chunks.values()) if (c.mesh) ready++;
    // Chunks within two chunks of the traveler that hold no mesh yet: visible holes.
    let missingNear = 0;
    for (const t of todo) if (t.d <= 4 && !this.chunks.get(t.k)?.mesh) missingNear++;
    this.stats.missingNear = missingNear;
    this.stats.desired = want.size;
    this.stats.ready = ready;
    this.stats.lastMs = performance.now() - t0;
  }

  drawn()               {
    return [...this.chunks.values()].filter((c) => c.mesh);
  }
}

return { TypicalVoxelStreamer };
})();

__m["packages/workers/src/jobs.ts"] = (() => {
/**
 * Generation jobs: the work a worker does, as pure functions of serializable input.
 *
 * Every job names the world by its SurfaceSpec, so the worker rebuilds exactly the height,
 * colour and grass-density functions the main thread uses. The functions that fill ladder
 * rows and grass blades are the same ones HorizonLadder and GrassField call, so a cell or a
 * level built in a worker is bit-for-bit the one the main thread would have built.
 *
 * Results carry Float32Arrays whose buffers are listed for transfer: they move to the main
 * thread without a copy.
 */
const { fillLadderRows, gridNormals } = __m["packages/terrain/src/horizon.ts"];
const { makeSurface } = __m["packages/terrain/src/surface.ts"];
const { bladeMatrices, bladeTints, generateGrassBlades } = __m["packages/vegetation/src/field.ts"];
const { fieldFor, meshChunk } = __m["packages/voxel/src/mesh.ts"];
const { editedHeight, expectedGroundMask } = __m["packages/voxel/src/field.ts"];
                                                                                

                            
                 
             
                       
                
             
             
                    
                  
 

                           
                
             
                       
             
             
                   
                        
               
                                                                                            
                     
 

                                                 
                
             
 

                                                       
                
             
 

/** Coverage expectation: which probe pixels must show ground. */
                          
               
             
                  
                    
                                                                                
                      
                
               
                      
 

                             
               
             
                   
             
 

                                                                      

                               
                 
             
                
             
             
                          
                       
                        
             
 

                              
                
             
             
             
                        
                       
                
                          
                       
             
 

                                                                                     

const surfaces = new Map                                        ();
function surfaceFor(spec             ) {
  const key = JSON.stringify(spec);
  let s = surfaces.get(key);
  if (!s) {
    s = makeSurface(spec);
    surfaces.set(key, s);
  }
  return s;
}

const clock = () => (globalThis.performance ? performance.now() : Date.now());

function runJob(job               )                                                        {
  const t0 = clock();
  if (job.kind === "mask") {
    const mask = expectedGroundMask(editedHeight(fieldFor(job.spec), job.edits ?? []), job.camera, job.width, job.rows, job.maxDistance);
    return { result: { kind: "mask", id: job.id, mask, ms: clock() - t0 }, transfer: [mask.buffer               ] };
  }
  if (job.kind === "voxel") {
    const m = meshChunk(job.spec, job, job.edits);
    const result              = {
      kind: "voxel",
      id: job.id,
      level: job.level,
      cx: job.cx,
      cy: job.cy,
      cz: job.cz,
      cells: job.cells,
      voxel: job.voxel,
      version: job.version,
      positions: m.positions,
      normals: m.normals,
      colors: m.colors,
      indices: m.indices,
      count: m.count,
      ms: clock() - t0,
    };
    const transfer = [m.positions.buffer, m.normals.buffer, m.colors.buffer, m.indices.buffer]                 ;
    return { result, transfer };
  }
  const surface = surfaceFor(job.surface);
  if (job.kind === "ladder") {
    const stride = job.gridCells + 1;
    const count = stride * stride * 3;
    const grid = { cx: job.cx, cz: job.cz, positions: new Float32Array(count), colors: new Float32Array(count) };
    fillLadderRows(grid, job.level, job.gridCells, job.spacing, 0, stride, surface.height, surface.color);
    const normals = gridNormals(grid.positions, stride, job.spacing, new Float32Array(count));
    const result               = {
      kind: "ladder",
      id: job.id,
      level: job.level,
      cx: job.cx,
      cz: job.cz,
      positions: grid.positions,
      colors: grid.colors,
      normals,
      ms: clock() - t0,
    };
    return { result, transfer: [grid.positions.buffer               , grid.colors.buffer               , normals.buffer               ] };
  }
  const { blades, count } = generateGrassBlades(job.cx, job.cz, job.cellSize, job.bladesPerCell, job.seed, surface.height, surface.density);
  const result              = { kind: "grass", id: job.id, cx: job.cx, cz: job.cz, bladesPerCell: job.bladesPerCell, blades, count, ms: 0 };
  const transfer                = [blades.buffer               ];
  if (job.tints) {
    result.matrices = bladeMatrices(blades, count);
    result.tints = bladeTints(blades, count, job.tints);
    transfer.push(result.matrices.buffer               , result.tints.buffer               );
  }
  result.ms = clock() - t0;
  return { result, transfer };
}

/**
 * Installs the job handler in a worker scope. The browser kit calls this when it is loaded
 * inside a Web Worker; Node tests call it on a worker_threads port.
 */
function installWorker(scope                                                                             )       {
  scope.onmessage = (event                         ) => {
    try {
      const { result, transfer } = runJob(event.data);
      scope.postMessage(result, transfer);
    } catch (error) {
      scope.postMessage({ kind: "error", id: event.data?.id, message: (error         ).message }, []);
    }
  };
}

return { runJob, installWorker };
})();

__m["packages/workers/src/pool.ts"] = (() => {
/**
 * GenerationPool: terrain and grass generation in Web Workers.
 *
 * The main thread only posts small job descriptions and receives finished Float32Arrays
 * whose buffers are transferred, not copied. Rules:
 *  - Jobs queue on the main thread in priority order and each worker holds at most a few
 *    in flight, so the queue can still be reordered or trimmed as the traveler moves.
 *  - A worker that throws, crashes or stops answering (timeout) is terminated and its jobs
 *    are retried once on another worker. A worker is respawned at most twice.
 *  - When no worker is left, or Workers do not exist at all, the pool reports `healthy =
 *    false` and hands every unfinished job back as failed. HorizonLadder and GrassField
 *    then build on the main thread, inside their budgets, exactly as before.
 *  - Time spent in the pool's message handler is counted (`handlerMs`), because it is
 *    main-thread streaming time too.
 *
 * SharedArrayBuffer is not used, so the pool needs no cross-origin isolation.
 */
                                                                                                                                      
const { editedHeight, expectedGroundMask } = __m["packages/voxel/src/field.ts"];
const { fieldFor } = __m["packages/voxel/src/mesh.ts"];
                                                              
                                                                

                             
                                                                
                                                     
                                         
                    
 

                              
                
                                                                                      
                           
                       
                     
                       
 

                
                            
                                                            
                   
 

const clock = () => (globalThis.performance ? performance.now() : Date.now());

class GenerationPool {
           size        ;
           maxInFlight        ;
           timeoutMs        ;
           maxRespawns        ;
          spawn                   ;
          slots         = [];
          queue                                                            = [];
          tries = new Map                ();
          inbox                     = [];
          lost                  = [];
          nextId = 1;
          waiters = new Map                                    ();
           stats = { submitted: 0, completed: 0, retried: 0, failed: 0, crashes: 0, respawned: 0, workerMs: 0, handlerMs: 0 };
           events                                                                                             = [];

  constructor(options              = {}) {
    this.size = Math.max(1, options.size ?? 2);
    this.maxInFlight = options.maxInFlight ?? 2;
    this.timeoutMs = options.timeoutMs ?? 4000;
    this.maxRespawns = options.maxRespawns ?? 2;
    this.spawn = options.spawn;
    for (let i = 0; i < this.size; i++) {
      const slot       = { worker: null, inflight: new Map(), respawns: 0 };
      this.slots.push(slot);
      this.start(slot);
    }
    if (!this.healthy) this.events.push({ kind: "unavailable", detail: "No worker could be started. Generation stays on the main thread." });
  }

  /** A pool whose workers run the browser kit. Unhealthy (not throwing) where Workers are missing. */
  static browser(source                    , options                             = {})                 {
    const W = (globalThis       ).Worker;
    const blob = (globalThis       ).Blob;
    const url = (globalThis       ).URL;
    if (!W || !blob || !url?.createObjectURL || !source) return new GenerationPool({ ...options, spawn: undefined });
    const href = url.createObjectURL(new blob([source], { type: "text/javascript" }));
    return new GenerationPool({ ...options, spawn: () => new W(href) });
  }

  get healthy()          {
    return this.slots.some((s) => s.worker);
  }

  get workersAlive()         {
    return this.slots.filter((s) => s.worker).length;
  }

  get pending()         {
    return this.queue.length + this.slots.reduce((n, s) => n + s.inflight.size, 0);
  }

          start(slot      )       {
    if (!this.spawn) return;
    try {
      const w = this.spawn();
      w.onmessage = (event) => this.receive(slot, w, event.data);
      w.onerror = (event) => {
        event?.preventDefault?.();
        this.fail(slot, w, "crash", String(event?.message ?? event ?? "worker error"));
      };
      slot.worker = w;
    } catch (error) {
      slot.worker = null;
      this.events.push({ kind: "spawn-failed", detail: (error         ).message });
    }
  }

          receive(slot      , w            , data                                                                   )       {
    const t0 = clock();
    if (slot.worker !== w) return; // a terminated worker's late message
    const entry = slot.inflight.get(data.id);
    slot.inflight.delete(data.id);
    if (data.kind === "error") {
      this.events.push({ kind: "error", detail: data.message });
      if (entry) this.retryOrLose(entry.job);
    } else {
      this.stats.completed++;
      this.stats.workerMs += data.ms;
      this.tries.delete(data.id);
      const waiter = data.kind === "mask" ? this.waiters.get(data.id) : undefined;
      if (waiter) {
        this.waiters.delete(data.id);
        waiter((data                        ).mask);
      } else this.inbox.push(data);
    }
    this.dispatch();
    this.stats.handlerMs += clock() - t0;
  }

          fail(slot      , w            , kind                     , detail        )       {
    if (slot.worker !== w) return;
    this.stats.crashes++;
    this.events.push({ kind, detail });
    try {
      w.terminate();
    } catch {
      // Already gone.
    }
    slot.worker = null;
    const jobs = [...slot.inflight.values()].map((e) => e.job);
    slot.inflight.clear();
    if (slot.respawns < this.maxRespawns) {
      slot.respawns++;
      this.stats.respawned++;
      this.start(slot);
    }
    for (const job of jobs) this.retryOrLose(job);
    if (!this.healthy) {
      for (const q of this.queue) this.lose(q.job);
      this.queue.length = 0;
    }
    this.dispatch();
  }

          retryOrLose(job               )       {
    const n = (this.tries.get(job.id) ?? 0) + 1;
    this.tries.set(job.id, n);
    if (n <= 1 && this.healthy) {
      this.stats.retried++;
      this.queue.unshift({ job, priority: -Infinity, tries: n });
    } else this.lose(job);
  }

          lose(job               )       {
    this.stats.failed++;
    this.tries.delete(job.id);
    const waiter = job.kind === "mask" ? this.waiters.get(job.id) : undefined;
    if (waiter && job.kind === "mask") {
      this.waiters.delete(job.id);
      waiter(expectedGroundMask(editedHeight(fieldFor(job.spec), job.edits ?? []), job.camera, job.width, job.rows, job.maxDistance));
      return;
    }
    this.lost.push(job);
  }

  /** Queue a job. Lower priority runs first. Returns the job id. */
  submit(job                                                                                                , priority = 0)         {
    const full = { ...job, id: this.nextId++ }                 ;
    this.stats.submitted++;
    if (!this.healthy) {
      this.lose(full);
      return full.id;
    }
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1] .priority > priority) i--;
    this.queue.splice(i, 0, { job: full, priority, tries: 0 });
    this.dispatch();
    return full.id;
  }

          dispatch()       {
    while (this.queue.length) {
      let best              = null;
      for (const s of this.slots) {
        if (!s.worker || s.inflight.size >= this.maxInFlight) continue;
        if (!best || s.inflight.size < best.inflight.size) best = s;
      }
      if (!best) return;
      const { job } = this.queue.shift() ;
      best.inflight.set(job.id, { job, at: clock() });
      try {
        best.worker .postMessage(job);
      } catch (error) {
        this.fail(best, best.worker , "crash", (error         ).message);
      }
    }
  }

  /** Check for workers that stopped answering. Call once per frame. */
  tick()       {
    const t = clock();
    for (const s of this.slots) {
      if (!s.worker) continue;
      for (const e of s.inflight.values()) {
        if (t - e.at > this.timeoutMs) {
          this.fail(s, s.worker, "timeout", `A job waited ${Math.round(t - e.at)} ms.`);
          break;
        }
      }
    }
    this.dispatch();
  }

  /** Remove queued (not yet running) jobs the caller no longer wants. */
  cancel(keep                                 )         {
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => keep(q.job));
    return before - this.queue.length;
  }

  /** Finished results of a kind, optionally only those `mine` accepts (by job id). */
  take                                    (kind   , mine                          )                                           {
    const out        = [];
    this.inbox = this.inbox.filter((r) => (r.kind === kind && (!mine || mine(r.id)) ? (out.push(r), false) : true));
    return out;
  }

  takeLost                                 (kind   , mine                          )                                        {
    const out        = [];
    this.lost = this.lost.filter((j) => (j.kind === kind && (!mine || mine(j.id)) ? (out.push(j), false) : true));
    return out;
  }

  /** Builder for HorizonLadder({ builder }). */
  ladderBuilder(surface             )                       {
    return new LadderBuilderAdapter(this, surface);
  }

  /** Builder for GrassField({ builder }). Pass a tint palette to get instance data too. */
  grassBuilder(surface             , cellSize        , seed        , tints             )                      {
    return new GrassBuilderAdapter(this, surface, cellSize, seed, tints);
  }

  /**
   * Coverage expectation for a camera, computed in a worker (queued ahead of everything) or,
   * with no worker, on this thread. Resolves to a mask with row 0 at the bottom.
   */
  expectMask(spec           , camera           , width        , rows        , maxDistance        , edits                       = [])                      {
    if (!this.healthy) return Promise.resolve(expectedGroundMask(editedHeight(fieldFor(spec), edits), camera, width, rows, maxDistance));
    const id = this.submit({ kind: "mask", spec, camera, width, rows, maxDistance, edits: [...edits] }, -1e9);
    return new Promise((resolve) => this.waiters.set(id, resolve));
  }

  /** Builder for VoxelWorld({ builder }). */
  voxelBuilder()                      {
    return new VoxelBuilderAdapter(this);
  }

  terminate()       {
    for (const s of this.slots) {
      s.worker?.terminate();
      s.worker = null;
      s.inflight.clear();
    }
    this.queue.length = 0;
  }
}

                                                                 

class LadderBuilderAdapter {
          pool                ;
          surface             ;
  constructor(pool                , surface             ) {
    this.pool = pool;
    this.surface = surface;
  }
  get healthy()          {
    return this.pool.healthy;
  }
  /** Coarser levels get a lower (earlier) priority than finer ones and than grass. */
  request(level        , cx        , cz        , spacing        , gridCells        , levels        )       {
    this.pool.submit({ kind: "ladder", surface: this.surface, level, cx, cz, gridCells, spacing }, -100 - (levels - level));
  }
  collect()                 {
    return this.pool.take("ladder");
  }
  failed()                                              {
    return this.pool.takeLost("ladder");
  }
}

class GrassBuilderAdapter {
          pool                ;
          surface             ;
          cellSize        ;
          seed        ;
          tints             ;
  constructor(pool                , surface             , cellSize        , seed        , tints             ) {
    this.pool = pool;
    this.surface = surface;
    this.cellSize = cellSize;
    this.seed = seed;
    this.tints = tints;
  }
  get healthy()          {
    return this.pool.healthy;
  }
  request(cx        , cz        , bladesPerCell        , priority = 0)       {
    this.pool.submit({ kind: "grass", surface: this.surface, cx, cz, cellSize: this.cellSize, bladesPerCell, seed: this.seed, tints: this.tints }, priority);
  }
  collect()                {
    return this.pool.take("grass");
  }
  failed()                               {
    return this.pool.takeLost("grass");
  }
}

/** Meshes voxel chunks in the pool's workers. Tracks its own jobs in flight. */
class VoxelBuilderAdapter {
          pool                ;
          ids = new Set        ();
  constructor(pool                ) {
    this.pool = pool;
  }
  get healthy()          {
    return this.pool.healthy;
  }
  get inflight()         {
    return this.ids.size;
  }
  /** Lower priority runs first. Voxel chunks queue behind horizon levels. */
  request(job               , priority        )       {
    this.ids.add(this.pool.submit({ ...job, kind: "voxel" }, priority));
  }
  collect()                {
    // Several voxel worlds can share a pool: each adapter takes only its own jobs.
    const out = this.pool.take("voxel", (id) => this.ids.has(id));
    for (const r of out) this.ids.delete(r.id);
    return out;
  }
  failed()             {
    const out = this.pool.takeLost("voxel", (id) => this.ids.has(id));
    for (const j of out) this.ids.delete(j.id);
    return out;
  }
  cancel(keep                                 )       {
    this.pool.cancel((j) => {
      if (j.kind !== "voxel" || keep(j)) return true;
      this.ids.delete(j.id);
      return false;
    });
  }
}

return { GenerationPool, LadderBuilderAdapter, GrassBuilderAdapter, VoxelBuilderAdapter };
})();

__m["packages/vegetation/src/baseline.ts"] = (() => {
/**
 * The typical pattern, kept only as a benchmark baseline. Do not ship it.
 *
 * A field is rebuilt around the player. When the player moves past a small threshold the
 * rebuild restarts from scratch, the old set is dropped, and cells are generated in scan
 * order. Under a per-frame budget, grass mostly appears once the player stops.
 * It uses GrassField.generateCell, so per-cell cost is identical and comparisons are fair.
 */
const { GrassField } = __m["packages/vegetation/src/field.ts"];

const now = () => (globalThis.performance ? performance.now() : Date.now());

class RebuildingGrass {
           cells = new Map                   ();
          source            ;
          order                               = [];
          cursor = 0;
          anchor                                  = null;
  restartDistance        ;
  restarts = 0;

  constructor(source            , restartDistance = 4) {
    this.source = source;
    this.restartDistance = restartDistance;
  }

          restart(x        , z        )       {
    this.anchor = { x, z };
    this.cells.clear();
    this.order = [];
    this.cursor = 0;
    this.restarts++;
    const s = this.source.cellSize;
    const r = Math.ceil(this.source.radius / s);
    const ox = Math.floor(x / s);
    const oz = Math.floor(z / s);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) this.order.push({ cx: ox + dx, cz: oz + dz });
  }

  update(x        , z        , budget             = { maxCells: 4 })       {
    if (!this.anchor || Math.hypot(x - this.anchor.x, z - this.anchor.z) > this.restartDistance) this.restart(x, z);
    const start = now();
    let made = 0;
    const maxCells = budget.maxCells ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    while (this.cursor < this.order.length && made < maxCells) {
      if (made > 0 && now() - start >= maxMs) break;
      const { cx, cz } = this.order[this.cursor++] ;
      const cell = this.source.generateCell(cx, cz);
      this.cells.set(cell.key, cell);
      made++;
    }
  }

  coverage(x        , z        , radius = this.source.radius)         {
    const s = this.source.cellSize;
    const r = Math.ceil(radius / s);
    const ox = Math.floor(x / s);
    const oz = Math.floor(z / s);
    let wanted = 0;
    let ready = 0;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = ox + dx;
        const cz = oz + dz;
        if (((cx + 0.5) * s - x) ** 2 + ((cz + 0.5) * s - z) ** 2 > (radius + s * 0.71) ** 2) continue;
        wanted++;
        if (this.cells.has(GrassField.key(cx, cz))) ready++;
      }
    }
    return wanted ? ready / wanted : 1;
  }
}

return { RebuildingGrass };
})();

__m["packages/intelligence/src/index.ts"] = (() => {
             
                
                
               
                
                 
                
                                 

                                 
                                   
                     
                  
                     
 

/**
 * Device-local history. Recommendations require at least three accepted
 * samples and never override a caller pin. No network. No runtime noise.
 */
class LocalLearner                          {
           id = "intelligence";
           dependencies = ["observability"]         ;
  enabled = false;
          samples                   = [];
          health                = { status: "starting" };
          metrics                 = {
    id: "intelligence",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.25,
    invocations: 0,
  };

  observe(sample                )       {
    if (!sample.qualityOk) return;
    this.samples.push(sample);
    if (this.samples.length > 400) this.samples.shift();
  }

  history()                   {
    return this.samples.map((sample) => ({ ...sample }));
  }

  recommend(workload        , allowed                   )                {
    const grouped = new Map                  ();
    for (const sample of this.samples) {
      if (sample.workload !== workload || !allowed.includes(sample.strategyId)) continue;
      const list = grouped.get(sample.strategyId) ?? [];
      list.push(sample.frameMs);
      grouped.set(sample.strategyId, list);
    }
    let best                = null;
    let bestMean = Infinity;
    for (const [id, list] of grouped) {
      if (list.length < 3) continue;
      const mean = list.reduce((sum, value) => sum + value, 0) / list.length;
      if (mean < bestMean) {
        bestMean = mean;
        best = id;
      }
    }
    return best;
  }

  confidence(workload        )         {
    const count = this.samples.filter((sample) => sample.workload === workload).length;
    if (count === 0) return 0.5;
    return Math.max(0.55, Math.min(0.96, 0.55 + count * 0.015));
  }

  /** Negative means the learned choice is faster than the named baseline. */
  improvementVsBaseline(baselineId        )                    {
    const workloads = new Set(this.samples.map((sample) => sample.workload));
    const deltas           = [];
    for (const workload of workloads) {
      const allowed = [
        ...new Set(
          this.samples.filter((sample) => sample.workload === workload).map((sample) => sample.strategyId),
        ),
      ];
      const chosen = this.recommend(workload, allowed);
      const baseline = this.samples.filter(
        (sample) => sample.workload === workload && sample.strategyId === baselineId,
      );
      if (!chosen || !baseline.length) continue;
      const mean = (id        ) => {
        const list = this.samples
          .filter((sample) => sample.workload === workload && sample.strategyId === id)
          .map((sample) => sample.frameMs);
        return list.reduce((sum, value) => sum + value, 0) / list.length;
      };
      deltas.push(mean(chosen) - mean(baselineId));
    }
    const delta = deltas.length ? deltas.reduce((sum, value) => sum + value, 0) / deltas.length : 0;
    return { delta };
  }

  async initialize(context               )                {
    this.enabled = context.config.localLearning && context.config.optimization === "adaptive";
    this.health = { status: "healthy" };
  }

  update(frame              )       {
    void frame;
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.01;
  }

  getHealth()                {
    return this.health;
  }

  getMetrics()                 {
    return { ...this.metrics };
  }

  async dispose()                {
    this.health = { status: "disposed" };
  }
}

return { LocalLearner };
})();

__m["packages/intelligence/src/adaptive.ts"] = (() => {
/**
 * AdaptiveLearner: cost prediction that follows the scene.
 *
 * LocalLearner keeps one average per strategy, so the strategy it picks in an empty field
 * stays picked in a crowded battle. AdaptiveLearner instead predicts each strategy's frame
 * cost from what is on screen right now (any numeric load features the game supplies:
 * instances, entities, vertices, lights...), and picks the cheapest prediction.
 *
 *  - One recursive-least-squares model per workload and strategy, with a forgetting factor,
 *    so old measurements fade and the model tracks drift (thermal throttling, a new zone).
 *  - Choice uses a lower confidence bound, so a strategy the model is unsure about gets
 *    tried again, and every allowed strategy is measured a minimum number of times.
 *  - When measurements stop matching predictions, the model's uncertainty is reopened and
 *    the learner re-explores. Each such event is logged.
 *  - Quality is a hard gate: a sample with qualityOk=false disqualifies that strategy for
 *    that workload. A pin always wins. A prediction past the frame limit is refused.
 *  - Deterministic for a given sample sequence. No network. Reversible: reset() forgets.
 */

                                 
                   
                     
                              
                  
                     
 

                         
                     
                      
                 
                    
 

/** Everything the learner knows, as plain JSON. Saved between sessions so learning never starts over. */
                                
                            
             
                   
                  
                                                                                                           
                                   
                               
 

                                
                   
                 
                 
 

                                  
                                                                              
                   
                                          
                      
                                                                
                      
                                           
                   
                                                                                         
                   
     
                                                                                   
                                                                                       
                                                                                      
     
                        
 

class RLS {
           d        ;
  w          ;
  P            ;
  n = 0;
  noise = 1;
  residual = 0;
          lambda        ;
  constructor(d        , lambda        ) {
    this.d = d;
    this.lambda = lambda;
    this.w = new Array(d).fill(0);
    this.P = RLS.eye(d, 1000);
  }
  static eye(d        , s        )             {
    return Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => (i === j ? s : 0)));
  }
  predict(x                   )         {
    let y = 0;
    for (let i = 0; i < this.d; i++) y += this.w[i]  * x[i] ;
    return y;
  }
  variance(x                   )         {
    let v = 0;
    for (let i = 0; i < this.d; i++) {
      let row = 0;
      for (let j = 0; j < this.d; j++) row += this.P[i] [j]  * x[j] ;
      v += x[i]  * row;
    }
    return Math.max(0, v) * this.noise;
  }
  update(x                   , y        )         {
    const err = y - this.predict(x);
    const Px = this.P.map((row) => row.reduce((s, v, j) => s + v * x[j] , 0));
    const denom = this.lambda + x.reduce((s, v, i) => s + v * Px[i] , 0);
    const k = Px.map((v) => v / denom);
    for (let i = 0; i < this.d; i++) this.w[i]  += k[i]  * err;
    for (let i = 0; i < this.d; i++) {
      for (let j = 0; j < this.d; j++) {
        this.P[i] [j] = (this.P[i] [j]  - k[i]  * Px[j] ) / this.lambda;
      }
    }
    this.n++;
    // Slow noise estimate, so a sudden shift shows up as surprise rather than as noise.
    this.noise = this.n < 3 ? Math.max(0.01, err * err) : 0.97 * this.noise + 0.03 * Math.min(err * err, 4 * this.noise + 0.01);
    return err;
  }
  /** Widen uncertainty proportionally (used when restoring old knowledge). */
  age(factor        )       {
    for (let i = 0; i < this.d; i++) for (let j = 0; j < this.d; j++) this.P[i] [j] = this.P[i] [j]  * factor;
  }
  reopen(scale        )       {
    for (let i = 0; i < this.d; i++) this.P[i] [i] = this.P[i] [i]  + scale;
  }
}

class AdaptiveLearner {
           options                           ;
          models = new Map             ();
          banned = new Map                     ();
          pins = new Map                ();
          decisions = new Map                ();
          lastSampled = new Map                ();
           events                                                                                                         = [];

  constructor(options                 ) {
    this.options = {
      forgetting: 0.985,
      minSamples: 3,
      explore: 0.6,
      limitMs: 16.7,
      recheckAfter: 8,
      ...options,
    };
  }

          x(features                   )           {
    return [1, ...features];
  }

          model(workload        , strategyId        )      {
    const key = `${workload}|${strategyId}`;
    let m = this.models.get(key);
    if (!m) {
      m = new RLS(this.options.features + 1, this.options.forgetting);
      this.models.set(key, m);
    }
    return m;
  }

  pin(workload        , strategyId               )       {
    if (strategyId) this.pins.set(workload, strategyId);
    else this.pins.delete(workload);
  }

  observe(sample                )       {
    if (!sample.qualityOk) {
      const set = this.banned.get(sample.workload) ?? new Set        ();
      if (!set.has(sample.strategyId)) {
        set.add(sample.strategyId);
        this.banned.set(sample.workload, set);
        this.events.push({
          kind: "disqualified",
          workload: sample.workload,
          strategyId: sample.strategyId,
          detail: "A sample failed the quality contract.",
        });
      }
      return;
    }
    this.lastSampled.set(`${sample.workload}|${sample.strategyId}`, this.decisions.get(sample.workload) ?? 0);
    const m = this.model(sample.workload, sample.strategyId);
    const x = this.x(sample.features);
    const predicted = m.predict(x);
    const err = sample.frameMs - predicted;
    m.residual = 0.5 * m.residual + 0.5 * err;
    // Drift: recent errors keep pointing the same way, well beyond the usual noise and
    // beyond a fraction of the cost itself. Reopen the model so new data dominates.
    const scale = Math.max(0.25, Math.abs(sample.frameMs) * 0.15);
    if (m.n > this.options.minSamples * 2 && Math.abs(m.residual) > Math.max(3 * Math.sqrt(m.noise), scale)) {
      m.reopen(1000);
      m.residual = 0;
      this.events.push({
        kind: "drift",
        workload: sample.workload,
        strategyId: sample.strategyId,
        detail: `Measured ${sample.frameMs.toFixed(2)} ms where ${predicted.toFixed(2)} ms was expected. Re-exploring.`,
      });
    }
    m.update(x, sample.frameMs);
  }

  predict(workload        , strategyId        , features                   )                                              {
    const m = this.model(workload, strategyId);
    const x = this.x(features);
    return { ms: m.predict(x), sd: Math.sqrt(m.variance(x)), samples: m.n };
  }

  isBanned(workload        , strategyId        )          {
    return this.banned.get(workload)?.has(strategyId) ?? false;
  }

  choose(workload        , allowed                   , features                   , currentId         )         {
    const pinned = this.pins.get(workload);
    if (pinned) return { strategyId: pinned, predictedMs: this.predict(workload, pinned, features).ms, reason: "Pinned by the caller.", explored: false };
    const open = allowed.filter((id) => !this.isBanned(workload, id));
    if (!open.length) throw new Error(`No qualified strategy for ${workload}.`);
    const fresh = open.filter((id) => this.model(workload, id).n < this.options.minSamples);
    if (fresh.length) {
      const id = fresh.sort((a, b) => this.model(workload, a).n - this.model(workload, b).n)[0] ;
      return { strategyId: id, predictedMs: NaN, reason: `Measuring ${id} (${this.model(workload, id).n}/${this.options.minSamples}).`, explored: true };
    }
    const scored = open.map((id) => {
      const p = this.predict(workload, id, features);
      return { id, ms: p.ms, bound: p.ms - this.options.explore * p.sd };
    });
    const greedy = scored.reduce((a, b) => (b.ms < a.ms ? b : a));
    let pick = scored.reduce((a, b) => (b.bound < a.bound ? b : a));
    const explored = pick.id !== greedy.id;
    // Frame guard: never move to a choice predicted past the limit when it is worse than now.
    const cur = currentId ? scored.find((s) => s.id === currentId) : undefined;
    if (pick.ms > this.options.limitMs && cur && pick.ms > cur.ms) {
      this.events.push({ kind: "refused", workload, strategyId: pick.id, detail: `Predicted ${pick.ms.toFixed(2)} ms exceeds ${this.options.limitMs} ms.` });
      pick = cur;
    }
    const others = scored
      .filter((s) => s.id !== pick.id)
      .map((s) => `${s.id} ${s.ms.toFixed(2)} ms`)
      .join(", ");
    return {
      strategyId: pick.id,
      predictedMs: pick.ms,
      reason: explored
        ? `Re-checking ${pick.id}: its prediction is uncertain.`
        : `${pick.id} predicted ${pick.ms.toFixed(2)} ms${others ? ` vs ${others}` : ""}.`,
      explored,
    };
  }

  /**
   * The richest strategy predicted to fit a budget. `ranked` is ordered most detailed first.
   * A strategy fits when its prediction plus `explore` standard deviations is inside the
   * budget, so an uncertain model is not trusted with the frame. Strategies with too few
   * samples are measured first. If nothing fits, the cheapest prediction wins. Quality bans
   * and pins apply as in choose().
   */
  chooseWithin(workload        , ranked                   , features                   , budgetMs        )         {
    const pinned = this.pins.get(workload);
    if (pinned) return { strategyId: pinned, predictedMs: this.predict(workload, pinned, features).ms, reason: "Pinned by the caller.", explored: false };
    const open = ranked.filter((id) => !this.isBanned(workload, id));
    if (!open.length) throw new Error(`No qualified strategy for ${workload}.`);
    const fresh = open.filter((id) => this.model(workload, id).n < this.options.minSamples);
    if (fresh.length) {
      const id = fresh.sort((a, b) => this.model(workload, a).n - this.model(workload, b).n)[0] ;
      return { strategyId: id, predictedMs: NaN, reason: `Measuring ${id} (${this.model(workload, id).n}/${this.options.minSamples}).`, explored: true };
    }
    const scored = open.map((id) => {
      const p = this.predict(workload, id, features);
      return { id, ms: p.ms, upper: p.ms + this.options.explore * p.sd };
    });
    const decision = (this.decisions.get(workload) ?? 0) + 1;
    this.decisions.set(workload, decision);
    const fit = scored.find((s) => s.upper <= budgetMs);
    const limit = fit ? scored.indexOf(fit) : scored.length;
    for (const s of scored.slice(0, limit)) {
      const since = decision - (this.lastSampled.get(`${workload}|${s.id}`) ?? 0);
      if (s.ms <= budgetMs && since >= this.options.recheckAfter) {
        return {
          strategyId: s.id,
          predictedMs: s.ms,
          reason: `Re-checking ${s.id}: predicted ${s.ms.toFixed(2)} ms fits ${budgetMs} ms but the model is unsure (not measured for ${since} decisions).`,
          explored: true,
        };
      }
    }
    if (fit) {
      const richer = scored.slice(0, scored.indexOf(fit)).map((s) => `${s.id} ${s.ms.toFixed(2)} ms`).join(", ");
      return {
        strategyId: fit.id,
        predictedMs: fit.ms,
        reason: `${fit.id} predicted ${fit.ms.toFixed(2)} ms, inside ${budgetMs} ms${richer ? `; richer options did not fit (${richer})` : ""}.`,
        explored: false,
      };
    }
    const cheapest = scored.reduce((a, b) => (b.ms < a.ms ? b : a));
    return { strategyId: cheapest.id, predictedMs: cheapest.ms, reason: `Nothing fits ${budgetMs} ms; ${cheapest.id} is cheapest at ${cheapest.ms.toFixed(2)} ms.`, explored: false };
  }

  reset()       {
    this.models.clear();
    this.decisions.clear();
    this.lastSampled.clear();
    this.banned.clear();
    this.events.length = 0;
  }

  /** Plain-JSON copy of everything learned. Safe to store, sign and restore later. */
  snapshot()                {
    const models                          = [];
    for (const [key, m] of this.models) {
      if (m.n === 0) continue;
      const split = key.indexOf("|");
      models.push({
        workload: key.slice(0, split),
        strategyId: key.slice(split + 1),
        w: [...m.w],
        P: m.P.map((row) => [...row]),
        n: m.n,
        noise: m.noise,
      });
    }
    const banned                           = {};
    for (const [w, set] of this.banned) banned[w] = [...set].sort();
    return {
      format: "origin.adaptive",
      version: 1,
      features: this.options.features,
      savedAt: Date.now(),
      models,
      banned,
      pins: Object.fromEntries(this.pins),
    };
  }

  /**
   * Warm start from a saved state. The learner uses what it knew immediately (no
   * re-measuring from zero), but its certainty is widened by `ageFactor`, so a few fresh
   * samples can correct it, and drift detection still catches a device or game that changed.
   * Invalid or mismatched state is refused and the learner stays as it was.
   */
  restore(state               , ageFactor = 2)                {
    const bad = (reason        )                => ({ applied: false, reason, models: 0 });
    if (!state || state.format !== "origin.adaptive" || state.version !== 1) return bad("Unknown learner state format.");
    if (state.features !== this.options.features) {
      return bad(`State has ${state.features} features; this learner uses ${this.options.features}.`);
    }
    const d = this.options.features + 1;
    const finite = (v         ) => typeof v === "number" && Number.isFinite(v);
    for (const m of state.models ?? []) {
      const shapeOk =
        Array.isArray(m.w) && m.w.length === d && m.w.every(finite) &&
        Array.isArray(m.P) && m.P.length === d && m.P.every((row) => Array.isArray(row) && row.length === d && row.every(finite)) &&
        finite(m.n) && m.n >= 0 && finite(m.noise) && m.noise >= 0 &&
        typeof m.workload === "string" && typeof m.strategyId === "string";
      if (!shapeOk) return bad("Learner state is malformed.");
    }
    this.models.clear();
    for (const m of state.models) {
      const model = new RLS(d, this.options.forgetting);
      model.w = [...m.w];
      model.P = m.P.map((row) => [...row]);
      model.n = m.n;
      model.noise = m.noise;
      model.age(ageFactor);
      this.models.set(`${m.workload}|${m.strategyId}`, model);
    }
    this.banned.clear();
    for (const [w, ids] of Object.entries(state.banned ?? {})) this.banned.set(w, new Set(ids));
    this.pins.clear();
    for (const [w, id] of Object.entries(state.pins ?? {})) this.pins.set(w, id);
    // Recheck counters belong to a session, not to what was learned: a restored strategy
    // counts as not measured this session, so chooseWithin re-checks it within recheckAfter.
    this.decisions.clear();
    this.lastSampled.clear();
    return { applied: true, reason: `Restored ${state.models.length} learned models.`, models: state.models.length };
  }
}

return { AdaptiveLearner };
})();

__m["packages/intelligence/src/controller.ts"] = (() => {
/**
 * Controllers for the section 14 comparison, and the gate that decides where machine
 * learning stays on.
 *
 * Section 14: "The intelligence system must demonstrate measurable improvement against a
 * static optimization baseline. It must also be compared against a simple deterministic
 * adaptive controller. Machine learning should only remain enabled where it provides
 * additional value."
 *
 * All three controllers answer the same question for one workload: which strategy, from a
 * list ordered most detailed first, to run next. The goal is the same for all of them:
 * the most detail whose cost stays inside a budget (section 1: optional detail gives way
 * before the frame does; nothing essential is in the list).
 *
 *  - StaticController: always the configured strategy. The baseline.
 *  - RuleController: deterministic. Steps one level cheaper when the measured cost goes
 *    over budget; steps one level richer after a run of calm windows, and doubles that
 *    wait each time a step up overruns (bounded). No model, no features.
 *  - AdaptiveLearner.chooseWithin (adaptive.ts): predicts each strategy's cost from the
 *    scene and picks the richest one predicted to fit.
 *
 * gateMachineLearning() compares measured results and keeps the learner only when it beats
 * the rule controller.
 */

                             
                        
                                                           
                                                                                  
                                                   
                                                                               
                                                                              
                
 

class StaticController                       {
           name = "static";
           strategyId        ;
  constructor(strategyId        ) {
    this.strategyId = strategyId;
  }
  observe()       {}
  choose() {
    return { strategyId: this.strategyId, reason: `Static baseline: always ${this.strategyId}.` };
  }
  reset()       {}
}

                              
                                                                 
                            
                   
                                                                                     
                   
                     
                      
 

class RuleController                       {
           name = "rule";
           options                       ;
          level = 0;
          calm = 0;
          wait        ;
          justStepped = false;
           events                                                                            = [];

  constructor(options             ) {
    if (!options.ladder.length) throw new Error("RuleController needs at least one strategy.");
    this.options = { upAfter: 8, calmShare: 0.7, maxUpAfter: 128, ...options };
    this.wait = this.options.upAfter;
  }

  get current()         {
    return this.options.ladder[this.level] ;
  }

  observe(strategyId        , costMs        )       {
    if (strategyId !== this.current) return;
    const { budgetMs, ladder, calmShare, maxUpAfter, upAfter } = this.options;
    if (costMs > budgetMs) {
      if (this.justStepped) {
        // The step up did not fit: back off, and wait longer before the next try.
        this.wait = Math.min(maxUpAfter, this.wait * 2);
        this.events.push({ kind: "backoff", strategyId, detail: `Next step up after ${this.wait} calm windows.` });
      }
      if (this.level < ladder.length - 1) {
        this.level++;
        this.events.push({ kind: "down", strategyId: this.current, detail: `${strategyId} measured ${costMs.toFixed(2)} ms over ${budgetMs} ms.` });
      }
      this.calm = 0;
    } else if (costMs <= budgetMs * calmShare) {
      this.calm++;
      if (this.justStepped) this.wait = Math.max(upAfter, this.wait / 2);
    } else this.calm = 0;
    this.justStepped = false;
    if (this.level > 0 && this.calm >= this.wait) {
      this.level--;
      this.calm = 0;
      this.justStepped = true;
      this.events.push({ kind: "up", strategyId: this.current, detail: `Calm for ${this.wait} windows; trying ${this.current}.` });
    }
  }

  choose() {
    return { strategyId: this.current, reason: `Rule: ${this.current} (level ${this.level + 1} of ${this.options.ladder.length}).` };
  }

  reset()       {
    this.level = 0;
    this.calm = 0;
    this.wait = this.options.upAfter;
    this.justStepped = false;
    this.events.length = 0;
  }
}

                                   
                                                                                    
                       
                                                                               
                 
                               
                      
                                             
                     
 

                               
                                  
                           
                 
 

/**
 * Keep the learner only if, on the measured scenarios, it is at least as good as the rule
 * controller on overruns and detail and strictly better on one of them by a margin that
 * exceeds measurement noise. Otherwise the deterministic controller is used: it is simpler,
 * cheaper and easier to explain. Overhead must stay inside the 0.25 ms intelligence budget.
 */
function gateMachineLearning(
  scenarios                                                                                 ,
  options                                                                              = {},
)               {
  const om = options.overrunMargin ?? 0.02;
  const dm = options.detailMargin ?? 0.02;
  const limit = options.overheadLimitMs ?? 0.25;
  if (!scenarios.length) return { controller: "rule", machineLearning: false, reason: "No measurements: the deterministic controller is the default." };
  let better = 0;
  const notes           = [];
  for (const s of scenarios) {
    const a = s.adaptive;
    const r = s.rule;
    if (a.overheadMs > limit) {
      return { controller: "rule", machineLearning: false, reason: `${s.name}: learner overhead ${a.overheadMs.toFixed(3)} ms exceeds ${limit} ms.` };
    }
    const worseOverrun = a.overrunShare > r.overrunShare + om;
    const worseDetail = a.detail < r.detail - dm;
    if (worseOverrun || worseDetail) {
      return {
        controller: "rule",
        machineLearning: false,
        reason: `${s.name}: learner ${worseOverrun ? `overran ${(a.overrunShare * 100).toFixed(1)}% vs ${(r.overrunShare * 100).toFixed(1)}%` : `kept ${(a.detail * 100).toFixed(1)}% detail vs ${(r.detail * 100).toFixed(1)}%`}. Machine learning stays off for this workload.`,
      };
    }
    if (a.overrunShare < r.overrunShare - om || a.detail > r.detail + dm) {
      better++;
      notes.push(`${s.name}: overruns ${(a.overrunShare * 100).toFixed(1)}% vs ${(r.overrunShare * 100).toFixed(1)}%, detail ${(a.detail * 100).toFixed(1)}% vs ${(r.detail * 100).toFixed(1)}%`);
    }
  }
  if (!better) return { controller: "rule", machineLearning: false, reason: "The learner was never measurably better than the deterministic controller. Machine learning stays off for this workload." };
  return { controller: "adaptive", machineLearning: true, reason: `The learner was better and never worse. ${notes.join("; ")}.` };
}

return { StaticController, RuleController, gateMachineLearning };
})();

__m["packages/intelligence/src/quality.ts"] = (() => {
                                 
            
            
                   
 

function auditRoute(samples                           )                                     {
  const defects = samples
    .filter((sample) => sample.coverage < 0.999)
    .map((sample) => `missing terrain at ${sample.x},${sample.z}`);
  return { ok: defects.length === 0, defects };
}

function imageDelta(left            , right            )         {
  const count = Math.min(left.length, right.length);
  if (count === 0) return 1;
  let total = 0;
  for (let i = 0; i < count; i++) total += Math.abs(left[i]  - right[i] );
  return total / (count * 255);
}

                           
                  
                 
             
                
 

                                    
               
                  
                       
                     
                     
 

function advise(rows                     , baselineMs        )                           {
  if (rows.length === 0) return null;
  const trace = rows.reduce((slowest, row) => (row.ms > slowest.ms ? row : slowest));
  return {
    text: `${trace.service}.${trace.method} is the slowest measured method.`,
    trace,
    reproduction: `Replay frame ${trace.frame} and time ${trace.service}.${trace.method}.`,
    comparison: `Measured ${trace.ms.toFixed(2)} ms against a ${baselineMs.toFixed(2)} ms baseline.`,
    deploysCode: false,
  };
}

return { auditRoute, imageDelta, advise };
})();

__m["packages/intelligence/src/global.ts"] = (() => {
/** Reject a local win that would push the whole frame past the configured limit. */
function guardPlan(currentMs        , candidateMs        , limitMs        )                                      {
  if (candidateMs > limitMs && candidateMs > currentMs) {
    return { accept: false, reason: `Candidate ${candidateMs.toFixed(2)} ms exceeds the ${limitMs.toFixed(2)} ms limit.` };
  }
  return { accept: true, reason: `Candidate ${candidateMs.toFixed(2)} ms stays inside the frame limit.` };
}

return { guardPlan };
})();

__m["packages/intelligence/src/collective.ts"] = (() => {
                                   
                  
                     
               
 

function seal(version        , strategyId        )         {
  const body = `${version}|${strategyId}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function signPolicy(version        , strategyId        )                   {
  return { version, strategyId, seal: seal(version, strategyId) };
}

/**
 * The seal here is an FNV-1a checksum. It catches a corrupted policy, not a forged one,
 * because anyone can recompute it. Use signPolicySecure / acceptPolicySecure in signing.ts
 * (Ed25519) for anything distributed to players.
 *
 * Opt-in only. A missing consent flag or a bad seal refuses the policy.
 * This function never contacts a network. The engine keeps running either way.
 */
function acceptPolicy(
  policy                  ,
  consent         ,
)                                                                  {
  if (!consent) {
    return { applied: false, strategyId: null, reason: "Collective learning is off. Local play continues." };
  }
  if (policy.seal !== seal(policy.version, policy.strategyId)) {
    return { applied: false, strategyId: null, reason: "Policy seal does not match." };
  }
  return { applied: true, strategyId: policy.strategyId, reason: `Applied signed policy ${policy.version}.` };
}

return { signPolicy, acceptPolicy };
})();

__m["packages/intelligence/src/profile.ts"] = (() => {
                                                               

                                  
                        
                            
               
 

function detectHardwareClass()         {
  const nav = globalThis.navigator;
  if (!nav) return "desktop";
  if (nav.maxTouchPoints > 0) return "mobile";
  if ((nav.hardwareConcurrency ?? 8) <= 4) return "mobile";
  return "desktop";
}

function sealOf(hardwareClass        , records                           )         {
  const body = `${hardwareClass}|${records
    .map((record) => `${record.workload}:${record.strategyId}:${record.frameMs}:${record.qualityOk}`)
    .join("|")}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function exportProfile(learner              , hardwareClass        )                  {
  const records = learner.history().map((record) => ({ ...record }));
  return { hardwareClass, records, seal: sealOf(hardwareClass, records) };
}

function importProfile(
  learner              ,
  profile                 ,
  hardwareClass        ,
)                                       {
  if (profile.hardwareClass !== hardwareClass) {
    return { applied: false, reason: `Profile is for ${profile.hardwareClass}, this device is ${hardwareClass}.` };
  }
  if (profile.seal !== sealOf(profile.hardwareClass, profile.records)) {
    return { applied: false, reason: "Profile seal does not match its records." };
  }
  for (const record of profile.records) learner.observe(record);
  return { applied: true, reason: `Applied ${profile.records.length} records for ${hardwareClass}.` };
}

return { detectHardwareClass, exportProfile, importProfile };
})();

__m["packages/intelligence/src/signing.ts"] = (() => {
/**
 * Real signatures for collective policies and hardware profiles.
 *
 * The FNV "seal" in collective.ts and profile.ts is a checksum: it catches a corrupted
 * file, but anyone can recompute it. These functions use Ed25519 through WebCrypto, which
 * Node 22 and current browsers both expose, so a policy or profile can only be produced by
 * whoever holds the private key. Nothing here touches the network.
 */
                                                 

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

                              
                    
                        
 

                               
                  
                     
                    
 

                                
                        
                            
                    
 

function toB64(bytes                          )         {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = "";
  for (const byte of view) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromB64(text        )             {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function generateSigningKeys()                       {
  const pair = (await subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]))                 ;
  const raw = await subtle.exportKey("raw", pair.publicKey);
  return { publicKey: toB64(raw), privateKey: pair.privateKey };
}

async function sign(body        , key           )                  {
  return toB64(await subtle.sign({ name: "Ed25519" }, key, enc.encode(body)));
}

async function verify(body        , signature        , publicKey        )                   {
  try {
    const key = await subtle.importKey("raw", fromB64(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await subtle.verify({ name: "Ed25519" }, key, fromB64(signature), enc.encode(body));
  } catch {
    return false;
  }
}

/** Sign any text with a device or publisher key (Ed25519). Returns base64. */
async function signText(body        , key           )                  {
  return sign(body, key);
}

/** Verify a signature from signText. Never throws. */
async function verifyText(body        , signature        , publicKey        )                   {
  return verify(body, signature, publicKey);
}

const policyBody = (version        , strategyId        ) => `policy|${version}|${strategyId}`;
const profileBody = (hardwareClass        , records                           ) =>
  `profile|${hardwareClass}|${records
    .map((r) => `${r.workload}:${r.strategyId}:${r.frameMs}:${r.qualityOk}`)
    .join("|")}`;

async function signPolicySecure(version        , strategyId        , key           )                        {
  return { version, strategyId, signature: await sign(policyBody(version, strategyId), key) };
}

/** Opt-in only. No consent, or a signature that does not verify against the trusted key, refuses the policy. */
async function acceptPolicySecure(
  policy              ,
  trustedKey        ,
  consent         ,
)                                                                           {
  if (!consent) return { applied: false, strategyId: null, reason: "Collective learning is off. Local play continues." };
  if (!(await verify(policyBody(policy.version, policy.strategyId), policy.signature, trustedKey))) {
    return { applied: false, strategyId: null, reason: "Policy signature does not verify." };
  }
  return { applied: true, strategyId: policy.strategyId, reason: `Applied signed policy ${policy.version}.` };
}

async function signProfile(
  hardwareClass        ,
  records                           ,
  key           ,
)                         {
  const copy = records.map((r) => ({ ...r }));
  return { hardwareClass, records: copy, signature: await sign(profileBody(hardwareClass, copy), key) };
}

async function verifyProfile(
  profile               ,
  trustedKey        ,
  hardwareClass        ,
)                                           {
  if (profile.hardwareClass !== hardwareClass) {
    return { ok: false, reason: `Profile is for ${profile.hardwareClass}, this device is ${hardwareClass}.` };
  }
  if (!(await verify(profileBody(profile.hardwareClass, profile.records), profile.signature, trustedKey))) {
    return { ok: false, reason: "Profile signature does not verify." };
  }
  return { ok: true, reason: `Verified ${profile.records.length} records for ${hardwareClass}.` };
}

return { generateSigningKeys, signText, verifyText, signPolicySecure, acceptPolicySecure, signProfile, verifyProfile };
})();

__m["packages/intelligence/src/memory.ts"] = (() => {
/**
 * LearnerMemory: the engine remembers, so learning never starts from the beginning.
 *
 * Saves an AdaptiveLearner's state per device class, signed with Ed25519, into any
 * key/value store (localStorage, IndexedDB wrapper, a file, a Map in tests). On the next
 * launch the learner warm-starts from it. A missing, corrupted, tampered or mismatched save
 * is refused with a reason and the learner simply starts fresh: memory can never break play.
 *
 * Zones: performance differs by place ("this city is heavy on this laptop"). Use
 * zoneWorkload(zone, workload) as the workload name so each zone is learned and remembered
 * separately within the same device profile.
 *
 * Privacy: device classes are coarse by design. Only performance models are stored.
 */
                                                                    

                                
                                                               
                                                            
                                                 
 

                                     
                      
                       
                    
 

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

function toB64(bytes             )         {
  let text = "";
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromB64(text        )             {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Stable JSON: object keys sorted, so the same state always signs the same way. */
function canonical(value         )         {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value                           ;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const body = (deviceClass        , state               ) => `learner|${deviceClass}|${canonical(state)}`;

function zoneWorkload(zone        , workload        )         {
  return `${zone}:${workload}`;
}

async function signLearnerState(
  deviceClass        ,
  state               ,
  privateKey           ,
)                              {
  const signature = toB64(await subtle.sign({ name: "Ed25519" }, privateKey, enc.encode(body(deviceClass, state))));
  return { deviceClass, state, signature };
}

async function verifyLearnerState(
  signed                    ,
  publicKey        ,
  deviceClass        ,
)                                           {
  if (!signed || typeof signed !== "object" || !signed.state || typeof signed.signature !== "string") {
    return { ok: false, reason: "Saved learning is malformed." };
  }
  if (signed.deviceClass !== deviceClass) {
    return { ok: false, reason: `Saved learning is for ${signed.deviceClass}, this device is ${deviceClass}.` };
  }
  try {
    const key = await subtle.importKey("raw", fromB64(publicKey), { name: "Ed25519" }, false, ["verify"]);
    const ok = await subtle.verify({ name: "Ed25519" }, key, fromB64(signed.signature), enc.encode(body(signed.deviceClass, signed.state)));
    return ok ? { ok: true, reason: "Signature verified." } : { ok: false, reason: "Saved learning signature does not verify." };
  } catch {
    return { ok: false, reason: "Saved learning signature does not verify." };
  }
}

class LearnerMemory {
          store               ;
          keys                                              ;
           prefix        ;

  /**
   * keys: the device's own signing key pair. In a browser, generate it once with
   * generateSigningKeys() and keep the private CryptoKey in IndexedDB (non-extractable).
   */
  constructor(store               , keys                                              , prefix = "origin.learner") {
    this.store = store;
    this.keys = keys;
    this.prefix = prefix;
  }

          slot(deviceClass        )         {
    return `${this.prefix}.${deviceClass}`;
  }

  async save(learner                 , deviceClass        )                                             {
    const signed = await signLearnerState(deviceClass, learner.snapshot(), this.keys.privateKey);
    const text = JSON.stringify(signed);
    await this.store.setItem(this.slot(deviceClass), text);
    return { saved: true, bytes: text.length };
  }

  /** Warm-start the learner from memory. Never throws; a bad save leaves the learner fresh. */
  async load(learner                 , deviceClass        )                                                                {
    let text               ;
    try {
      text = await this.store.getItem(this.slot(deviceClass));
    } catch {
      return { applied: false, reason: "Memory store is unavailable. Starting fresh.", models: 0 };
    }
    if (!text) return { applied: false, reason: "Nothing learned on this device yet. Starting fresh.", models: 0 };
    let signed                    ;
    try {
      signed = JSON.parse(text);
    } catch {
      return { applied: false, reason: "Saved learning is corrupted. Starting fresh.", models: 0 };
    }
    const check = await verifyLearnerState(signed, this.keys.publicKey, deviceClass);
    if (!check.ok) return { applied: false, reason: `${check.reason} Starting fresh.`, models: 0 };
    return learner.restore(signed.state);
  }

  async forget(deviceClass        )                {
    if (this.store.removeItem) await this.store.removeItem(this.slot(deviceClass));
    else await this.store.setItem(this.slot(deviceClass), "");
  }
}

return { zoneWorkload, signLearnerState, verifyLearnerState, LearnerMemory };
})();

__m["packages/experience/src/device.ts"] = (() => {
/**
 * Zero-settings first launch (spec 24.1, slice 41).
 *
 *  - deviceClass(): a coarse class from capability signals (form factor and performance
 *    tier). It never stores the GPU string, core count or screen size, only the class, so a
 *    profile cannot identify a player.
 *  - startingProfile(): the best known start for that class: the player's own saved level,
 *    then a signed collective prior when the player opted in, then built-in defaults.
 *  - Calibrator: hidden calibration that runs during loading screens. It warms up each
 *    detail level once (shader compilation), then measures a few synchronised probe frames
 *    per level and picks the richest level that fits the frame target with headroom.
 *    It never runs during gameplay frames.
 *
 * A detail ladder is the game's list of optional-detail levels, richest first. Level
 * changes never touch essential content (ground coverage, gameplay geometry).
 */
const { verifyText } = __m["packages/intelligence/src/signing.ts"];

                                
                                                                                            
               
                 
                    
                                                          
                  
                                                                                
                            
                               
 

                                                          

function gpuTier(gpu                    )          {
  const g = (gpu ?? "").toLowerCase();
  if (!g) return "mid";
  if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/.test(g)) return "software";
  if (/rtx|radeon rx|radeon pro|apple m[1-9] (pro|max|ultra)|geforce gtx 1[06-9]|gtx 2|arc a7/.test(g)) return "high";
  if (/mali-[gt][0-7]\d\b|adreno \(tm\) [1-5]\d\d|powervr|intel\(r\) hd|gma|mali-4/.test(g)) return "low";
  return "mid";
}

                                                                    

function formFactor(s               )             {
  const shortSide = s.screen ? Math.min(s.screen.width, s.screen.height) : 1080;
  if (s.touch && shortSide < 600) return "mobile";
  if (s.touch) return "tablet";
  if (s.charging !== undefined && s.charging !== null) return "laptop";
  return "desktop";
}

/** Coarse performance tier from GPU, cores and memory together. */
function performanceTier(s               )          {
  const g = gpuTier(s.gpu);
  if (g === "software") return "software";
  const cores = s.cores ?? 4;
  const mem = s.memoryGB ?? 4;
  let score = g === "high" ? 2 : g === "mid" ? 1 : 0;
  if (cores >= 8 && mem >= 8) score += 0.5;
  if (cores <= 4 || mem <= 2) score -= 0.5;
  return score >= 2 ? "high" : score >= 1 ? "mid" : "low";
}

/** For example "laptop-mid". At most 16 classes, by design. */
function deviceClass(s               )         {
  return `${formFactor(s)}-${performanceTier(s)}`;
}

/** Read the signals a browser offers. Missing APIs simply leave a field empty. */
async function readSignals(gl                                                                        )                         {
  const nav      = (globalThis       ).navigator ?? {};
  const scr      = (globalThis       ).screen;
  const out                = {
    cores: nav.hardwareConcurrency,
    memoryGB: nav.deviceMemory,
    touch: (nav.maxTouchPoints ?? 0) > 0,
    screen: scr ? { width: scr.width, height: scr.height, dpr: (globalThis       ).devicePixelRatio ?? 1 } : undefined,
    charging: null,
    batteryLevel: null,
  };
  try {
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    if (ext) out.gpu = String(gl .getParameter(ext.UNMASKED_RENDERER_WEBGL));
  } catch {
    // Not exposed: the tier falls back to "mid".
  }
  try {
    if (nav.getBattery) {
      const b = await nav.getBattery();
      // A desktop reports charging with a full battery forever; treat that as no battery.
      const noBattery = b.charging && b.level === 1 && b.chargingTime === 0 && b.dischargingTime === Infinity;
      out.charging = noBattery ? null : !!b.charging;
      out.batteryLevel = noBattery ? null : b.level;
    }
  } catch {
    // No Battery API.
  }
  return out;
}

/** Built-in default start for a tier on a ladder of `length` levels (0 = richest). */
function defaultLevel(tier         , length        )         {
  const at = { high: 0, mid: 0.34, low: 0.67, software: 1 }[tier];
  return Math.min(length - 1, Math.round(at * (length - 1)));
}

                              
                      
                
                  
                    
 

const priorBody = (p                                ) => `prior|${p.deviceClass}|${p.level}|${p.version}`;

                               
                      
                
                                            
                 
 

/**
 * The best known start: own saved level, then an opted-in signed collective prior, then
 * defaults. Every refusal is explained; a bad source falls through to the next one.
 */
async function startingProfile(
  cls        ,
  length        ,
  sources   
                        
                                                                                            
    = {},
)                        {
  const notes           = [];
  const valid = (l         )              => typeof l === "number" && Number.isInteger(l) && l >= 0 && l < length;
  if (sources.own !== undefined && sources.own !== null) {
    if (valid(sources.own)) return { deviceClass: cls, level: sources.own, source: "own", reason: `Your saved setting for ${cls}.` };
    notes.push("Saved setting was out of range.");
  }
  const c = sources.collective;
  if (c?.optIn && c.prior) {
    const p = c.prior;
    if (p.deviceClass !== cls) notes.push(`Collective prior is for ${p.deviceClass}.`);
    else if (!valid(p.level)) notes.push("Collective prior was out of range.");
    else if (!(await verifyText(priorBody(p), p.signature, c.publisherKey))) notes.push("Collective prior signature does not verify.");
    else return { deviceClass: cls, level: p.level, source: "collective", reason: `Signed collective prior v${p.version} for ${cls}.` };
  } else if (c && !c.optIn) notes.push("Collective priors are off (not opted in).");
  const tier = cls.split("-")[1]           ;
  const level = defaultLevel(tier in { high: 1, mid: 1, low: 1, software: 1 } ? tier : "mid", length);
  return { deviceClass: cls, level, source: "defaults", reason: [`Built-in default for ${cls}.`, ...notes].join(" ") };
}

                                     
                                              
                 
                
                                              
                   
                                                
                    
                                                                            
                  
                                                                                                
                                        
 

                                    
                
                           
                 
                 
 

/**
 * Runs one probe frame per step() so a loading screen can call it between its own frames.
 * Starts at the profile's level, then walks richer while the level fits and poorer while it
 * does not. Cost per level is the worst probe view's median.
 */
class Calibrator {
           options                              ;
           costs                   ;
          level        ;
          samples             = [];
          view = 0;
          warm = new Set        ();
          direction             = 0;
          best                = null;
  frames = 0;
  done = false;

  constructor(options                    ) {
    this.options = { headroom: 0.8, frames: 3, ...options };
    this.costs = new Array(options.length).fill(null);
    this.level = Math.max(0, Math.min(options.length - 1, options.start));
  }

          fits(cost        )          {
    return cost <= this.options.targetMs * this.options.headroom;
  }

  /** One probe frame. Returns true when calibration is finished. */
  step()          {
    if (this.done) return true;
    const { probes, frames, length } = this.options;
    const probe = probes[this.view] ;
    const key = this.level * 100 + this.view;
    this.frames++;
    if (!this.warm.has(key)) {
      // First frame at a level and view compiles shaders and uploads buffers: not measured.
      probe(this.level);
      this.warm.add(key);
      return false;
    }
    const ms = probe(this.level);
    (this.samples[this.view] ??= []).push(ms);
    if (this.samples[this.view] .length < frames) return false;
    this.view++;
    if (this.view < probes.length) return false;
    // Level measured: worst view's median.
    const cost = Math.max(...this.samples.map((s) => [...s].sort((a, b) => a - b)[Math.floor(s.length / 2)] ));
    this.costs[this.level] = cost;
    this.samples = [];
    this.view = 0;
    const ok = this.fits(cost);
    if (this.direction === 0) this.direction = ok ? -1 : 1;
    if (ok) this.best = this.best === null ? this.level : Math.min(this.best, this.level);
    const next = this.level + this.direction;
    const stop = this.direction === -1 ? !ok || next < 0 : ok || next >= length;
    if (stop) {
      this.done = true;
      return true;
    }
    this.level = next;
    return false;
  }

  result()                    {
    const last = this.options.length - 1;
    const level = this.best ?? last;
    const c = this.costs[level];
    const reason =
      this.best === null
        ? `No level fit ${(this.options.targetMs * this.options.headroom).toFixed(1)} ms; starting at the lightest.`
        : `Level ${level + 1} of ${this.options.length} measured ${c .toFixed(1)} ms, within ${(this.options.targetMs * this.options.headroom).toFixed(1)} ms.`;
    return { level, costs: this.costs.slice(), frames: this.frames, reason };
  }
}

return { gpuTier, formFactor, performanceTier, deviceClass, readSignals, defaultLevel, priorBody, startingProfile, Calibrator };
})();

__m["packages/experience/src/perceptual.ts"] = (() => {
/**
 * Perceptual quality objective and unnoticeable changes (spec 24.2, slice 42).
 *
 *  - perceptualScore(): ranks what players perceive. Frame consistency (P95, P99) and
 *    input latency first, then visual completeness, then detail. Average FPS is not in it.
 *  - ChangeMasker: holds a detail change until the player is unlikely to see it (fast camera
 *    turn, a cut, a loading screen, a UI transition), applies it one step at a time, and
 *    refuses to reverse direction within `minFlipMs`. A downgrade the frame needs right now
 *    (sustained overrun) is applied after `maxWaitMs` even unmasked, because a stutter is
 *    more visible than a step in detail. Every change is recorded with its reason.
 *  - AttentionMap: importance of a point for building and keeping detail: the player,
 *    current targets, enemies and interactive objects, and the screen centre. Periphery and
 *    distance are reduced first.
 */

                                   
              
              
                   
                                                        
                     
                                                  
                   
                                                 
                 
 

/**
 * Higher is better, in [0, 100]. Weights: consistency 45, latency 15, completeness 30,
 * detail 10. Completeness under 99% is penalised hard: it is essential content.
 */
function perceptualScore(w                  )         {
  const over = (v        ) => Math.max(0, v / w.targetMs - 1);
  const consistency = Math.max(0, 1 - 0.6 * over(w.p95) - 0.4 * over(w.p99));
  const latency = w.latencyMs === undefined ? consistency : Math.max(0, 1 - Math.max(0, w.latencyMs - 2 * w.targetMs) / (4 * w.targetMs));
  const completeness = w.coverage >= 0.99 ? 1 : Math.max(0, 1 - (0.99 - w.coverage) * 20);
  return 45 * consistency + 15 * latency + 30 * completeness + 10 * Math.max(0, Math.min(1, w.detail));
}

                              
                    
            
                                              
                        
                
                    
               
 

                               
            
               
             
                                                                       
                 
 

                                
                                                        
                     
                                                                         
                     
                                                                          
                     
                                                                                              
                     
 

class ChangeMasker {
           options                         ;
  level        ;
           log                 = [];
          target        ;
          reason = "";
          urgent = false;
          since = 0;
          lastChange = -Infinity;
          lastDirection = 0;

  constructor(level        , options                = {}) {
    this.options = { turnSpeed: 1.2, minFlipMs: 10000, maxWaitMs: 1500, maxHoldMs: 20000, ...options };
    this.level = level;
    this.target = level;
  }

  get pending()                {
    return this.target === this.level ? null : this.target;
  }

  /** Ask for a level (higher index = less detail). `urgent` only matters for downgrades. */
  propose(level        , t        , reason        , urgent = false)       {
    if (level === this.target) {
      if (urgent && level > this.level) this.urgent = true;
      return;
    }
    this.target = level;
    this.reason = reason;
    this.urgent = urgent && level > this.level;
    this.since = t;
  }

  /** Apply a change now, without masking: loading screens and the first frame. */
  set(level        , t        , reason        )       {
    if (level !== this.level) this.log.push({ t, from: this.level, to: level, maskedBy: "immediate", reason });
    this.level = this.target = level;
    this.lastChange = t;
    this.lastDirection = 0;
  }

  /** Call every frame. Returns the change applied this frame, if any. */
  frame(ctx             )                      {
    if (this.target === this.level) return null;
    const dir = Math.sign(this.target - this.level);
    const waited = ctx.t - this.since;
    // Hysteresis: never reverse direction quickly, masked or not.
    if (this.lastDirection && dir !== this.lastDirection && ctx.t - this.lastChange < this.options.minFlipMs) return null;
    let by                                  = null;
    if (ctx.loading) by = "loading";
    else if (ctx.cut) by = "cut";
    else if (ctx.ui) by = "ui";
    else if ((ctx.angularSpeed ?? 0) >= this.options.turnSpeed) by = "turn";
    else if (this.urgent && waited >= this.options.maxWaitMs) by = "urgent";
    if (!by) {
      if (!this.urgent && waited > this.options.maxHoldMs) this.target = this.level; // drop; it will be proposed again
      return null;
    }
    // Loading screens can take the whole change; otherwise one step at a time.
    const to = by === "loading" ? this.target : this.level + dir;
    const rec               = { t: ctx.t, from: this.level, to, maskedBy: by, reason: this.reason };
    this.level = to;
    this.lastChange = ctx.t;
    this.lastDirection = dir;
    this.since = ctx.t;
    if (this.level === this.target) this.urgent = false;
    this.log.push(rec);
    return rec;
  }

  /** Direction reversals closer together than `windowMs` (the 24.2 acceptance check). */
  flipsWithin(windowMs        )         {
    let n = 0;
    let prevDir = 0, prevT = -Infinity;
    for (const r of this.log) {
      const d = Math.sign(r.to - r.from);
      if (prevDir && d !== prevDir && r.t - prevT < windowMs) n++;
      prevDir = d;
      prevT = r.t;
    }
    return n;
  }
}

                                  
            
            
            
                                              
                 
                                                
                 
 

class AttentionMap {
  targets                    = [];
  camera                                                                                 = null;
  /** Half-angle of the protected screen centre, radians. */
  centreAngle = 0.35;

  /** Importance of a point, ≥ 0.25. Player and targets dominate; then the screen centre; then distance. */
  importance(x        , y        , z        )         {
    let v = 0.25;
    for (const t of this.targets) {
      const d = Math.hypot(x - t.x, y - t.y, z - t.z);
      v = Math.max(v, t.weight * (d <= t.radius ? 1 : t.radius / d));
    }
    const c = this.camera;
    if (c) {
      const dx = x - c.x, dy = y - c.y, dz = z - c.z;
      const d = Math.hypot(dx, dy, dz) || 1;
      const cos = (dx * c.fx + dy * c.fy + dz * c.fz) / d;
      if (cos >= Math.cos(this.centreAngle)) v = Math.max(v, 1.5 * Math.min(1, 200 / d));
      else if (cos > 0) v = Math.max(v, 0.6 * Math.min(1, 200 / d));
    }
    return v;
  }

  /** Points whose detail must not be reduced (player and weighted targets). */
  protectedPoints(minWeight = 1)                    {
    return this.targets.filter((t) => t.weight >= minWeight);
  }
}

return { perceptualScore, ChangeMasker, AttentionMap };
})();

__m["packages/experience/src/moments.ts"] = (() => {
/**
 * Moment awareness and game-event readiness (spec 24.3, slice 43).
 *
 *  - A moment is what the player is doing. Games declare it through the SDK, or the engine
 *    infers it from workload. Each moment has a priority profile: combat favours
 *    responsiveness, exploration favours scenery, crowds and raids favour stability, menus
 *    save power, cinematics favour fidelity.
 *  - EventReadiness prepares for a game event before the player arrives (teleport chosen,
 *    boss arena ahead, entering a city, raid start). It runs the readiness gate from slice
 *    09 in order: residency (build the destination), collision (the destination has ground
 *    to stand on), shaders (warm-up), then budget (reserve headroom for arrival). Arrival
 *    is allowed only when every phase is done; a game may still force it, and that is
 *    recorded.
 */

                                                                                                   

                                
                            
                   
                                                                                          
                   
                                                                            
                     
                                             
                     
                                                  
                  
                  
 

const MOMENT_PROFILES                                = {
  combat: { targetMs: 16.7, headroom: 0.7, detailBias: 1, latencyMs: 50, summary: "Responsiveness and readability first." },
  exploration: { targetMs: 16.7, headroom: 0.85, detailBias: -1, summary: "Scenery and view distance first." },
  crowd: { targetMs: 16.7, headroom: 0.7, detailBias: 1, summary: "Stability first with many characters." },
  raid: { targetMs: 16.7, headroom: 0.65, detailBias: 1, latencyMs: 60, summary: "Stability and input first under heavy load." },
  menu: { targetMs: 33.3, headroom: 0.9, detailBias: 0, capFps: 30, summary: "Save power: the world is paused behind the menu." },
  cinematic: { targetMs: 33.3, headroom: 0.9, detailBias: -2, summary: "Fidelity first; steady 30 FPS is fine." },
  travel: { targetMs: 16.7, headroom: 0.8, detailBias: 0, summary: "Balanced; streaming is busiest." },
};

                                  
                       
                      
                                                
                 
                   
                      
 

class MomentTracker {
          declared                                           = null;
          inferred         = "exploration";
          candidate         = "exploration";
          candidateSince = 0;
  /** An inferred change must hold this long before it is adopted (no flicker). */
  holdMs = 1500;
           history                                                                   = [];

  /** SDK: the game says what is happening, optionally for a limited time. */
  declare(moment        , t        , durationMs = Infinity)       {
    this.declared = { moment, until: t + durationMs };
    this.history.push({ t, moment, source: "declared" });
  }

  clear(t        )       {
    this.declared = null;
    this.history.push({ t, moment: this.inferred, source: "inferred" });
  }

  /** Infer from workload when nothing is declared. */
  observe(t        , s                 )       {
    if (this.declared && t >= this.declared.until) this.clear(t);
    let m         = "exploration";
    if (s.cinematic) m = "cinematic";
    else if (s.uiOpen) m = "menu";
    else if ((s.enemiesNear ?? 0) >= 8) m = "raid";
    else if ((s.enemiesNear ?? 0) >= 1) m = "combat";
    else if ((s.characters ?? 0) >= 40) m = "crowd";
    else if ((s.speed ?? 0) >= 25) m = "travel";
    if (m !== this.candidate) {
      this.candidate = m;
      this.candidateSince = t;
    }
    // Menus and cinematics apply at once; the rest must hold to avoid flicker.
    const immediate = m === "menu" || m === "cinematic";
    if (m !== this.inferred && (immediate || t - this.candidateSince >= this.holdMs)) {
      this.inferred = m;
      if (!this.declared) this.history.push({ t, moment: m, source: "inferred" });
    }
  }

  get current()                                                      {
    return this.declared ? { moment: this.declared.moment, source: "declared" } : { moment: this.inferred, source: "inferred" };
  }

  get profile()                {
    return MOMENT_PROFILES[this.current.moment];
  }
}

                                                                                                                           

                            
             
                                                             
            
            
            
                                                    
             
 

/** What the readiness gate needs from the world and renderer. */
                                 
                                        
                              
                                             
                                  
                                                                                        
                                        
                                                                    
                                      
                                                                                  
                               
                               
 

class EventReadiness {
           hooks                ;
           events = new Map                                                                                               ();
           log                                                                = [];

  constructor(hooks                ) {
    this.hooks = hooks;
  }

  schedule(e           , t        )       {
    this.events.set(e.id, { event: e, phase: "scheduled", readyAt: null, ground: null });
    this.log.push({ t, id: e.id, phase: "scheduled", detail: `${e.kind} at (${Math.round(e.x)}, ${Math.round(e.z)})` });
    this.hooks.prepare(e);
    this.set(e.id, "residency", t, "Building the destination.");
  }

          set(id        , phase           , t        , detail        )       {
    const s = this.events.get(id) ;
    s.phase = phase;
    this.log.push({ t, id, phase, detail });
  }

  /** Advance every event at most one phase. Call once per frame. */
  tick(t        )       {
    for (const [id, s] of this.events) {
      const e = s.event;
      if (s.phase === "residency" && this.hooks.residency(e) >= 1) this.set(id, "collision", t, "Destination built.");
      else if (s.phase === "collision") {
        s.ground = this.hooks.groundAt(e);
        if (s.ground !== null) this.set(id, "shaders", t, `Ground at y ${s.ground.toFixed(1)}.`);
      } else if (s.phase === "shaders" && (this.hooks.warmShaders?.(e) ?? true)) {
        this.hooks.reserve?.(e);
        this.set(id, "budget", t, "Headroom reserved for arrival.");
      } else if (s.phase === "budget") {
        s.readyAt = t;
        this.set(id, "ready", t, `Ready ${Math.round(e.at - t)} ms before the expected arrival.`);
      }
    }
  }

  canArrive(id        )          {
    return this.events.get(id)?.phase === "ready";
  }

  /** The player arrives. Returns whether the destination was ready. */
  arrive(id        , t        )                                            {
    const s = this.events.get(id);
    if (!s) return { ready: false, ground: null };
    const ready = s.phase === "ready";
    this.set(id, "arrived", t, ready ? "Arrived ready." : `Arrived before ready (phase ${s.phase}).`);
    this.hooks.release?.(s.event);
    this.events.delete(id);
    return { ready, ground: s.ground };
  }

  cancel(id        , t        )       {
    const s = this.events.get(id);
    if (!s) return;
    this.set(id, "cancelled", t, "Cancelled.");
    this.hooks.release?.(s.event);
    this.events.delete(id);
  }
}

return { MOMENT_PROFILES, MomentTracker, EventReadiness };
})();

__m["packages/experience/src/zones.ts"] = (() => {
/**
 * Player, device and zone memory with power and thermal awareness (spec 24.4, slice 44).
 *
 *  - ZoneMemory remembers, per device class and per world zone, the detail level that
 *    settled there and the frame-time P99 it held ("this city is heavy on this laptop").
 *    Before the traveler enters a zone, the remembered level is proposed, so the engine
 *    adjusts before arrival instead of after a drop. Saves are signed (Ed25519), versioned
 *    and bounded (least recently visited zones are dropped first).
 *  - PowerPolicy chooses the frame target: on battery it prefers efficiency; when the
 *    device runs warm (ThermalEstimator), it holds a steady 30 FPS instead of reaching 60
 *    and throttling.
 *  - Sync is opt-in, carries only performance profiles, and verifies signatures on import.
 *  - A player can forget everything at any time.
 *
 * Learner state (AdaptiveLearner) is remembered by LearnerMemory (packages/intelligence);
 * this module remembers zones and settings.
 */
const { signText, verifyText } = __m["packages/intelligence/src/signing.ts"];
                                                                      

                             
                                            
                
                                          
              
                 
                                                               
               
 

                            
                         
             
                      
                
                                    
 

                              
                   
                    
 

/** Square zones of `size` world units, named by grid cell. Games may name their own. */
function gridZone(x        , z        , size = 512)         {
  return `${Math.floor(x / size)},${Math.floor(z / size)}`;
}

function canonical(v         )         {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v                           ;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

const zonesBody = (s           ) => `zones|${canonical(s)}`;

class ZoneMemory {
           deviceClass        ;
           maxZones        ;
  state           ;

  constructor(deviceClass        , maxZones = 64) {
    this.deviceClass = deviceClass;
    this.maxZones = maxZones;
    this.state = { format: "origin.zones", version: 1, deviceClass, clock: 0, zones: {} };
  }

  get(zone        )                    {
    return this.state.zones[zone] ?? null;
  }

  /** Record a settled level and P99 for a zone. Keeps a running blend across visits. */
  record(zone        , level        , p99        )       {
    const s = this.state;
    s.clock++;
    const prev = s.zones[zone];
    s.zones[zone] = prev
      ? { level, p99: prev.p99 * 0.5 + p99 * 0.5, visits: prev.visits + 1, seen: s.clock }
      : { level, p99, visits: 1, seen: s.clock };
    this.trim();
  }

  /** Bounded size: drop the least recently visited zones. */
          trim()       {
    const s = this.state;
    const names = Object.keys(s.zones);
    if (names.length <= this.maxZones) return;
    names.sort((a, b) => s.zones[a] .seen - s.zones[b] .seen);
    for (const n of names.slice(0, names.length - this.maxZones)) delete s.zones[n];
  }

  /** The level to use on arrival in a zone, if one was learned. */
  arrivalLevel(zone        )                {
    return this.state.zones[zone]?.level ?? null;
  }

  async sign(privateKey           )                       {
    const state = JSON.parse(JSON.stringify(this.state))             ;
    return { state, signature: await signText(zonesBody(state), privateKey) };
  }

  /** Accept a signed state for this device class. Refusals leave memory unchanged. */
  async accept(signed             , publicKey        )                                           {
    const s = signed?.state;
    if (!s || s.format !== "origin.zones" || s.version !== 1 || typeof signed.signature !== "string") return { ok: false, reason: "Zone memory is malformed or from another version." };
    if (s.deviceClass !== this.deviceClass) return { ok: false, reason: `Zone memory is for ${s.deviceClass}, this device is ${this.deviceClass}.` };
    if (!(await verifyText(zonesBody(s), signed.signature, publicKey))) return { ok: false, reason: "Zone memory signature does not verify." };
    for (const r of Object.values(s.zones)) {
      if (!r || !Number.isInteger(r.level) || r.level < 0 || !Number.isFinite(r.p99)) return { ok: false, reason: "Zone memory has an invalid record." };
    }
    this.state = s;
    // A save from a larger bound is trimmed to this one.
    this.trim();
    return { ok: true, reason: `Remembered ${Object.keys(s.zones).length} zones on this ${this.deviceClass}.` };
  }

  async save(store               , privateKey           )                  {
    const text = JSON.stringify(await this.sign(privateKey));
    await store.setItem(`origin.zones.${this.deviceClass}`, text);
    return text.length;
  }

  async load(store               , publicKey        )                                           {
    let text               ;
    try {
      text = await store.getItem(`origin.zones.${this.deviceClass}`);
    } catch {
      return { ok: false, reason: "Memory store unavailable." };
    }
    if (!text) return { ok: false, reason: "No zones remembered on this device yet." };
    try {
      return await this.accept(JSON.parse(text), publicKey);
    } catch {
      return { ok: false, reason: "Zone memory is corrupted." };
    }
  }

  /** Forget every zone on this device (player control). */
  async forget(store                )                {
    this.state = { format: "origin.zones", version: 1, deviceClass: this.deviceClass, clock: 0, zones: {} };
    if (store?.removeItem) await store.removeItem(`origin.zones.${this.deviceClass}`);
  }

  /**
   * Opt-in sync: a signed bundle with performance profiles only. Refused without opt-in.
   * The bundle holds zone names, levels and P99s, nothing else.
   */
  async exportForSync(optIn         , privateKey           )                              {
    if (!optIn) return null;
    return this.sign(privateKey);
  }

  async importFromSync(optIn         , bundle             , publicKey        )                                           {
    if (!optIn) return { ok: false, reason: "Sync is off (not opted in)." };
    return this.accept(bundle, publicKey);
  }
}

/**
 * A fixed piece of CPU work, timed. A throttling device runs it slower; a heavier scene
 * does not, so its timing separates heat from workload. About 0.1–0.3 ms on a laptop.
 */
let kernelSink = 0;
function referenceKernel(repeat = 1)         {
  const t0 = globalThis.performance ? performance.now() : Date.now();
  let acc = 0;
  for (let r = 0; r < repeat; r++) for (let i = 1; i < 60000; i++) acc += Math.sqrt(i) * 1.0000001;
  kernelSink = acc;
  return (globalThis.performance ? performance.now() : Date.now()) - t0;
}
const kernelResult = () => kernelSink;

/**
 * Watches the cost of the same work over time. A device that throttles runs the same work
 * slower and slower; when the cost of a key (a reference kernel, or one level of detail on
 * a fixed scene) stays `rise` above its settled cost for `holdMs`, the device is warm. It
 * cools when the cost returns. Feed it work whose size does not change with the scene.
 */
class ThermalEstimator {
           rise        ;
           holdMs        ;
  /** Readings per decision: the median of the last `samples` is compared, never one reading. */
           samples        ;
          baseline = new Map                ();
          recent = new Map                                     ();
          warmSince                = null;
  warm = false;

  constructor(rise = 0.25, holdMs = 30000, samples = 5) {
    this.rise = rise;
    this.holdMs = holdMs;
    this.samples = Math.max(1, samples);
  }

  /** Report one timing of the same work at a key (a level, or -1 for the reference kernel). */
  observe(t        , level        , costMs        )       {
    let r = this.recent.get(level);
    if (!r) this.recent.set(level, (r = []));
    r.push({ t, ms: costMs });
    if (r.length > this.samples) r.shift();
    // Timers are coarse and single readings jump (a timer tick, a pause), so decisions use
    // the median of recent readings.
    if (r.length < Math.min(this.samples, 3)) return;
    const sorted = r.map((x) => x.ms).sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1] ;
    const b = this.baseline.get(level);
    if (b === undefined) {
      this.baseline.set(level, median);
      return;
    }
    // The baseline follows improvements only, so slow drift up is not absorbed.
    if (median < b) this.baseline.set(level, b * 0.9 + median * 0.1);
    const limit = b * (1 + this.rise);
    if (median > limit) {
      // The streak began with the oldest slow reading still in the window.
      this.warmSince ??= r.find((x) => x.ms > limit)?.t ?? t;
      if (t - this.warmSince >= this.holdMs) this.warm = true;
    } else {
      this.warmSince = null;
      if (median <= b * (1 + this.rise / 2)) this.warm = false;
    }
  }
}

/**
 * Repeat count that makes `referenceKernel` take at least `minMs`, so its timing is well
 * above the browser's timer resolution (often 0.1 ms). Uses the fastest of a few runs.
 */
function referenceRepeat(minMs = 1)         {
  let best = Infinity;
  for (let i = 0; i < 5; i++) best = Math.min(best, referenceKernel(1));
  return Math.max(1, Math.ceil(minMs / Math.max(best, 0.02)));
}

                             
                                  
                           
                       
 

/**
 * Frame target from power and thermal state:
 *  - warm device: steady 30 FPS (33.3 ms) rather than 60 then throttling;
 *  - on battery below 20%: 30 FPS to save power;
 *  - on battery otherwise: 60 FPS with more headroom (efficiency);
 *  - mains: the moment's own target.
 */
function powerTarget(base                                        , power            , warm         )                                                         {
  if (warm) return { targetMs: Math.max(base.targetMs, 33.3), headroom: Math.min(base.headroom, 0.8), reason: "Device is warm: holding a steady 30 FPS." };
  if (power.charging === false && (power.level ?? 1) < 0.2) return { targetMs: Math.max(base.targetMs, 33.3), headroom: base.headroom, reason: "Battery low: 30 FPS to save power." };
  if (power.charging === false) return { targetMs: base.targetMs, headroom: Math.min(base.headroom, 0.7), reason: "On battery: extra headroom for efficiency." };
  return { ...base, reason: "On mains power." };
}

return { gridZone, ZoneMemory, referenceKernel, kernelResult, ThermalEstimator, referenceRepeat, powerTarget };
})();

__m["packages/experience/src/governor.ts"] = (() => {
/**
 * ZeroSettings: the one place that decides the optional-detail level, so a player never
 * needs a settings menu (spec 24). Each frame it combines:
 *
 *  - the frame-time rule (measured cost against the target, step down on overrun, step up
 *    after calm windows, back off after a failed step up),
 *  - the moment's profile (24.3): target, headroom and detail bias,
 *  - power and thermal state (24.4): battery and a warm device lower the target to a
 *    steady 30 FPS instead of throttling,
 *  - zone memory (24.4): the level remembered for the zone ahead is proposed before
 *    arrival, and the settled level is remembered on leaving,
 *  - the change masker (24.2): every change waits for a moment the player will not notice,
 *    one step at a time, with no quick reversals.
 *
 * Optional detail only: the ladder never contains essential content, so every level keeps
 * the ground complete. Every change is logged with its reason, and reset() undoes learning.
 */
const { ChangeMasker } = __m["packages/experience/src/perceptual.ts"];
const { MOMENT_PROFILES, MomentTracker } = __m["packages/experience/src/moments.ts"];
const { ThermalEstimator, powerTarget } = __m["packages/experience/src/zones.ts"];

                                  
                                          
                 
                                                                 
                
                     
                         
                                       
                  
                                           
                   
                                                                             
                    
                             
 

                             
            
                                                                         
                  
                                                 
                 
                        
                
                    
               
               
                                                                       
                                                    
                     
                                                                                  
                       
                             
 

class ZeroSettings {
           options                                                                 ;
           masker              ;
           moments = new MomentTracker();
           thermal                  ;
  zones             ;
  /** The level the rule wants, before moment bias and masking. */
          ruled        ;
          costs           = [];
          calm = 0;
          wait        ;
          justStepped = false;
          moment         = "exploration";
          zone = "";
          zoneFrames           = [];
          zoneSettledAt = 0;
          preparedZone                = null;
  target = { targetMs: 16.7, headroom: 0.8, reason: "" };
           events                                                = [];

  constructor(options                 ) {
    this.options = { window: 12, upAfter: 8, settleMs: 8000, ...options };
    this.masker = new ChangeMasker(options.start, options.masker);
    this.thermal = options.thermal ?? new ThermalEstimator();
    this.zones = options.zones;
    this.ruled = options.start;
    this.wait = this.options.upAfter;
  }

  get level()         {
    return this.masker.level;
  }

          clamp(l        )         {
    return Math.max(0, Math.min(this.options.length - 1, l));
  }

          note(t        , kind        , detail        )       {
    this.events.push({ t, kind, detail });
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
  }

  /** Call once per frame. Returns the change applied this frame, if any. */
  frame(f            )                      {
    // Moment and target.
    this.moments.observe(f.t, f.workload ?? {});
    const m = this.moments.current.moment;
    const profile = this.moments.profile;
    const prevTarget = this.target.targetMs;
    this.target = powerTarget(profile, f.power ?? { charging: null, level: null }, this.thermal.warm);
    if (this.target.targetMs !== prevTarget) this.note(f.t, "target", `${this.target.targetMs.toFixed(1)} ms: ${this.target.reason}`);
    if (m !== this.moment) {
      const before = MOMENT_PROFILES[this.moment].detailBias;
      this.moment = m;
      const shift = profile.detailBias - before;
      if (shift) this.ruled = this.clamp(this.ruled + shift);
      this.note(f.t, "moment", `${m}: ${profile.summary}`);
      this.masker.propose(this.ruled, f.t, `Moment is ${m}: ${profile.summary}`, shift > 0);
    }

    // Heat: the same fixed work getting slower (not the scene getting heavier).
    if (f.referenceMs !== undefined) this.thermal.observe(f.t, -1, f.referenceMs);

    // Frame-time rule over windows. A frame that missed its slot counts at its full
    // length; otherwise the CPU work is the cost (vsync hides headroom in the delta).
    const cost = f.frameMs > this.target.targetMs * 1.15 ? f.frameMs : f.workMs;
    this.costs.push(cost);
    if (this.costs.length >= this.options.window) {
      const sorted = [...this.costs].sort((a, b) => a - b);
      const c = sorted[Math.floor(sorted.length / 2)] ;
      this.costs.length = 0;
      const budget = this.target.targetMs * this.target.headroom;
      if (c > budget && this.level === this.ruled) {
        if (this.justStepped) {
          this.wait = Math.min(128, this.wait * 2);
          this.note(f.t, "backoff", `Step richer did not fit; next try after ${this.wait} calm windows.`);
        }
        this.calm = 0;
        if (this.ruled < this.options.length - 1) {
          this.ruled++;
          this.masker.propose(this.ruled, f.t, `Frames cost ${c.toFixed(1)} ms, over ${budget.toFixed(1)} ms.`, c > this.target.targetMs);
        }
        this.justStepped = false;
      } else if (c <= budget * 0.6) {
        this.calm++;
        if (this.calm >= this.wait && this.ruled > 0 && this.level === this.ruled) {
          this.ruled--;
          this.calm = 0;
          this.justStepped = true;
          this.masker.propose(this.ruled, f.t, `Calm for ${this.wait} windows at ${c.toFixed(1)} ms; trying richer detail.`);
        } else this.justStepped = false;
      } else {
        this.calm = 0;
        this.justStepped = false;
      }
    }

    // Zones: adjust before arrival, remember on settling.
    if (this.zones && f.nextZone && f.nextZone.zone !== this.zone && f.nextZone.etaMs < 3000 && this.preparedZone !== f.nextZone.zone) {
      const remembered = this.zones.arrivalLevel(f.nextZone.zone);
      this.preparedZone = f.nextZone.zone;
      if (remembered !== null && remembered !== this.ruled) {
        this.ruled = this.clamp(remembered);
        this.masker.propose(this.ruled, f.t, `Entering zone ${f.nextZone.zone}: remembered level ${remembered + 1} for this device.`, remembered > this.level);
        this.note(f.t, "zone", `Pre-adjusting for zone ${f.nextZone.zone} in ${Math.round(f.nextZone.etaMs)} ms.`);
      }
    }
    if (f.zone !== this.zone) {
      this.zone = f.zone;
      this.zoneFrames = [];
      this.zoneSettledAt = f.t;
      this.preparedZone = null;
    }
    this.zoneFrames.push(f.frameMs);
    if (this.zoneFrames.length > 3600) this.zoneFrames.splice(0, 600);

    const rec = this.masker.frame({ t: f.t, angularSpeed: f.angularSpeed, cut: f.cut, loading: f.loading, ui: f.ui });
    if (rec) {
      this.zoneSettledAt = f.t;
      this.zoneFrames = [];
    } else if (this.zones && f.t - this.zoneSettledAt >= this.options.settleMs && this.zoneFrames.length >= 60) {
      const s = [...this.zoneFrames].sort((a, b) => a - b);
      this.zones.record(this.zone, this.level, s[Math.floor(0.99 * (s.length - 1))] );
      this.zoneSettledAt = f.t;
      this.note(f.t, "remember", `Zone ${this.zone}: level ${this.level + 1} settled.`);
    }
    return rec;
  }

  /** Forget learned zones and go back to the given level (player control, section 1). */
  reset(level        , t        )       {
    this.ruled = this.clamp(level);
    this.masker.set(this.ruled, t, "Reset by the player.");
    this.calm = 0;
    this.wait = this.options.upAfter;
    void this.zones?.forget();
  }
}


return { ZeroSettings };
})();

__m["packages/experience/src/ambience.ts"] = (() => {
/**
 * Ambience: procedural sound for the player's surroundings (spec slice 38, audio).
 *
 * Every sound is synthesised with the Web Audio API from oscillators and one shared noise
 * buffer, so there are no audio files to download and nothing is loaded from the network.
 *
 * Layers follow the scene, not a script: footsteps and hoofbeats from ground speed, wind from
 * speed and height, a flight drone once airborne, rain and thunder from the weather, birds
 * on calm clear days. One-shot sounds (digging, a teleport) are triggered by the game.
 *
 * Rules:
 *  - Sound starts only from a user gesture (start()), as browsers require.
 *  - No audio device, or a context that refuses to start, makes every call a silent no-op.
 *    Sound can never break the game.
 *  - Mute is a pin: once muted, nothing plays until unmuted.
 *  - Randomness is injectable, so tests are deterministic.
 */

/** The parts of an AudioParam this module uses. */
                     
                
                                                
                                                         
                                                            
 

                    
                                    
                         
 

/** The parts of a BaseAudioContext this module uses. */
                                   
                               
                              
                                
                 
                                        
                                       
                                               
                                                                                                                                                  
                                                                                        
                                                                                                                                                                       
                                                                                                            
 

                                                 
                                                 

                                
                             
                
                                           
                   
                    
                    
                                                                
                    
 

                                  
                                                                                   
                                          
                               
                  
                                 
                        
 

                                
                
                    
                
                   
                 
                   
 

const GROUNDED = 4; // metres: below this the player is on foot or mounted
const STEP_FILTER                                            = {
  grass: { f: 1700, q: 0.6 },
  dirt: { f: 900, q: 0.8 },
  stone: { f: 2600, q: 1.4 },
};

function defaultContext()                          {
  const g = globalThis                                                                                                             ;
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/** Seconds between footfalls at a ground speed (walking slows the cadence, running speeds it). */
function stepInterval(speed        )         {
  if (speed <= 0.3) return Infinity;
  if (speed > 12) return Math.max(0.17, 0.34 - (speed - 12) * 0.006); // hoofbeats
  return Math.min(0.62, Math.max(0.3, 0.66 - speed * 0.05));
}

/** Target loudness of each continuous layer for a state (0 to 1, before master volume). */
function layerLevels(s               )                                                 {
  const air = Math.min(1, Math.max(0, (s.altitude - GROUNDED) / 60));
  const wind = Math.min(1, 0.08 + s.speed / 140 + air * 0.35);
  const flight = air * Math.min(1, s.speed / 60);
  const rain = s.weather === "storm" ? 0.9 : s.weather === "rain" ? 0.5 : 0;
  return { wind, flight, rain };
}

class Ambience {
          makeContext                               ;
          random              ;
          volume        ;
          ctx                          = null;
          master                                          = null;
          noise                                                     = null;
          wind                                                               = null;
          flight                                                               = null;
          rain                             = null;
          stepClock = 0;
          dripClock = 0;
          thunderClock = 0;
          chirpClock = 0;
          isMuted = false;
           stats                = { steps: 0, hoofbeats: 0, drips: 0, thunders: 0, chirps: 0, oneShots: 0 };

  constructor(options                  = {}) {
    this.makeContext = options.context ?? defaultContext;
    this.random = options.random ?? Math.random;
    this.volume = options.volume ?? 0.7;
  }

  get enabled()          {
    return this.ctx !== null;
  }

  get muted()          {
    return this.isMuted;
  }

  /** Call from a click or key handler. Returns false (and stays silent) if audio is unavailable. */
  start()          {
    if (this.ctx) {
      try {
        void this.ctx.resume?.();
      } catch {
        // A context that cannot resume stays silent; the game carries on.
      }
      return true;
    }
    let ctx                          = null;
    try {
      ctx = this.makeContext();
      if (!ctx) return false;
      void ctx.resume?.();
      this.build(ctx);
      this.ctx = ctx;
      this.thunderClock = 6 + this.random() * 8;
      this.chirpClock = 1 + this.random() * 3;
      return true;
    } catch {
      this.ctx = null;
      this.master = null;
      try {
        void ctx?.close?.();
      } catch {
        // Nothing more to release.
      }
      return false;
    }
  }

  setMuted(muted         )       {
    this.isMuted = muted;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.15);
  }

  setVolume(volume        )       {
    this.volume = Math.min(1, Math.max(0, volume));
    if (!this.isMuted) this.setMuted(false);
  }

          build(ctx                  )       {
    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    master.gain.setTargetAtTime(this.isMuted ? 0 : this.volume, ctx.currentTime, 0.6);
    this.master = master;
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = this.random() * 2 - 1;
    this.noise = buf;

    const loop = (type        , f        , q        ) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = f;
      filter.Q.value = q;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      src.start(0, this.random() * 1.5);
      return { gain: gain.gain, filter };
    };
    this.wind = loop("bandpass", 380, 0.5);
    this.rain = { gain: loop("highpass", 2600, 0.3).gain };

    const flightGain = ctx.createGain();
    flightGain.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 420;
    lp.Q.value = 0.7;
    lp.connect(flightGain);
    flightGain.connect(master);
    const oscs = [55, 82.5, 110.3].map((f, i) => {
      const o = ctx.createOscillator();
      o.type = i === 2 ? "triangle" : "sawtooth";
      o.frequency.value = f;
      o.detune.value = (i - 1) * 7;
      const g = ctx.createGain();
      g.gain.value = i === 2 ? 0.25 : 0.5;
      o.connect(g);
      g.connect(lp);
      o.start();
      return o;
    });
    this.flight = { gain: flightGain.gain, oscs };
  }

  /** Short filtered noise burst: footsteps, hoofbeats, rain drips, digging, thunder. */
          burst(at        , dur        , type        , f        , q        , peak        , sweepTo         )       {
    const ctx = this.ctx ;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + this.random() * 0.4;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(f, at);
    if (sweepTo) filter.frequency.linearRampToValueAtTime(sweepTo, at + dur);
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + Math.min(0.012, dur / 4));
    g.gain.linearRampToValueAtTime(0, at + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(at, this.random() * 1.5);
    src.stop(at + dur + 0.05);
  }

  /** Sine with a pitch glide: bird calls, the teleport shimmer. */
          tone(at        , dur        , from        , to        , peak        , type = "sine")       {
    const ctx = this.ctx ;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, at);
    o.frequency.linearRampToValueAtTime(to, at + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + Math.min(0.03, dur / 3));
    g.gain.linearRampToValueAtTime(0, at + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  /** Advance by dt seconds and follow the scene. Safe to call every frame, with or without audio. */
  update(s               , dt        )       {
    if (!this.ctx || dt <= 0) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const lv = layerLevels(s);
    const weather = s.weather ?? "clear";
    this.wind .gain.setTargetAtTime(lv.wind * 0.22, now, 0.4);
    this.wind .filter.frequency.setTargetAtTime(300 + s.speed * 6 + Math.min(400, s.altitude * 2), now, 0.5);
    this.flight .gain.setTargetAtTime(lv.flight * 0.12, now, 0.6);
    const pitch = 1 + Math.min(0.6, s.speed / 160);
    this.flight .oscs.forEach((o, i) => o.frequency.setTargetAtTime([55, 82.5, 110.3][i]  * pitch, now, 0.8));
    this.rain .gain.setTargetAtTime(lv.rain * 0.16, now, 0.8);
    if (this.isMuted) return;

    // Footsteps and hoofbeats, only on the ground.
    if (s.altitude < GROUNDED && s.speed > 0.3) {
      this.stepClock += dt;
      const every = stepInterval(s.speed);
      while (this.stepClock >= every) {
        this.stepClock -= every;
        if (s.speed > 12) {
          this.burst(now, 0.09, "lowpass", 240, 0.9, 0.5);
          this.burst(now + 0.07, 0.06, "lowpass", 320, 0.9, 0.3);
          this.stats.hoofbeats++;
        } else {
          const sf = STEP_FILTER[s.surface ?? "grass"];
          this.burst(now, 0.075 + this.random() * 0.03, "bandpass", sf.f * (0.85 + this.random() * 0.3), sf.q, 0.35);
          this.stats.steps++;
        }
      }
    } else this.stepClock = 0;

    // Rain drips and thunder.
    if (weather !== "clear") {
      const rate = weather === "storm" ? 14 : 6;
      this.dripClock += dt * rate;
      while (this.dripClock >= 1) {
        this.dripClock -= 1;
        this.burst(now + this.random() * 0.05, 0.02, "bandpass", 3000 + this.random() * 3000, 3, 0.05);
        this.stats.drips++;
      }
    }
    if (weather === "storm") {
      this.thunderClock -= dt;
      if (this.thunderClock <= 0) {
        this.thunderClock = 8 + this.random() * 12;
        this.burst(now, 3.2, "lowpass", 260, 0.8, 0.9, 60);
        this.stats.thunders++;
      }
    }

    // Birds: calm, clear, low, in daylight.
    const day = s.daylight ?? 1;
    if (weather === "clear" && day > 0.5 && s.altitude < GROUNDED && s.speed < 8) {
      this.chirpClock -= dt;
      if (this.chirpClock <= 0) {
        this.chirpClock = 2 + this.random() * 4;
        const base = 2400 + this.random() * 1800;
        const n = 2 + Math.floor(this.random() * 3);
        for (let i = 0; i < n; i++) this.tone(now + i * 0.11, 0.08, base, base * (1.15 + this.random() * 0.2), 0.04);
        this.stats.chirps++;
      }
    }
  }

  /** One-shot sounds the game triggers. */
  trigger(name                                           )       {
    if (!this.ctx || this.isMuted) return;
    const now = this.ctx.currentTime;
    if (name === "dig") {
      for (let i = 0; i < 3; i++) this.burst(now + i * 0.09, 0.12, "lowpass", 700 + this.random() * 300, 0.7, 0.45);
    } else if (name === "teleport") {
      this.tone(now, 1.6, 320, 1280, 0.08);
      this.tone(now + 0.05, 1.6, 480, 1920, 0.05, "triangle");
      this.burst(now, 1.6, "bandpass", 400, 1.2, 0.12, 3200);
    } else if (name === "arrive") {
      this.burst(now, 0.6, "bandpass", 3000, 0.8, 0.2, 500);
      this.tone(now, 0.5, 1400, 700, 0.05);
    } else {
      this.burst(now, 3.2, "lowpass", 260, 0.8, 0.9, 60);
      this.stats.thunders++;
    }
    this.stats.oneShots++;
  }

  dispose()       {
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    try {
      void ctx?.close?.();
    } catch {
      // Already closed.
    }
  }
}

return { stepInterval, layerLevels, Ambience };
})();

__m["packages/networking/src/sim.ts"] = (() => {
/**
 * The shared, deterministic player simulation for voxel worlds (slice 20).
 *
 * The server runs it to own movement and collision; clients run the same code to predict
 * their own player and replay unacknowledged inputs after each authoritative snapshot.
 * Both sides see the same terrain because committed edits are applied in the same order
 * (by server sequence number), so a correct client never needs a correction.
 */
const { applyEdits, makeVoxelField } = __m["packages/voxel/src/field.ts"];

/** Fixed simulation step: one input per step, 20 steps per second. */
const STEP_S = 0.05;
const TICK_HZ = 20;

const MOVE = {
  speed: 6, // m/s on foot
  gravity: 24, // m/s²
  jump: 7.5, // m/s
  stepUp: 0.6, // tallest ledge walked up without jumping
  radius: 0.35, // body radius for wall checks
  height: 1.8, // body height
  fallFloor: 90, // metres below the column surface where a falling player is put back
}         ;

/** A committed edit: the server's sequence number orders it, and the author is recorded. */
                                                  
              
                 
 

/**
 * Edits indexed by the 8 m cells their sphere touches, each cell's list kept in sequence
 * order, so a density query applies only nearby edits and always in commit order.
 */
class EditIndex {
  static          CELL = 8;
          cells = new Map                         ();
          bySeq = new Map                       ();
  /** Highest sequence number held. */
  maxSeq = 0;

  get size()         {
    return this.bySeq.size;
  }

  has(seq        )          {
    return this.bySeq.has(seq);
  }

  get(seq        )                            {
    return this.bySeq.get(seq);
  }

  /** All edits in sequence order. */
  all()                  {
    return [...this.bySeq.values()].sort((a, b) => a.seq - b.seq);
  }

  /** Insert an edit (in any order; it lands at its sequence position). Returns false if already held. */
  add(e               )          {
    if (this.bySeq.has(e.seq)) return false;
    this.bySeq.set(e.seq, e);
    if (e.seq > this.maxSeq) this.maxSeq = e.seq;
    const C = EditIndex.CELL;
    for (let cx = Math.floor((e.x - e.r) / C); cx <= Math.floor((e.x + e.r) / C); cx++)
      for (let cy = Math.floor((e.y - e.r) / C); cy <= Math.floor((e.y + e.r) / C); cy++)
        for (let cz = Math.floor((e.z - e.r) / C); cz <= Math.floor((e.z + e.r) / C); cz++) {
          const k = editCell(cx, cy, cz);
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          let i = list.length;
          while (i > 0 && list[i - 1] .seq > e.seq) i--;
          list.splice(i, 0, e);
        }
    return true;
  }

  /** Edits that can affect the density at a point, in sequence order. */
  at(x        , y        , z        )                           {
    const C = EditIndex.CELL;
    if (!this.bySeq.size) return NONE;
    return this.cells.get(editCell(Math.floor(x / C), Math.floor(y / C), Math.floor(z / C))) ?? NONE;
  }

  /** Edits whose sphere reaches into a box, in sequence order. */
  inBox(min                          , max                          )                  {
    const C = EditIndex.CELL;
    const seen = new Set        ();
    const out                  = [];
    for (let cx = Math.floor(min[0] / C); cx <= Math.floor(max[0] / C); cx++)
      for (let cy = Math.floor(min[1] / C); cy <= Math.floor(max[1] / C); cy++)
        for (let cz = Math.floor(min[2] / C); cz <= Math.floor(max[2] / C); cz++)
          for (const e of this.cells.get(editCell(cx, cy, cz)) ?? NONE) {
            if (seen.has(e.seq)) continue;
            if (e.x + e.r < min[0] || e.x - e.r > max[0] || e.y + e.r < min[1] || e.y - e.r > max[1] || e.z + e.r < min[2] || e.z - e.r > max[2]) continue;
            seen.add(e.seq);
            out.push(e);
          }
    return out.sort((a, b) => a.seq - b.seq);
  }
}
const NONE                           = [];
/** 8 m cell key as one number: x and z within ±262 km, y within ±16 km. */
const editCell = (cx        , cy        , cz        ) => ((cx + 0x8000) * 0x10000 + (cz + 0x8000)) * 0x1000 + (cy + 0x800);

/** Terrain the simulation collides with: the voxel field plus committed edits (plus, on a client, its own tentative edits). */
class SimTerrain {
           field            ;
           edits = new EditIndex();
  /** Client-side only: edits sent but not yet committed, applied after the committed ones. */
  tentative              = [];

  constructor(spec                        ) {
    this.field = "height" in spec ? spec : makeVoxelField(spec);
  }

  // Column heights recently asked for. A step queries the same few columns many times
  // (a body is checked at several heights); the cache is exact (same x and z), so it
  // never changes a result.
          hx = new Float64Array(16).fill(NaN);
          hz = new Float64Array(16);
          hv = new Float64Array(16);
          hNext = 0;

  height(x        , z        )         {
    for (let i = 0; i < 16; i++) if (this.hx[i] === x && this.hz[i] === z) return this.hv[i] ;
    const h = this.field.height(x, z);
    const i = this.hNext;
    this.hx[i] = x;
    this.hz[i] = z;
    this.hv[i] = h;
    this.hNext = (i + 1) & 15;
    return h;
  }

  density(x        , y        , z        )         {
    const h = this.height(x, z);
    let d = applyEdits(this.field.base(x, y, z, h), x, y, z, this.edits.at(x, y, z));
    if (this.tentative.length) d = applyEdits(d, x, y, z, this.tentative);
    return d;
  }

  solid(x        , y        , z        )          {
    return this.density(x, y, z) > 0;
  }

  /** Highest ground at or below `fromY` within `depth` metres, to about 0.03 m, or null. */
  groundBelow(x        , z        , fromY        , depth        )                {
    if (this.solid(x, fromY, z)) return null;
    const step = 0.25;
    // Sample on a fixed world grid, so the answer does not depend on where the search
    // starts: a player standing still gets the same ground every step.
    const top = Math.floor(fromY / step) * step;
    for (let y = top; y >= fromY - depth - step; y -= step) {
      if (this.solid(x, y, z)) {
        let lo = y, hi = y + step;
        for (let i = 0; i < 3; i++) {
          const mid = (lo + hi) / 2;
          if (this.solid(x, mid, z)) lo = mid;
          else hi = mid;
        }
        return hi;
      }
    }
    return null;
  }

  /** Does a standing body at (x, y, z) (feet) overlap solid ground above its step height? */
  bodyBlocked(x        , y        , z        )          {
    const r = MOVE.radius;
    for (const h of [MOVE.stepUp + 0.05, 1.0, MOVE.height - 0.1]) {
      if (this.solid(x, y + h, z)) return true;
      if (this.solid(x + r, y + h, z) || this.solid(x - r, y + h, z) || this.solid(x, y + h, z + r) || this.solid(x, y + h, z - r)) return true;
    }
    return false;
  }

  /** Where a new player stands at (x, z): on top of the ground, never inside it. */
  spawnAt(x        , z        )              {
    const h = this.field.height(x, z);
    const g = this.groundBelow(x, z, h + 40, 140) ?? h;
    return { x, y: g, z, vx: 0, vy: 0, vz: 0, ground: true };
  }
}

                              
            
            
            
             
             
             
                  
 

/** One step of player intent. mx/mz is a direction (length clamped to 1); yaw only for display. */
                            
              
             
             
                
              
 

const finite = (v        , d = 0) => (Number.isFinite(v) ? v : d);

/** Clamp an input to what a legitimate client can send (the server applies this to every input). */
function sanitizeInput(i           )            {
  let mx = finite(i.mx), mz = finite(i.mz);
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  return { seq: i.seq >>> 0, mx, mz, jump: !!i.jump, yaw: finite(i.yaw) };
}

/**
 * Advance a player one fixed step. Deterministic: the same state, input and terrain give
 * the same result on every machine that runs this JavaScript.
 */
function stepPlayer(s             , raw           , t            )              {
  const input = sanitizeInput(raw);
  const dt = STEP_S;
  const vx = input.mx * MOVE.speed, vz = input.mz * MOVE.speed;
  let vy = s.vy - MOVE.gravity * dt;
  if (input.jump && s.ground) vy = MOVE.jump;
  let x = s.x, y = s.y, z = s.z;

  // Horizontal: each axis separately, so a player slides along a wall. Walking up a ledge
  // no taller than stepUp is allowed; anything taller blocks.
  const tryMove = (nx        , nz        )          => {
    if (!t.bodyBlocked(nx, y, nz)) {
      x = nx;
      z = nz;
      return true;
    }
    return false;
  };
  if (vx) tryMove(x + vx * dt, z);
  if (vz) tryMove(x, z + vz * dt);

  // Vertical.
  let ground = false;
  const ny = y + vy * dt;
  if (vy > 0) {
    if (t.solid(x, ny + MOVE.height, z)) vy = 0; // head hits a ceiling
    else y = ny;
  } else {
    const g = t.groundBelow(x, z, y + MOVE.stepUp, MOVE.stepUp + Math.max(0.3, -vy * dt + 0.05));
    if (g !== null && g >= ny) {
      y = g;
      vy = 0;
      ground = true;
    } else y = ny;
  }

  // A player who fell out of the world is put back on the surface of the column.
  if (y < t.field.height(x, z) - MOVE.fallFloor) {
    const back = t.spawnAt(x, z);
    return { ...back, ground: true };
  }
  return { x, y, z, vx, vy, vz, ground };
}

/** Distance between two predicted states, for reconciliation statistics. */
function stateError(a             , b             )         {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

return { STEP_S, TICK_HZ, MOVE, EditIndex, SimTerrain, sanitizeInput, stepPlayer, stateError };
})();

__m["packages/networking/src/protocol.ts"] = (() => {
/**
 * Wire protocol for the authoritative realm (slice 20).
 *
 * The protocol assumes an unreliable link, so the same messages work over WebSocket, and
 * over a datagram transport where messages can be lost or reordered:
 *  - inputs carry the last few steps again, so a lost message loses nothing;
 *  - snapshots carry full state for the players in interest (no deltas to lose);
 *  - edits, edit results and progression travel on a reliable channel: numbered messages,
 *    a cumulative ack, resend after a timeout, delivery in order.
 *
 * Control messages are JSON text. Snapshots, the bulk of the traffic, are binary.
 */
                                                       
                                                                     

const PROTOCOL = 1;

                              
              
               
                 
                                 
 

const emptyProgression = ()              => ({ ore: 0, digs: 0, builds: 0, quests: {} });

/** Reliable payloads, server to client. */
                            
                                    
                                                                           
                                                      

/** Reliable payloads, client to server. */
                                                                                                                                      

/** [seq, op (0 remove, 1 add), x, y, z, r, author] */
                                                                               

                           
                                                                                         
                                                                                        
                                              
                             
                 

                           
     
                                                                                             
                                                                                               
                                                                                          
                                                                  
     
                                                                                                                                                                                                                                   
                                                         
                             
                                    

const encodeInput = (i           )                                          => [i.seq, round3(i.mx), round3(i.mz), i.jump ? 1 : 0, round3(i.yaw)];
const decodeInput = (a         )                   => {
  if (!Array.isArray(a) || a.length < 5) return null;
  const [seq, mx, mz, jump, yaw] = a            ;
  if (![seq, mx, mz, yaw].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  return { seq: seq  >>> 0, mx: mx , mz: mz , jump: jump === 1, yaw: yaw  };
};
const round3 = (v        ) => Math.round(v * 1000) / 1000;

const editToWire = (e                                             )           => [e.seq, e.op === "add" ? 1 : 0, e.x, e.y, e.z, e.r, e.author];
const editFromWire = (w          ) => ({ seq: w[0], op: (w[1] ? "add" : "remove")                   , x: w[2], y: w[3], z: w[4], r: w[5], author: w[6] });

/**
 * Binary snapshot.
 * Header (52 bytes):
 *   u8  kind (1)        u8  flags (bit0: you are on the ground)   u16 entity count
 *   u32 tick            u32 last input seq applied to you          u32 reliable ack (yours)
 *   f64 ping echo (client clock)
 *   f32 x, y, z, vx, vy, vz (your authoritative state)
 * Entities (ENTITY_BYTES each):
 *   u32 id  f32 x  f32 y  f32 z  u8 yaw (256 steps)  u8 flags (bit0 digging, bit1 building)
 */
const SNAPSHOT_KIND = 1;
const HEADER_BYTES = 52;
const ENTITY_BYTES = 18;

                                 
             
            
            
            
              
                
 

                           
               
                    
              
               
                   
                             
 

/** Write one entity into a buffer (the server writes each player once per tick and copies it). */
function writeEntity(view          , at        , e                )       {
  view.setUint32(at, e.id, true);
  view.setFloat32(at + 4, e.x, true);
  view.setFloat32(at + 8, e.y, true);
  view.setFloat32(at + 12, e.z, true);
  view.setUint8(at + 16, Math.round(((((e.yaw / (2 * Math.PI)) % 1) + 1) % 1) * 256) & 255);
  view.setUint8(at + 17, e.flags & 255);
}

function writeHeader(view          , s                            , count        )       {
  view.setUint8(0, SNAPSHOT_KIND);
  view.setUint8(1, s.you.ground ? 1 : 0);
  view.setUint16(2, count, true);
  view.setUint32(4, s.tick, true);
  view.setUint32(8, s.lastInput, true);
  view.setUint32(12, s.ack, true);
  view.setFloat64(16, s.ping, true);
  const y = s.you;
  // Authoritative state is sent as f32; the server keeps its own state rounded to f32 too,
  // so client replay starts from exactly the state the server continues from.
  view.setFloat32(24, y.x, true);
  view.setFloat32(28, y.y, true);
  view.setFloat32(32, y.z, true);
  view.setFloat32(36, y.vx, true);
  view.setFloat32(40, y.vy, true);
  view.setFloat32(44, y.vz, true);
  view.setUint32(48, 0, true);
}

function encodeSnapshot(s          )             {
  const buf = new Uint8Array(HEADER_BYTES + s.entities.length * ENTITY_BYTES);
  const view = new DataView(buf.buffer);
  writeHeader(view, s, s.entities.length);
  s.entities.forEach((e, i) => writeEntity(view, HEADER_BYTES + i * ENTITY_BYTES, e));
  return buf;
}

function decodeSnapshot(data                          )                  {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (u8.byteLength < HEADER_BYTES) return null;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (view.getUint8(0) !== SNAPSHOT_KIND) return null;
  const count = view.getUint16(2, true);
  if (u8.byteLength < HEADER_BYTES + count * ENTITY_BYTES) return null;
  const entities                   = [];
  for (let i = 0; i < count; i++) {
    const at = HEADER_BYTES + i * ENTITY_BYTES;
    entities.push({
      id: view.getUint32(at, true),
      x: view.getFloat32(at + 4, true),
      y: view.getFloat32(at + 8, true),
      z: view.getFloat32(at + 12, true),
      yaw: (view.getUint8(at + 16) / 256) * 2 * Math.PI,
      flags: view.getUint8(at + 17),
    });
  }
  return {
    tick: view.getUint32(4, true),
    lastInput: view.getUint32(8, true),
    ack: view.getUint32(12, true),
    ping: view.getFloat64(16, true),
    you: {
      x: view.getFloat32(24, true),
      y: view.getFloat32(28, true),
      z: view.getFloat32(32, true),
      vx: view.getFloat32(36, true),
      vy: view.getFloat32(40, true),
      vz: view.getFloat32(44, true),
      ground: (view.getUint8(1) & 1) === 1,
    },
    entities,
  };
}

/** Round a state to what an f32 snapshot carries. */
function toF32(s             )              {
  const f = Math.fround;
  return { x: f(s.x), y: f(s.y), z: f(s.z), vx: f(s.vx), vy: f(s.vy), vz: f(s.vz), ground: s.ground };
}

/**
 * Reliable, ordered channel over an unreliable link. The sender numbers messages from 1 and
 * resends any not yet acknowledged; the receiver delivers in order and acknowledges the
 * highest contiguous number. Duplicates are dropped.
 */
class ReliableChannel          {
          nextOut = 1;
          unacked = new Map                                                   ();
          received = 0;
          early = new Map            ();
  resendMs        ;
  resent = 0;

  constructor(resendMs = 250) {
    this.resendMs = resendMs;
  }

  /** Queue a message; returns its number. The caller sends {r, m} now. */
  send(m     , now        )         {
    const r = this.nextOut++;
    this.unacked.set(r, { m, sentAt: now, tries: 1 });
    return r;
  }

  /** Messages due for resending. */
  due(now        )                          {
    const out                          = [];
    for (const [r, u] of this.unacked) {
      if (now - u.sentAt >= this.resendMs * Math.min(4, u.tries)) {
        u.sentAt = now;
        u.tries++;
        this.resent++;
        out.push({ r, m: u.m });
      }
    }
    return out;
  }

  /** All unacknowledged messages (to send again at once after a reconnect). */
  pending()                          {
    return [...this.unacked].map(([r, u]) => ({ r, m: u.m }));
  }

  onAck(ack        )       {
    for (const r of this.unacked.keys()) if (r <= ack) this.unacked.delete(r);
  }

  /** Accept an incoming message; returns the messages now deliverable, in order. */
  receive(r        , m    )       {
    if (r <= this.received || this.early.has(r)) return [];
    this.early.set(r, m);
    const out       = [];
    while (this.early.has(this.received + 1)) {
      out.push(this.early.get(this.received + 1) );
      this.early.delete(this.received + 1);
      this.received++;
    }
    return out;
  }

  /** Cumulative ack to send to the other side. */
  get ack()         {
    return this.received;
  }

  get inFlight()         {
    return this.unacked.size;
  }
}

return { PROTOCOL, emptyProgression, encodeInput, decodeInput, editToWire, editFromWire, SNAPSHOT_KIND, HEADER_BYTES, ENTITY_BYTES, writeEntity, writeHeader, encodeSnapshot, decodeSnapshot, toF32, ReliableChannel };
})();

__m["packages/networking/src/client.ts"] = (() => {
/**
 * Realm client (slice 20): predicts its own player with the shared simulation, reconciles
 * against authoritative snapshots, interpolates other players, applies committed edits in
 * server order, shows its own digs at once (tentatively) and rolls them back if the server
 * rejects them, and reconnects on its own, resuming the same player.
 *
 * Works with the browser WebSocket and Node's global WebSocket (Node 22+).
 */
const { SimTerrain, STEP_S, stepPlayer } = __m["packages/networking/src/sim.ts"];
const { PROTOCOL, ReliableChannel, decodeSnapshot, editFromWire, emptyProgression, encodeInput, toF32 } = __m["packages/networking/src/protocol.ts"];
                                                                     

                             
                     
                     
                           
                                              
                                        
                                                     
                                         
                                         
 

                                
              
                
                 
                                                                       
                           
                                                          
                                       
                                                                          
                           
                                                           
                      
                     
 

                               
             
            
            
            
              
                
 

                     
             
                  
               
 

                               
                                                                            
                                           
                                                       
                                                      
                                       
                                                            
 

function randomToken()         {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

class RealmClient {
           options               ;
  terrain                    = null;
  spec                   = null;
  id = -1;
  token                    ;
  epoch = "";
  status                                      = "offline";
  /** Predicted state of this player (what the player sees). */
  state                     = null;
  /** Visual offset that hides a correction: decays to zero. */
  smoothing = { x: 0, y: 0, z: 0 };
  progress              = emptyProgression();
           remotes = new Map                                                                           ();
  events               = {};
           stats = {
    snapshots: 0,
    corrections: 0,
    maxCorrection: 0,
    rtt: []            ,
    reconnects: 0,
    bytesIn: 0,
    editsSent: 0,
    editsRejected: 0,
    editsCommitted: 0,
    resent: 0,
  };
          ws                    = null;
          channel = new ReliableChannel                                ();
          seq = 0;
          pending              = [];
          acc = 0;
          tentative              = [];
          nextEditId = (Math.random() * 1e9) | 0;
          serverTick = 0;
          lastPing = 0;
          session = -1;
          welcomeTick = -1;
          tickAt = 0;
          stopped = false;
          backoff = 250;
          retry                                       = null;
                   now              ;

  constructor(o               ) {
    this.options = o;
    // Our own random token from the start, so a hello resent after a lost welcome is idempotent.
    this.token = o.token ?? randomToken();
    this.now = o.now ?? (() => performance.now());
  }

  connect()       {
    this.stopped = false;
    this.setStatus("connecting");
    const make = this.options.socket ?? ((url        ) => new (globalThis                                                           ).WebSocket(url));
    const ws = make(this.options.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    const hello = () => this.send({ t: "hello", proto: PROTOCOL, name: this.options.name ?? "player", token: this.token, spawn: this.options.spawn });
    ws.onopen = () => {
      hello();
      // On a lossy link the hello or the welcome can be lost: ask again until welcomed.
      const again = setInterval(() => (this.ws !== ws || this.status === "online" || ws.readyState !== 1 ? clearInterval(again) : hello()), 1000);
    };
    ws.onmessage = (e) => this.message(e.data);
    ws.onclose = () => this.closed(ws);
    ws.onerror = () => {};
  }

  /** Close for good (no reconnect). */
  close()       {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    try {
      this.send({ t: "bye" });
      this.ws?.close(1000, "bye");
    } catch {
      /* closed */
    }
    this.setStatus("offline");
  }

  /** Drop the connection without saying goodbye (tests and the showcase's "drop" button). */
  drop()       {
    try {
      this.ws?.close(4001, "dropped");
    } catch {
      /* closed */
    }
  }

          setStatus(s                       )       {
    if (this.status === s) return;
    this.status = s;
    this.events.status?.(s);
  }

          closed(ws            )       {
    if (ws !== this.ws) return;
    this.ws = null;
    this.setStatus("offline");
    if (this.stopped || this.options.reconnect === false) return;
    this.retry = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(2000, this.backoff * 2);
  }

          send(m               )       {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
  }

          message(data         )       {
    if (typeof data !== "string") {
      const buf = data               ;
      this.stats.bytesIn += buf.byteLength;
      this.snapshot(buf);
      return;
    }
    this.stats.bytesIn += data.length;
    let m               ;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (m.t === "welcome") return this.welcome(m);
    if (m.t === "rel") {
      // Only for the session we were welcomed into; anything else is left unacknowledged.
      if (this.status !== "online" || m.s !== this.session) return;
      for (const r of this.channel.receive(m.r, m.m)) this.reliable(r);
      this.send({ t: "ack", ack: this.channel.ack });
    } else if (m.t === "refuse") {
      this.stopped = true;
    }
  }

          welcome(m                                          )       {
    const first = this.id < 0;
    if (!first) this.stats.reconnects++;
    this.id = m.id;
    this.token = m.token;
    this.epoch = m.serverEpoch;
    this.session = m.session;
    this.welcomeTick = m.tick;
    if (!this.terrain || JSON.stringify(this.spec) !== JSON.stringify(m.spec)) {
      this.spec = m.spec;
      this.terrain = new SimTerrain(m.spec);
    }
    // The session starts over: inputs from 1, a fresh reliable channel, our authoritative state.
    this.state = { ...m.state };
    this.pending = [];
    this.seq = 0;
    this.channel = new ReliableChannel();
    this.progress = m.progress;
    this.backoff = 250;
    this.setStatus("online");
    // Edits not yet decided are submitted again; the server answers a known id with the same result.
    for (const t of this.tentative) if (t.seq === undefined) this.submit(t);
    this.events.welcome?.({ id: m.id, resumed: m.resumed, epoch: m.serverEpoch });
  }

          reliable(m                )       {
    const T = this.terrain ;
    if (m.k === "edits") {
      const added                  = [];
      for (const w of m.list) {
        const e = editFromWire(w);
        if (T.edits.add(e)) added.push(e);
      }
      // A tentative edit is dropped once its committed copy is in the world.
      this.tentative = this.tentative.filter((t) => t.seq === undefined || !T.edits.has(t.seq));
      T.tentative = this.tentative.map((t) => t.edit);
      if (added.length) this.events.edits?.(added);
    } else if (m.k === "result") {
      const t = this.tentative.find((x) => x.id === m.id);
      if (!t) return;
      if (m.ok) {
        t.seq = m.seq;
        this.stats.editsCommitted++;
        if (T.edits.has(m.seq )) this.tentative = this.tentative.filter((x) => x !== t);
      } else {
        this.stats.editsRejected++;
        this.tentative = this.tentative.filter((x) => x !== t);
        this.events.rejected?.(t.edit, m.reason ?? "rejected");
      }
      T.tentative = this.tentative.map((x) => x.edit);
    } else if (m.k === "progress") {
      this.progress = m.p;
      this.events.progress?.(m.p, m.reason);
    }
  }

          snapshot(buf             )       {
    const s = decodeSnapshot(buf);
    if (!s || !this.terrain || !this.state) return;
    if (s.tick < this.serverTick) return; // older than one already applied (reordered link)
    if (this.status !== "online" || s.tick <= this.welcomeTick) return; // from before this session
    this.stats.snapshots++;
    const now = this.now();
    this.serverTick = s.tick;
    this.tickAt = now;
    this.channel.onAck(s.ack);
    // One sample per input echoed: later snapshots repeat the same ping until a newer input lands.
    if (s.ping > 0 && s.ping !== this.lastPing) {
      this.lastPing = s.ping;
      this.stats.rtt.push(now - s.ping);
      if (this.stats.rtt.length > 4000) this.stats.rtt.splice(0, 2000);
    }
    // Reconcile: start from the authoritative state, replay inputs the server has not applied.
    this.pending = this.pending.filter((i) => i.seq > s.lastInput);
    let st              = { ...s.you };
    for (const i of this.pending) st = toF32(stepPlayer(st, i, this.terrain));
    const err = Math.hypot(st.x - this.state.x, st.y - this.state.y, st.z - this.state.z);
    if (err > 0.01) {
      this.stats.corrections++;
      this.stats.maxCorrection = Math.max(this.stats.maxCorrection, err);
      // Show the correction gradually unless it is a jump across the map.
      if (err < 4) {
        this.smoothing.x += this.state.x - st.x;
        this.smoothing.y += this.state.y - st.y;
        this.smoothing.z += this.state.z - st.z;
      }
      this.events.correction?.(err);
    }
    this.state = st;
    for (const e of s.entities) {
      let r = this.remotes.get(e.id);
      if (!r) this.remotes.set(e.id, (r = { samples: [], lastSeen: now }));
      r.samples.push({ t: s.tick, e });
      if (r.samples.length > 12) r.samples.shift();
      r.lastSeen = now;
    }
  }

  /**
   * Advance by `ms` of real time with the player's intent. Runs fixed 50 ms steps: each is
   * predicted here and sent to the server (with the last three again, for loss).
   */
  update(ms        , intent                                                          )       {
    const decay = Math.exp(-ms / 100);
    this.smoothing.x *= decay;
    this.smoothing.y *= decay;
    this.smoothing.z *= decay;
    for (const r of this.channel.due(this.now())) {
      this.stats.resent++;
      this.send({ t: "rel", r: r.r, m: r.m });
    }
    if (!this.state || !this.terrain || this.status !== "online") return;
    this.acc += ms;
    let steps = 0;
    while (this.acc >= STEP_S * 1000 && steps < 5) {
      this.acc -= STEP_S * 1000;
      steps++;
      const input            = { seq: ++this.seq, mx: intent.mx, mz: intent.mz, jump: !!intent.jump, yaw: intent.yaw ?? 0 };
      this.state = toF32(stepPlayer(this.state, input, this.terrain));
      this.pending.push(input);
      if (this.pending.length > 200) this.pending.shift();
      const recent = this.pending.slice(-4).map(encodeInput);
      this.send({ t: "in", i: recent, ack: this.channel.ack, ping: this.now() });
    }
    if (this.acc > STEP_S * 1000 * 5) this.acc = 0;
    // Forget players not heard of for 1.5 s (they left interest).
    const now = this.now();
    for (const [id, r] of this.remotes) if (now - r.lastSeen > 1500) this.remotes.delete(id);
  }

  /** Dig or build. Applied locally at once; rolled back if the server rejects it. */
  edit(op                 , x        , y        , z        , r        )         {
    const t            = { id: ++this.nextEditId, edit: { op, x, y, z, r } };
    this.tentative.push(t);
    if (this.terrain) this.terrain.tentative = this.tentative.map((e) => e.edit);
    this.stats.editsSent++;
    this.submit(t);
    return t.id;
  }

          submit(t           )       {
    const m                 = { k: "edit", id: t.id, op: t.edit.op, x: t.edit.x, y: t.edit.y, z: t.edit.z, r: t.edit.r, base: this.terrain?.edits.maxSeq ?? 0 };
    const r = this.channel.send(m, this.now());
    this.send({ t: "rel", r, m });
  }

  /** Remote players, interpolated `interpolationMs` behind the newest snapshot. */
  players()                 {
    const delayTicks = (this.options.interpolationMs ?? 150) / (STEP_S * 1000);
    const renderTick = this.serverTick + (this.now() - this.tickAt) / (STEP_S * 1000) - delayTicks;
    const out                 = [];
    for (const [id, r] of this.remotes) {
      const s = r.samples;
      let a = s[0] , b = s[s.length - 1] ;
      for (let i = 0; i < s.length - 1; i++) if (s[i] .t <= renderTick && s[i + 1] .t >= renderTick) { a = s[i] ; b = s[i + 1] ; break; }
      const span = b.t - a.t;
      const k = span > 0 ? Math.max(0, Math.min(1, (renderTick - a.t) / span)) : 1;
      out.push({ id, x: a.e.x + (b.e.x - a.e.x) * k, y: a.e.y + (b.e.y - a.e.y) * k, z: a.e.z + (b.e.z - a.e.z) * k, yaw: b.e.yaw, flags: b.e.flags });
    }
    return out;
  }

  /** Committed plus tentative edits in the order the world applies them (for the renderer). */
  worldEdits()              {
    return [...(this.terrain?.edits.all() ?? []), ...this.tentative.map((t) => t.edit)];
  }

  get pendingInputs()         {
    return this.pending.length;
  }

  get tentativeEdits()         {
    return this.tentative.length;
  }
}

return { RealmClient };
})();

__m["packages/server/src/sha256.ts"] = (() => {
/**
 * SHA-256 (FIPS 180-4) in plain JavaScript, synchronous, so the realm runs the same in
 * Node and in a browser page. Used to store session tokens as hashes and to fingerprint
 * the committed world; not on any hot path.
 */
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Hex(text        )         {
  const msg = new TextEncoder().encode(text);
  const bitLen = msg.length * 8;
  const total = ((msg.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[msg.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(total - 4, bitLen >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15] , b = w[i - 2] ;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16]  + s0 + w[i - 7]  + s1) >>> 0;
    }
    let a = h[0] , b = h[1] , c = h[2] , d = h[3] , e = h[4] , f = h[5] , g = h[6] , k = h[7] ;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (k + S1 + ch + K[i]  + w[i] ) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]  + a) >>> 0;
    h[1] = (h[1]  + b) >>> 0;
    h[2] = (h[2]  + c) >>> 0;
    h[3] = (h[3]  + d) >>> 0;
    h[4] = (h[4]  + e) >>> 0;
    h[5] = (h[5]  + f) >>> 0;
    h[6] = (h[6]  + g) >>> 0;
    h[7] = (h[7]  + k) >>> 0;
  }
  return [...h].map((x) => x.toString(16).padStart(8, "0")).join("");
}

/** Random hex from the platform's cryptographic generator (Web Crypto, in Node and browsers). */
function randomHex(bytes        )         {
  const b = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

return { sha256Hex, randomHex };
})();

__m["packages/server/src/store.ts"] = (() => {
/**
 * Realm storage contract and the in-memory store (portable: no Node APIs, so it also runs
 * in a browser page). The file-backed journal is in journal.ts.
 *
 * Committed means durable: the realm appends a commit's records, calls commit(), and only
 * then tells any client the edit or progression is committed. Replay is idempotent (edits
 * keyed by sequence number, player records replace the previous one).
 */
                                                                 
                                                                    

                               
             
                                                                        
                    
               
                        
                                                                                
                                       
                                                                                                              
                                                                      
 

                             
             
                 
                  
                         
                          
 

                           
                                   
                                    
                                                            

                        
                     
                                                   
                                                                              
                   
                                   
                
                                                                                           
 

const emptyImage = ()             => ({ version: 1, nextId: 1, editSeq: 0, edits: [], players: [] });

function replay(image            , records                 )             {
  const edits = new Map(image.edits.map((e) => [e.seq, e]));
  const players = new Map(image.players.map((p) => [p.id, p]));
  for (const r of records) {
    if (r.k === "edit") {
      edits.set(r.e.seq, r.e);
      image.editSeq = Math.max(image.editSeq, r.e.seq);
    } else if (r.k === "player") {
      players.set(r.p.id, r.p);
      image.nextId = Math.max(image.nextId, r.p.id + 1);
    } else if (r.k === "pos") {
      const p = players.get(r.id);
      if (p) p.pos = r.pos;
    }
  }
  image.edits = [...edits.values()].sort((a, b) => a.seq - b.seq);
  image.players = [...players.values()];
  return image;
}

/** In-memory store (tests and throwaway realms). `durable` survives across instances sharing it. */
class MemoryStore                  {
          image            ;
          records                  = [];
          buffer                  = [];
           stats = { records: 0, commits: 0, syncs: 0, compactions: 0 };

  constructor(image             = emptyImage()) {
    this.image = structuredClone(image);
  }

  load()             {
    return replay(structuredClone(this.image), structuredClone(this.records));
  }

  append(r               )       {
    this.buffer.push(structuredClone(r));
    this.stats.records++;
  }

  commit()         {
    if (!this.buffer.length) return 0;
    this.records.push(...this.buffer);
    this.buffer = [];
    this.stats.commits++;
    this.stats.syncs++;
    return 0;
  }

  compact(image            )       {
    this.commit();
    this.image = structuredClone(image);
    this.records = [];
    this.stats.compactions++;
  }

  /** Simulates a crash: records appended but not committed are lost. */
  crash()       {
    this.buffer = [];
  }

  close()       {
    this.commit();
  }
}

return { emptyImage, replay, MemoryStore };
})();

__m["packages/server/src/realm.ts"] = (() => {
/**
 * The authoritative realm (slice 20). Transport-independent: the socket server feeds it
 * messages and sends what `tick()` returns, and tests can drive it directly.
 *
 * The realm owns:
 *  - movement and collision: clients send intent (a direction per 50 ms step), the realm
 *    runs the shared simulation; a client can never place itself;
 *  - voxel edits: validated, ordered by a sequence number, and applied by every client in
 *    that order, with conflict rules for overlapping edits;
 *  - progression: changed only by committed edits, durable before it is acknowledged;
 *  - interest: each client gets only nearby players (tiered rates, nearest first, capped)
 *    and only edits in its area, with the backlog of an area when it arrives there.
 */
const { randomHex, sha256Hex } = __m["packages/server/src/sha256.ts"];
const { MOVE, SimTerrain, TICK_HZ, sanitizeInput, stepPlayer } = __m["packages/networking/src/sim.ts"];
const { ENTITY_BYTES, HEADER_BYTES, PROTOCOL, ReliableChannel, editToWire, emptyProgression, toF32, writeHeader } = __m["packages/networking/src/protocol.ts"];
                                                          
const { MemoryStore } = __m["packages/server/src/store.ts"];

                               
                  
                
                                                    
                          
                                                         
                      
                                                                                                
                           
                           
                                                        
                         
                                                                   
                           
                                                             
                   
                                                     
                        
                 
                    
                            
                                                 
                    
 

                           
                        
                              
 

                  
                    
                     
              
                
                     
                    
                     
                                                                                                                
                      
                     
                  
                   
               
                                                           
                       
               
                                                                          
                                 
                     
                       
                                                                       
                 
                     
                                                                                            
                  
 

const AREA = 32;
/** Area cell key as one number (cells within ±1,000 km of the origin). */
const cellKey = (cx        , cz        ) => (cx + 0x8000) * 0x10000 + (cz + 0x8000);
const areaKey = (x        , z        ) => cellKey(Math.floor(x / AREA), Math.floor(z / AREA));
const cellX = (k        ) => Math.floor(k / 0x10000) - 0x8000;
const cellZ = (k        ) => (k % 0x10000) - 0x8000;
const NO_CELL = -1;
const hashToken = (t        ) => sha256Hex(t);

                              
              
                  
 

class Realm {
           options                                       ;
           terrain            ;
           store       ;
           epoch = randomHex(6);
  tick = 0;
          nextId        ;
          editSeq        ;
          records = new Map                      ();
          byToken = new Map                ();
          live = new Map                ();
          grid = new Map                     ();
          areaEdits = new Map                         ();
          pendingEdits                                                                   = [];
          entityBuf = new Uint8Array(0);
          entityIndex = new Map                ();
          session = 0;
           stats = {
    tickMs: []            ,
    commitMs: []            ,
    snapshotsSent: 0,
    bytesOut: 0,
    inputsApplied: 0,
    inputsDropped: 0,
    editsCommitted: 0,
    editsRejected: {}                          ,
    reconnects: 0,
    resumedAfterRestart: 0,
    visible: []            ,
    /** Server side: from an input's arrival to the snapshot that carries its result. */
    inputServerMs: []            ,
    /** Server side: from an edit's arrival to its durable result being sent. */
    editServerMs: []            ,
  };

  constructor(o              ) {
    this.options = {
      spec: o.spec,
      interestRadius: o.interestRadius ?? 96,
      visibleCap: o.visibleCap ?? 300,
      tiers: o.tiers ?? [24, 64],
      spawn: o.spawn ?? [0, 0],
      protectRadius: o.protectRadius ?? 8,
      allowSpawnHint: o.allowSpawnHint ?? false,
      graceMs: o.graceMs ?? 30000,
      compactAfter: o.compactAfter ?? 50000,
      reach: o.reach ?? 6,
      editRate: o.editRate ?? 4,
      maxInputsPerTick: o.maxInputsPerTick ?? 4,
      resendMs: o.resendMs ?? 250,
    };
    this.terrain = new SimTerrain(o.spec);
    this.store = o.store ?? new MemoryStore();
    const image = this.store.load();
    this.nextId = image.nextId;
    this.editSeq = image.editSeq;
    for (const e of image.edits) this.commitEditLocal(e);
    for (const p of image.players) {
      this.records.set(p.id, p);
      this.byToken.set(p.tokenHash, p.id);
    }
  }

  // ---------- sessions ----------

  /**
   * A client says hello. With a known token the player resumes (same id, position and
   * committed progression), also after a server restart. Returns the session number.
   */
  join(hello                                                                           , now        )                                                                               {
    if (hello.proto !== PROTOCOL) return { refuse: `protocol ${hello.proto} is not ${PROTOCOL}` };
    const name = String(hello.name ?? "player").slice(0, 24);
    let token = typeof hello.token === "string" && /^[0-9a-f]{32}$/.test(hello.token) ? hello.token : null;
    let rec = token ? this.records.get(this.byToken.get(hashToken(token)) ?? -1) : undefined;
    let resumed = !!rec;
    if (!rec) {
      // A client may choose its own random token for its first hello, so that resending a
      // hello whose answer was lost resumes the same player instead of creating another.
      token ??= randomHex(16);
      resumed = false;
      rec = { id: this.nextId++, tokenHash: hashToken(token), name, progress: emptyProgression(), pos: null, results: [] };
      this.records.set(rec.id, rec);
      this.byToken.set(rec.tokenHash, rec.id);
    }
    let p = this.live.get(rec.id);
    if (p) {
      this.stats.reconnects++;
    } else {
      if (resumed) this.stats.resumedAfterRestart++;
      let state             ;
      if (rec.pos) state = { x: rec.pos[0], y: rec.pos[1], z: rec.pos[2], vx: 0, vy: 0, vz: 0, ground: false };
      else {
        const [sx, sz] = this.options.allowSpawnHint && Array.isArray(hello.spawn) && hello.spawn.every(Number.isFinite) ? hello.spawn : this.spawnPoint(rec.id);
        state = this.terrain.spawnAt(sx, sz);
      }
      p = {
        rec,
        state: toF32(state),
        yaw: 0,
        flags: 0,
        flagsUntil: 0,
        lastInput: 0,
        queue: [],
        inputBudget: this.options.maxInputsPerTick,
        connected: true,
        session: 0,
        lastSeen: now,
        ping: 0,
        channel: new ReliableChannel(this.options.resendMs),
        out: [],
        cell: NO_CELL,
        sentEdits: new Map(),
        editTokens: this.options.editRate,
        editTokensAt: now,
        results: new Map(rec.results),
        dirty: false,
        posSavedAt: now,
        inputAt: 0,
      };
      this.live.set(rec.id, p);
    }
    if (!rec.pos) {
      // A new player's record, spawn position included, is durable before the welcome.
      rec.pos = [p.state.x, p.state.y, p.state.z];
      this.store.append({ k: "player", p: rec }, true);
      this.store.commit();
    }
    // Every hello starts a fresh session: a new reliable channel, the area's edits sent
    // again from the start (the client may have lost them), inputs numbered from 0.
    p.session = ++this.session;
    p.connected = true;
    p.lastSeen = now;
    p.channel = new ReliableChannel(this.options.resendMs);
    p.out = [];
    p.queue = [];
    p.lastInput = 0;
    p.sentEdits.clear();
    if (p.cell !== NO_CELL) this.grid.get(p.cell)?.delete(p);
    p.cell = NO_CELL;
    this.place(p);
    this.sendReliable(p, { k: "progress", p: rec.progress, reason: resumed ? "Resumed" : "New player" }, now);
    const welcome                = {
      t: "welcome",
      proto: PROTOCOL,
      id: rec.id,
      token: token ,
      spec: this.options.spec,
      state: p.state,
      lastInput: 0,
      progress: rec.progress,
      tickHz: TICK_HZ,
      resumed,
      serverEpoch: this.epoch,
      session: p.session,
      tick: this.tick,
    };
    return { id: rec.id, session: p.session, welcome };
  }

          spawnPoint(id        )                   {
    const a = id * 2.399963, r = 2 + (id % 5);
    return [this.options.spawn[0] + Math.cos(a) * r, this.options.spawn[1] + Math.sin(a) * r];
  }

  /** The connection behind a session closed. The player stays for the grace period. */
  disconnect(id        , session        , now        )       {
    const p = this.live.get(id);
    if (!p || p.session !== session) return;
    p.connected = false;
    p.lastSeen = now;
    this.savePos(p, now, true);
  }

  isCurrent(id        , session        )          {
    return this.live.get(id)?.session === session;
  }

  // ---------- input ----------

  inputs(id        , session        , list             , ack        , ping        , now        )       {
    const p = this.live.get(id);
    if (!p || p.session !== session) return;
    p.lastSeen = now;
    p.ping = ping;
    if (!p.inputAt) p.inputAt = performance.now();
    p.channel.onAck(ack);
    // Redundant copies of already applied inputs are ignored; new ones queue in order.
    for (const i of list) {
      if (i.seq <= p.lastInput || p.queue.some((q) => q.seq === i.seq)) continue;
      p.queue.push(sanitizeInput(i));
    }
    p.queue.sort((a, b) => a.seq - b.seq);
    if (p.queue.length > 40) {
      this.stats.inputsDropped += p.queue.length - 40;
      p.queue.splice(0, p.queue.length - 40);
    }
  }

  ack(id        , session        , ack        )       {
    const p = this.live.get(id);
    if (p && p.session === session) p.channel.onAck(ack);
  }

  reliable(id        , session        , r        , m                , now        )       {
    const p = this.live.get(id);
    if (!p || p.session !== session) return;
    p.lastSeen = now;
    for (const msg of p.channel.receive(r, m)) this.pendingEdits.push({ id, m: msg, session, at: performance.now() });
  }

  // ---------- edits ----------

  /** The rules an edit must pass. Overlapping edits that do not commute (a dig and a build) conflict unless the author had seen the earlier one. */
  checkEdit(p        , m                , now        )              {
    const { x, y, z, r } = m;
    if (![x, y, z, r, m.base].every((v) => typeof v === "number" && Number.isFinite(v))) return { ok: false, reason: "malformed" };
    if (m.op !== "remove" && m.op !== "add") return { ok: false, reason: "malformed" };
    if (r < 0.5 || r > 3) return { ok: false, reason: "size" };
    const [sx, sz] = this.options.spawn;
    if (Math.hypot(x - sx, z - sz) < this.options.protectRadius + r) return { ok: false, reason: "protected" };
    const s = p.state;
    if (Math.hypot(x - s.x, y - (s.y + 1.6), z - s.z) > this.options.reach + r) return { ok: false, reason: "reach" };
    if (y < this.terrain.field.height(x, z) - 60) return { ok: false, reason: "depth" };
    // Rate: a token bucket of editRate per second.
    p.editTokens = Math.min(this.options.editRate, p.editTokens + ((now - p.editTokensAt) / 1000) * this.options.editRate);
    p.editTokensAt = now;
    if (p.editTokens < 1) return { ok: false, reason: "rate" };
    if (m.op === "add") {
      if (p.rec.progress.ore < 1) return { ok: false, reason: "no ore" };
      // Never build inside anyone: that would trap them or push them through the ground.
      for (const q of this.live.values()) {
        const dy = Math.max(q.state.y, Math.min(y, q.state.y + MOVE.height)) - y;
        if (Math.hypot(q.state.x - x, dy, q.state.z - z) < r + MOVE.radius + 0.1) return { ok: false, reason: "occupied" };
      }
    }
    for (const e of this.terrain.edits.inBox([x - r, y - r, z - r], [x + r, y + r, z + r])) {
      if (e.seq <= m.base || e.author === p.rec.id || e.op === m.op) continue;
      if (Math.hypot(e.x - x, e.y - y, e.z - z) < e.r + r) return { ok: false, reason: "conflict" };
    }
    return { ok: true };
  }

          commitEditLocal(e               )       {
    this.terrain.edits.add(e);
    const k = areaKey(e.x, e.z);
    let list = this.areaEdits.get(k);
    if (!list) this.areaEdits.set(k, (list = []));
    list.push(e);
  }

          processEdits(now        )       {
    const committed                  = [];
    const answered                                          = [];
    for (const { id, m, session, at } of this.pendingEdits) {
      const p = this.live.get(id);
      if (!p || p.session !== session) continue;
      const known = p.results.get(m.id);
      if (known) {
        // A resend of an edit already decided (after a reconnect or restart): same answer.
        this.sendReliable(p, { k: "result", id: m.id, ...known }, now);
        continue;
      }
      const v = this.checkEdit(p, m, now);
      let result                                                ;
      if (v.ok) {
        p.editTokens -= 1;
        const e                = { seq: ++this.editSeq, op: m.op, x: m.x, y: m.y, z: m.z, r: m.r, author: p.rec.id };
        this.commitEditLocal(e);
        this.store.append({ k: "edit", e }, true);
        committed.push(e);
        const prog = p.rec.progress;
        if (m.op === "remove") {
          prog.digs++;
          prog.ore += m.y < this.terrain.field.height(m.x, m.z) - 8 ? 2 : 1;
        } else {
          prog.builds++;
          prog.ore -= 1;
        }
        if (prog.digs >= 1) prog.quests["first-dig"] = "done";
        if (prog.digs >= 10) prog.quests["miner"] = "done";
        if (prog.builds >= 1) prog.quests["builder"] = "done";
        p.flags = m.op === "remove" ? 1 : 2;
        p.flagsUntil = now + 400;
        result = { ok: true, seq: e.seq };
        this.stats.editsCommitted++;
      } else {
        result = { ok: false, reason: v.reason };
        this.stats.editsRejected[v.reason ] = (this.stats.editsRejected[v.reason ] ?? 0) + 1;
      }
      p.results.set(m.id, result);
      if (p.results.size > 256) p.results.delete(p.results.keys().next().value );
      p.rec.results = [...p.results];
      this.store.append({ k: "player", p: p.rec }, true);
      answered.push({ p, id: m.id, at });
    }
    this.pendingEdits = [];
    if (!answered.length) return;

    // Group commit: everything decided this tick becomes durable before anyone hears of it.
    this.stats.commitMs.push(this.store.commit());
    const sentAt = performance.now();
    for (const { p, id, at } of answered) {
      this.stats.editServerMs.push(sentAt - at);
      const res = p.results.get(id) ;
      this.sendReliable(p, { k: "result", id, ...res }, now);
      if (res.ok) this.sendReliable(p, { k: "progress", p: p.rec.progress, reason: "Edit committed" }, now);
    }
    // Committed edits go to every client whose area holds them.
    for (const e of committed) {
      const k = areaKey(e.x, e.z);
      for (const q of this.playersNearArea(k)) {
        if ((q.sentEdits.get(k) ?? 0) < e.seq) {
          q.sentEdits.set(k, e.seq);
          this.queueEdits(q, [editToWire(e)]);
        }
      }
    }
  }

          pendingWire = new Map                    ();
          queueEdits(p        , list            )       {
    const cur = this.pendingWire.get(p.rec.id);
    if (cur) cur.push(...list);
    else this.pendingWire.set(p.rec.id, [...list]);
  }

          sendReliable(p        , m                , now        )       {
    const r = p.channel.send(m, now);
    p.out.push({ t: "rel", r, s: p.session, m });
  }

  // ---------- interest ----------

          areaWindow()         {
    return Math.ceil(this.options.interestRadius / AREA);
  }

          place(p        )       {
    const k = areaKey(p.state.x, p.state.z);
    if (k === p.cell) return;
    if (p.cell !== NO_CELL) this.grid.get(p.cell)?.delete(p);
    let set = this.grid.get(k);
    if (!set) this.grid.set(k, (set = new Set()));
    set.add(p);
    p.cell = k;
    // Arriving in new areas: send their edit backlog.
    const cx = cellX(k), cz = cellZ(k);
    const w = this.areaWindow();
    const backlog             = [];
    for (let dx = -w; dx <= w; dx++)
      for (let dz = -w; dz <= w; dz++) {
        const a = cellKey(cx + dx, cz + dz);
        const list = this.areaEdits.get(a);
        if (!list?.length) continue;
        const sent = p.sentEdits.get(a) ?? 0;
        if (list[list.length - 1] .seq <= sent) continue;
        for (const e of list) if (e.seq > sent) backlog.push(editToWire(e));
        p.sentEdits.set(a, list[list.length - 1] .seq);
      }
    if (backlog.length) this.queueEdits(p, backlog);
  }

          playersNearArea(k        )           {
    const cx = cellX(k), cz = cellZ(k);
    const w = this.areaWindow();
    const out           = [];
    for (let dx = -w; dx <= w; dx++)
      for (let dz = -w; dz <= w; dz++) {
        const set = this.grid.get(cellKey(cx + dx, cz + dz));
        if (set) for (const p of set) if (p.connected) out.push(p);
      }
    return out;
  }

  /** Players a client should see this tick: in radius, nearest first, capped, at the rate of their tier. */
  visibleTo(p        )           {
    const R2 = this.options.interestRadius ** 2;
    const [near, mid] = this.options.tiers;
    const near2 = near * near, mid2 = mid * mid;
    const cand                             = [];
    const px = p.state.x, pz = p.state.z;
    for (const q of this.playersNearArea(p.cell)) {
      if (q === p) continue;
      const dx = q.state.x - px, dz = q.state.z - pz;
      const d = dx * dx + dz * dz; // squared distance
      if (d <= R2) cand.push({ q, d });
    }
    if (cand.length > this.options.visibleCap) {
      cand.sort((a, b) => a.d - b.d);
      cand.length = this.options.visibleCap;
    }
    const out           = [];
    for (const { q, d } of cand) {
      const every = d <= near2 ? 1 : d <= mid2 ? 2 : 4;
      if ((this.tick + q.rec.id) % every === 0) out.push(q);
    }
    this.lastVisibleCount.set(p.rec.id, cand.length);
    return out;
  }
          lastVisibleCount = new Map                ();

  /** Interest-set sizes over connected players, as of the last tick. */
  visibleStats()                                                                   {
    const v           = [];
    for (const p of this.live.values()) if (p.connected) v.push(this.lastVisibleCount.get(p.rec.id) ?? 0);
    v.sort((a, b) => a - b);
    const q = (f        ) => (v.length ? v[Math.min(v.length - 1, Math.floor(f * v.length))]  : 0);
    return { n: v.length, min: v[0] ?? 0, p5: q(0.05), p50: q(0.5), max: v[v.length - 1] ?? 0 };
  }

  /** How many players are in a client's interest set (all tiers), as of the last tick. */
  visibleCount(id        )         {
    return this.lastVisibleCount.get(id) ?? 0;
  }

  // ---------- the tick ----------

  /** Advance one tick and return what to send to each connected session. */
  step(now        )                        {
    const t0 = performance.now();
    this.tick++;

    // 1. Movement: each player applies its queued inputs in order, as many as real time allows.
    for (const p of this.live.values()) {
      p.inputBudget = Math.min(this.options.maxInputsPerTick, p.inputBudget + 1);
      while (p.queue.length && p.inputBudget >= 1) {
        const i = p.queue.shift() ;
        p.state = toF32(stepPlayer(p.state, i, this.terrain));
        p.yaw = i.yaw;
        p.lastInput = i.seq;
        p.inputBudget--;
        this.stats.inputsApplied++;
        p.dirty = true;
      }
      if (p.flags && now > p.flagsUntil) p.flags = 0;
      this.place(p);
    }

    // 2. Edits in arrival order, then one durable commit.
    this.processEdits(now);

    // 3. Drop players whose grace ran out; save positions now and then (not fsynced).
    for (const p of [...this.live.values()]) {
      if (!p.connected && now - p.lastSeen > this.options.graceMs) {
        this.savePos(p, now, true);
        this.grid.get(p.cell)?.delete(p);
        this.live.delete(p.rec.id);
        continue;
      }
      if (p.dirty && now - p.posSavedAt > 1000) this.savePos(p, now, false);
    }
    this.store.commit();
    if ((this.store                             ).journalLines  > this.options.compactAfter) this.store.compact(this.image());

    // 4. Entities, each written once.
    const ids = [...this.live.keys()];
    if (this.entityBuf.byteLength < ids.length * ENTITY_BYTES) this.entityBuf = new Uint8Array(ids.length * ENTITY_BYTES * 2);
    const ev = new DataView(this.entityBuf.buffer);
    this.entityIndex.clear();
    ids.forEach((id, i) => {
      const p = this.live.get(id) ;
      const at = i * ENTITY_BYTES;
      ev.setUint32(at, id, true);
      ev.setFloat32(at + 4, p.state.x, true);
      ev.setFloat32(at + 8, p.state.y, true);
      ev.setFloat32(at + 12, p.state.z, true);
      ev.setUint8(at + 16, Math.round(((((p.yaw / (2 * Math.PI)) % 1) + 1) % 1) * 256) & 255);
      ev.setUint8(at + 17, p.flags);
      this.entityIndex.set(id, at);
    });

    // 5. Per client: snapshot, edits, resends.
    const out = new Map                  ();
    for (const p of this.live.values()) {
      if (!p.connected) continue;
      const wire = this.pendingWire.get(p.rec.id);
      if (wire) {
        for (let i = 0; i < wire.length; i += 200) this.sendReliable(p, { k: "edits", list: wire.slice(i, i + 200) }, now);
      }
      for (const r of p.channel.due(now)) p.out.push({ t: "rel", r: r.r, s: p.session, m: r.m });
      const vis = this.visibleTo(p);
      const snap = new Uint8Array(HEADER_BYTES + vis.length * ENTITY_BYTES);
      writeHeader(new DataView(snap.buffer), { tick: this.tick, lastInput: p.lastInput, ack: p.channel.ack, ping: p.ping, you: p.state }, vis.length);
      vis.forEach((q, i) => {
        const at = this.entityIndex.get(q.rec.id) ;
        snap.set(this.entityBuf.subarray(at, at + ENTITY_BYTES), HEADER_BYTES + i * ENTITY_BYTES);
      });
      out.set(p.session, { json: p.out, snapshot: snap });
      if (p.inputAt) {
        this.stats.inputServerMs.push(performance.now() - p.inputAt);
        p.inputAt = 0;
      }
      p.out = [];
      this.stats.snapshotsSent++;
      this.stats.bytesOut += snap.byteLength;
    }
    this.pendingWire.clear();
    if (this.stats.tickMs.length >= 72000) this.stats.tickMs.splice(0, 36000);
    if (this.stats.inputServerMs.length >= 400000) this.stats.inputServerMs.splice(0, 200000);
    this.stats.tickMs.push(performance.now() - t0);
    return out;
  }

          savePos(p        , now        , durable         )       {
    p.rec.pos = [p.state.x, p.state.y, p.state.z];
    p.posSavedAt = now;
    p.dirty = false;
    this.store.append({ k: "pos", id: p.rec.id, pos: p.rec.pos }, durable);
  }

  image()             {
    for (const p of this.live.values()) p.rec.pos = [p.state.x, p.state.y, p.state.z];
    return { version: 1, nextId: this.nextId, editSeq: this.editSeq, edits: this.terrain.edits.all(), players: [...this.records.values()] };
  }

  /** Flush everything (graceful shutdown). */
  close()       {
    for (const p of this.live.values()) this.savePos(p, 0, true);
    this.store.commit();
    this.store.close();
  }

  // ---------- inspection ----------

  player(id        )                                                                                              {
    const p = this.live.get(id);
    if (p) return { state: p.state, progress: p.rec.progress, connected: p.connected, lastInput: p.lastInput };
    const r = this.records.get(id);
    return r ? { state: { x: r.pos?.[0] ?? 0, y: r.pos?.[1] ?? 0, z: r.pos?.[2] ?? 0, vx: 0, vy: 0, vz: 0, ground: true }, progress: r.progress, connected: false, lastInput: 0 } : null;
  }

  get counts()                                                                      {
    let connected = 0;
    for (const p of this.live.values()) if (p.connected) connected++;
    return { live: this.live.size, connected, records: this.records.size, edits: this.terrain.edits.size };
  }

  /** Order-independent fingerprint of the committed world (to compare clients with the server). */
  worldHash()         {
    return hashEdits(this.terrain.edits.all());
  }
}

function hashEdits(edits                          )         {
  let text = "";
  for (const e of [...edits].sort((a, b) => a.seq - b.seq)) text += `${e.seq}|${e.op}|${e.x}|${e.y}|${e.z}|${e.r}|${e.author};`;
  return sha256Hex(text).slice(0, 16);
}

return { Realm, hashEdits };
})();

__m["packages/server/src/host.ts"] = (() => {
/**
 * Transport-independent realm host (slice 20): connections, message validation and rate
 * limits, routing to the realm, and sending each tick's output. The WebSocket server
 * (server.ts) and the in-page link (local.ts) both use it, so a browser page runs exactly
 * the code a real server runs. Portable: no Node APIs.
 */
const { decodeInput } = __m["packages/networking/src/protocol.ts"];
const { Realm } = __m["packages/server/src/realm.ts"];

/** One client connection, whatever carries it. */
                             
                               
                                     
                                            
 

                                                   
                                                                         
                          
 

                           
                     
             
                  
               
                   
 

class RealmHost {
           realm       ;
           options             ;
          conns = new Set          ();
          bySession = new Map                  ();
           counters = { connections: 0, closed: 0, kicked: 0, malformed: 0, bytesIn: 0, bytesOut: 0, lateTicks: 0, peakConnected: 0 };

  constructor(o             ) {
    this.options = o;
    this.realm = new Realm(o);
  }

  open(socket            , now        )           {
    const c           = { socket, id: -1, session: -1, msgs: 0, windowAt: now };
    this.conns.add(c);
    this.counters.connections++;
    return c;
  }

  closed(c          , now        )       {
    if (!this.conns.delete(c)) return;
    this.counters.closed++;
    if (c.session >= 0) {
      this.bySession.delete(c.session);
      this.realm.disconnect(c.id, c.session, now);
    }
  }

          sendJson(c          , m         )       {
    const s = JSON.stringify(m);
    c.socket.sendText(s);
    this.counters.bytesOut += s.length;
  }

          kick(c          , reason        )       {
    this.counters.kicked++;
    try {
      this.sendJson(c, { t: "refuse", reason });
      c.socket.close(1008, reason.slice(0, 100));
    } catch {
      /* closing */
    }
  }

  /** A text message from a client. Binary messages from clients are not part of the protocol. */
  message(c          , text               , bytes        , now        )       {
    this.counters.bytesIn += bytes;
    if (now - c.windowAt > 1000) {
      c.windowAt = now;
      c.msgs = 0;
    }
    if (++c.msgs > (this.options.maxMessageRate ?? 120)) return this.kick(c, "too many messages");
    if (text === null) return void this.counters.malformed++;
    let m               ;
    try {
      m = JSON.parse(text);
    } catch {
      this.counters.malformed++;
      return;
    }
    if (!m || typeof m !== "object") return void this.counters.malformed++;
    if (m.t === "hello") {
      const j = this.realm.join(m, now);
      if ("refuse" in j) return this.kick(c, j.refuse);
      // A newer connection for the same player replaces the old one.
      for (const other of this.conns)
        if (other !== c && other.id === j.id) {
          other.session = -1;
          try {
            other.socket.close(4000, "replaced");
          } catch {
            /* closing */
          }
        }
      if (c.session >= 0) this.bySession.delete(c.session);
      c.id = j.id;
      c.session = j.session;
      this.bySession.set(j.session, c);
      this.sendJson(c, j.welcome);
      return;
    }
    if (c.session < 0 || !this.realm.isCurrent(c.id, c.session)) return;
    switch (m.t) {
      case "in": {
        if (!Array.isArray(m.i) || m.i.length > 8) return void this.counters.malformed++;
        const inputs = m.i.map(decodeInput).filter((i)                             => i !== null);
        this.realm.inputs(c.id, c.session, inputs, Number(m.ack) || 0, Number(m.ping) || 0, now);
        return;
      }
      case "ack":
        return this.realm.ack(c.id, c.session, Number(m.ack) || 0);
      case "rel":
        if (typeof m.r !== "number" || !m.m || m.m.k !== "edit") return void this.counters.malformed++;
        return this.realm.reliable(c.id, c.session, m.r, m.m, now);
      case "bye":
        c.socket.close(1000, "bye");
        return;
      default:
        this.counters.malformed++;
    }
  }

  /** Run one realm tick and send its output. */
  tick(now        )       {
    const out = this.realm.step(now);
    for (const [session, o] of out) {
      const c = this.bySession.get(session);
      if (!c) continue;
      for (const m of o.json) this.sendJson(c, m);
      if (o.snapshot) {
        c.socket.sendBinary(o.snapshot);
        this.counters.bytesOut += o.snapshot.byteLength;
      }
    }
    const connected = this.realm.counts.connected;
    if (connected > this.counters.peakConnected) this.counters.peakConnected = connected;
  }

  /** Close every connection (shutdown). `abrupt`: no close handshake, as if the network dropped. */
  closeAll(code        , reason        )       {
    for (const c of this.conns)
      try {
        c.socket.close(code, reason);
      } catch {
        /* closing */
      }
  }
}

return { RealmHost };
})();

__m["packages/server/src/local.ts"] = (() => {
/**
 * A realm running inside the page (slice 20 showcase, offline demos and tests). The same
 * RealmHost and Realm a server runs, reached through in-memory sockets that carry the real
 * protocol (JSON text and binary snapshots) over a simulated link with latency, jitter and
 * datagram loss, which can also be cut. Portable: no Node APIs.
 */
const { TICK_HZ } = __m["packages/networking/src/sim.ts"];
const { RealmHost } = __m["packages/server/src/host.ts"];
                                                                 

                               
                    
                   
                                                                                          
               
 

class LocalSocket                       {
  binaryType = "arraybuffer";
  readyState = 0;
  onopen                                = null;
  onmessage                                          = null;
  onclose                                = null;
  onerror                                = null;
  conn                  = null;
          realm            ;

  constructor(realm            ) {
    this.realm = realm;
  }

  send(data        )       {
    if (this.readyState !== 1) return;
    this.realm.carry(() => {
      if (this.readyState === 1 && this.conn) this.realm.host.message(this.conn, data, data.length, Date.now());
    });
  }

  close()       {
    this.realm.cut(this);
  }

  /** Server side delivers to the client through the link. */
  deliver(data                     )       {
    this.realm.carry(() => {
      if (this.readyState === 1) this.onmessage?.({ data });
    });
  }
}

class LocalRealm {
           host           ;
  link               = { latencyMs: 0, jitterMs: 0, loss: 0 };
          sockets = new Set             ();
          timer                                       = null;
          timerAt = Infinity;
          running = false;
          nextTick = 0;
  /** Messages in flight, delivered when due (by pump() or the fallback timer). */
          queue                                              = [];
          sent = 0;
          random              ;
           counters = { carried: 0, dropped: 0, cuts: 0, ticks: 0, tickMs: 0, lateTicks: 0, skippedTicks: 0 };
  /** Most ticks run in one pump when the page fell behind; beyond that, time is skipped (and counted). */
  maxCatchUp = 4;

  constructor(o             , seed = 1) {
    this.host = new RealmHost(o);
    let s = seed >>> 0 || 1;
    this.random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }

  get realm()                     {
    return this.host.realm;
  }

  /**
   * Start ticking at 20 Hz. A page that renders should also call pump() once a frame: timers
   * in a busy or throttled page fire late or rarely, and the realm must not fall behind its
   * clients (it applies at most one input per player per tick).
   */
  start()       {
    if (this.running) return;
    this.running = true;
    this.nextTick = performance.now() + 1000 / TICK_HZ;
    this.schedule();
  }

  stop()       {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.timerAt = Infinity;
  }

  /** Deliver every message that is due and run every tick that is due. Returns the ticks run. */
  pump(now = performance.now())         {
    const period = 1000 / TICK_HZ;
    let ticks = 0;
    for (;;) {
      this.deliver(now);
      if (!this.running || this.nextTick > now) break;
      if (ticks >= this.maxCatchUp) {
        // Too far behind: skip ahead rather than run a burst of ticks.
        const skipped = Math.floor((now - this.nextTick) / period) + 1;
        this.counters.skippedTicks += skipped;
        this.nextTick += skipped * period;
        break;
      }
      if (now - this.nextTick > period) this.counters.lateTicks++;
      const t0 = performance.now();
      this.host.tick(Date.now());
      this.counters.ticks++;
      this.counters.tickMs += performance.now() - t0;
      this.nextTick += period;
      ticks++;
    }
    this.deliver(now);
    this.schedule();
    return ticks;
  }

          deliver(now        )       {
    // In due order; a message sent while delivering waits for its own time.
    for (;;) {
      let best = -1;
      for (let i = 0; i < this.queue.length; i++) {
        const q = this.queue[i] ;
        if (q.at <= now && (best < 0 || q.at < this.queue[best] .at || (q.at === this.queue[best] .at && q.n < this.queue[best] .n))) best = i;
      }
      if (best < 0) return;
      const [q] = this.queue.splice(best, 1);
      q .fn();
    }
  }

          schedule()       {
    let at = this.running ? this.nextTick : Infinity;
    for (const q of this.queue) if (q.at < at) at = q.at;
    if (at === Infinity || (this.timer && at >= this.timerAt)) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerAt = Infinity;
      this.pump();
    }, Math.max(0, at - performance.now()));
  }

  /** A socket for RealmClient's `socket` option. */
  socket = (_url        )             => {
    const s = new LocalSocket(this);
    this.sockets.add(s);
    this.later(this.link.latencyMs, () => {
      if (s.readyState !== 0) return;
      s.readyState = 1;
      s.conn = this.host.open(
        {
          sendText: (t) => s.deliver(t),
          sendBinary: (b) => s.deliver(b),
          close: () => this.cut(s),
        },
        Date.now(),
      );
      s.onopen?.({});
    });
    return s;
  };

  /** Send something across the link: delayed, jittered, maybe lost. */
  carry(fn            )       {
    if (this.link.loss > 0 && this.random() < this.link.loss) {
      this.counters.dropped++;
      return;
    }
    this.counters.carried++;
    this.later(this.link.latencyMs + this.random() * this.link.jitterMs, fn);
  }

          later(delayMs        , fn            )       {
    this.queue.push({ at: performance.now() + delayMs, n: this.sent++, fn });
    this.schedule();
  }

  /** Drop one connection, or all of them, abruptly (as if the network went away). */
  cut(only              )       {
    for (const s of [...this.sockets]) {
      if (only && s !== only) continue;
      this.sockets.delete(s);
      if (s.readyState > 1) continue;
      s.readyState = 3;
      this.counters.cuts++;
      if (s.conn) this.host.closed(s.conn, Date.now());
      this.later(0, () => s.onclose?.({}));
    }
  }

  get connections()         {
    return this.sockets.size;
  }
}

return { LocalRealm };
})();

const kit = { version: "0.5.0" };
for (const mod of Object.values(__m)) Object.assign(kit, mod);
kit.source = "(" + originEngineKit.toString() + ")();";
kit.controllerDecision = {"grass":{"controller":"rule","machineLearning":false,"reason":"The learner was never measurably better than the deterministic controller. Machine learning stays off for this workload."}};
globalThis.OriginEngineKit = kit;
if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) kit.installWorker(globalThis);
})();
