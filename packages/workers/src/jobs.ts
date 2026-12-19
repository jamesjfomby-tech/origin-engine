/**
 * Generation jobs: the work a worker does, as pure functions of serializable input.
 *
 * Every job names the world: by its SurfaceSpec, from which the worker rebuilds exactly the
 * height, colour and grass-density functions the main thread uses, or by the name of a game's
 * own surface module, which the game registered in its worker and on the page (slice 54). The functions that fill ladder
 * rows and grass blades are the same ones HorizonLadder and GrassField call, so a cell or a
 * level built in a worker is bit-for-bit the one the main thread would have built.
 *
 * Results carry Float32Arrays whose buffers are listed for transfer: they move to the main
 * thread without a copy.
 */
import { fillLadderRows, gridNormals } from "../../terrain/src/horizon.ts";
import { gameSurface, makeSurface, type GameSurface, type ResolvedSurface, type WorldSpec } from "../../terrain/src/surface.ts";
import { bladeMatrices, bladeTints, generateGrassBlades, tuftInstances } from "../../vegetation/src/field.ts";
import { canopyShell, generatePlants, type ForestSpec, type PlantSkips } from "../../vegetation/src/plants.ts";
import { generateFlora, type FloraSpecies } from "../../vegetation/src/flora.ts";
import { ShoreBuilder, type ShoreField } from "../../water/src/waves.ts";
import { fieldFor, meshChunk } from "../../voxel/src/mesh.ts";
import { editedHeight, expectedGroundMask, type RayCamera, type VoxelEdit, type VoxelSpec } from "../../voxel/src/field.ts";
import { bakeSurface, type BakedSurface, type SurfaceMaterial } from "../../materials/src/surfaces.ts";
import type { VoxelChunkJob, VoxelChunkResult } from "../../voxel/src/world.ts";

/** "canopy" is the far forest's shell over the same ground, kept apart so each goes back to its own ladder. */
export type LadderKind = "ladder" | "canopy";

export interface LadderJob<K extends LadderKind = "ladder"> {
  kind: K;
  /** For a canopy: the engine's forest. Without it the game's density("tree", x, z) decides. */
  forest?: ForestSpec;
  id: number;
  surface: WorldSpec;
  level: number;
  cx: number;
  cz: number;
  gridCells: number;
  spacing: number;
}

export interface GrassJob {
  kind: "grass";
  id: number;
  surface: WorldSpec;
  cx: number;
  cz: number;
  cellSize: number;
  bladesPerCell: number;
  seed: number;
  /** Linear RGB tint palette for blades; when given, the job also returns instance data. */
  tints?: number[][];
  /** Instance data for tufts in the ground's colour instead of single blades. */
  tufts?: boolean;
}

/** One cell of trees, bushes and ferns. */
export interface PlantsJob {
  kind: "plants";
  id: number;
  surface: WorldSpec;
  cx: number;
  cz: number;
  cellSize: number;
  forest: ForestSpec;
  perCell: { trees: number; bushes: number; ferns: number };
  kinds?: readonly string[];
}

/** One cell of the meadow's other plants. */
export interface FloraJob {
  kind: "flora";
  id: number;
  surface: WorldSpec;
  cx: number;
  cz: number;
  cellSize: number;
  seed: number;
  species: readonly FloraSpecies[];
  names: readonly string[];
}

export interface PlantsResult<K extends "plants" | "flora" = "plants"> {
  kind: K;
  id: number;
  cx: number;
  cz: number;
  plants: Float32Array;
  count: number;
  skipped: PlantSkips;
  ms: number;
}

/** The sea's shore around a place. */
export interface ShoreJob {
  kind: "shore";
  id: number;
  surface: WorldSpec;
  x0: number;
  z0: number;
  cell: number;
  size: number;
  level: number;
}

export interface ShoreResult extends ShoreField {
  kind: "shore";
  id: number;
  ms: number;
}

export interface VoxelJob extends VoxelChunkJob {
  kind: "voxel";
  id: number;
}

export interface VoxelResult extends VoxelChunkResult {
  kind: "voxel";
  id: number;
}

/** Coverage expectation: which probe pixels must show ground. */
export interface MaskJob {
  kind: "mask";
  id: number;
  spec: VoxelSpec;
  camera: RayCamera;
  /** Edits in the world, so a camera in a dug pit is judged against the pit. */
  edits?: VoxelEdit[];
  width: number;
  rows: number;
  maxDistance: number;
}

export interface MaskResult {
  kind: "mask";
  id: number;
  mask: Uint8Array;
  ms: number;
}

/** One material's textures at one size. */
export interface SurfaceJob {
  kind: "surface";
  id: number;
  material: SurfaceMaterial;
  size: number;
}

export interface SurfaceResult extends BakedSurface {
  kind: "surface";
  id: number;
  ms: number;
}

/** `shared`: answer in shared memory if possible. */
export type GenerationJob = (LadderJob | LadderJob<"canopy"> | GrassJob | PlantsJob | FloraJob | ShoreJob | VoxelJob | MaskJob | SurfaceJob) & { shared?: boolean };

export interface LadderResult<K extends LadderKind = LadderKind> {
  kind: K;
  id: number;
  level: number;
  cx: number;
  cz: number;
  positions: Float32Array;
  colors: Float32Array;
  normals: Float32Array;
  ms: number;
}

export interface GrassResult {
  kind: "grass";
  id: number;
  cx: number;
  cz: number;
  bladesPerCell: number;
  blades: Float32Array;
  count: number;
  matrices?: Float32Array;
  tints?: Float32Array;
  ms: number;
}

export type GenerationResult = LadderResult<"ladder"> | LadderResult<"canopy"> | GrassResult | PlantsResult | PlantsResult<"flora"> | ShoreResult | VoxelResult | MaskResult | SurfaceResult;

const surfaces = new Map<string, ResolvedSurface>();
const games = new Map<string, ResolvedSurface>();

/**
 * Make a game's own surface module known by name on this thread. The page and the game's worker
 * both call it with the same module, so a cell built in either is the same bytes.
 */
export function registerSurface(name: string, module: GameSurface): { game: string } {
  games.set(name, gameSurface(module));
  return { game: name };
}

/** The ground a job or a main-thread field works on. Throws for a game surface nobody registered here. */
export function surfaceFor(spec: WorldSpec): ResolvedSurface {
  if ("game" in spec) {
    const g = games.get(spec.game);
    if (!g) throw new Error(`The game surface "${spec.game}" is not registered on this thread.`);
    return g;
  }
  const key = JSON.stringify(spec);
  let s = surfaces.get(key);
  if (!s) {
    const made = makeSurface(spec);
    s = { height: made.height, color: made.color, density: made.density, species: (name, x, z) => (name === "grass" ? made.density(x, z) : 0), trees: null, flora: null, sheds: false, canopy: null };
    surfaces.set(key, s);
  }
  return s;
}

/** How many of the trees at a place lose their leaves, if the game's density() says so for "deciduous". */
export function shedding(s: ResolvedSurface, forest?: ForestSpec): ((x: number, z: number) => number) | undefined {
  return forest || !s.sheds ? undefined : (x, z) => s.species("deciduous", x, z);
}

const clock = () => (globalThis.performance ? performance.now() : Date.now());

export function runJob(job: GenerationJob): { result: GenerationResult; transfer: ArrayBuffer[] } {
  const t0 = clock();
  if (job.kind === "mask") {
    const mask = expectedGroundMask(editedHeight(fieldFor(job.spec), job.edits ?? []), job.camera, job.width, job.rows, job.maxDistance);
    return { result: { kind: "mask", id: job.id, mask, ms: clock() - t0 }, transfer: [mask.buffer as ArrayBuffer] };
  }
  if (job.kind === "surface") {
    const s = bakeSurface(job.material, job.size);
    return { result: { kind: "surface", id: job.id, ...s, ms: clock() - t0 }, transfer: [s.albedo.buffer as ArrayBuffer, s.detail.buffer as ArrayBuffer] };
  }
  if (job.kind === "voxel") {
    const m = meshChunk(job.spec, job, job.edits);
    const result: VoxelResult = {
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
      depths: m.depths,
      indices: m.indices,
      count: m.count,
      ms: clock() - t0,
    };
    const transfer = [m.positions.buffer, m.normals.buffer, m.colors.buffer, m.depths.buffer, m.indices.buffer] as ArrayBuffer[];
    return { result, transfer };
  }
  const surface = surfaceFor(job.surface);
  if (job.kind === "ladder" || job.kind === "canopy") {
    const drawn = job.kind === "ladder" ? surface : canopyShell(job.forest ?? ((x, z) => surface.species("tree", x, z)), surface.height, undefined, undefined, shedding(surface, job.forest), job.forest ? null : surface.canopy);
    const stride = job.gridCells + 1;
    const count = stride * stride * 3;
    const grid = { cx: job.cx, cz: job.cz, positions: new Float32Array(count), colors: new Float32Array(count) };
    fillLadderRows(grid, job.level, job.gridCells, job.spacing, 0, stride, drawn.height, drawn.color);
    const normals = gridNormals(grid.positions, stride, job.spacing, new Float32Array(count));
    const result = {
      kind: job.kind,
      id: job.id,
      level: job.level,
      cx: job.cx,
      cz: job.cz,
      positions: grid.positions,
      colors: grid.colors,
      normals,
      ms: clock() - t0,
    } as LadderResult<"ladder"> | LadderResult<"canopy">;
    return { result, transfer: [grid.positions.buffer as ArrayBuffer, grid.colors.buffer as ArrayBuffer, normals.buffer as ArrayBuffer] };
  }
  if (job.kind === "plants") {
    const game = "game" in job.surface;
    const g = generatePlants(job.cx, job.cz, {
      forest: job.forest, height: surface.height, cellSize: job.cellSize, perCell: job.perCell,
      sites: surface.trees ?? undefined, species: game ? surface.species : undefined, kinds: job.kinds,
    });
    return { result: { kind: "plants", id: job.id, cx: job.cx, cz: job.cz, ...g, ms: clock() - t0 }, transfer: [g.plants.buffer as ArrayBuffer] };
  }
  if (job.kind === "shore") {
    const b = new ShoreBuilder(surface.height, job);
    b.step();
    const { x0, z0, cell, size, level, data, half, shore } = b.field;
    return { result: { kind: "shore", id: job.id, x0, z0, cell, size, level, data, half, shore, ms: clock() - t0 }, transfer: [data.buffer as ArrayBuffer, half.buffer as ArrayBuffer] };
  }
  if (job.kind === "flora") {
    const g = generateFlora(job.cx, job.cz, { cellSize: job.cellSize, seed: job.seed, species: job.species, names: job.names, height: surface.height, density: surface.density, sites: surface.flora });
    return { result: { kind: "flora", id: job.id, cx: job.cx, cz: job.cz, ...g, ms: clock() - t0 }, transfer: [g.plants.buffer as ArrayBuffer] };
  }
  const { blades, count } = generateGrassBlades(job.cx, job.cz, job.cellSize, job.bladesPerCell, job.seed, surface.height, surface.density);
  const result: GrassResult = { kind: "grass", id: job.id, cx: job.cx, cz: job.cz, bladesPerCell: job.bladesPerCell, blades, count, ms: 0 };
  const transfer: ArrayBuffer[] = [blades.buffer as ArrayBuffer];
  if (job.tints) {
    const made = job.tufts ? tuftInstances(blades, count, surface.color, job.tints) : { matrices: bladeMatrices(blades, count), tints: bladeTints(blades, count, job.tints) };
    result.matrices = made.matrices;
    result.tints = made.tints;
    transfer.push(result.matrices.buffer as ArrayBuffer, result.tints.buffer as ArrayBuffer);
  }
  result.ms = clock() - t0;
  return { result, transfer };
}

/**
 * The same result with its arrays in one block of shared memory, which both threads see, so
 * nothing is handed over. Null where shared memory cannot be had: the result is transferred.
 */
export function shareResult(result: GenerationResult): GenerationResult | null {
  const Shared = (globalThis as any).SharedArrayBuffer as typeof SharedArrayBuffer | undefined;
  if (!Shared) return null;
  const arrays = Object.entries(result).filter(([, v]) => ArrayBuffer.isView(v)) as [string, Float32Array | Uint32Array | Uint8Array][];
  try {
    const block = new Shared(arrays.reduce((n, [, a]) => n + ((a.byteLength + 7) & ~7), 0)), out: any = { ...result };
    let at = 0;
    for (const [name, a] of arrays) {
      const view = new (a.constructor as Float32ArrayConstructor)(block as any, at, a.length);
      view.set(a);
      out[name] = view;
      at += (a.byteLength + 7) & ~7;
    }
    return out;
  } catch {
    return null; // no room for another block
  }
}

/**
 * Installs the job handler in a worker scope. The browser kit calls this when it is loaded
 * inside a Web Worker; Node tests call it on a worker_threads port.
 */
export function installWorker(scope: { onmessage: unknown; postMessage: (m: unknown, t: ArrayBuffer[]) => void }): void {
  scope.onmessage = (event: { data: GenerationJob }) => {
    try {
      const { result, transfer } = runJob(event.data);
      const shared = event.data.shared ? shareResult(result) : null;
      if (shared) scope.postMessage(shared, []);
      else scope.postMessage(result, transfer);
    } catch (error) {
      scope.postMessage({ kind: "error", id: event.data?.id, message: (error as Error).message }, []);
    }
  };
}

/**
 * The whole of a game's own worker file (slice 54): make the game's surfaces known here by name
 * and answer jobs. The page calls registerSurface() with the same names and modules.
 *
 *   import { startWorker } from "@origin-engine/browser/workers";
 *   import * as ground from "./my-ground.js";
 *   startWorker({ ground });
 */
export function startWorker(games: Record<string, GameSurface>, scope: Parameters<typeof installWorker>[0] = globalThis as never): void {
  for (const [name, module] of Object.entries(games)) registerSurface(name, module);
  installWorker(scope);
}
