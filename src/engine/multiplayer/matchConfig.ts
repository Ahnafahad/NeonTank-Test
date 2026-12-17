import { sanitizeNick } from '@/lib/identity';
import { MAP_VARIANTS } from '../map/MapPresets';

// Settings that change the simulation. The host's values are sent to the guest in the
// ctrl 'start' message so both sides play the same rules. Visual/audio settings stay local.
// Anything received from the network goes through sanitizeSettings: allowlist, type check, clamp.
type Rule = 'bool' | readonly [number, number] | readonly string[];
const RULES: Record<string, Rule> = {
  charging: 'bool', ammoSystem: 'bool', powerUps: 'bool', destructibleCrates: 'bool', hazards: 'bool',
  suddenDeath: 'bool', bulletRicochet: 'bool', recoil: 'bool', friendlyFire: 'bool',
  unlimitedAmmo: 'bool', lowGravity: 'bool', timeLimitEnabled: 'bool', scoreLimitEnabled: 'bool',
  gameSpeed: [0.5, 2], maxBounces: [0, 5], startingHealth: [50, 200], powerupSpawnRate: [1, 20],
  timeLimitSeconds: [30, 300], scoreLimitValue: [1, 10], bestOf: [1, 5], teamSize: [1, 2],
  mapVariant: MAP_VARIANTS,
};

/** Keep only known keys with valid types, clamped to range. Unknown/invalid keys are dropped. */
export function sanitizeSettings(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object') return out;
  const src = raw as Record<string, unknown>;
  for (const k of Object.keys(RULES)) {
    const v = Object.prototype.hasOwnProperty.call(src, k) ? src[k] : undefined;
    const rule = RULES[k];
    if (rule === 'bool') {
      if (typeof v === 'boolean') out[k] = v;
    } else if (rule.length === 2 && typeof rule[0] === 'number') {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.min(rule[1] as number, Math.max(rule[0], v));
    } else if (typeof v === 'string' && (rule as readonly string[]).includes(v)) {
      out[k] = v;
    }
  }
  return out;
}

export interface MatchConfig {
  seed: number;
  settings: Record<string, unknown>;
  swap: boolean; // rematch: the two sides trade spawn sides
  nicks: string[]; // by slot: 0 = host, 1..3 = guests ('' = unknown)
  teamSize: 1 | 2; // 1 = 1v1, 2 = 2v2
  slot: number; // this peer's slot (host = 0)
}

export function pickGameplay(all: object): Record<string, unknown> {
  return sanitizeSettings(all);
}

const teamSizeOf = (settings: Record<string, unknown>): 1 | 2 => (Math.round(Number(settings.teamSize)) === 2 ? 2 : 1);

/** Validate a match config received over the network; null if the seed is unusable. */
export function parseMatchConfig(seed: unknown, settings: unknown, extra: { swap?: unknown; nicks?: unknown; slot?: unknown } = {}): MatchConfig | null {
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return null;
  const clean = sanitizeSettings(settings);
  const teamSize = teamSizeOf(clean);
  const nicks = Array.isArray(extra.nicks) ? extra.nicks.slice(0, 4).map(sanitizeNick) : [];
  const slot = typeof extra.slot === 'number' && Number.isInteger(extra.slot) ? Math.min(teamSize * 2 - 1, Math.max(1, extra.slot)) : 1;
  return { seed, settings: clean, swap: extra.swap === true, nicks, teamSize, slot };
}

export function newMatchConfig(all: object, swap = false, nicks: string[] = [], teamSize: 1 | 2 = 1): MatchConfig {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return { seed: a[0], settings: { ...pickGameplay(all), teamSize }, swap, nicks, teamSize, slot: 0 };
}
