import { OriginEngine, type EngineConfig, type EngineSnapshot } from "../../packages/core/src/index.ts";

export interface StudioServiceRow {
  id: string;
  lastMs: number;
  budgetMs: number;
  status: string;
}

export interface StudioReport {
  world: string;
  optimization: EngineConfig["optimization"];
  coverage: number;
  fps: number;
  frame: number;
  strategy: string;
  bottleneck: string;
  services: StudioServiceRow[];
  decision: {
    chosenId: string;
    outcome: string;
    explanation: string;
    stages: { id: string; status: string; title: string }[];
  } | null;
  replay: { coverage: number; strategyId: string };
}

/** Headless control report. Numbers come from a real engine run, not a fixture. */
export async function runStudio(options?: {
  optimization?: EngineConfig["optimization"];
  frames?: number;
}): Promise<StudioReport> {
  const optimization = options?.optimization ?? "off";
  const engine = await OriginEngine.create({
    targetFPS: 60,
    optimization,
    visualIntegrity: "strict",
    localLearning: optimization === "adaptive",
    collectiveLearning: false,
  });
  try {
    await engine.loadWorld({ name: "Canopyrest", seed: 35 });
    const frames = options?.frames ?? 30;
    for (let i = 0; i < frames; i++) {
      const z = 40 - i * 0.4;
      engine.setPose({ x: 0, y: 0, z, yaw: 0, speed: 12, vx: 0, vz: -12 });
      engine.step(1 / 60);
    }
    const snap = engine.snapshot();
    const replay = engine.replay(engine.captureFrame());
    return toReport(snap, replay);
  } finally {
    await engine.dispose();
  }
}

function toReport(
  snap: EngineSnapshot,
  replay: { coverage: number; strategyId: string },
): StudioReport {
  const decision = snap.decisions.at(-1) ?? null;
  return {
    world: "Canopyrest",
    optimization: snap.config.optimization,
    coverage: snap.coverage,
    fps: snap.fps,
    frame: snap.frame,
    strategy: snap.strategies.terrain ?? "none",
    bottleneck: snap.bottleneck.classification,
    services: snap.services.map((service) => ({
      id: service.id,
      lastMs: service.lastMs,
      budgetMs: service.budgetMs,
      status: snap.health[service.id]?.status ?? "unknown",
    })),
    decision: decision
      ? {
          chosenId: decision.chosenId,
          outcome: decision.outcome,
          explanation: decision.explanation,
          stages: decision.pipeline.map((stage) => ({
            id: stage.id,
            status: stage.status,
            title: stage.title,
          })),
        }
      : null,
    replay,
  };
}

export function formatStudio(report: StudioReport): string {
  const services = report.services
    .map((row) => `  ${row.id}: ${row.lastMs.toFixed(2)} / ${row.budgetMs.toFixed(2)} ms (${row.status})`)
    .join("\n");
  const stages = report.decision
    ? report.decision.stages.map((stage) => `${stage.id}:${stage.status}`).join(" ")
    : "none";
  return [
    `Origin developer studio — ${report.world}`,
    `optimization ${report.optimization}  frame ${report.frame}  ${report.fps.toFixed(0)} fps`,
    `coverage ${report.coverage}  strategy ${report.strategy}  bottleneck ${report.bottleneck}`,
    `decision ${report.decision?.chosenId ?? "none"} ${report.decision?.outcome ?? ""}`,
    `pipeline ${stages}`,
    `replay coverage ${report.replay.coverage} strategy ${report.replay.strategyId}`,
    "services",
    services,
  ].join("\n");
}
