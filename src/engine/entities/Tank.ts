// Tank class (extracted from HTML lines 654-1062)
import { Vector } from '../utils/Vector';
import { Wall, coverAt } from './Wall';
import { PowerUp, PowerUpType } from './PowerUp';
import { Bullet, BulletType } from './Bullet';
import { Hazard } from './Hazard';
import { Constants, STARTING_HEALTH } from '../utils/Constants';
import { BALANCE } from '../utils/Balance';
import type { Pad } from './MapGadgets';

/** Weapon pickups (BulletType superset). Wire ids (2 bits): NORMAL 0, SHOTGUN 1, LASER 2, SPREAD 3. */
export type WeaponType = BulletType | 'SPREAD';

/** Extra per-tick input beyond the four direction keys; the host sim and the guest prediction share it. */
export interface MoveOpts {
  aim?: number | null; // explicit aim angle (twin-stick / AI / touch assist); null = face the movement direction
  dash?: boolean;
  pads?: Pad[];
}

export interface TankControls {
  up: string;
  down: string;
  left: string;
  right: string;
  shoot: string;
  dash: string;
  mine: string;
}

export class Tank {
  public id: number;
  public pos: Vector;
  public angle: number;
  public color: string;
  public team = 0; // 0 / 1; in 2v2 two tanks share a team (set by Game)
  public nick = ''; // drawn over the tank in 2v2
  public controls: TankControls;
  public width: number;
  public height: number;
  public baseSpeed: number;
  public rotationSpeed: number;
  public cooldown: number;
  public maxHealth: number;
  public health: number;
  public dead: boolean;

  // Ammo & Reload
  public maxAmmo: number;
  public ammo: number;
  public reloadTimer: number;
  public reloadDuration: number;
  public isReloading: boolean;

  // Charging
  public chargeLevel: number;
  public chargeThreshold: number;
  public isCharging: boolean;

  // Weapon States
  public currentWeapon: WeaponType;
  public weaponTimer: number;

  // Effect Timers
  public speedTimer: number;
  public shieldTimer: number;
  public spawnProt: number = BALANCE.spawnProtectFrames; // frames of invulnerability left
  public dashCd = 0; // counts down from BALANCE.dash.cooldown; dashing while above cooldown - frames
  public cloakTimer = 0;
  public bounceTimer = 0;
  public mines = 0; // mines carried
  public mineHeld = false; // key edge detection
  public fireLocked = false; // round-start countdown: movement allowed, shooting not
  public aimInput: number | null = null; // set by Game each tick (AI / twin-stick / touch assist)
  public cloakAlpha = 1; // how visible this tank is to the local viewer (set by Game before draw)
  private ringCd = 0;

  // AI Control
  public isAIControlled: boolean;

  constructor(id: number, x: number, y: number, color: string, controls: TankControls) {
    this.id = id;
    this.pos = new Vector(x, y);
    this.angle = id === 1 ? 0 : Math.PI;
    this.color = color;
    this.controls = controls;
    this.width = Constants.TANK_SIZE;
    this.height = Constants.TANK_SIZE;
    this.baseSpeed = Constants.TANK_BASE_SPEED;
    this.rotationSpeed = Constants.TANK_ROTATION_SPEED;
    this.cooldown = 0;
    this.maxHealth = STARTING_HEALTH;
    this.health = this.maxHealth;
    this.dead = false;

    // Ammo & Reload
    this.maxAmmo = Constants.MAX_AMMO;
    this.ammo = this.maxAmmo;
    this.reloadTimer = 0;
    this.reloadDuration = Constants.RELOAD_DURATION;
    this.isReloading = false;

    // Charging
    this.chargeLevel = 0;
    this.chargeThreshold = Constants.CHARGE_THRESHOLD;
    this.isCharging = false;

    // Weapon States
    this.currentWeapon = 'NORMAL';
    this.weaponTimer = 0;

    // Effect Timers
    this.speedTimer = 0;
    this.shieldTimer = 0;

    // AI Control
    this.isAIControlled = false;
  }

  update(
    keys: { [key: string]: boolean },
    walls: Wall[],
    crates: Wall[],
    hazards: Hazard[],
    enemyTank: Tank | readonly Tank[], // tank(s) this one can bump into
    ringRadius: number | null, // null while the sudden-death ring is not closing
    settings: { ammoSystem: boolean; charging: boolean; recoil: boolean },
    pads: Pad[] = []
  ): Bullet[] {
    if (this.dead) return [];

    const newBullets: Bullet[] = [];

    // Effect Logic
    if (this.speedTimer > 0) this.speedTimer--;
    if (this.shieldTimer > 0) this.shieldTimer--;
    if (this.spawnProt > 0) this.spawnProt--;
    if (this.cloakTimer > 0) this.cloakTimer--;
    if (this.bounceTimer > 0) this.bounceTimer--;

    // Weapon Timer
    if (this.weaponTimer > 0) {
      this.weaponTimer--;
      if (this.weaponTimer <= 0) this.currentWeapon = 'NORMAL';
    }

    // Reload Logic
    if (this.isReloading) {
      this.reloadTimer--;
      if (this.reloadTimer <= 0) {
        this.isReloading = false;
        this.ammo = this.maxAmmo;
      }
    }

    // Radiation: through hit(true) so shield / spawn protection apply
    for (const h of hazards) {
      if (h.type === 'RADIATION' && h.isPointInside(this.pos.x, this.pos.y)) {
        if (Math.random() < Constants.RADIATION_DAMAGE_CHANCE) this.hit(true);
      }
    }

    // Sudden-death ring: outside it you bleed (shield does not help)
    if (ringRadius !== null) {
      const outside = Math.hypot(this.pos.x - Constants.GAME_WIDTH / 2, this.pos.y - Constants.GAME_HEIGHT / 2) > ringRadius;
      if (outside && ++this.ringCd >= BALANCE.ring.everyTicks) {
        this.ringCd = 0;
        this.health -= BALANCE.ring.damagePerHit;
        if (this.health <= 0) this.die();
      }
    }

    // Directional input (last key wins per axis)
    let moveX = 0;
    let moveY = 0;

    if (keys[this.controls.up]) moveY = -1;
    if (keys[this.controls.down]) moveY = 1;
    if (keys[this.controls.left]) moveX = -1;
    if (keys[this.controls.right]) moveX = 1;

    this.applyMovement(moveX, moveY, walls, crates, enemyTank, {
      aim: this.aimInput, dash: !!keys[this.controls.dash], pads,
    });

    // Shooting & Charging Logic
    if (this.cooldown > 0) this.cooldown--;

    if (keys[this.controls.shoot] && !this.fireLocked) {
      if (!this.isReloading && this.ammo > 0) {
        if (settings.charging) {
          this.chargeLevel++;
          this.isCharging = true;
        } else {
          // No charging, fire immediately
          if (this.cooldown === 0) {
            newBullets.push(...this.fireWeapon(settings, walls, crates));
          }
        }
      } else if (this.ammo <= 0 && !this.isReloading && settings.ammoSystem) {
        this.startReload();
      }
    } else {
      // Key released
      if (this.isCharging && settings.charging) {
        // Fire!
        newBullets.push(...this.fireWeapon(settings, walls, crates));
        this.chargeLevel = 0;
        this.isCharging = false;
      }
    }

    return newBullets;
  }

  /**
   * Rotation + wall/tank-collision movement for one tick. Shared by the host sim
   * and the guest's client-side prediction so both move identically.
   */
  applyMovement(moveX: number, moveY: number, walls: Wall[], crates: Wall[], enemyTank: Tank | readonly Tank[], o: MoveOpts = {}): void {
    // Dash: one counter. Trigger when ready; dashing for the first `frames` ticks of the cooldown.
    if (this.dashCd > 0) this.dashCd--;
    if (o.dash && this.dashCd === 0) this.dashCd = BALANCE.dash.cooldown;
    const dashing = this.dashCd > BALANCE.dash.cooldown - BALANCE.dash.frames;
    const moving = moveX !== 0 || moveY !== 0;

    // Rotate (limited speed) toward the explicit aim, else toward the movement direction
    const targetAngle = o.aim ?? (moving ? Math.atan2(moveY, moveX) : null);
    if (targetAngle !== null) {
      let diff = targetAngle - this.angle;
      while (diff <= -Math.PI) diff += Math.PI * 2;
      while (diff > Math.PI) diff -= Math.PI * 2;

      if (Math.abs(diff) < this.rotationSpeed) {
        this.angle = targetAngle;
      } else {
        this.angle += Math.sign(diff) * this.rotationSpeed;
      }
    }
    if (!moving && !dashing) return;
    if (!moving) { moveX = Math.cos(this.angle); moveY = Math.sin(this.angle); } // dash straight ahead

    let currentSpeed = this.speedTimer > 0 ? this.baseSpeed * 1.8 : this.baseSpeed;
    if (dashing) currentSpeed = Math.max(currentSpeed, this.baseSpeed * BALANCE.dash.speedMult);

    const velocity = new Vector(moveX, moveY).normalize().mult(currentSpeed);
    const nextPos = this.pos.add(velocity);

    let collided = false;
    if (
      nextPos.x - 15 < 0 ||
      nextPos.x + 15 > Constants.GAME_WIDTH ||
      nextPos.y - 15 < 0 ||
      nextPos.y + 15 > Constants.GAME_HEIGHT
    )
      collided = true;

    if (!collided) {
      for (let i = 0, n = walls.length + crates.length; i < n; i++) {
        const w = coverAt(walls, crates, i);
        if (!w.active) continue;
        if (
          nextPos.x + 10 > w.x &&
          nextPos.x - 10 < w.x + w.w &&
          nextPos.y + 10 > w.y &&
          nextPos.y - 10 < w.y + w.h
        ) {
          collided = true;
          break;
        }
      }
    }

    // Tank-vs-tank: only refuse moves that bring the tanks closer, so overlapping tanks can separate
    if (enemyTank instanceof Tank) {
      if (this.bumps(enemyTank, nextPos)) collided = true;
    } else {
      for (let i = 0; i < enemyTank.length && !collided; i++) if (this.bumps(enemyTank[i], nextPos)) collided = true;
    }

    if (!collided) {
      this.pos = nextPos;
      this.usePad(o.pads, velocity, walls, crates);
    }
  }

  private bumps(o: Tank, next: Vector): boolean {
    return o !== this && !o.dead && next.sub(o.pos).mag() < 35 && next.sub(o.pos).mag() < this.pos.sub(o.pos).mag();
  }

  /** Teleport pads are stateless: exit lands just past the destination pad, outside its trigger radius. */
  private usePad(pads: Pad[] | undefined, dir: Vector, walls: Wall[], crates: Wall[]): void {
    if (!pads) return;
    for (const pad of pads) {
      if (Math.hypot(this.pos.x - pad.x, this.pos.y - pad.y) >= BALANCE.pad.trigger) continue;
      const d = dir.normalize();
      const nx = pad.tx + d.x * BALANCE.pad.exitOffset;
      const ny = pad.ty + d.y * BALANCE.pad.exitOffset;
      const inside = nx > 15 && nx < Constants.GAME_WIDTH - 15 && ny > 15 && ny < Constants.GAME_HEIGHT - 15;
      let blocked = false;
      for (let i = 0, n = walls.length + crates.length; i < n && !blocked; i++) {
        const w = coverAt(walls, crates, i);
        blocked = w.active && nx + 10 > w.x && nx - 10 < w.x + w.w && ny + 10 > w.y && ny - 10 < w.y + w.h;
      }
      if (inside && !blocked) this.pos = new Vector(nx, ny);
      return;
    }
  }

  startReload(): void {
    if (this.isReloading) return;
    this.isReloading = true;
    this.reloadTimer = this.reloadDuration;
  }

  applyPowerUp(type: PowerUpType): void {
    if (type === 'HEALTH') this.health = Math.min(this.maxHealth, this.health + 30);
    if (type === 'SPEED') this.speedTimer = Constants.POWERUP_DURATION;
    if (type === 'SHIELD') this.shieldTimer = Constants.POWERUP_DURATION;
    if (type === 'SHOTGUN') {
      this.currentWeapon = 'SHOTGUN';
      this.weaponTimer = Constants.POWERUP_DURATION;
      this.ammo = this.maxAmmo;
    }
    if (type === 'LASER' || type === 'SPREAD') {
      this.currentWeapon = type;
      this.weaponTimer = Constants.POWERUP_DURATION;
      this.ammo = this.maxAmmo;
    }
    if (type === 'BOUNCE') this.bounceTimer = Constants.POWERUP_DURATION;
    if (type === 'MINE') this.mines = Math.min(3, this.mines + 1);
    if (type === 'CLOAK') this.cloakTimer = BALANCE.cloakFrames;
  }

  fireWeapon(settings: { ammoSystem: boolean; recoil: boolean }, walls: Wall[], crates: Wall[]): Bullet[] {
    if ((settings.ammoSystem && this.ammo <= 0) || this.cooldown > 0) return [];

    const bullets: Bullet[] = [];

    // Determine Shot Type: a released charge beats the pickup weapon; below minFrac it is a plain shot
    let cost = 1;
    let chargeDamage = 0;
    const frac = Math.min(1, this.chargeLevel / this.chargeThreshold);
    const useCharge = frac >= BALANCE.charge.minFrac && (!settings.ammoSystem || this.ammo >= BALANCE.charge.ammoCost);
    if (useCharge) {
      cost = BALANCE.charge.ammoCost;
      chargeDamage = BALANCE.charge.minDamage + (BALANCE.bullet.CHARGE.damage - BALANCE.charge.minDamage) * frac;
    }
    const weapon: WeaponType = useCharge ? 'CHARGE' : this.currentWeapon;
    const extraBounces = this.bounceTimer > 0 ? BALANCE.bounceBonus : 0;

    // Create Bullets
    const barrelLen = 25;
    const bx = this.pos.x + Math.cos(this.angle) * barrelLen;
    const by = this.pos.y + Math.sin(this.angle) * barrelLen;
    const mk = (angle: number, type: BulletType, damage?: number) =>
      bullets.push(new Bullet(bx, by, angle, this.color, this.id, type, { damage, extraBounces }));

    if (weapon === 'SHOTGUN') {
      const n = BALANCE.shotgunPellets;
      for (let i = 0; i < n; i++) mk(this.angle + (i / (n - 1) - 0.5) * 2 * BALANCE.shotgunSpread, 'SHOTGUN');
    } else if (weapon === 'SPREAD') {
      for (const k of [-1, 0, 1]) mk(this.angle + k * BALANCE.spreadAngle, 'NORMAL', BALANCE.spreadDamage);
    } else if (weapon === 'CHARGE') {
      mk(this.angle, 'CHARGE', chargeDamage);
    } else {
      mk(this.angle, weapon);
    }

    if (settings.ammoSystem) {
      this.ammo -= cost;
      if (this.ammo < 0) this.ammo = 0;
    }

    this.cooldown = this.currentWeapon === 'LASER' ? BALANCE.laserCooldown : Constants.SHOOT_COOLDOWN;

    // Recoil
    if (settings.recoil) {
      const recoilVec = new Vector(
        Math.cos(this.angle) * Constants.TANK_RECOIL_DISTANCE,
        Math.sin(this.angle) * Constants.TANK_RECOIL_DISTANCE
      );
      const nextPos = this.pos.sub(recoilVec);

      let collided = false;
      if (
        nextPos.x - 15 < 0 ||
        nextPos.x + 15 > Constants.GAME_WIDTH ||
        nextPos.y - 15 < 0 ||
        nextPos.y + 15 > Constants.GAME_HEIGHT
      )
        collided = true;

      if (!collided) {
        for (let i = 0, n = walls.length + crates.length; i < n; i++) {
          const w = coverAt(walls, crates, i);
          if (!w.active) continue;
          if (
            nextPos.x + 10 > w.x &&
            nextPos.x - 10 < w.x + w.w &&
            nextPos.y + 10 > w.y &&
            nextPos.y - 10 < w.y + w.h
          ) {
            collided = true;
            break;
          }
        }
      }

      if (!collided) {
        this.pos = nextPos;
      }
    }

    if (settings.ammoSystem && this.ammo <= 0) {
      this.startReload();
    }

    return bullets;
  }

  /** Returns the damage taken (0 when blocked by shield or spawn protection). Hazards deal 1. */
  hit(isHazard: boolean = false, bulletDamage: number = 10): number {
    if (this.shieldTimer > 0 || this.spawnProt > 0) return 0;

    const damage = isHazard ? 1 : bulletDamage;
    this.health -= damage;

    if (this.health <= 0) this.die();

    return damage;
  }

  die(): void {
    this.health = 0;
    this.dead = true;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    if (this.dead) return;

    ctx.save();
    ctx.translate(this.pos.x, this.pos.y);
    // Cloak (viewer-dependent) and spawn-protection blink
    if (this.cloakTimer > 0) ctx.globalAlpha = this.cloakAlpha;
    if (this.spawnProt > 0 && Math.floor(Date.now() / 90) % 2 === 0) ctx.globalAlpha *= 0.35;

    // Powerup Rings
    if (this.speedTimer > 0) {
      ctx.beginPath();
      ctx.arc(0, 0, 25, 0, Math.PI * 2);
      ctx.strokeStyle = '#b6ff00';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    if (this.bounceTimer > 0) {
      ctx.beginPath();
      ctx.arc(0, 0, 19, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffee00';
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (this.dashCd > BALANCE.dash.cooldown - BALANCE.dash.frames) {
      ctx.beginPath();
      ctx.arc(0, 0, 26, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    if (this.weaponTimer > 0) {
      const color = this.currentWeapon === 'SHOTGUN' ? '#ffaa00' : this.currentWeapon === 'SPREAD' ? '#ff6600' : '#ff00ff';
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Shield Visual
    if (this.shieldTimer > 0) {
      ctx.beginPath();
      ctx.arc(0, 0, 30, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(0, 136, 255, ${0.5 + Math.sin(Date.now() / 100) * 0.3})`;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = `rgba(0, 136, 255, 0.1)`;
      ctx.fill();
    }

    // Charge Indicator
    if (this.isCharging) {
      const pct = Math.min(1, this.chargeLevel / this.chargeThreshold);
      ctx.beginPath();
      ctx.arc(0, 0, 15 + pct * 15, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 255, 255, ${pct})`;
      ctx.lineWidth = 2;
      ctx.stroke();

      if (pct >= 1 && this.ammo >= 2) {
        ctx.fillStyle = `rgba(255, 255, 255, 0.5)`;
        ctx.fill();
      }
    }

    // Floating Health Bar & Ammo UI
    ctx.fillStyle = 'rgba(0,0,0,0.8)';
    ctx.fillRect(-20, -40, 40, 6);

    // Health Fill
    const hpPercent = this.health / this.maxHealth;
    let hpColor = '#00ff00';
    if (hpPercent < 0.6) hpColor = '#ffff00';
    if (hpPercent < 0.3) hpColor = '#ff0000';
    ctx.fillStyle = hpColor;
    ctx.fillRect(-19, -39, Math.max(0, 38 * hpPercent), 4);

    // Reload / Ammo UI
    if (this.isReloading) {
      ctx.fillStyle = '#444';
      ctx.fillRect(-15, -30, 30, 3);
      ctx.fillStyle = '#fff';
      const reloadPct = 1 - this.reloadTimer / this.reloadDuration;
      ctx.fillRect(-15, -30, 30 * reloadPct, 3);
    } else {
      for (let i = 0; i < this.maxAmmo; i++) {
        ctx.fillStyle = i < this.ammo ? '#fff' : '#444';
        ctx.beginPath();
        const startX = -((this.maxAmmo - 1) * 6) / 2;
        ctx.arc(startX + i * 6, -30, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.rotate(this.angle);

    // Body
    ctx.shadowBlur = 20;
    ctx.shadowColor = this.color;
    ctx.fillStyle = '#000';
    ctx.fillRect(-15, -15, 30, 30);

    ctx.strokeStyle = this.color;
    ctx.lineWidth = 3;
    ctx.strokeRect(-15, -15, 30, 30);

    // Weapon specific barrel
    ctx.fillStyle = this.color;
    if (this.currentWeapon === 'SHOTGUN') {
      ctx.fillRect(0, -8, 20, 16); // Wide barrel
    } else if (this.currentWeapon === 'LASER') {
      ctx.fillRect(0, -4, 30, 8); // Long thin barrel
    } else {
      ctx.fillRect(0, -6, 25, 12);
    }

    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = this.color;
    ctx.fillRect(-10, -18, 20, 4);
    ctx.fillRect(-10, 14, 20, 4);

    ctx.restore();
  }
}
