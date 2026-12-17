// Settings that change the simulation. The host's values are sent to the guest in the
// ctrl 'start' message so both sides play the same rules. Visual/audio settings stay local.
const GAMEPLAY_KEYS = [
  'charging', 'ammoSystem', 'powerUps', 'destructibleCrates', 'hazards', 'suddenDeath',
  'bulletRicochet', 'recoil', 'friendlyFire', 'gameSpeed', 'unlimitedAmmo', 'lowGravity',
  'maxBounces', 'startingHealth', 'powerupSpawnRate', 'mapVariant',
  'timeLimitEnabled', 'timeLimitSeconds', 'scoreLimitEnabled', 'scoreLimitValue',
] as const;

export interface MatchConfig {
  seed: number;
  settings: Record<string, unknown>;
}

export function pickGameplay(all: object): Record<string, unknown> {
  const src = all as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of GAMEPLAY_KEYS) out[k] = src[k];
  return out;
}

export function newMatchConfig(all: object): MatchConfig {
  return { seed: (Math.random() * 0x100000000) >>> 0, settings: pickGameplay(all) };
}
