// Map Generator for Neon Tank Duel
import { Wall } from '../entities/Wall';
import { Hazard, HazardType } from '../entities/Hazard';
import { Vector } from '../utils/Vector';
import { Constants } from '../utils/Constants';
import {
  MapVariant,
  MapPresets,
  MapPresetConfig,
  WallConfig,
  HazardConfig,
  RANDOM_MAP_PARAMS,
} from './MapPresets';
import { SweepLaser, makePads, type Pad } from '../entities/MapGadgets';

export interface MapData {
  walls: Wall[];
  crates: Wall[];
  hazards: Hazard[];
  spawnPoints: { p1: Vector; p2: Vector };
  pads: Pad[];
  lasers: SweepLaser[];
}

/**
 * Pick start positions: the preset spawn plus a few shifted candidates, each point-reflected for the
 * enemy so they always start far apart (>= 550 px) and never inside cover. Seeded: host and guest agree.
 */
export function chooseSpawns(m: MapData, rng: () => number): { p1: Vector; p2: Vector; p1b: Vector; p2b: Vector } {
  const base = m.spawnPoints;
  const cover = [...m.walls, ...m.crates];
  const clear = (v: Vector) =>
    v.x >= 40 && v.x <= Constants.GAME_WIDTH - 40 && v.y >= 40 && v.y <= Constants.GAME_HEIGHT - 40 &&
    !cover.some((w) => v.x > w.x - 32 && v.x < w.x + w.w + 32 && v.y > w.y - 32 && v.y < w.y + w.h + 32) &&
    !m.hazards.some((h) => h.isPointInside(v.x, v.y));
  const mirror = (v: Vector) => new Vector(Constants.GAME_WIDTH - v.x, Constants.GAME_HEIGHT - v.y);
  const cands: { p1: Vector; p2: Vector }[] = [base];
  for (const [dx, dy] of [[0, -130], [0, 130], [0, -65], [0, 65], [45, -90], [45, 90]]) {
    const p1 = new Vector(base.p1.x + dx, base.p1.y + dy);
    const p2 = mirror(p1);
    if (clear(p1) && clear(p2) && p1.distanceTo(p2) >= 550) cands.push({ p1, p2 });
  }
  const pick = cands[Math.floor(rng() * cands.length)];
  // 2v2 partner spawn: next to p1, its point-reflection next to p2 (no rng use: 1v1 spawn picks stay identical)
  let p1b = pick.p1;
  for (const [dx, dy] of [[0, 75], [0, -75], [0, 110], [0, -110], [50, 75], [50, -75], [-40, 75], [-40, -75], [75, 0], [0, 150], [0, -150], [90, 90], [90, -90]]) {
    const c = new Vector(pick.p1.x + dx, pick.p1.y + dy);
    if (clear(c) && clear(mirror(c)) && c.distanceTo(pick.p1) >= 60 && c.distanceTo(mirror(pick.p1)) >= 450) { p1b = c; break; }
  }
  return { ...pick, p1b, p2b: mirror(p1b) };
}

export class MapGenerator {
  private seed: number;

  constructor(seed?: number) {
    this.seed = seed ?? Date.now();
  }

  /**
   * Simple seeded random number generator (LCG)
   */
  private seededRandom(): number {
    this.seed = (this.seed * 1664525 + 1013904223) % 4294967296;
    return this.seed / 4294967296;
  }

  /**
   * Generate a random integer between min and max (inclusive)
   */
  private randomInt(min: number, max: number): number {
    return Math.floor(this.seededRandom() * (max - min + 1)) + min;
  }

  /**
   * Generate map data for a given variant
   */
  public generateMap(variant: Exclude<MapVariant, 'rotate'>): MapData {
    if (variant === 'random') {
      return this.generateRandomMap();
    }

    const preset = MapPresets[variant];
    return this.createMapFromPreset(preset);
  }

  /**
   * Create MapData from a preset configuration
   */
  private createMapFromPreset(preset: MapPresetConfig): MapData {
    const walls: Wall[] = preset.walls.map(
      (w) => new Wall(w.x, w.y, w.w, w.h, w.destructible ?? false)
    );

    const crates: Wall[] = preset.crates.map(
      (c) => new Wall(c.x, c.y, c.w, c.h, c.destructible ?? true)
    );

    const hazards: Hazard[] = preset.hazards.map(
      (h) => new Hazard(h.x, h.y, h.w, h.h, h.type)
    );

    const spawnPoints = {
      p1: new Vector(preset.spawnPoints.p1.x, preset.spawnPoints.p1.y),
      p2: new Vector(preset.spawnPoints.p2.x, preset.spawnPoints.p2.y),
    };

    const lasers = (preset.lasers ?? []).map((l) => new SweepLaser(l.axis, l.min, l.max, l.phase ?? 0));
    return { walls, crates, hazards, spawnPoints, pads: makePads(preset.pads ?? []), lasers };
  }

  /**
   * Generate a procedurally random map
   */
  private generateRandomMap(): MapData {
    const params = RANDOM_MAP_PARAMS;
    const walls: Wall[] = [];
    const crates: Wall[] = [];
    const hazards: Hazard[] = [];

    // Define spawn points first (traditional left/right positions)
    const spawnPoints = {
      p1: new Vector(100, 350),
      p2: new Vector(900, 350),
    };

    // Define spawn safe zones (areas where we won't place obstacles)
    const spawnSafeRadius = 120;
    const spawnZones = [
      { x: spawnPoints.p1.x, y: spawnPoints.p1.y, radius: spawnSafeRadius },
      { x: spawnPoints.p2.x, y: spawnPoints.p2.y, radius: spawnSafeRadius },
    ];

    // Generate walls
    const numWalls = this.randomInt(params.minWalls, params.maxWalls);
    let attempts = 0;
    const maxAttempts = 100;

    while (walls.length < numWalls && attempts < maxAttempts) {
      attempts++;

      const w = this.randomInt(params.wallMinSize, params.wallMaxSize);
      const h = this.randomInt(params.wallMinSize, params.wallMaxSize);
      const x = this.randomInt(50, Constants.GAME_WIDTH - w - 50);
      const y = this.randomInt(50, Constants.GAME_HEIGHT - h - 50);

      // Check if wall is in spawn safe zone
      if (this.isInSpawnZone(x, y, w, h, spawnZones)) {
        continue;
      }

      // Check overlap with existing walls
      if (this.overlapsExisting(x, y, w, h, walls)) {
        continue;
      }

      walls.push(new Wall(x, y, w, h, false));
    }

    // Generate crates
    const numCrates = this.randomInt(params.minCrates, params.maxCrates);
    attempts = 0;

    while (crates.length < numCrates && attempts < maxAttempts) {
      attempts++;

      const size = params.crateSize;
      const x = this.randomInt(100, Constants.GAME_WIDTH - size - 100);
      const y = this.randomInt(100, Constants.GAME_HEIGHT - size - 100);

      // Check if crate is in spawn safe zone
      if (this.isInSpawnZone(x, y, size, size, spawnZones)) {
        continue;
      }

      // Check overlap with walls
      if (this.overlapsExisting(x, y, size, size, walls)) {
        continue;
      }

      // Check overlap with existing crates
      if (this.overlapsExisting(x, y, size, size, crates)) {
        continue;
      }

      crates.push(new Wall(x, y, size, size, true));
    }

    // Generate hazards
    const numHazards = this.randomInt(params.minHazards, params.maxHazards);
    attempts = 0;

    while (hazards.length < numHazards && attempts < maxAttempts) {
      attempts++;

      const w = this.randomInt(params.hazardMinSize, params.hazardMaxSize);
      const h = this.randomInt(params.hazardMinSize, params.hazardMaxSize);
      const x = this.randomInt(150, Constants.GAME_WIDTH - w - 150);
      const y = this.randomInt(100, Constants.GAME_HEIGHT - h - 100);

      // Check if hazard is in spawn safe zone
      if (this.isInSpawnZone(x, y, w, h, spawnZones)) {
        continue;
      }

      // Check overlap with existing hazards
      if (this.overlapsHazards(x, y, w, h, hazards)) {
        continue;
      }

      hazards.push(new Hazard(x, y, w, h, 'RADIATION'));
    }

    // Verify path exists between spawn points
    if (!this.verifyPathExists(spawnPoints.p1, spawnPoints.p2, walls)) {
      // If no path exists, remove a random wall and try again
      if (walls.length > 0) {
        const removeIndex = this.randomInt(0, walls.length - 1);
        walls.splice(removeIndex, 1);
      }
    }

    // One sweeping laser, plus a point-symmetric pad pair when a clear spot exists
    const laser = new SweepLaser(this.randomInt(0, 1) ? 'h' : 'v', 0, 0, this.seededRandom());
    laser.min = laser.axis === 'h' ? 90 : 160;
    laser.max = laser.axis === 'h' ? 610 : 840;
    const lasers = [laser];
    const pads: Pad[] = [];
    const cover = [...walls, ...crates];
    const free = (x: number, y: number) =>
      !cover.some((w) => x > w.x - 45 && x < w.x + w.w + 45 && y > w.y - 45 && y < w.y + w.h + 45) &&
      !hazards.some((h) => x > h.x - 30 && x < h.x + h.w + 30 && y > h.y - 30 && y < h.y + h.h + 30);
    for (let i = 0; i < 20 && !pads.length; i++) {
      const x = this.randomInt(180, 400);
      const y = this.randomInt(100, 600);
      const x2 = Constants.GAME_WIDTH - x;
      const y2 = Constants.GAME_HEIGHT - y;
      if (free(x, y) && free(x2, y2)) pads.push(...makePads([[x, y, x2, y2]]));
    }

    return { walls, crates, hazards, spawnPoints, pads, lasers };
  }

  /**
   * Check if a rectangle is within any spawn safe zone
   */
  private isInSpawnZone(
    x: number,
    y: number,
    w: number,
    h: number,
    zones: { x: number; y: number; radius: number }[]
  ): boolean {
    const centerX = x + w / 2;
    const centerY = y + h / 2;

    for (const zone of zones) {
      const dx = centerX - zone.x;
      const dy = centerY - zone.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      const objectRadius = Math.max(w, h) / 2;

      if (distance < zone.radius + objectRadius) {
        return true;
      }
    }

    return false;
  }

  /**
   * Check if a rectangle overlaps with existing walls
   */
  private overlapsExisting(
    x: number,
    y: number,
    w: number,
    h: number,
    existing: Wall[]
  ): boolean {
    const padding = 20; // Minimum gap between obstacles

    for (const wall of existing) {
      if (
        x < wall.x + wall.w + padding &&
        x + w + padding > wall.x &&
        y < wall.y + wall.h + padding &&
        y + h + padding > wall.y
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Check if a rectangle overlaps with existing hazards
   */
  private overlapsHazards(
    x: number,
    y: number,
    w: number,
    h: number,
    existing: Hazard[]
  ): boolean {
    const padding = 30; // Minimum gap between hazards

    for (const hazard of existing) {
      if (
        x < hazard.x + hazard.w + padding &&
        x + w + padding > hazard.x &&
        y < hazard.y + hazard.h + padding &&
        y + h + padding > hazard.y
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Simple pathfinding verification using flood fill
   * Ensures tanks can reach each other
   */
  private verifyPathExists(start: Vector, end: Vector, walls: Wall[]): boolean {
    const gridSize = 50; // Grid cell size for pathfinding
    const gridWidth = Math.ceil(Constants.GAME_WIDTH / gridSize);
    const gridHeight = Math.ceil(Constants.GAME_HEIGHT / gridSize);

    // Create grid (true = passable)
    const grid: boolean[][] = [];
    for (let y = 0; y < gridHeight; y++) {
      grid[y] = [];
      for (let x = 0; x < gridWidth; x++) {
        const cellX = x * gridSize;
        const cellY = y * gridSize;

        // Check if cell is blocked by any wall
        let blocked = false;
        for (const wall of walls) {
          if (
            cellX < wall.x + wall.w &&
            cellX + gridSize > wall.x &&
            cellY < wall.y + wall.h &&
            cellY + gridSize > wall.y
          ) {
            blocked = true;
            break;
          }
        }
        grid[y][x] = !blocked;
      }
    }

    // BFS from start to end
    const startCell = {
      x: Math.floor(start.x / gridSize),
      y: Math.floor(start.y / gridSize),
    };
    const endCell = {
      x: Math.floor(end.x / gridSize),
      y: Math.floor(end.y / gridSize),
    };

    const visited: boolean[][] = [];
    for (let y = 0; y < gridHeight; y++) {
      visited[y] = new Array(gridWidth).fill(false);
    }

    const queue: { x: number; y: number }[] = [startCell];
    visited[startCell.y][startCell.x] = true;

    const directions = [
      { x: 0, y: -1 },
      { x: 0, y: 1 },
      { x: -1, y: 0 },
      { x: 1, y: 0 },
    ];

    while (queue.length > 0) {
      const current = queue.shift()!;

      if (current.x === endCell.x && current.y === endCell.y) {
        return true;
      }

      for (const dir of directions) {
        const nx = current.x + dir.x;
        const ny = current.y + dir.y;

        if (
          nx >= 0 &&
          nx < gridWidth &&
          ny >= 0 &&
          ny < gridHeight &&
          !visited[ny][nx] &&
          grid[ny][nx]
        ) {
          visited[ny][nx] = true;
          queue.push({ x: nx, y: ny });
        }
      }
    }

    return false;
  }

  /**
   * Set a new seed for random generation
   */
  public setSeed(seed: number): void {
    this.seed = seed;
  }

  /**
   * Get current seed
   */
  public getSeed(): number {
    return this.seed;
  }
}
