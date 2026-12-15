/**
 * Origin Engine contracts.
 * Visual completeness, gameplay correctness, and data integrity are hard
 * constraints. They are never weights in the scoring model.
 */

export type OptimizationMode = "off" | "static" | "adaptive";
export type IntegrityMode = "strict" | "balanced";

export interface EngineConfig {
  targetFPS: number;
  optimization: OptimizationMode;
  visualIntegrity: IntegrityMode;
  localLearning: boolean;
  collectiveLearning: boolean;
}

export interface EngineContext {
  config: EngineConfig;
  events: EventBus;
  getService<T extends EngineService>(id: string): T;
  signal: AbortSignal;
  now(): number;
}

export interface FrameBudgets {
  frameMs: number;
  remainingMs: number;
  spent: Readonly<Record<string, number>>;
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

export type HealthStatus = "starting" | "healthy" | "degraded" | "failed" | "disposed";

export interface ServiceHealth {
  status: HealthStatus;
  message?: string;
}

export interface ServiceMetrics {
  id: string;
  lastMs: number;
  avgMs: number;
  budgetMs: number;
  invocations: number;
}

export interface EngineService {
  readonly id: string;
  readonly dependencies?: readonly string[];
  /** Essential work cannot be starved by the scheduler. */
  readonly essential?: boolean;
  initialize(context: EngineContext): Promise<void>;
  update(frame: FrameContext): void;
  getHealth(): ServiceHealth;
  getMetrics(): ServiceMetrics;
  dispose(): Promise<void>;
}

export interface EventBus {
  on<T>(type: string, handler: (payload: T) => void): () => void;
  emit<T>(type: string, payload: T): void;
  clear(): void;
}

export interface ResourceCost {
  cpuMs: number;
  gpuMs: number;
  memoryMb: number;
  bandwidthMb: number;
}

export interface ExecutionContext {
  subsystem: string;
  workload: "idle" | "travel" | "flight" | "crowd";
  hardwareClass: "mobile" | "desktop" | "unknown";
  visualIntegrity: IntegrityMode;
  pressure: { cpu: number; gpu: number; memory: number };
}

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

export interface Viewpoint {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  workload: ExecutionContext["workload"];
}

export interface WorldManifest {
  name: string;
  seed: number;
  biome: string;
}

export interface StudioServiceRow {
  id: string;
  label: string;
  strategy: string;
  lastMs: number;
  budgetMs: number;
}

export interface StudioDecision {
  id: number;
  title: string;
  detail: string;
  accepted: boolean;
  atFrame: number;
}

export interface StudioSnapshot {
  running: boolean;
  fps: number;
  p99Ms: number;
  coverage: number;
  activeStrategies: number;
  confidence: number;
  bottlenecks: number;
  services: StudioServiceRow[];
  decisions: StudioDecision[];
  adaptationEnabled: boolean;
  pinned: Readonly<Record<string, string>>;
}

export interface RecoveryReport {
  failedService: string;
  error: string;
  initialized: string[];
  disposed: string[];
  progressionPreserved: true;
}

export class EngineStartupError extends Error {
  readonly report: RecoveryReport;
  constructor(report: RecoveryReport) {
    super(`Startup failed in ${report.failedService}: ${report.error}`);
    this.name = "EngineStartupError";
    this.report = report;
  }
}
