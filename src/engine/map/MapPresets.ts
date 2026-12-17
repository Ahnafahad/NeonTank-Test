// Map preset configurations for different map variants
import { Vector } from '../utils/Vector';

export const ARENAS = ['crossfire', 'pinwheel', 'bunker', 'towers', 'gauntlet'] as const;
export type ArenaId = (typeof ARENAS)[number];
export const MAP_VARIANTS = ['classic', 'maze', 'open', 'fortress', ...ARENAS, 'random', 'rotate'] as const;
export type MapVariant = (typeof MAP_VARIANTS)[number];
export const MAP_NAMES: Record<MapVariant, string> = {
  classic: 'Classic', maze: 'Maze', open: 'Open Arena', fortress: 'Fortress', random: 'Random',
  crossfire: 'Crossfire', pinwheel: 'Pinwheel', bunker: 'Bunker Run', towers: 'Twin Towers', gauntlet: 'Gauntlet',
  rotate: 'Random rotation',
};
export const isMapVariant = (v: unknown): v is MapVariant => (MAP_VARIANTS as readonly unknown[]).includes(v);
/** 'rotate' picks one of the hand-made arenas from the match seed (host and guest agree); other variants pass through. */
export const resolveVariant = (v: MapVariant, seed: number): Exclude<MapVariant, 'rotate'> =>
  v === 'rotate' ? ARENAS[seed % ARENAS.length] : v;

export interface WallConfig {
  x: number;
  y: number;
  w: number;
  h: number;
  destructible?: boolean;
}

export interface HazardConfig {
  x: number;
  y: number;
  w: number;
  h: number;
  type: 'RADIATION';
}

export interface SpawnConfig {
  p1: { x: number; y: number };
  p2: { x: number; y: number };
}

export interface LaserConfig {
  axis: 'h' | 'v';
  min: number;
  max: number;
  phase?: number;
}

export interface MapPresetConfig {
  walls: WallConfig[];
  crates: WallConfig[];
  hazards: HazardConfig[];
  spawnPoints: SpawnConfig;
  pads?: [number, number, number, number][]; // teleport pad pairs x1,y1,x2,y2
  lasers?: LaserConfig[]; // sweeping lasers (only when hazards are on)
}

// CLASSIC - The original map layout
const CLASSIC_PRESET: MapPresetConfig = {
  walls: [
    // Center block
    { x: 450, y: 300, w: 100, h: 100 },
    // Corner cover
    { x: 150, y: 100, w: 50, h: 150 },
    { x: 800, y: 100, w: 50, h: 150 },
    { x: 150, y: 450, w: 50, h: 150 },
    { x: 800, y: 450, w: 50, h: 150 },
  ],
  crates: [
    { x: 250, y: 200, w: 40, h: 40, destructible: true },
    { x: 250, y: 460, w: 40, h: 40, destructible: true },
    { x: 710, y: 200, w: 40, h: 40, destructible: true },
    { x: 710, y: 460, w: 40, h: 40, destructible: true },
    { x: 450, y: 200, w: 100, h: 40, destructible: true },
    { x: 450, y: 460, w: 100, h: 40, destructible: true },
  ],
  hazards: [
    { x: 425, y: 50, w: 150, h: 100, type: 'RADIATION' },
    { x: 425, y: 550, w: 150, h: 100, type: 'RADIATION' },
  ],
  spawnPoints: {
    p1: { x: 100, y: 350 },
    p2: { x: 900, y: 350 },
  },
};

// MAZE - Dense network of walls creating corridors
const MAZE_PRESET: MapPresetConfig = {
  walls: [
    // Horizontal corridors
    { x: 100, y: 150, w: 200, h: 20 },
    { x: 400, y: 150, w: 200, h: 20 },
    { x: 700, y: 150, w: 200, h: 20 },
    { x: 200, y: 300, w: 150, h: 20 },
    { x: 425, y: 300, w: 150, h: 20 },
    { x: 650, y: 300, w: 150, h: 20 },
    { x: 100, y: 450, w: 200, h: 20 },
    { x: 400, y: 450, w: 200, h: 20 },
    { x: 700, y: 450, w: 200, h: 20 },
    // Vertical corridors
    { x: 200, y: 50, w: 20, h: 100 },
    { x: 350, y: 170, w: 20, h: 130 },
    { x: 500, y: 50, w: 20, h: 100 },
    { x: 630, y: 170, w: 20, h: 130 },
    { x: 800, y: 50, w: 20, h: 100 },
    { x: 200, y: 320, w: 20, h: 130 },
    { x: 350, y: 470, w: 20, h: 100 },
    { x: 500, y: 320, w: 20, h: 130 },
    { x: 630, y: 470, w: 20, h: 100 },
    { x: 800, y: 320, w: 20, h: 130 },
    // Additional maze elements
    { x: 150, y: 220, w: 20, h: 80 },
    { x: 280, y: 380, w: 80, h: 20 },
    { x: 720, y: 220, w: 20, h: 80 },
    { x: 640, y: 380, w: 80, h: 20 },
    { x: 450, y: 200, w: 100, h: 20 },
    { x: 450, y: 400, w: 100, h: 20 },
  ],
  crates: [], // Minimal crates in maze
  hazards: [], // Minimal hazards in maze
  spawnPoints: {
    p1: { x: 50, y: 50 },
    p2: { x: 950, y: 650 },
  },
};

// OPEN - Almost no walls, emphasis on aim
const OPEN_PRESET: MapPresetConfig = {
  walls: [
    // Small corner covers only
    { x: 50, y: 50, w: 30, h: 30 },
    { x: 920, y: 50, w: 30, h: 30 },
    { x: 50, y: 620, w: 30, h: 30 },
    { x: 920, y: 620, w: 30, h: 30 },
  ],
  crates: [
    // Lots of crates clustered in center
    { x: 400, y: 280, w: 40, h: 40, destructible: true },
    { x: 450, y: 280, w: 40, h: 40, destructible: true },
    { x: 500, y: 280, w: 40, h: 40, destructible: true },
    { x: 400, y: 330, w: 40, h: 40, destructible: true },
    { x: 450, y: 330, w: 40, h: 40, destructible: true },
    { x: 500, y: 330, w: 40, h: 40, destructible: true },
    { x: 400, y: 380, w: 40, h: 40, destructible: true },
    { x: 450, y: 380, w: 40, h: 40, destructible: true },
    { x: 500, y: 380, w: 40, h: 40, destructible: true },
    // Additional scattered crates
    { x: 300, y: 200, w: 40, h: 40, destructible: true },
    { x: 660, y: 200, w: 40, h: 40, destructible: true },
    { x: 300, y: 460, w: 40, h: 40, destructible: true },
    { x: 660, y: 460, w: 40, h: 40, destructible: true },
  ],
  hazards: [], // No hazards in open map
  spawnPoints: {
    p1: { x: 100, y: 350 },
    p2: { x: 900, y: 350 },
  },
  pads: [[250, 120, 750, 580], [250, 580, 750, 120]],
  lasers: [{ axis: 'h', min: 90, max: 610 }],
};

// FORTRESS - Two fortified bases on each side
const FORTRESS_PRESET: MapPresetConfig = {
  walls: [
    // Player 1 fortress (left side)
    { x: 50, y: 200, w: 20, h: 300 }, // Back wall
    { x: 50, y: 200, w: 150, h: 20 }, // Top wall
    { x: 50, y: 480, w: 150, h: 20 }, // Bottom wall
    { x: 180, y: 200, w: 20, h: 100 }, // Inner top wall
    { x: 180, y: 400, w: 20, h: 100 }, // Inner bottom wall
    // Player 2 fortress (right side)
    { x: 930, y: 200, w: 20, h: 300 }, // Back wall
    { x: 800, y: 200, w: 150, h: 20 }, // Top wall
    { x: 800, y: 480, w: 150, h: 20 }, // Bottom wall
    { x: 800, y: 200, w: 20, h: 100 }, // Inner top wall
    { x: 800, y: 400, w: 20, h: 100 }, // Inner bottom wall
    // Small central pillars
    { x: 450, y: 250, w: 30, h: 30 },
    { x: 520, y: 250, w: 30, h: 30 },
    { x: 450, y: 420, w: 30, h: 30 },
    { x: 520, y: 420, w: 30, h: 30 },
  ],
  crates: [
    // Cover inside fortresses
    { x: 100, y: 280, w: 40, h: 40, destructible: true },
    { x: 100, y: 380, w: 40, h: 40, destructible: true },
    { x: 860, y: 280, w: 40, h: 40, destructible: true },
    { x: 860, y: 380, w: 40, h: 40, destructible: true },
  ],
  hazards: [
    // Hazards in no-man's land (center)
    { x: 350, y: 300, w: 80, h: 100, type: 'RADIATION' },
    { x: 570, y: 300, w: 80, h: 100, type: 'RADIATION' },
  ],
  spawnPoints: {
    p1: { x: 100, y: 350 },
    p2: { x: 900, y: 350 },
  },
  pads: [[240, 120, 760, 580], [240, 580, 760, 120]],
  lasers: [{ axis: 'v', min: 320, max: 680 }],
};


// ---- Hand-made arenas (73). Everything is point-symmetric about the world centre (500,350): list a rect
// once in `a` and its 180-degree twin is added; `c` holds rects that are their own twin. Neither spawn side is favoured.
const rot = <T extends { x: number; y: number; w: number; h: number }>(r: T): T => ({ ...r, x: 1000 - r.x - r.w, y: 700 - r.y - r.h });
const sym = <T extends { x: number; y: number; w: number; h: number }>(a: T[], c: T[] = []): T[] => [...a, ...a.map(rot), ...c];
const W = (x: number, y: number, w: number, h: number): WallConfig => ({ x, y, w, h });
const C = (x: number, y: number, w = 40, h = 40): WallConfig => ({ x, y, w, h, destructible: true });
const H = (x: number, y: number, w: number, h: number): HazardConfig => ({ x, y, w, h, type: 'RADIATION' });
const SPAWN = { p1: { x: 100, y: 350 }, p2: { x: 900, y: 350 } };
// two beams half a period apart are exact mirror images of each other at every instant
const beams = (axis: 'h' | 'v', min: number, max: number): LaserConfig[] => [{ axis, min, max }, { axis, min, max, phase: 0.5 }];

const CROSSFIRE: MapPresetConfig = {
  walls: sym([W(240, 140, 40, 40), W(240, 520, 40, 40), W(380, 60, 20, 110)], [W(470, 320, 60, 60)]),
  crates: sym([C(330, 310), C(330, 350)]),
  hazards: [],
  spawnPoints: SPAWN,
  pads: [[250, 350, 750, 350]],
};

const PINWHEEL: MapPresetConfig = {
  walls: sym([W(430, 140, 20, 160), W(250, 300, 160, 20)]),
  crates: [C(460, 310), C(500, 310), C(460, 350), C(500, 350), ...sym([C(200, 520)])],
  hazards: sym([H(150, 60, 100, 60)]),
  spawnPoints: SPAWN,
  lasers: beams('h', 90, 610),
};

const BUNKER: MapPresetConfig = {
  walls: sym([W(220, 200, 20, 120), W(220, 380, 20, 120), W(400, 230, 200, 20)]),
  crates: sym([C(300, 330, 30, 40), C(380, 100)]),
  hazards: [H(440, 320, 120, 60)],
  spawnPoints: SPAWN,
  pads: [[120, 90, 880, 610], [120, 610, 880, 90]],
};

const TOWERS: MapPresetConfig = {
  walls: sym([W(330, 170, 80, 80), W(330, 450, 80, 80), W(60, 90, 120, 20)]),
  crates: [C(480, 260), C(480, 400), ...sym([C(250, 340, 40, 20)])],
  hazards: sym([H(440, 40, 120, 50)]),
  spawnPoints: SPAWN,
  pads: [[200, 120, 800, 580]],
};

const GAUNTLET: MapPresetConfig = {
  walls: sym([W(160, 100, 60, 20), W(160, 580, 60, 20)], [W(300, 250, 400, 20), W(300, 430, 400, 20)]),
  crates: [C(480, 330), ...sym([C(380, 320)])],
  hazards: [],
  spawnPoints: SPAWN,
  lasers: beams('v', 160, 840),
};

// Map presets object for easy access
export const MapPresets: Record<Exclude<MapVariant, 'random' | 'rotate'>, MapPresetConfig> = {
  classic: CLASSIC_PRESET,
  maze: MAZE_PRESET,
  open: OPEN_PRESET,
  fortress: FORTRESS_PRESET,
  crossfire: CROSSFIRE,
  pinwheel: PINWHEEL,
  bunker: BUNKER,
  towers: TOWERS,
  gauntlet: GAUNTLET,
};

// Random map generation parameters
export interface RandomMapParams {
  minWalls: number;
  maxWalls: number;
  minCrates: number;
  maxCrates: number;
  minHazards: number;
  maxHazards: number;
  wallMinSize: number;
  wallMaxSize: number;
  crateSize: number;
  hazardMinSize: number;
  hazardMaxSize: number;
}

export const RANDOM_MAP_PARAMS: RandomMapParams = {
  minWalls: 8,
  maxWalls: 15,
  minCrates: 4,
  maxCrates: 10,
  minHazards: 1,
  maxHazards: 3,
  wallMinSize: 40,
  wallMaxSize: 120,
  crateSize: 40,
  hazardMinSize: 60,
  hazardMaxSize: 120,
};
