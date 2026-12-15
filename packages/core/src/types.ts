/** Public contracts for Origin Engine. Visual completeness, gameplay
 * correctness, and data integrity are hard constraints — never scores. */

export type OptimizationMode = "off" | "static" | "adaptive";
export type VisualIntegrity = "strict" | "balanced";

export interface EngineConfig {
  targetFPS: number;
  optimization: OptimizationMode;
  visualIntegrity: VisualIntegrity;
  localLearning: boolean;
  collectiveLearning: boolean;
}

export interface ServiceHealth {
  status: "starting" | "healthy" | "degraded" | "failed" | "disposed";
  message?: string;
}

export interface ServiceMetrics {
  id: string;
  lastMs: number;
  avgMs: number;
  budgetMs: number;
  invocations: number;
}

export interface FrameBudgets {
  cpuMs: number;
  gpuMs: number;
  uploadMb: number;
  memoryMb: number;
  bandwidthMb: number;
}

export interface FrameContext {
  frame: number;
  time: number;
  delta: number;
  fixedDelta: number;
  alpha: number;
  signal: AbortSignal;
  budgets: FrameBudgets;
}

export interface EngineContext {
  config: EngineConfig;
  events: EventBusLike;
  signal: AbortSignal;
  now(): number;
  getService<T extends EngineService>(id: string): T;
  metrics: MetricsApi;
}

export interface EngineService {
  readonly id: string;
  readonly dependencies?: readonly string[];
  initialize(context: EngineContext): Promise<void>;
  update(frame: FrameContext): void;
  getHealth(): ServiceHealth;
  getMetrics(): ServiceMetrics;
  dispose(): Promise<void>;
}

export interface ResourceCost {
  cpuMs: number;
  gpuMs: number;
  memoryMb: number;
  bandwidthMb: number;
  energy: number;
}

export interface ExecutionContext {
  workload: WorkloadClass;
  hardwareClass: string;
  visualIntegrity: VisualIntegrity;
  pressure: { cpu: number; gpu: number; memory: number };
  speed: number;
}

export type WorkloadClass = "idle" | "walk" | "mounted" | "flight" | "crowd" | "dungeon";

export interface ValidationResult {
  ok: boolean;
  reasons: string[];
  visualIntegrity: boolean;
  gameplayCorrect: boolean;
}

export interface ExecutionStrategy<Input, Output> {
  readonly id: string;
  readonly version: string;
  readonly subsystem: string;
  supports(context: ExecutionContext): boolean;
  predictCost(context: ExecutionContext): ResourceCost;
  prepare(input: Input, signal: AbortSignal): Promise<void>;
  execute(input: Input): Output;
  validate(output: Output): ValidationResult;
  dispose(): void;
}

export interface PipelineStage {
  id: "context" | "qualify" | "predict" | "optimize" | "integrity" | "execute";
  title: string;
  detail: string;
  status: "pass" | "reject";
}

export interface StrategyDecision {
  subsystem: string;
  chosenId: string;
  previousId: string | null;
  explanation: string;
  reversible: true;
  disqualified: { id: string; reasons: string[] }[];
  score: number;
  /** Predicted CPU+GPU milliseconds at selection time. */
  predictedMs: number;
  /** Measured service time after the choice, when a frame has run. */
  actualMs?: number;
  frame: number;
  /** retain = qualified strategy kept. reject = requested strategy failed the contract and was not applied. */
  outcome: "retain" | "reject";
  pipeline: PipelineStage[];
}

export interface SlowFrameTrace {
  frame: number;
  totalMs: number;
  serviceId: string;
  method: string;
  methodMs: number;
}

export interface BottleneckReport {
  classification: "cpu" | "gpu" | "memory" | "network" | "queue" | "none" | "uncertain";
  rootService: string | null;
  symptomServices: string[];
  confidence: number;
  explanation: string;
}

export interface FrameReport {
  frame: number;
  frameMs: number;
  coverage: number;
  activeStrategies: Record<string, string>;
  decisions: StrategyDecision[];
  bottleneck: BottleneckReport;
  health: "running" | "recovered" | "stopped";
}

export interface TravelerPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  vx: number;
  vz: number;
}

export interface FrameCapture {
  version: 1;
  frame: number;
  pose: TravelerPose;
  worldSeed: number;
  strategyId: string;
  workload: WorkloadClass;
  hardwareClass: string;
  optimization: OptimizationMode;
}

export interface WorldDungeon {
  id: string;
  rooms: string[];
}

export interface WorldDefinition {
  name: string;
  seed: number;
  biomes?: string[];
  dungeons?: WorldDungeon[];
  /** Opt-in OGC 3D Tiles root. Omit it and the heightfield is the only scenery. */
  tilesetUrl?: string;
}

export interface EventBusLike {
  on(type: string, handler: (payload: unknown) => void): () => void;
  emit(type: string, payload?: unknown): void;
}

export interface MetricSample {
  serviceId: string;
  method: string;
  ms: number;
  frame: number;
}

export interface MetricsApi {
  record(serviceId: string, method: string, ms: number, frame: number): void;
  recordGpu(serviceId: string, ms: number): void;
  recordWait(serviceId: string, ms: number): void;
  recordAlloc(serviceId: string, bytes: number): void;
  recordQueue(serviceId: string, depth: number): void;
  setMemoryPressure(value: number): void;
  instrument<T>(serviceId: string, method: string, frame: number, fn: () => T): T;
  traceSlowFrame(thresholdMs: number): SlowFrameTrace | null;
  snapshot(): MetricsSnapshot;
}

export interface MetricsSnapshot {
  frames: { frame: number; totalMs: number; services: Record<string, number> }[];
  methods: MetricSample[];
  gpuMs: Record<string, number>;
  waitMs: Record<string, number>;
  allocBytes: Record<string, number>;
  queueDepth: Record<string, number>;
  memoryPressure: number;
}

export interface EngineSnapshot {
  config: EngineConfig;
  frame: number;
  time: number;
  running: boolean;
  coverage: number;
  p99Ms: number;
  fps: number;
  services: ServiceMetrics[];
  health: Record<string, ServiceHealth>;
  strategies: Record<string, string>;
  decisions: StrategyDecision[];
  bottleneck: BottleneckReport;
  confidence: number;
  workload: WorkloadClass;
  pose: TravelerPose;
  vegetationResident: number;
  residencyBytes: number;
  pacingLevel: number;
  hardwareClass: string;
  thermal: number;
  shaderStalls: number;
  predictedMs: number;
  actualMs: number;
  guarantees: { id: string; capMs: number | null; grantedMs: number; fellBack: boolean }[];
  effects: { kept: string[]; dropped: string[] };
  dungeon: { id: string | null; phase: string; enterAllowed: boolean };
}

export class EngineInitError extends Error {
  readonly failedService: string;
  readonly recovered: true;
  constructor(failedService: string, cause: unknown) {
    super(
      `Controlled recovery after "${failedService}" failed to initialize: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    this.name = "EngineInitError";
    this.failedService = failedService;
    this.recovered = true;
  }
}
