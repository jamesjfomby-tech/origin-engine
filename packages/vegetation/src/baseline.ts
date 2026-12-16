/**
 * The typical pattern, kept only as a benchmark baseline. Do not ship it.
 *
 * A field is rebuilt around the player. When the player moves past a small threshold the
 * rebuild restarts from scratch, the old set is dropped, and cells are generated in scan
 * order. Under a per-frame budget, grass mostly appears once the player stops.
 * It uses GrassField.generateCell, so per-cell cost is identical and comparisons are fair.
 */
import { GrassField, type FillBudget, type GrassCell } from "./field.ts";

const now = () => (globalThis.performance ? performance.now() : Date.now());

export class RebuildingGrass {
  readonly cells = new Map<string, GrassCell>();
  private source: GrassField;
  private order: { cx: number; cz: number }[] = [];
  private cursor = 0;
  private anchor: { x: number; z: number } | null = null;
  restartDistance: number;
  restarts = 0;

  constructor(source: GrassField, restartDistance = 4) {
    this.source = source;
    this.restartDistance = restartDistance;
  }

  private restart(x: number, z: number): void {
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

  update(x: number, z: number, budget: FillBudget = { maxCells: 4 }): void {
    if (!this.anchor || Math.hypot(x - this.anchor.x, z - this.anchor.z) > this.restartDistance) this.restart(x, z);
    const start = now();
    let made = 0;
    const maxCells = budget.maxCells ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    while (this.cursor < this.order.length && made < maxCells) {
      if (made > 0 && now() - start >= maxMs) break;
      const { cx, cz } = this.order[this.cursor++]!;
      const cell = this.source.generateCell(cx, cz);
      this.cells.set(cell.key, cell);
      made++;
    }
  }

  coverage(x: number, z: number, radius = this.source.radius): number {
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
