// Game constants (extracted from HTML). Combat numbers come from the balance table in Balance.ts.
import { BALANCE } from './Balance';

export const Constants = {
  // Canvas dimensions
  GAME_WIDTH: 1000,
  GAME_HEIGHT: 700,

  // Input: analog stick tilt below this counts as no input (shared by host sim, guest prediction, InputManager)
  INPUT_DEADZONE: 0.3,

  // Game timing
  TARGET_FPS: 60,
  SUDDEN_DEATH_TIME: BALANCE.ring.startMs, // ms until the ring starts closing

  // Tank properties
  TANK_SIZE: 30,
  TANK_BASE_SPEED: 3,
  TANK_ROTATION_SPEED: 0.2,
  TANK_MAX_HEALTH: 100,
  TANK_RECOIL_DISTANCE: 2,

  // Ammo system
  MAX_AMMO: BALANCE.maxAmmo,
  RELOAD_DURATION: BALANCE.reloadFrames, // frames
  SHOOT_COOLDOWN: BALANCE.shootCooldown, // frames

  // Charging
  CHARGE_THRESHOLD: BALANCE.charge.frames, // frames to full charge
  CHARGE_AMMO_COST: BALANCE.charge.ammoCost,
  CHARGE_DAMAGE: BALANCE.bullet.CHARGE.damage,

  // Bullet properties
  BULLET_SPEED: BALANCE.bullet.NORMAL.speed,
  BULLET_RADIUS: BALANCE.bullet.NORMAL.radius,
  BULLET_DAMAGE: BALANCE.bullet.NORMAL.damage,
  BULLET_MAX_BOUNCES: 1,
  CHARGE_BULLET_RADIUS: BALANCE.bullet.CHARGE.radius,
  CHARGE_BULLET_SPEED: BALANCE.bullet.CHARGE.speed,
  LASER_SPEED: BALANCE.bullet.LASER.speed,
  LASER_DAMAGE: BALANCE.bullet.LASER.damage,
  SHOTGUN_DAMAGE: BALANCE.bullet.SHOTGUN.damage,

  // Power-ups
  POWERUP_RADIUS: 12,
  POWERUP_SPAWN_INTERVAL: 5000, // ms
  POWERUP_MAX_COUNT: 3,
  POWERUP_DURATION: BALANCE.powerupFrames, // frames (10 seconds at 60fps)

  // Map
  WALL_HEALTH: 40,

  // Legacy (server.ts only; the live ring is time-derived, see GameRulesSystem)
  SUDDEN_DEATH_INSET_SPEED: 0.2,

  // Hazards
  RADIATION_DAMAGE_CHANCE: 0.1,
  RADIATION_DAMAGE: 1,

  // Particle effects
  PARTICLE_DECAY_MIN: 0.02,
  PARTICLE_DECAY_MAX: 0.05,

  // Colors
  PLAYER1_COLOR: '#00ffff',
  PLAYER2_COLOR: '#ff8800',
  // 2v2 by slot: team A = cyan family (host + guest 1), team B = orange family (guests 2, 3)
  TEAM_COLORS: ['#00ffff', '#4aa8ff', '#ff8800', '#ff3d5a'],
  BACKGROUND_COLOR: '#050505',
  GRID_COLOR: '#1a1a1a',
} as const;

// Dynamic constants (can be modified by settings)
export let GAME_SPEED: number = 1.0;
export let MAX_BOUNCES: number = Constants.BULLET_MAX_BOUNCES;
export let STARTING_HEALTH: number = Constants.TANK_MAX_HEALTH;

export function setGameSpeed(speed: number) {
  GAME_SPEED = speed;
}

export function setMaxBounces(bounces: number) {
  MAX_BOUNCES = bounces;
}

export function setStartingHealth(health: number) {
  STARTING_HEALTH = health;
}
