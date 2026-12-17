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
  timeLimitSeconds: [30, 300], scoreLimitValue: [1, 10], bestOf: [1, 5],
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
  swap: boolean; // rematch: host and guest trade spawn sides
  hostNick: string;
  guestNick: string;
}

export function pickGameplay(all: object): Record<string, unknown> {
  return sanitizeSettings(all);
}

/** Validate a match config received over the network; null if the seed is unusable. */
export function parseMatchConfig(seed: unknown, settings: unknown, extra: { swap?: unknown; hn?: unknown; gn?: unknown } = {}): MatchConfig | null {
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return null;
  return { seed, settings: sanitizeSettings(settings), swap: extra.swap === true, hostNick: sanitizeNick(extra.hn), guestNick: sanitizeNick(extra.gn) };
}

export function newMatchConfig(all: object, swap = false, hostNick = '', guestNick = ''): MatchConfig {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return { seed: a[0], settings: pickGameplay(all), swap, hostNick, guestNick };
}
