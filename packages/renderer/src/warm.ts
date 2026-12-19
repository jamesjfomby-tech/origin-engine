/**
 * SceneWarmer: makes sure everything a scene draws has its programs, a little each frame.
 *
 * three's own compile() prepares every object at once: with hundreds of ground chunks that is
 * a frame's worth of work even when nothing is left to compile. Objects that share a material
 * and the same kind of geometry share a program, so one of each kind is enough, and the kinds
 * are taken a few at a time inside a budget.
 */
export class SceneWarmer {
  /** Kinds prepared in the last finished pass, and what the dearest step cost, ms. */
  readonly stats = { kinds: 0, steps: 0, maxStepMs: 0 };
  private todo: any[] | null = null;
  private lit: any = null;
  /** Kinds that need no second look, if the caller keeps them, and the state (level, target) they hold for. */
  private done?: Set<string>;
  private state: string;
  private renderer: any;
  private now: () => number;

  constructor(renderer: any, now: () => number = () => performance.now(), done?: Set<string>, state = "") {
    this.done = done;
    this.state = state;
    this.renderer = renderer;
    this.now = now;
  }

  /** Call once a frame until it returns true. At least one kind is prepared per call. `lights`: the scene that lights it. */
  step(scene: any, camera: any, ms = 1, lights: any = scene): boolean {
    // three walks the whole scene for its lights, and the object's children, at every compile. In a
    // game of thousands of objects that is most of the work, so both are found once.
    const quick = this.renderer?.isWebGLRenderer === true;
    if (typeof this.renderer?.compile !== "function") return true;
    const t0 = this.now();
    if (!this.todo) {
      this.todo = kinds(scene, this.done, this.state);
      this.lit = quick ? lightsOf(lights) : lights;
      this.stats.kinds = this.todo.length;
      this.stats.steps = this.stats.maxStepMs = 0;
    } else {
      do {
        const o = this.todo.pop();
        // Warming is a courtesy: what fails here is compiled when it is drawn, as without it.
        try { if (o) void this.renderer.compile(quick ? alone(o) : o, camera, this.lit)?.catch?.(() => {}); } catch { /* drawn later */ }
      } while (this.todo.length && this.now() - t0 < ms);
    }
    this.stats.steps++;
    this.stats.maxStepMs = Math.max(this.stats.maxStepMs, this.now() - t0);
    if (this.todo.length) return false;
    this.todo = null;
    return true;
  }
}

/** The scene as compile() needs it: its fog, environment and lights, without the walk. */
function lightsOf(scene: any): any {
  const lights: any[] = [];
  scene.traverseVisible((o: any) => { if (o.isLight) lights.push(o); });
  const s = Object.create(scene);
  s.traverseVisible = (f: (o: any) => void) => lights.forEach(f);
  return s;
}
const alone = (o: any) => ({ traverse: (f: (o: any) => void) => f(o), traverseVisible() {} });

/** One object for each combination that can need a program of its own. */
function kinds(scene: any, done?: Set<string>, state = ""): any[] {
  const seen = done ?? new Set<string>(), out: any[] = [], names = new Map<any, string>();
  scene.traverse((o: any) => {
    if (!o.material || !o.geometry) return;
    const attributes = o.geometry.attributes ?? {};
    let shape = names.get(attributes);
    if (shape === undefined) names.set(attributes, (shape = Object.keys(attributes).join()));
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      const kind = `${state}${done ? `${m.version}|` : ""}${m.uuid}|${o.type}|${shape}|${!!o.receiveShadow}|${!!o.isInstancedMesh}|${!!o.instanceColor}|${!!o.isSkinnedMesh}`;
      if (seen.has(kind)) continue;
      seen.add(kind);
      out.push(o);
    }
  });
  return out;
}
