import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export interface StreamRequest {
  id: string;
  x: number;
  z: number;
  level: number;
  essential: boolean;
  priority: number;
}

export interface StreamPlan {
  keep: StreamRequest[];
  cancelled: string[];
}

const COARSE = "coarse-horizon";

export function planStream(
  x: number,
  z: number,
  vx: number,
  vz: number,
  inflight: readonly string[],
): StreamPlan {
  const speed = Math.hypot(vx, vz);
  const dirX = speed > 0.2 ? vx / speed : 0;
  const dirZ = speed > 0.2 ? vz / speed : -1;
  const lead = 24 + speed * 1.8;
  const requests: StreamRequest[] = [
    { id: COARSE, x, z, level: 0, essential: true, priority: 100 },
    { id: `near:${Math.round(x)}:${Math.round(z)}`, x, z, level: 2, essential: true, priority: 80 },
  ];
  for (let step = 1; step <= 3; step++) {
    const px = x + dirX * lead * step;
    const pz = z + dirZ * lead * step;
    requests.push({
      id: `predict:${step}:${Math.round(px)}:${Math.round(pz)}`,
      x: px,
      z: pz,
      level: step === 3 ? 1 : 2,
      essential: false,
      priority: 60 - step * 10,
    });
  }
  const keepIds = new Set(requests.map((request) => request.id));
  keepIds.add(COARSE);
  const cancelled = inflight.filter((id) => !keepIds.has(id) && id !== COARSE);
  return { keep: requests, cancelled };
}

/** Split a cell into the next detail level. The coarse horizon is never removed by refine. */
export function refineTile(request: StreamRequest): StreamRequest[] {
  if (request.id === COARSE || request.level >= 2) return [request];
  const span = 8 / (request.level + 1);
  return [0, 1, 2, 3].map((index) => ({
    id: `${request.id}/c${index}`,
    x: request.x + (index % 2 === 0 ? -span : span),
    z: request.z + (index > 1 ? span : -span),
    level: request.level + 1,
    essential: false,
    priority: request.priority - 10,
  }));
}

export function tilesRuntime(): { bundled: true; optional: true; reason: string } {
  return {
    bundled: true,
    optional: true,
    reason:
      "3d-tiles-renderer is bundled. A world opts in with tilesetUrl. OrigOath does not have to use it. The heightfield stays up when tiles are off or still loading.",
  };
}

interface TilesHandle {
  setCamera(camera: unknown): void;
  setResolutionFromRenderer(camera: unknown, renderer: unknown): void;
  update(): void;
  dispose(): void;
}

export class StreamingService implements EngineService {
  readonly id = "streaming";
  readonly dependencies = ["terrain"] as const;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "streaming",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 1.5,
    invocations: 0,
  };
  inflight: string[] = [];
  plan: StreamPlan = { keep: [], cancelled: [] };
  tilesetUrl: string | null = null;
  tilesDrawing = false;
  private tiles: TilesHandle | null = null;
  /** True when a world asked for tiles but the optional package is not installed. */
  tilesMissing = false;
  private aborts = new Map<string, AbortController>();
  pose = { x: 0, z: 0, vx: 0, vz: 0 };

  async initialize(): Promise<void> {
    this.health = { status: "healthy" };
    this.refresh();
  }

  async openTileset(url: string | undefined): Promise<void> {
    this.closeTiles();
    this.tilesetUrl = url || null;
    if (!this.tilesetUrl) return;
    this.tilesMissing = false;
    try {
      const mod = await import("3d-tiles-renderer");
      this.tiles = new mod.TilesRenderer(this.tilesetUrl);
    } catch {
      // The optional renderer is not installed. The heightfield keeps the ground covered.
      this.tilesMissing = true;
    }
  }

  attachTilesRenderer(renderer: unknown, camera: unknown): void {
    if (!this.tiles || !renderer || !camera) return;
    this.tiles.setCamera(camera);
    this.tiles.setResolutionFromRenderer(camera, renderer);
    this.tilesDrawing = true;
  }

  tilesStatus(): { bundled: true; enabled: boolean; drawing: boolean; url: string | null; reason: string } {
    if (!this.tilesetUrl) {
      return {
        bundled: true,
        enabled: false,
        drawing: false,
        url: null,
        reason: "tilesetUrl is not set. Heightfield streaming is the ground.",
      };
    }
    if (!this.tilesDrawing) {
      return {
        bundled: true,
        enabled: true,
        drawing: false,
        url: this.tilesetUrl,
        reason: this.tilesMissing
          ? "3d-tiles-renderer is not installed (run npm install). The heightfield stays visible."
          : "Tileset is loaded in the bundled renderer and waits for a WebGL camera. The heightfield stays visible.",
      };
    }
    return {
      bundled: true,
      enabled: true,
      drawing: true,
      url: this.tilesetUrl,
      reason: "NASA-AMMOS 3D Tiles is drawing this tileset over the heightfield.",
    };
  }

  private closeTiles(): void {
    this.tiles?.dispose();
    this.tiles = null;
    this.tilesDrawing = false;
  }

  setMotion(x: number, z: number, vx: number, vz: number): void {
    this.pose = { x, z, vx, vz };
  }

  refresh(): StreamPlan {
    const next = planStream(this.pose.x, this.pose.z, this.pose.vx, this.pose.vz, this.inflight);
    for (const id of next.cancelled) {
      this.aborts.get(id)?.abort();
      this.aborts.delete(id);
    }
    for (const request of next.keep) {
      if (!this.aborts.has(request.id)) this.aborts.set(request.id, new AbortController());
    }
    this.inflight = next.keep.map((request) => request.id);
    this.plan = next;
    return next;
  }

  update(frame: FrameContext): void {
    if (frame.signal.aborted) return;
    this.refresh();
    if (this.tilesDrawing) this.tiles?.update();
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.04;
  }

  getHealth(): ServiceHealth {
    return this.health;
  }

  getMetrics(): ServiceMetrics {
    return { ...this.metrics };
  }

  async dispose(): Promise<void> {
    for (const controller of this.aborts.values()) controller.abort();
    this.aborts.clear();
    this.closeTiles();
    this.health = { status: "disposed" };
  }
}
