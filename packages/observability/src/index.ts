import type {
  BottleneckReport,
  EngineContext,
  EngineService,
  FrameContext,
  MetricSample,
  MetricsApi,
  MetricsSnapshot,
  ServiceHealth,
  ServiceMetrics,
  SlowFrameTrace,
} from "../../core/src/types.ts";

const now = () => globalThis.performance?.now?.() ?? Date.now();

export class MetricsStore implements MetricsApi {
  private frames: MetricsSnapshot["frames"] = [];
  private methods: MetricSample[] = [];
  private gpuMs: Record<string, number> = {};
  private waitMs: Record<string, number> = {};
  private allocBytes: Record<string, number> = {};
  private queueDepth: Record<string, number> = {};
  private memoryPressure = 0;
  private currentFrame = 0;
  private currentServices: Record<string, number> = {};

  beginFrame(frame: number): void {
    this.currentFrame = frame;
    this.currentServices = {};
  }

  record(serviceId: string, method: string, ms: number, frame: number): void {
    this.methods.push({ serviceId, method, ms, frame });
    if (this.methods.length > 2000) this.methods.splice(0, this.methods.length - 2000);
    if (frame === this.currentFrame) {
      this.currentServices[serviceId] = (this.currentServices[serviceId] ?? 0) + ms;
    }
  }

  recordGpu(serviceId: string, ms: number): void {
    this.gpuMs[serviceId] = ms;
  }

  recordWait(serviceId: string, ms: number): void {
    this.waitMs[serviceId] = ms;
  }

  recordAlloc(serviceId: string, bytes: number): void {
    this.allocBytes[serviceId] = (this.allocBytes[serviceId] ?? 0) + bytes;
  }

  recordQueue(serviceId: string, depth: number): void {
    this.queueDepth[serviceId] = depth;
  }

  setMemoryPressure(value: number): void {
    this.memoryPressure = value;
  }

  instrument<T>(serviceId: string, method: string, frame: number, fn: () => T): T {
    const start = now();
    try {
      return fn();
    } finally {
      this.record(serviceId, method, now() - start, frame);
    }
  }

  endFrame(frame: number): void {
    const services = { ...this.currentServices };
    const totalMs = Object.values(services).reduce((sum, value) => sum + value, 0);
    this.frames.push({ frame, totalMs, services });
    if (this.frames.length > 240) this.frames.shift();
  }

  traceSlowFrame(thresholdMs: number): SlowFrameTrace | null {
    const frame = [...this.frames].reverse().find((item) => item.totalMs >= thresholdMs);
    if (!frame) return null;
    const samples = this.methods.filter((sample) => sample.frame === frame.frame);
    if (!samples.length) return null;
    const worst = samples.reduce((best, sample) => (sample.ms > best.ms ? sample : best));
    return {
      frame: frame.frame,
      totalMs: frame.totalMs,
      serviceId: worst.serviceId,
      method: worst.method,
      methodMs: worst.ms,
    };
  }

  percentile(p: number): number {
    if (!this.frames.length) return 0;
    const sorted = this.frames.map((frame) => frame.totalMs).sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[index] ?? 0;
  }

  snapshot(): MetricsSnapshot {
    return {
      frames: this.frames.slice(),
      methods: this.methods.slice(-400),
      gpuMs: { ...this.gpuMs },
      waitMs: { ...this.waitMs },
      allocBytes: { ...this.allocBytes },
      queueDepth: { ...this.queueDepth },
      memoryPressure: this.memoryPressure,
    };
  }
}

export function diagnose(
  snapshot: MetricsSnapshot,
  budgets: { cpuMs: number; gpuMs: number },
): BottleneckReport {
  const last = snapshot.frames[snapshot.frames.length - 1];
  const services = last?.services ?? {};
  const entries = Object.entries(services);
  const hottest = entries.reduce<{ id: string; ms: number } | null>(
    (best, [id, ms]) => (!best || ms > best.ms ? { id, ms } : best),
    null,
  );
  const gpuEntries = Object.entries(snapshot.gpuMs);
  const hottestGpu = gpuEntries.reduce<{ id: string; ms: number } | null>(
    (best, [id, ms]) => (!best || ms > best.ms ? { id, ms } : best),
    null,
  );
  const queued = Object.entries(snapshot.queueDepth)
    .filter(([, depth]) => depth > 4)
    .map(([id]) => id);
  const waited = Object.entries(snapshot.waitMs)
    .filter(([, ms]) => ms > 8)
    .map(([id]) => id);
  const cpuHot = (hottest?.ms ?? 0) > budgets.cpuMs || (last?.totalMs ?? 0) > budgets.cpuMs * 1.15;
  const gpuHot = (hottestGpu?.ms ?? 0) > budgets.gpuMs;
  const memHot = snapshot.memoryPressure >= 0.85;
  const queueHot = queued.length > 0;
  const netHot = waited.length > 0;
  const flags = [cpuHot, gpuHot, memHot, queueHot, netHot].filter(Boolean).length;

  if (flags === 0) {
    return {
      classification: "none",
      rootService: null,
      symptomServices: [],
      confidence: 0.9,
      explanation: "No CPU, GPU, memory, network, or queue signal is hot.",
    };
  }

  const symptomsOf = (root: string | null) =>
    [...new Set([...queued, ...waited])].filter((id) => id !== root);

  if (flags >= 3 && cpuHot && gpuHot && memHot) {
    return {
      classification: "uncertain",
      rootService: hottest?.id ?? null,
      symptomServices: symptomsOf(hottest?.id ?? null),
      confidence: 0.4,
      explanation: "CPU, GPU, and memory are hot together. The root is not separable from the symptoms.",
    };
  }

  if (memHot && !cpuHot) {
    const root = services.residency !== undefined ? "residency" : "memory";
    return {
      classification: "memory",
      rootService: root,
      symptomServices: symptomsOf(root),
      confidence: 0.8,
      explanation: "Memory pressure is high. Queue delay behind it is a symptom.",
    };
  }

  if (gpuHot && !cpuHot) {
    return {
      classification: "gpu",
      rootService: hottestGpu?.id ?? null,
      symptomServices: symptomsOf(hottestGpu?.id ?? null),
      confidence: 0.82,
      explanation: "GPU time exceeds its budget while the CPU frame does not.",
    };
  }

  if (cpuHot) {
    const root = hottest?.id ?? null;
    return {
      classification: "cpu",
      rootService: root,
      symptomServices: symptomsOf(root),
      confidence: 0.86,
      explanation: root
        ? `${root} owns the CPU time. Downstream queue delay is not the cause.`
        : "CPU time exceeded the frame budget.",
    };
  }

  if (netHot) {
    return {
      classification: "network",
      rootService: waited[0] ?? null,
      symptomServices: queued.filter((id) => id !== waited[0]),
      confidence: 0.7,
      explanation: "Wait time is the hot signal.",
    };
  }

  return {
    classification: "queue",
    rootService: queued[0] ?? null,
    symptomServices: queued.slice(1),
    confidence: 0.66,
    explanation: "Queue depth is high without a hotter CPU, GPU, or memory signal.",
  };
}

export class ObservabilityService implements EngineService {
  readonly id = "observability";
  readonly store: MetricsStore;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "observability",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.25,
    invocations: 0,
  };

  constructor(store: MetricsStore) {
    this.store = store;
  }

  async initialize(_context: EngineContext): Promise<void> {
    this.health = { status: "healthy" };
  }

  update(frame: FrameContext): void {
    this.store.beginFrame(frame.frame);
    this.metrics.invocations += 1;
  }

  closeFrame(frame: number): void {
    this.store.endFrame(frame);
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
