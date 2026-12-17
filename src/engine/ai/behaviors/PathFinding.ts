// A* pathfinding for tank navigation: Uint8Array grid, numeric node keys, binary min-heap.
// The grid is rebuilt only when the map changes (new map arrays, a crate breaks, hazards change), not every frame.
import { Vector } from '../../utils/Vector';
import { Constants } from '../../utils/Constants';
import { Wall } from '../../entities/Wall';

const DIRS: readonly (readonly [number, number])[] = [
  [0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1],
];

export class PathFinding {
  private gridSize: number;
  private gridWidth: number;
  private gridHeight: number;
  private grid: Uint8Array; // 1 = walkable
  private sigWalls: Wall[] | null = null;
  private sigActive = -1;
  private sigHazards: unknown = null;
  private sigHazardCount = -1;

  // A* scratch, reused every call (index = y * gridWidth + x)
  private g: Float32Array;
  private f: Float32Array;
  private parent: Int32Array;
  private state: Uint8Array; // 0 unseen, 1 open, 2 closed
  private heap: Int32Array;
  private heapSize = 0;

  constructor(gridSize: number = 50) {
    this.gridSize = gridSize;
    this.gridWidth = Math.ceil(Constants.GAME_WIDTH / gridSize);
    this.gridHeight = Math.ceil(Constants.GAME_HEIGHT / gridSize);
    const n = this.gridWidth * this.gridHeight;
    this.grid = new Uint8Array(n);
    this.g = new Float32Array(n);
    this.f = new Float32Array(n);
    this.parent = new Int32Array(n);
    this.state = new Uint8Array(n);
    this.heap = new Int32Array(n * 8); // lazy-deletion heap: duplicates allowed
  }

  private mark(x: number, y: number, w: number, h: number): void {
    const gs = this.gridSize;
    const endX = Math.ceil((x + w) / gs);
    const endY = Math.ceil((y + h) / gs);
    for (let gy = Math.max(0, Math.floor(y / gs)); gy < endY && gy < this.gridHeight; gy++) {
      for (let gx = Math.max(0, Math.floor(x / gs)); gx < endX && gx < this.gridWidth; gx++) {
        this.grid[gy * this.gridWidth + gx] = 0;
      }
    }
  }

  updateGridWithHazards(walls: Wall[], crates: Wall[], hazards: { x: number; y: number; w: number; h: number }[]): void {
    let active = 0;
    for (const c of crates) if (c.active) active++;
    if (walls === this.sigWalls && active === this.sigActive && hazards === this.sigHazards && hazards.length === this.sigHazardCount) return;
    this.sigWalls = walls; this.sigActive = active; this.sigHazards = hazards; this.sigHazardCount = hazards.length;

    this.grid.fill(1);
    for (const o of walls) this.mark(o.x, o.y, o.w, o.h);
    for (const o of crates) if (o.active) this.mark(o.x, o.y, o.w, o.h);
    for (const h of hazards) this.mark(h.x, h.y, h.w, h.h);
    // Boundary padding
    for (let y = 0; y < this.gridHeight; y++) {
      this.grid[y * this.gridWidth] = 0;
      this.grid[y * this.gridWidth + this.gridWidth - 1] = 0;
    }
    for (let x = 0; x < this.gridWidth; x++) {
      this.grid[x] = 0;
      this.grid[(this.gridHeight - 1) * this.gridWidth + x] = 0;
    }
  }

  gridToWorld(gridX: number, gridY: number): Vector {
    return new Vector(gridX * this.gridSize + this.gridSize / 2, gridY * this.gridSize + this.gridSize / 2);
  }

  isWalkable(gx: number, gy: number): boolean {
    return gx >= 0 && gx < this.gridWidth && gy >= 0 && gy < this.gridHeight && this.grid[gy * this.gridWidth + gx] === 1;
  }

  private push(i: number): void {
    const h = this.heap, f = this.f;
    let k = this.heapSize++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (f[h[p]] <= f[i]) break;
      h[k] = h[p];
      k = p;
    }
    h[k] = i;
  }

  private pop(): number {
    const h = this.heap, f = this.f;
    const top = h[0];
    const last = h[--this.heapSize];
    let k = 0;
    const n = this.heapSize;
    while (true) {
      let c = 2 * k + 1;
      if (c >= n) break;
      if (c + 1 < n && f[h[c + 1]] < f[h[c]]) c++;
      if (f[h[c]] >= f[last]) break;
      h[k] = h[c];
      k = c;
    }
    if (n > 0) h[k] = last;
    return top;
  }

  findPath(start: Vector, goal: Vector): Vector[] {
    const gs = this.gridSize, W = this.gridWidth;
    const sx = Math.floor(start.x / gs), sy = Math.floor(start.y / gs);
    const gx = Math.floor(goal.x / gs), gy = Math.floor(goal.y / gs);
    if (!this.isWalkable(sx, sy) || !this.isWalkable(gx, gy)) return [];
    if (sx === gx && sy === gy) return [goal];

    this.state.fill(0);
    this.heapSize = 0;
    const s = sy * W + sx, goalI = gy * W + gx;
    this.g[s] = 0;
    this.f[s] = this.heuristic(sx, sy, gx, gy);
    this.parent[s] = -1;
    this.state[s] = 1;
    this.push(s);

    let iterations = 0;
    while (this.heapSize > 0 && iterations < 500) {
      const cur = this.pop();
      if (this.state[cur] === 2) continue; // stale duplicate
      iterations++;
      if (cur === goalI) return this.reconstructPath(cur);
      this.state[cur] = 2;
      const cx = cur % W, cy = (cur - cx) / W;

      for (const [dx, dy] of DIRS) {
        const nx = cx + dx, ny = cy + dy;
        if (!this.isWalkable(nx, ny)) continue;
        const ni = ny * W + nx;
        if (this.state[ni] === 2) continue;
        if (dx !== 0 && dy !== 0 && (!this.isWalkable(cx + dx, cy) || !this.isWalkable(cx, cy + dy))) continue;
        const g = this.g[cur] + (dx !== 0 && dy !== 0 ? 1.414 : 1);
        if (this.state[ni] === 1 && g >= this.g[ni]) continue;
        this.g[ni] = g;
        this.f[ni] = g + this.heuristic(nx, ny, gx, gy);
        this.parent[ni] = cur;
        this.state[ni] = 1;
        this.push(ni);
      }
    }
    return [];
  }

  private heuristic(x1: number, y1: number, x2: number, y2: number): number {
    const dx = Math.abs(x1 - x2);
    const dy = Math.abs(y1 - y2);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  }

  private reconstructPath(end: number): Vector[] {
    const path: Vector[] = [];
    for (let i = end; i !== -1; i = this.parent[i]) {
      const x = i % this.gridWidth;
      path.push(this.gridToWorld(x, (i - x) / this.gridWidth));
    }
    return path.reverse();
  }
}
