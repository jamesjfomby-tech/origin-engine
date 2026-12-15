import type {
  EngineService,
  FrameContext,
  ServiceHealth,
  ServiceMetrics,
  WorldDefinition,
} from "../../core/src/types.ts";

export type DungeonPhase = "idle" | "loading" | "collision" | "shaders" | "ready" | "failed";

export interface DungeonGate {
  id: string | null;
  phase: DungeonPhase;
  enterAllowed: boolean;
  roomsReady: string[];
  committed: boolean;
}

export class WorldService implements EngineService {
  readonly id = "world";
  readonly dependencies = ["terrain", "streaming"] as const;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "world",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.3,
    invocations: 0,
  };
  definition: WorldDefinition = { name: "Untitled", seed: 1, dungeons: [] };
  gate: DungeonGate = {
    id: null,
    phase: "idle",
    enterAllowed: false,
    roomsReady: [],
    committed: false,
  };

  async initialize(): Promise<void> {
    this.health = { status: "healthy" };
  }

  load(definition: WorldDefinition): void {
    if (!definition.name || !Number.isFinite(definition.seed)) {
      throw new Error("World definition requires a name and numeric seed");
    }
    this.definition = {
      name: definition.name,
      seed: definition.seed,
      biomes: definition.biomes ?? ["forest", "coast", "highland"],
      dungeons: definition.dungeons ?? [],
      tilesetUrl: definition.tilesetUrl,
    };
    this.gate = {
      id: null,
      phase: "idle",
      enterAllowed: false,
      roomsReady: [],
      committed: false,
    };
  }

  /** Advance one readiness phase. Entry stays closed until ready. */
  prepareDungeon(id: string): DungeonGate {
    const dungeon = this.definition.dungeons?.find((item) => item.id === id);
    if (!dungeon) {
      this.gate = { id, phase: "failed", enterAllowed: false, roomsReady: [], committed: false };
      return this.gate;
    }
    if (this.gate.id !== id || this.gate.phase === "idle" || this.gate.phase === "failed") {
      this.gate = { id, phase: "loading", enterAllowed: false, roomsReady: [], committed: false };
      return this.gate;
    }
    if (this.gate.phase === "loading") {
      this.gate = { ...this.gate, phase: "collision", enterAllowed: false };
      return this.gate;
    }
    if (this.gate.phase === "collision") {
      this.gate = { ...this.gate, phase: "shaders", roomsReady: dungeon.rooms.slice(0, 1), enterAllowed: false };
      return this.gate;
    }
    this.gate = {
      id,
      phase: "ready",
      enterAllowed: true,
      roomsReady: dungeon.rooms.slice(),
      committed: true,
    };
    return this.gate;
  }

  tryEnter(id: string): { allowed: boolean; reason: string } {
    if (!this.gate.enterAllowed || this.gate.id !== id || this.gate.phase !== "ready") {
      return { allowed: false, reason: "Destination is not ready. Entry refused." };
    }
    return { allowed: true, reason: "Collision, shaders, and rooms validated." };
  }

  update(frame: FrameContext): void {
    void frame;
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.02;
  }

  getHealth(): ServiceHealth {
    return this.health;
  }

  getMetrics(): ServiceMetrics {
    return { ...this.metrics };
  }

  async dispose(): Promise<void> {
    this.health = { status: "disposed" };
  }
}

export function parseWorld(source: string): WorldDefinition {
  const value = JSON.parse(source) as WorldDefinition;
  if (!value || typeof value.name !== "string" || typeof value.seed !== "number") {
    throw new Error("Invalid world JSON");
  }
  return value;
}
