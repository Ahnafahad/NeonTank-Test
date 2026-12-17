// Data-driven balance table (roadmap 56). Frames are 60 Hz sim ticks. Tune numbers here only.
// Targets at 100 HP: NORMAL ~9 hits, full CHARGE 3 hits, LASER 5 hits, SHOTGUN 4 volleys point-blank
// (but dies after ~250 px), SPREAD 3 pellets of 8. A clip of 5 NORMAL shots is empty in ~1.3 s, reload 1.5 s.
export type BulletKind = 'NORMAL' | 'CHARGE' | 'SHOTGUN' | 'LASER';

export const BALANCE = {
  bullet: {
    NORMAL: { speed: 8, damage: 12, radius: 4, bounces: -1, life: 0 }, // bounces -1 = use the match setting
    CHARGE: { speed: 10, damage: 45, radius: 8, bounces: 0, life: 0 }, // damage here = full charge
    SHOTGUN: { speed: 8, damage: 6, radius: 3, bounces: 0, life: 32 },
    LASER: { speed: 13, damage: 20, radius: 4, bounces: 0, life: 0 },
  } satisfies Record<BulletKind, { speed: number; damage: number; radius: number; bounces: number; life: number }>,
  shotgunPellets: 5,
  shotgunSpread: 0.35, // radians, outermost pellet
  spreadDamage: 8, // each of the 3 SPREAD bullets
  spreadAngle: 0.22,
  // Charge: below minFrac a release is a normal shot; above it a CHARGE bullet whose damage ramps minDamage..damage
  charge: { frames: 36, minFrac: 0.4, minDamage: 22, ammoCost: 2 },
  shootCooldown: 16,
  laserCooldown: 24,
  reloadFrames: 90,
  maxAmmo: 5,
  dash: { frames: 9, cooldown: 80, speedMult: 3.2 },
  spawnProtectFrames: 60,
  cloakFrames: 120,
  bounceBonus: 2,
  powerupFrames: 600,
  telegraphFrames: 120,
  mine: { arm: 45, trigger: 26, blast: 58, damage: 40 },
  ring: { startMs: 60000, startRadius: 610, minRadius: 30, speedPxPerSec: 14, damagePerHit: 1, everyTicks: 5, warnMs: 5000 },
  laser: { width: 6, period: 7.5, damage: 1, everyTicks: 2 }, // beam sweeps across its range in period/2 s
  pad: { trigger: 20, exitOffset: 34 },
} as const;
