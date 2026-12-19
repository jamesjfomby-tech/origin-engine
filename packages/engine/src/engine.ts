import { EventBus } from "../../core/src/events.ts";
import { platform } from "../../core/src/platform.ts";
import { disposeServices, initializeServices } from "../../core/src/registry.ts";
import type {
  BottleneckReport,
  EngineConfig,
  EngineContext,
  EngineService,
  EngineSnapshot,
  ExecutionContext,
  ExecutionStrategy,
  FrameCapture,
  FrameContext,
  FrameReport,
  MetricsSnapshot,
  TravelerPose,
  WorkloadClass,
  WorldDefinition,
} from "../../core/src/types.ts";
import { MetricsStore, ObservabilityService, diagnose } from "../../observability/src/index.ts";
import { StrategyRegistry } from "../../strategies/src/index.ts";
import { SchedulerService, enforceGuarantee } from "../../scheduler/src/index.ts";
import { LocalLearner } from "../../intelligence/src/index.ts";
import { TerrainService } from "../../terrain/src/index.ts";
import { builtinTerrainStrategies } from "../../terrain/src/strategies.ts";
import { MaterialsService, biomeColor } from "../../materials/src/index.ts";
import { VegetationService } from "../../vegetation/src/index.ts";
import { StreamingService } from "../../streaming/src/index.ts";
import { WorldService, parseWorld } from "../../world/src/index.ts";
import { ResidencyCache } from "../../assets/src/index.ts";
import { RecoveryService } from "../../recovery/src/index.ts";
import { ShaderLibrary } from "../../renderer/src/index.ts";
import { LightingService } from "../../lighting/src/index.ts";
import { AnimationService } from "../../animation/src/index.ts";
import { NavigationService } from "../../navigation/src/index.ts";
import { EffectBudgetService } from "../../entities/src/index.ts";
import { detectHardwareClass, exportProfile, importProfile } from "../../intelligence/src/profile.ts";
import type { HardwareProfile } from "../../intelligence/src/profile.ts";

const FIXED = 1 / 60;

export class OriginEngine {
  readonly config: EngineConfig;
  readonly events = new EventBus();
  private services: EngineService[] = [];
  private abort = new AbortController();
  private store: MetricsStore;
  private observability: ObservabilityService;
  private strategies: StrategyRegistry;
  private scheduler: SchedulerService;
  private learner: LocalLearner;
  private terrain: TerrainService;
  private materials: MaterialsService;
  private vegetation: VegetationService;
  private streaming: StreamingService;
  private world: WorldService;
  private residency: ResidencyCache;
  private recovery: RecoveryService;
  private shaders: ShaderLibrary;
  private effects: EffectBudgetService;
  private lighting: LightingService;
  private animation: AnimationService;
  private navigation: NavigationService;
  private hardwareClass: string;
  private context: EngineContext;
  private frame = 0;
  private time = 0;
  private accumulator = 0;
  private running = false;
  private raf = 0;
  private userPin: string | null = null;
  private lockedStatic: string | null = null;
  private pose: TravelerPose = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, vx: 0, vz: 0 };
  private workload: WorkloadClass = "idle";
  private lastReport: FrameReport | null = null;
  private onFrame: ((snapshot: EngineSnapshot) => void) | null = null;
  private vegetationCenter = { x: 0, z: 0 };

  private constructor(config: EngineConfig, extras: EngineService[]) {
    this.config = { ...config };
    this.store = new MetricsStore();
    this.observability = new ObservabilityService(this.store);
    this.strategies = new StrategyRegistry();
    this.scheduler = new SchedulerService();
    this.learner = new LocalLearner();
    this.learner.enabled = config.localLearning && config.optimization === "adaptive";
    this.terrain = new TerrainService();
    this.materials = new MaterialsService();
    this.vegetation = new VegetationService();
    this.streaming = new StreamingService();
    this.world = new WorldService();
    this.residency = new ResidencyCache();
    this.recovery = new RecoveryService();
    this.shaders = new ShaderLibrary();
    this.effects = new EffectBudgetService();
    this.lighting = new LightingService();
    this.animation = new AnimationService();
    this.navigation = new NavigationService();
    this.hardwareClass = detectHardwareClass();
    const byId = new Map<string, EngineService>();
    this.services = [
      this.observability,
      this.recovery,
      this.scheduler,
      this.strategies,
      this.learner,
      this.residency,
      this.terrain,
      this.materials,
      this.vegetation,
      this.streaming,
      this.world,
      this.shaders,
      this.effects,
      this.lighting,
      this.animation,
      this.navigation,
      ...extras,
    ];
    for (const service of this.services) byId.set(service.id, service);
    this.context = {
      config: this.config,
      events: this.events,
      signal: this.abort.signal,
      now: () => globalThis.performance?.now?.() ?? Date.now(),
      getService: <T extends EngineService>(id: string) => {
        const service = byId.get(id);
        if (!service) throw new Error(`Unknown service "${id}"`);
        return service as T;
      },
      metrics: this.store,
    };
  }

  static async create(
    config: EngineConfig,
    options?: { services?: EngineService[] },
  ): Promise<OriginEngine> {
    const engine = new OriginEngine(config, options?.services ?? []);
    engine.services = await initializeServices(engine.services, engine.context);
    for (const strategy of builtinTerrainStrategies()) engine.strategies.register(strategy);
    engine.terrain.colorAt = (x, height, z) => biomeColor(x, height, z, engine.terrain.seed);
    engine.terrain.setStrategy(engine.terrain.strategyId);
    engine.residency.retain("terrain.coarse", 512 * 1024, true);
    engine.residency.retain("ground.material", 256 * 1024, true);
    engine.scheduler.guarantee("streaming", 1.5);
    engine.scheduler.guarantee("vegetation", 1);
    engine.shaders.register("terrain.basic");
    engine.shaders.register("terrain.lit");
    engine.shaders.warm(["terrain.basic", "terrain.lit"]);
    engine.chooseTerrain();
    return engine;
  }

  async loadWorld(source: string | WorldDefinition): Promise<void> {
    const definition = typeof source === "string" ? await readWorld(source) : source;
    this.world.load(definition);
    this.terrain.seed = definition.seed;
    this.materials.seed = definition.seed;
    this.vegetation.seed = definition.seed;
    this.terrain.setStrategy(this.terrain.strategyId);
    await this.streaming.openTileset(definition.tilesetUrl);
    this.events.emit("world:loaded", definition);
  }

  tilesOption(): { bundled: true; enabled: boolean; drawing: boolean; url: string | null; reason: string } {
    return this.streaming.tilesStatus();
  }

  attachTilesRenderer(renderer: unknown, camera: unknown): void {
    this.streaming.attachTilesRenderer(renderer, camera);
  }

  setPose(pose: TravelerPose): void {
    const y = this.terrain.heightAt(pose.x, pose.z);
    this.pose = { ...pose, y };
    this.terrain.setPose(this.pose);
    this.streaming.setMotion(pose.x, pose.z, pose.vx, pose.vz);
    if (Math.hypot(pose.x - this.vegetationCenter.x, pose.z - this.vegetationCenter.z) > 12) {
      this.vegetation.warp(pose.x, pose.z);
      this.vegetationCenter = { x: pose.x, z: pose.z };
    }
    this.workload = classify(this.pose, this.world.gate.phase === "ready");
  }

  pinStrategy(subsystem: string, strategyId: string | null): void {
    if (subsystem === "terrain") this.userPin = strategyId;
    this.strategies.pin(subsystem, strategyId);
    if (subsystem === "terrain") this.chooseTerrain();
  }

  setOptimization(mode: EngineConfig["optimization"]): void {
    this.config.optimization = mode;
    this.lockedStatic = null;
    this.learner.enabled = this.config.localLearning && mode === "adaptive";
    this.chooseTerrain();
  }

  start(listener?: (snapshot: EngineSnapshot) => void): void {
    if (listener) this.onFrame = listener;
    if (this.running) return;
    const raf = platform().requestFrame;
    if (!raf) throw new Error("No frame loop on this platform (configurePlatform({ requestFrame })). Call step() instead.");
    this.running = true;
    let last = this.context.now();
    const loop = (now: number) => {
      if (!this.running) return;
      this.step(Math.min(0.1, Math.max(0, (now - last) / 1000)));
      last = now;
      this.onFrame?.(this.snapshot());
      this.raf = raf(loop);
    };
    this.raf = raf(loop);
  }

  stop(): void {
    this.running = false;
    if (this.raf) platform().cancelFrame?.(this.raf);
    this.raf = 0;
  }

  step(deltaSeconds: number): FrameReport {
    this.accumulator += Math.min(0.1, Math.max(0, deltaSeconds));
    let guard = 0;
    while (this.accumulator >= FIXED && guard < 5) {
      this.fixedUpdate(FIXED);
      this.accumulator -= FIXED;
      guard += 1;
    }
    return this.lastReport ?? blankReport();
  }

  private fixedUpdate(fixedDelta: number): void {
    this.frame += 1;
    this.time += fixedDelta;
    const budgets = this.scheduler.budgetsFor(this.config.targetFPS, this.scheduler.pacingLevel);
    const frame: FrameContext = {
      frame: this.frame,
      time: this.time,
      delta: fixedDelta,
      fixedDelta,
      alpha: 1,
      signal: this.abort.signal,
      budgets,
    };
    this.observability.update(frame);
    for (const service of this.services) {
      if (service.id === "observability") continue;
      const start = this.context.now();
      service.update(frame);
      this.store.record(service.id, "update", this.context.now() - start, this.frame);
    }
    this.observability.closeFrame(this.frame);
    if (this.frame % 12 === 0) this.chooseTerrain();
    const metrics = this.store.snapshot();
    const frameMs = metrics.frames[metrics.frames.length - 1]?.totalMs ?? 0;
    const before = this.scheduler.pacingLevel;
    this.scheduler.noteFrame(frameMs, 1000 / this.config.targetFPS);
    if (this.scheduler.pacingLevel > before) {
      this.vegetation.setDensity(Math.max(1, this.vegetation.density - 1));
      this.events.emit("pacing:relaxed", { level: this.scheduler.pacingLevel });
    }
    const lastDecision = this.strategies.decisions.at(-1);
    if (lastDecision?.subsystem === "terrain") lastDecision.actualMs = this.terrain.getMetrics().lastMs;
    const coverage = this.coverageAt(this.pose.x, this.pose.z);
    const bottleneck = diagnose(metrics, { cpuMs: budgets.cpuMs, gpuMs: budgets.gpuMs });
    const chosen = this.strategies.activeId("terrain");
    if (chosen && this.config.localLearning) {
      this.learner.observe({
        workload: this.workload,
        strategyId: chosen,
        frameMs: Math.max(0.05, frameMs || this.terrain.getMetrics().lastMs),
        qualityOk: coverage >= 0.999,
      });
    }
    this.lastReport = {
      frame: this.frame,
      frameMs,
      coverage,
      activeStrategies: this.strategies.activeMap(),
      decisions: this.strategies.decisions.slice(-6),
      bottleneck,
      health: "running",
    };
  }

  private chooseTerrain(): void {
    if (this.userPin) this.strategies.pin("terrain", this.userPin);
    else if (this.config.optimization === "off") this.strategies.pin("terrain", "terrain.tiles");
    else if (this.config.optimization === "static" && this.lockedStatic) {
      this.strategies.pin("terrain", this.lockedStatic);
    } else {
      this.strategies.pin("terrain", null);
      if (this.learner.enabled) {
        const allowed = this.strategies.list("terrain").map((item) => item.id);
        const recommended = this.learner.recommend(this.workload, allowed);
        if (recommended) this.strategies.pin("terrain", recommended);
      }
    }
    const decision = this.strategies.select("terrain", this.executionContext(), { probe: true });
    decision.frame = this.frame;
    if (decision.chosenId !== "none") this.terrain.setStrategy(decision.chosenId);
    if (this.config.optimization === "static" && !this.userPin) this.lockedStatic = decision.chosenId;
    this.events.emit("strategy:selected", decision);
  }

  private executionContext(): ExecutionContext {
    return {
      workload: this.workload,
      hardwareClass: this.hardwareClass,
      visualIntegrity: this.config.visualIntegrity,
      pressure: {
        cpu: Math.min(1, (this.terrain.getMetrics().lastMs || 0) / 2),
        gpu: 0.3,
        memory: this.residency.bytes() / this.residency.budgetBytes,
      },
      speed: this.pose.speed,
    };
  }

  coverageAt(x: number, z: number): number {
    const mesh = this.terrain.mesh;
    if (!mesh) return 0;
    return Number.isFinite(this.terrain.heightAt(x, z)) && mesh.covers(x, z) ? 1 : 0;
  }

  /** Times per service over the last frames, for a profile (packages/observability/src/profiler.ts). */
  metrics(): MetricsSnapshot {
    return this.store.snapshot();
  }

  snapshot(): EngineSnapshot {
    const metrics = this.store.snapshot();
    const last = metrics.frames[metrics.frames.length - 1]?.totalMs ?? 16.7;
    return {
      config: { ...this.config },
      frame: this.frame,
      time: this.time,
      running: this.running,
      coverage: this.lastReport?.coverage ?? this.coverageAt(this.pose.x, this.pose.z),
      p99Ms: this.store.percentile(99),
      fps: last > 0.01 ? Math.min(240, 1000 / last) : this.config.targetFPS,
      services: this.services.map((service) => service.getMetrics()),
      health: Object.fromEntries(this.services.map((service) => [service.id, service.getHealth()])),
      strategies: this.strategies.activeMap(),
      decisions: this.strategies.decisions.slice(-8),
      bottleneck: this.lastReport?.bottleneck ?? blankReport().bottleneck,
      confidence: this.learner.confidence(this.workload),
      workload: this.workload,
      pose: { ...this.pose },
      vegetationResident: this.vegetation.instances.length,
      residencyBytes: this.residency.bytes(),
      pacingLevel: this.scheduler.pacingLevel,
      hardwareClass: this.hardwareClass,
      thermal: this.scheduler.thermal,
      shaderStalls: this.shaders.stalls,
      predictedMs: this.strategies.decisions.at(-1)?.predictedMs ?? 0,
      actualMs: this.strategies.decisions.at(-1)?.actualMs ?? 0,
      guarantees: enforceGuarantee(
        [
          { id: "terrain", essential: true, cpuMs: this.terrain.getMetrics().lastMs },
          { id: "streaming", essential: false, cpuMs: this.streaming.getMetrics().lastMs },
          { id: "vegetation", essential: false, cpuMs: this.vegetation.getMetrics().lastMs },
        ],
        this.scheduler.capMap(),
      ),
      effects: {
        kept: this.effects.grants.filter((grant) => grant.kept).map((grant) => grant.id),
        dropped: this.effects.grants.filter((grant) => !grant.kept).map((grant) => grant.id),
      },
      dungeon: {
        id: this.world.gate.id,
        phase: this.world.gate.phase,
        enterAllowed: this.world.gate.enterAllowed,
      },
    };
  }

  getService<T extends EngineService>(id: string): T {
    return this.context.getService<T>(id);
  }

  setThermal(value: number): void {
    this.scheduler.setThermal(value);
  }

  captureFrame(): FrameCapture {
    return {
      version: 1,
      frame: this.frame,
      pose: { ...this.pose },
      worldSeed: this.terrain.seed,
      strategyId: this.strategies.activeId("terrain") ?? "none",
      workload: this.workload,
      hardwareClass: this.hardwareClass,
      optimization: this.config.optimization,
    };
  }

  /** Replay a captured pose and locked strategy. Coverage must stay complete. */
  replay(capture: FrameCapture): { coverage: number; strategyId: string } {
    this.setPose(capture.pose);
    this.pinStrategy("terrain", capture.strategyId === "none" ? null : capture.strategyId);
    this.step(1 / 60);
    return {
      coverage: this.coverageAt(capture.pose.x, capture.pose.z),
      strategyId: this.strategies.activeId("terrain") ?? "none",
    };
  }

  contribute(strategy: ExecutionStrategy<unknown, unknown>): { accepted: boolean; reasons: string[] } {
    return this.strategies.contribute(strategy, this.executionContext());
  }

  exportHardwareProfile(): HardwareProfile {
    return exportProfile(this.learner, this.hardwareClass);
  }

  importHardwareProfile(profile: HardwareProfile): { applied: boolean; reason: string } {
    return importProfile(this.learner, profile, this.hardwareClass);
  }

  async dispose(): Promise<void> {
    this.stop();
    this.abort.abort();
    await disposeServices(this.services);
  }
}

function blankReport(): FrameReport {
  return {
    frame: 0,
    frameMs: 0,
    coverage: 1,
    activeStrategies: {},
    decisions: [],
    bottleneck: {
      classification: "none",
      rootService: null,
      symptomServices: [],
      confidence: 1,
      explanation: "No frame recorded yet.",
    } satisfies BottleneckReport,
    health: "running",
  };
}

function classify(pose: TravelerPose, inDungeon: boolean): WorkloadClass {
  if (inDungeon) return "dungeon";
  if (pose.speed > 14) return "flight";
  if (pose.speed > 4) return "mounted";
  if (pose.speed > 0.4) return "walk";
  return "idle";
}

async function readWorld(source: string): Promise<WorldDefinition> {
  const trimmed = source.trim();
  if (trimmed.startsWith("{")) return parseWorld(trimmed);
  const get = platform().fetch;
  if (get) {
    const response = await get(source);
    if (!response.ok) throw new Error(`World fetch failed: ${source}`);
    return parseWorld(await response.text());
  }
  throw new Error(`Unable to load world "${source}". Pass a world object, or a URL on a platform that can fetch (configurePlatform({ fetch })).`);
}
