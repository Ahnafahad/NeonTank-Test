// Game-feel layer: particles, rings, damage numbers, shake, hit-stop, flashes, auras, countdown, banners.
//
// Netcode rule: nothing here is sent over the wire. `observe()` diffs what is on screen frame to frame
// (health dropped -> hit, bullet gone -> impact, power-up gone next to a tank -> pickup, ...) so the
// host, the guest, local and AI play all get the same effects from the same code.
// Pools are fixed-size and reused; there is no allocation in the per-frame paths and no shadowBlur.
import { Constants } from '../utils/Constants';
import { BALANCE } from '../utils/Balance';
import type { Tank } from '../entities/Tank';
import type { Bullet } from '../entities/Bullet';
import type { PowerUp, PowerUpType } from '../entities/PowerUp';
import type { Mine } from '../entities/Mine';
import type { Wall } from '../entities/Wall';
import { useSettingsStore } from '@/store/useSettingsStore';
import { sfx, vibrate } from './Sfx';

const MAXP = 300;
const K_SPARK = 0, K_DEBRIS = 1, K_DUST = 2, K_GLOW = 3;
const CRIT_DAMAGE = 22; // a charged shot (min 22) or a mine; plain bullets do 6..20
const POWER_INFO: Record<PowerUpType, { color: string; name: string }> = {
  HEALTH: { color: '#00ff66', name: 'HEALTH' },
  SPEED: { color: '#b6ff00', name: 'SPEED!' },
  SHOTGUN: { color: '#ffaa00', name: 'SHOTGUN!' },
  LASER: { color: '#ff00ff', name: 'LASER!' },
  SHIELD: { color: '#3399ff', name: 'SHIELD!' },
  BOUNCE: { color: '#ffee00', name: 'BOUNCE+!' },
  SPREAD: { color: '#ff6600', name: 'SPREAD!' },
  MINE: { color: '#ff3333', name: 'MINE!' },
  CLOAK: { color: '#aa88ff', name: 'CLOAK!' },
};
export const COUNTDOWN_TICKS = 150; // 3 x 50 ticks (2.5 s), firing is locked meanwhile
export const END_BEAT_MS = 1300;

interface Ring { on: boolean; x: number; y: number; r0: number; r1: number; life: number; max: number; w: number; color: string; add: boolean }
interface Txt { on: boolean; x: number; y: number; vy: number; life: number; max: number; s: string; color: string; size: number }
interface Decal { on: boolean; x: number; y: number; r: number; a: number }
interface Pending { on: boolean; at: number; i: number; amount: number; dx: number; dy: number }
interface BRec { ref: Bullet | null; stamp: number; lx: number; ly: number; dx: number; dy: number; color: string; owner: number; type: string; radius: number; trail: Float32Array; tn: number }
interface PRec { ref: PowerUp | null; stamp: number; x: number; y: number; type: PowerUpType; tele: boolean }
interface MRec { ref: Mine | null; stamp: number; x: number; y: number }

const sprites = new Map<string, HTMLCanvasElement>();
/** Cached radial glow sprite: drawing it additively replaces shadowBlur. */
function glowSprite(color: string): HTMLCanvasElement {
  let c = sprites.get(color);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, '#fff');
  grad.addColorStop(0.25, color);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  sprites.set(color, c);
  return c;
}
function scorchSprite(): HTMLCanvasElement {
  let c = sprites.get('#scorch');
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.9)');
  grad.addColorStop(0.55, 'rgba(10,0,10,0.55)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  sprites.set('#scorch', c);
  return c;
}
function vignetteSprite(): HTMLCanvasElement {
  let c = sprites.get('#vig');
  if (c) return c;
  c = document.createElement('canvas');
  c.width = 128;
  c.height = 80;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 40, 18, 64, 40, 78);
  grad.addColorStop(0, 'rgba(255,0,40,0)');
  grad.addColorStop(1, 'rgba(255,0,40,0.9)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 80);
  sprites.set('#vig', c);
  return c;
}

export class Fx {
  // particle pool (struct of arrays, dense, swap-remove)
  private n = 0;
  private px = new Float32Array(MAXP); private py = new Float32Array(MAXP);
  private pvx = new Float32Array(MAXP); private pvy = new Float32Array(MAXP);
  private pl = new Float32Array(MAXP); private pm = new Float32Array(MAXP);
  private ps = new Float32Array(MAXP); private pr = new Float32Array(MAXP); private pw = new Float32Array(MAXP);
  private pk = new Uint8Array(MAXP); private pc = new Uint8Array(MAXP);
  private palette: string[] = [];

  private rings: Ring[] = Array.from({ length: 32 }, () => ({ on: false, x: 0, y: 0, r0: 0, r1: 0, life: 0, max: 1, w: 2, color: '#fff', add: true }));
  private texts: Txt[] = Array.from({ length: 24 }, () => ({ on: false, x: 0, y: 0, vy: 0, life: 0, max: 1, s: '', color: '#fff', size: 14 }));
  private decals: Decal[] = Array.from({ length: 10 }, () => ({ on: false, x: 0, y: 0, r: 0, a: 0 }));
  private pending: Pending[] = Array.from({ length: 8 }, () => ({ on: false, at: 0, i: 0, amount: 0, dx: 0, dy: 0 }));
  private brecs: BRec[] = Array.from({ length: 64 }, () => ({ ref: null, stamp: 0, lx: 0, ly: 0, dx: 0, dy: 0, color: '#fff', owner: 1, type: 'NORMAL', radius: 4, trail: new Float32Array(24), tn: 0 }));
  private precs: PRec[] = Array.from({ length: 16 }, () => ({ ref: null, stamp: 0, x: 0, y: 0, type: 'HEALTH', tele: false }));
  private mrecs: MRec[] = Array.from({ length: 24 }, () => ({ ref: null, stamp: 0, x: 0, y: 0 }));

  // per-tank state
  private flash = [0, 0, 0, 0];
  private kick = [0, 0, 0, 0];
  private prevHp = [0, 0, 0, 0];
  private prevDead = [false, false, false, false];
  private prevDash = [0, 0, 0, 0];
  private pwEnd = [0, 0, 0, 0];
  private pwDur = [1, 1, 1, 1];
  private pwColor = ['#fff', '#fff', '#fff', '#fff'];
  private hitDx = [0, 0, 0, 0];
  private hitDy = [0, 0, 0, 0];
  private muzzleStamp = [0, 0, 0, 0];
  private crateHp = new Float32Array(0);
  private crateOn: boolean[] = [];

  // global state
  private primed = false;
  private stamp = 0;
  private clock = 0; // visual seconds (frozen by hit-stop and pause)
  private lastNow = 0;
  private dt = 0;
  private hitStopUntil = 0;
  private shake = 0;
  private shakeDx = 0;
  private shakeDy = 0;
  private screenFlash = 0;
  private lowHp = 0;
  private lastCount = -1;
  private goUntil = 0;
  private beat: { until: number; winner: number; s1: number; s2: number; lost: boolean; t: number; label: string } | null = null;

  /** Settings snapshot, refreshed once per frame. */
  public reduce = false;
  private shakeOn = true;
  private shakeK = 1;
  private partOn = true;
  private density = 1;
  private numsOn = true;
  private trailsOn = true;
  private trailLen = 8;
  /** Which tank the local screen "is": 0 = P1, 1 = P2, -1 = both (hot-seat). */
  public viewer = -1;
  /** The viewer's team (0 / 1; = the viewer's tank index in 1v1), -1 when both play on this screen. */
  public viewerTeam = -1;
  /** Guest only: delay hit visuals so they land with the bullet, which is drawn ~100 ms in the past. */
  public hitDelayMs = 0;

  reset(): void {
    this.n = 0;
    for (const r of this.rings) r.on = false;
    for (const t of this.texts) t.on = false;
    for (const d of this.decals) d.on = false;
    for (const p of this.pending) p.on = false;
    for (const b of this.brecs) b.ref = null;
    for (const p of this.precs) p.ref = null;
    for (const m of this.mrecs) m.ref = null;
    for (let i = 0; i < 4; i++) this.flash[i] = this.kick[i] = this.pwEnd[i] = 0;
    this.shake = this.screenFlash = this.lowHp = 0;
    this.hitStopUntil = 0;
    this.lastCount = -1;
    this.goUntil = 0;
    this.beat = null;
    this.primed = false;
    this.crateOn = [];
    sfx.chargeLevel(0, 0, true);
    sfx.chargeLevel(1, 0, true);
  }

  // ---- frame clock --------------------------------------------------------------------------

  /** Call once per rAF. Returns true while hit-stop is freezing the picture (skip drawing). */
  tick(now: number): boolean {
    const s = useSettingsStore.getState();
    this.reduce = s.reduceEffects;
    this.shakeOn = s.screenShake && !s.reduceEffects;
    this.shakeK = s.screenShakeIntensity / 50;
    this.partOn = s.particleEffects;
    this.density = (s.particleDensity / 100) * (s.reduceEffects ? 0.3 : 1);
    this.numsOn = s.damageNumbers;
    this.trailsOn = s.bulletTrails;
    this.trailLen = Math.max(2, Math.min(12, Math.round(s.bulletTrailLength * 1.4)));
    const raw = this.lastNow ? Math.min(0.05, (now - this.lastNow) / 1000) : 0.016;
    this.lastNow = now;
    if (now < this.hitStopUntil) {
      this.dt = 0;
      return true;
    }
    this.dt = raw;
    return false;
  }

  private hitStop(ms: number): void {
    if (this.reduce) return;
    this.hitStopUntil = Math.max(this.hitStopUntil, performance.now() + ms);
  }

  private addShake(amp: number, dx: number, dy: number): void {
    if (!this.shakeOn) return;
    this.shake = Math.min(16, this.shake + amp * this.shakeK);
    const l = Math.hypot(dx, dy);
    if (l > 0.01) { this.shakeDx = dx / l; this.shakeDy = dy / l; } else { this.shakeDx = this.shakeDy = 0; }
  }

  /** Camera offset in world units for this frame (call after update). */
  shakeOffset(out: { x: number; y: number }): void {
    const a = this.shake;
    out.x = a ? (this.shakeDx * 0.8 + (Math.random() - 0.5) * 0.9) * a : 0;
    out.y = a ? (this.shakeDy * 0.8 + (Math.random() - 0.5) * 0.9) * a : 0;
  }

  // ---- spawn helpers ------------------------------------------------------------------------

  private col(c: string): number {
    let i = this.palette.indexOf(c);
    if (i < 0) { i = this.palette.length; this.palette.push(c); }
    return i & 255;
  }

  private emit(kind: number, x: number, y: number, vx: number, vy: number, life: number, size: number, color: string): void {
    let i = this.n;
    if (i >= MAXP) i = (Math.random() * MAXP) | 0; // full: overwrite a random one rather than allocate
    else this.n++;
    this.px[i] = x; this.py[i] = y; this.pvx[i] = vx; this.pvy[i] = vy;
    this.pl[i] = life; this.pm[i] = life; this.ps[i] = size;
    this.pr[i] = Math.random() * 6.28; this.pw[i] = (Math.random() - 0.5) * 14;
    this.pk[i] = kind; this.pc[i] = this.col(color);
  }

  private cnt(c: number): number {
    return this.partOn ? Math.max(1, Math.round(c * this.density)) : 0;
  }

  private sparks(x: number, y: number, count: number, color: string, speed: number, ang = 0, spread = 6.28): void {
    const c = this.cnt(count);
    for (let i = 0; i < c; i++) {
      const a = ang + (Math.random() - 0.5) * spread;
      const v = speed * (0.4 + Math.random() * 0.8);
      this.emit(K_SPARK, x, y, Math.cos(a) * v, Math.sin(a) * v, 0.25 + Math.random() * 0.25, 1.6, i % 3 === 0 ? '#ffffff' : color);
    }
  }

  private ring(x: number, y: number, r0: number, r1: number, life: number, w: number, color: string): void {
    for (const r of this.rings) {
      if (r.on) continue;
      r.on = true; r.x = x; r.y = y; r.r0 = r0; r.r1 = r1; r.life = r.max = life; r.w = w; r.color = color;
      return;
    }
  }

  private text(x: number, y: number, s: string, color: string, size: number, life = 0.8, vy = -38): void {
    for (const t of this.texts) {
      if (t.on) continue;
      t.on = true; t.x = x; t.y = y; t.vy = vy; t.life = t.max = life; t.s = s; t.color = color; t.size = size;
      return;
    }
  }

  private decal(x: number, y: number, r: number): void {
    if (this.reduce || !this.partOn) return;
    let d = this.decals.find((q) => !q.on);
    if (!d) { d = this.decals[0]; for (const q of this.decals) if (q.a < d.a) d = q; }
    d.on = true; d.x = x; d.y = y; d.r = r; d.a = 0.85;
  }

  // ---- events (derived by observe) ----------------------------------------------------------

  private explosion(x: number, y: number, color: string, big: boolean): void {
    this.sparks(x, y, big ? 40 : 22, color, big ? 7 : 5);
    const nd = this.reduce ? 0 : big ? 14 : 7;
    for (let i = 0; i < this.cnt(nd); i++) {
      const a = Math.random() * 6.28;
      const v = 1.5 + Math.random() * (big ? 5 : 3.5);
      this.emit(K_DEBRIS, x, y, Math.cos(a) * v, Math.sin(a) * v, 0.8 + Math.random() * 0.6, 3 + Math.random() * 3, i & 1 ? color : '#556');
    }
    for (let i = 0; i < this.cnt(this.reduce ? 0 : big ? 8 : 4); i++) {
      const a = Math.random() * 6.28;
      this.emit(K_DUST, x, y, Math.cos(a) * 1.2, Math.sin(a) * 1.2, 0.7 + Math.random() * 0.4, 9 + Math.random() * 8, '#777');
    }
    this.emit(K_GLOW, x, y, 0, 0, 0.3, big ? 90 : 55, color);
    this.ring(x, y, 6, big ? 110 : 70, big ? 0.5 : 0.35, big ? 5 : 3, '#ffffff');
    this.ring(x, y, 4, big ? 80 : 50, big ? 0.65 : 0.45, big ? 4 : 2.5, color);
    this.decal(x, y, big ? 44 : 30);
    if (!this.reduce && big) this.screenFlash = 0.45;
    this.addShake(big ? 11 : 6, 0, 0);
    this.hitStop(big ? 90 : 40);
    sfx.explode(big);
  }

  private hitFx(i: number, t: Tank, amount: number): void {
    const crit = amount >= CRIT_DAMAGE;
    if (amount >= 3) {
      if (!this.reduce) this.flash[i] = 1;
      this.sparks(t.pos.x, t.pos.y, crit ? 18 : 10, t.color, crit ? 6 : 4.2);
      this.ring(t.pos.x, t.pos.y, 8, crit ? 46 : 32, 0.28, crit ? 3.5 : 2.5, crit ? '#ffd400' : t.color);
      if (this.numsOn) this.text(t.pos.x, t.pos.y - 26, `-${Math.round(amount)}`, crit ? '#ffd400' : '#ffffff', crit ? 24 : 16, crit ? 0.95 : 0.75);
      this.addShake(crit ? 9 : 4.5, this.hitDx[i], this.hitDy[i]);
      this.hitStop(crit ? 60 : 42);
      sfx.hit(crit, this.viewer < 0 || this.viewer === i);
      if (this.viewer === i) vibrate(crit ? 50 : 25);
    }
  }

  private pickup(i: number, t: Tank, type: PowerUpType): void {
    const info = POWER_INFO[type];
    this.sparks(t.pos.x, t.pos.y, 16, info.color, 4.5);
    this.ring(t.pos.x, t.pos.y, 10, 50, 0.4, 3, info.color);
    this.text(t.pos.x, t.pos.y - 34, info.name, info.color, 18, 1.0, -34);
    sfx.pickup(type);
    const timed = type !== 'HEALTH' && type !== 'MINE';
    if (timed) {
      this.pwEnd[i] = this.clock + (type === 'CLOAK' ? BALANCE.cloakFrames : BALANCE.powerupFrames) / 60;
      this.pwDur[i] = (type === 'CLOAK' ? BALANCE.cloakFrames : BALANCE.powerupFrames) / 60;
      this.pwColor[i] = info.color;
    }
  }

  private bulletGone(r: BRec, tanks: Tank[]): void {
    const x = r.lx, y = r.ly;
    const big = r.type === 'CHARGE';
    let near = -1;
    const own = tanks[r.owner - 1];
    for (let i = 0; i < tanks.length; i++) {
      if (i === r.owner - 1 || (own && tanks[i].team === own.team)) continue;
      const t = tanks[i];
      if (Math.abs(t.pos.x - x) < 30 && Math.abs(t.pos.y - y) < 30 && (!t.dead || this.prevDead[i] === false)) { near = i; break; }
    }
    if (near >= 0) {
      const t = tanks[near];
      this.hitDx[near] = r.dx;
      this.hitDy[near] = r.dy;
      if ((t.shieldTimer > 0 || t.spawnProt > 0) && t.health >= this.prevHp[near]) {
        this.ring(t.pos.x, t.pos.y, 18, 40, 0.25, 3, '#3399ff');
        this.sparks(x, y, 6, '#66bbff', 4);
        sfx.block();
      } else {
        this.sparks(x, y, big ? 16 : 9, r.color, big ? 6 : 4.5);
        this.ring(x, y, 4, big ? 34 : 22, 0.22, 2.5, r.color);
      }
    } else {
      // wall / edge impact (an expired shotgun pellet in open air fizzles silently)
      this.sparks(x, y, big ? 12 : 6, r.color, 3.5, Math.atan2(-r.dy, -r.dx), 2.2);
      this.ring(x, y, 3, big ? 26 : 14, 0.18, 2, r.color);
      if (big) this.addShake(3, r.dx, r.dy);
      sfx.wall();
    }
  }

  // ---- per-frame diff -----------------------------------------------------------------------

  observe(tanks: Tank[], bullets: Bullet[], powerups: PowerUp[], mines: Mine[], crates: Wall[]): void {
    const dt = this.dt;
    const st = ++this.stamp;

    if (!this.primed) {
      for (let i = 0; i < tanks.length; i++) {
        this.prevHp[i] = tanks[i].health;
        this.prevDead[i] = tanks[i].dead;
        this.prevDash[i] = tanks[i].dashCd;
      }
      this.crateHp = new Float32Array(crates.length);
      this.crateOn.length = crates.length;
      for (let i = 0; i < crates.length; i++) { this.crateHp[i] = crates[i].health; this.crateOn[i] = crates[i].active; }
      this.primed = true;
    }

    // bullets: new = shot fired, moved sideways = ricochet, gone = impact
    for (const b of bullets) {
      let rec: BRec | null = null;
      let free: BRec | null = null;
      for (const r of this.brecs) {
        if (r.ref === b) { rec = r; break; }
        if (!free && !r.ref) free = r;
      }
      if (!rec) {
        if (!free) continue;
        rec = free;
        rec.ref = b; rec.lx = b.pos.x; rec.ly = b.pos.y; rec.dx = rec.dy = 0; rec.tn = 0;
        rec.color = b.color; rec.owner = b.ownerId; rec.type = b.type; rec.radius = b.radius;
        this.fired(rec, tanks);
      } else {
        const dx = b.pos.x - rec.lx, dy = b.pos.y - rec.ly;
        if (dx * dx + dy * dy > 0.0001) {
          if ((dx * rec.dx < 0 && Math.abs(dx) > 1) || (dy * rec.dy < 0 && Math.abs(dy) > 1)) {
            this.sparks(b.pos.x, b.pos.y, 7, '#ffffff', 3.5, Math.atan2(dy, dx), 2.4);
            this.ring(b.pos.x, b.pos.y, 2, 12, 0.15, 2, rec.color);
            sfx.ricochet();
          }
          rec.dx = dx; rec.dy = dy; rec.lx = b.pos.x; rec.ly = b.pos.y;
          this.pushTrail(rec);
        }
      }
      rec.stamp = st;
    }
    for (const r of this.brecs) {
      if (r.ref && r.stamp !== st) {
        this.bulletGone(r, tanks);
        r.ref = null;
      }
    }

    // tanks
    for (let i = 0; i < tanks.length; i++) {
      const t = tanks[i];
      if (t.dead && !this.prevDead[i]) {
        this.explosion(t.pos.x, t.pos.y, t.color, true);
        this.text(t.pos.x, t.pos.y - 20, 'K.O.', '#ffffff', 22, 1.1, -24);
        if (this.viewer === i) vibrate(120);
      } else if (!t.dead) {
        const drop = this.prevHp[i] - t.health;
        if (drop > 0.01 && this.prevHp[i] > 0) {
          if (this.hitDelayMs > 0) this.queueHit(i, drop);
          else this.hitFx(i, t, drop);
        } else if (drop < -3) {
          this.sparks(t.pos.x, t.pos.y, 6, '#00ff66', 2.5);
          if (this.numsOn) this.text(t.pos.x, t.pos.y - 26, `+${Math.round(-drop)}`, '#00ff66', 18, 0.9);
        }
        if (t.dashCd > this.prevDash[i] + 5) {
          this.sparks(t.pos.x, t.pos.y, 8, '#ffffff', 3, t.angle + Math.PI, 1.2);
          sfx.dash();
        }
      }
      this.prevHp[i] = t.health;
      this.prevDead[i] = t.dead;
      this.prevDash[i] = t.dashCd;
      // charge hum follows the charge fraction; speed streaks trail a boosted tank
      const frac = t.isCharging && !t.dead ? Math.min(1, t.chargeLevel / t.chargeThreshold) : 0;
      sfx.chargeLevel(i, frac, this.viewer < 0 || this.viewer === i);
      if (!t.dead && t.speedTimer > 0 && Math.random() < 0.5) {
        this.emit(K_SPARK, t.pos.x - Math.cos(t.angle) * 14 + (Math.random() - 0.5) * 10, t.pos.y - Math.sin(t.angle) * 14 + (Math.random() - 0.5) * 10, -Math.cos(t.angle) * 2, -Math.sin(t.angle) * 2, 0.3, 1.4, '#b6ff00');
      }
      if (!t.dead && t.weaponTimer > 0 && Math.random() < 0.15) {
        const a = Math.random() * 6.28;
        this.emit(K_SPARK, t.pos.x + Math.cos(a) * 20, t.pos.y + Math.sin(a) * 20, Math.cos(a) * 0.6, Math.sin(a) * 0.6, 0.35, 1.4, t.currentWeapon === 'SHOTGUN' ? '#ffaa00' : t.currentWeapon === 'SPREAD' ? '#ff6600' : '#ff00ff');
      }
      this.flash[i] = Math.max(0, this.flash[i] - dt * 7);
      this.kick[i] *= Math.exp(-dt * 22);
    }

    // power-ups: spawn pulse, materialise, pickup
    for (const p of powerups) {
      let rec: PRec | null = null;
      let free: PRec | null = null;
      for (const r of this.precs) {
        if (r.ref === p) { rec = r; break; }
        if (!free && !r.ref) free = r;
      }
      const tele = p.spawnTimer > 0;
      if (!rec) {
        if (!free) continue;
        rec = free;
        rec.ref = p; rec.tele = tele;
        this.ring(p.pos.x, p.pos.y, 30, 6, 0.5, 2, POWER_INFO[p.type].color);
      } else if (rec.tele && !tele) {
        const c = POWER_INFO[p.type].color;
        this.ring(p.pos.x, p.pos.y, 6, 44, 0.4, 3, c);
        this.sparks(p.pos.x, p.pos.y, 10, c, 3);
        sfx.spawn();
      }
      rec.tele = tele; rec.x = p.pos.x; rec.y = p.pos.y; rec.type = p.type; rec.stamp = st;
    }
    for (const r of this.precs) {
      if (!r.ref || r.stamp === st) continue;
      r.ref = null;
      for (let i = 0; i < tanks.length; i++) {
        const t = tanks[i];
        if (!t.dead && Math.hypot(t.pos.x - r.x, t.pos.y - r.y) < 52) { this.pickup(i, t, r.type); break; }
      }
    }

    // mines: placed / detonated
    for (const m of mines) {
      let rec: MRec | null = null;
      let free: MRec | null = null;
      for (const r of this.mrecs) {
        if (r.ref === m) { rec = r; break; }
        if (!free && !r.ref) free = r;
      }
      if (!rec) {
        if (!free) continue;
        rec = free;
        rec.ref = m;
        sfx.mineDrop();
      }
      rec.x = m.x; rec.y = m.y; rec.stamp = st;
    }
    for (const r of this.mrecs) {
      if (r.ref && r.stamp !== st) {
        r.ref = null;
        this.explosion(r.x, r.y, '#ff3333', false);
        this.ring(r.x, r.y, 10, BALANCE.mine.blast, 0.35, 2, '#ff3333');
      }
    }

    // crates: chip / break
    if (this.crateHp.length !== crates.length) {
      this.crateHp = new Float32Array(crates.length);
      this.crateOn.length = crates.length;
      for (let i = 0; i < crates.length; i++) { this.crateHp[i] = crates[i].health; this.crateOn[i] = crates[i].active; }
    }
    for (let i = 0; i < crates.length; i++) {
      const c = crates[i];
      if (this.crateOn[i] && !c.active) {
        const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
        for (let k = 0; k < this.cnt(this.reduce ? 0 : 9); k++) {
          const a = Math.random() * 6.28, v = 1 + Math.random() * 3.2;
          this.emit(K_DEBRIS, cx, cy, Math.cos(a) * v, Math.sin(a) * v, 0.7 + Math.random() * 0.5, 3 + Math.random() * 3, k & 1 ? '#d68c24' : '#8a5a22');
        }
        for (let k = 0; k < this.cnt(this.reduce ? 0 : 5); k++) {
          this.emit(K_DUST, cx + (Math.random() - 0.5) * c.w * 0.6, cy + (Math.random() - 0.5) * c.h * 0.6, (Math.random() - 0.5) * 0.8, -0.3 - Math.random() * 0.6, 0.8, 8 + Math.random() * 8, '#8a7a66');
        }
        this.sparks(cx, cy, 8, '#ffb347', 3);
        this.addShake(2.5, 0, 0);
        sfx.crate();
      } else if (c.active && c.health < this.crateHp[i] - 0.1) {
        this.sparks(c.x + c.w / 2, c.y + c.h / 2, 4, '#d68c24', 2.5);
      }
      this.crateHp[i] = c.health;
      this.crateOn[i] = c.active;
    }

    // low health: pulse + vignette on the viewer's tank (both tanks in hot-seat)
    let low = 0;
    for (let i = 0; i < tanks.length; i++) {
      if (this.viewer >= 0 && this.viewer !== i) continue;
      const f = tanks[i].dead ? 0 : 1 - tanks[i].health / (tanks[i].maxHealth * 0.3);
      if (f > low) low = f;
    }
    this.lowHp = Math.max(0, Math.min(1, low));
    if (this.lowHp > 0 && !this.beat) sfx.heartbeat();
  }

  private fired(r: BRec, tanks: Tank[]): void {
    const o = r.owner - 1;
    const t = tanks[o];
    if (!t) return;
    if (this.muzzleStamp[o] !== this.stamp) {
      this.muzzleStamp[o] = this.stamp;
      this.emit(K_GLOW, r.lx, r.ly, 0, 0, 0.09, 34, r.color);
      this.sparks(r.lx, r.ly, r.type === 'SHOTGUN' ? 8 : 4, r.color, 4.5, t.angle, r.type === 'SHOTGUN' ? 0.8 : 0.5);
      this.kick[o] = r.type === 'CHARGE' ? 6 : 3;
      if (r.type === 'CHARGE') this.addShake(2.5, -Math.cos(t.angle), -Math.sin(t.angle));
      sfx.fire(r.type as 'NORMAL' | 'CHARGE' | 'SHOTGUN' | 'LASER', this.viewer < 0 || this.viewer === o);
      if (this.viewer === o) vibrate(8);
    }
  }

  private pushTrail(r: BRec): void {
    const t = r.trail;
    const max = this.trailLen;
    if (r.tn < max) r.tn++;
    for (let i = r.tn - 1; i > 0; i--) { t[i * 2] = t[i * 2 - 2]; t[i * 2 + 1] = t[i * 2 - 1]; }
    t[0] = r.lx; t[1] = r.ly;
  }

  private queueHit(i: number, amount: number): void {
    for (const p of this.pending) {
      if (p.on) continue;
      p.on = true; p.at = performance.now() + this.hitDelayMs; p.i = i; p.amount = amount;
      return;
    }
  }

  // ---- update (once per drawn frame) ---------------------------------------------------------

  update(tanks: Tank[]): void {
    const dt = this.dt;
    this.clock += dt;
    if (dt === 0) return;
    const now = performance.now();
    for (const p of this.pending) {
      if (p.on && now >= p.at) { p.on = false; if (!tanks[p.i].dead) this.hitFx(p.i, tanks[p.i], p.amount); }
    }
    const drag = Math.exp(-3 * dt);
    const f60 = dt * 60;
    for (let i = 0; i < this.n; i++) {
      this.pl[i] -= dt;
      if (this.pl[i] <= 0) {
        const j = --this.n;
        this.px[i] = this.px[j]; this.py[i] = this.py[j]; this.pvx[i] = this.pvx[j]; this.pvy[i] = this.pvy[j];
        this.pl[i] = this.pl[j]; this.pm[i] = this.pm[j]; this.ps[i] = this.ps[j]; this.pr[i] = this.pr[j]; this.pw[i] = this.pw[j];
        this.pk[i] = this.pk[j]; this.pc[i] = this.pc[j];
        i--;
        continue;
      }
      const k = this.pk[i];
      if (k !== K_SPARK) { this.pvx[i] *= drag; this.pvy[i] *= drag; }
      this.px[i] += this.pvx[i] * f60;
      this.py[i] += this.pvy[i] * f60;
      this.pr[i] += this.pw[i] * dt;
    }
    for (const r of this.rings) if (r.on && (r.life -= dt) <= 0) r.on = false;
    for (const t of this.texts) {
      if (!t.on) continue;
      t.life -= dt;
      t.y += t.vy * dt;
      t.vy *= Math.exp(-2.2 * dt);
      if (t.life <= 0) t.on = false;
    }
    for (const d of this.decals) if (d.on) d.a = Math.max(0, d.a - dt * 0.015);
    this.shake *= Math.exp(-10 * dt);
    if (this.shake < 0.05) this.shake = 0;
    this.screenFlash = Math.max(0, this.screenFlash - dt * 2.4);
  }

  // ---- round flow ---------------------------------------------------------------------------

  /** Countdown ticks left (0 = running). Beeps when the number changes; shows GO! briefly. */
  countdown(ticksLeft: number): void {
    const step = ticksLeft > 0 ? Math.ceil(ticksLeft / 50) : 0;
    if (step === this.lastCount) return;
    if (this.lastCount !== -1 || step === 3) {
      sfx.beep(step);
      if (step === 0) this.goUntil = this.clock + 0.7;
    }
    this.lastCount = step;
  }

  /** The match ended: start the banner/beat. `viewerLost` drives desaturation. */
  roundEnd(winner: 1 | 2, s1: number, s2: number, label = `P${winner}`): void {
    const lost = this.viewerTeam >= 0 && this.viewerTeam !== winner - 1;
    this.beat = { until: this.clock + END_BEAT_MS / 1000, winner, s1, s2, lost, t: 0, label };
    if (this.viewerTeam < 0 || !lost) sfx.win();
    else sfx.lose();
  }

  // ---- drawing ------------------------------------------------------------------------------

  /** Before power-ups/tanks: scorch decals, power-up glow and spawn beams. */
  drawUnder(ctx: CanvasRenderingContext2D, powerups: PowerUp[]): void {
    for (const d of this.decals) {
      if (!d.on || d.a <= 0) continue;
      ctx.globalAlpha = d.a;
      ctx.drawImage(scorchSprite(), d.x - d.r, d.y - d.r, d.r * 2, d.r * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'lighter';
    for (const p of powerups) {
      const c = POWER_INFO[p.type].color;
      if (p.spawnTimer > 0) {
        // beam of light rising from the spot, brighter as the power-up becomes collectable
        const k = 1 - Math.min(1, p.spawnTimer / BALANCE.telegraphFrames);
        ctx.globalAlpha = 0.12 + 0.35 * k;
        ctx.fillStyle = c;
        const w = 3 + 5 * k;
        ctx.fillRect(p.pos.x - w / 2, p.pos.y - 110, w, 110);
        ctx.globalAlpha = 0.25 + 0.4 * k;
        ctx.drawImage(glowSprite(c), p.pos.x - 22, p.pos.y - 22, 44, 44);
      } else {
        ctx.globalAlpha = 0.35 + 0.15 * Math.sin(this.clock * 5 + p.pos.x);
        ctx.drawImage(glowSprite(c), p.pos.x - 30, p.pos.y - 30, 60, 60);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** A tank with its timer ring, aura, charge glow, recoil kick and hit flash. */
  drawTank(ctx: CanvasRenderingContext2D, t: Tank, i: number): void {
    if (t.dead) return;
    const x = t.pos.x, y = t.pos.y;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // low-health pulse
    if (t.health < t.maxHealth * 0.3) {
      ctx.globalAlpha = 0.25 + 0.2 * Math.sin(this.clock * 9);
      ctx.drawImage(glowSprite('#ff0033'), x - 34, y - 34, 68, 68);
    }
    // power-up timer ring: remaining time of the last timed pick-up, only while its effect is on
    const active = t.shieldTimer > 0 || t.speedTimer > 0 || t.weaponTimer > 0 || t.bounceTimer > 0 || t.cloakTimer > 0;
    if (active && this.clock < this.pwEnd[i]) {
      const f = (this.pwEnd[i] - this.clock) / this.pwDur[i];
      ctx.lineWidth = 3;
      ctx.strokeStyle = this.pwColor[i];
      ctx.globalAlpha = 0.2;
      ctx.beginPath();
      ctx.arc(x, y, 31, 0, 6.2832);
      ctx.stroke();
      ctx.globalAlpha = f < 0.2 ? 0.5 + 0.4 * Math.sin(this.clock * 24) : 0.9; // blinks when about to end
      ctx.beginPath();
      ctx.arc(x, y, 31, -1.5708, -1.5708 + 6.2832 * f);
      ctx.stroke();
    }
    // per-type aura
    if (t.shieldTimer > 0) {
      ctx.globalAlpha = 0.45 + 0.15 * Math.sin(this.clock * 8);
      ctx.drawImage(glowSprite('#3399ff'), x - 38, y - 38, 76, 76);
    }
    if (t.weaponTimer > 0) {
      const c = t.currentWeapon === 'SHOTGUN' ? '#ffaa00' : t.currentWeapon === 'SPREAD' ? '#ff6600' : '#ff00ff';
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = c;
      for (let k = 0; k < 3; k++) {
        const a = this.clock * 3 + k * 2.094;
        ctx.beginPath();
        ctx.arc(x + Math.cos(a) * 24, y + Math.sin(a) * 24, 2.2, 0, 6.2832);
        ctx.fill();
      }
    }
    if (t.cloakTimer > 0) {
      ctx.globalAlpha = 0.25 + 0.15 * Math.sin(this.clock * 10);
      ctx.strokeStyle = '#aa88ff';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([2, 5]);
      ctx.beginPath();
      ctx.arc(x, y, 26, this.clock * 2, this.clock * 2 + 6.2832);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // charge glow at the muzzle: grows and whitens with the charge
    if (t.isCharging && t.chargeLevel > 4) {
      const f = Math.min(1, t.chargeLevel / t.chargeThreshold);
      const r = 8 + f * 30 + (f >= 1 ? 3 * Math.sin(this.clock * 30) : 0);
      ctx.globalAlpha = 0.35 + 0.6 * f;
      ctx.drawImage(glowSprite(f >= 1 ? '#ffffff' : t.color), x + Math.cos(t.angle) * 24 - r, y + Math.sin(t.angle) * 24 - r, r * 2, r * 2);
    }
    ctx.restore();

    const k = this.kick[i];
    if (k > 0.05) {
      ctx.save();
      ctx.translate(-Math.cos(t.angle) * k, -Math.sin(t.angle) * k);
      t.draw(ctx);
      ctx.restore();
    } else {
      t.draw(ctx);
    }
    if (this.flash[i] > 0) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(t.angle);
      ctx.globalAlpha = this.flash[i] * 0.9;
      ctx.fillStyle = '#fff';
      ctx.fillRect(-15, -15, 30, 30);
      ctx.fillRect(0, -6, 25, 12);
      ctx.restore();
    }
  }

  drawBullets(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (const r of this.brecs) {
      const b = r.ref;
      if (!b) continue;
      if (this.trailsOn && r.tn > 1) {
        ctx.strokeStyle = r.color;
        let px = b.pos.x, py = b.pos.y;
        for (let i = 0; i < r.tn; i++) {
          const f = 1 - i / r.tn;
          const nx = r.trail[i * 2], ny = r.trail[i * 2 + 1];
          ctx.globalAlpha = f * 0.75;
          ctx.lineWidth = r.radius * 1.9 * f;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(nx, ny);
          ctx.stroke();
          px = nx; py = ny;
        }
      }
      const g = r.type === 'CHARGE' ? r.radius * 4.5 + Math.sin(this.clock * 30) * 2 : r.radius * 3.2;
      ctx.globalAlpha = 0.9;
      ctx.drawImage(glowSprite(r.color), b.pos.x - g, b.pos.y - g, g * 2, g * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    for (const r of this.brecs) {
      const b = r.ref;
      if (!b) continue;
      ctx.beginPath();
      ctx.arc(b.pos.x, b.pos.y, r.radius, 0, 6.2832);
      ctx.fill();
    }
    ctx.restore();
  }

  /** Sparks, glows, debris, dust, rings and floating text, over everything in the world. */
  drawOver(ctx: CanvasRenderingContext2D): void {
    const pal = this.palette;
    ctx.save();
    // pass 1: additive (sparks as streaks, glows)
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (let i = 0; i < this.n; i++) {
      const k = this.pk[i];
      const f = this.pl[i] / this.pm[i];
      if (k === K_SPARK) {
        ctx.globalAlpha = f;
        ctx.strokeStyle = pal[this.pc[i]];
        ctx.lineWidth = this.ps[i];
        ctx.beginPath();
        ctx.moveTo(this.px[i], this.py[i]);
        ctx.lineTo(this.px[i] - this.pvx[i] * 2.2, this.py[i] - this.pvy[i] * 2.2);
        ctx.stroke();
      } else if (k === K_GLOW) {
        const r = this.ps[i] * (1.2 - f * 0.3);
        ctx.globalAlpha = f;
        ctx.drawImage(glowSprite(pal[this.pc[i]]), this.px[i] - r, this.py[i] - r, r * 2, r * 2);
      }
    }
    for (const r of this.rings) {
      if (!r.on) continue;
      const f = r.life / r.max;
      const rad = r.r1 + (r.r0 - r.r1) * f;
      ctx.globalAlpha = Math.min(1, f * 1.4);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(0.5, r.w * f);
      ctx.beginPath();
      ctx.arc(r.x, r.y, rad, 0, 6.2832);
      ctx.stroke();
    }
    // pass 2: solid (debris, dust)
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < this.n; i++) {
      const k = this.pk[i];
      if (k === K_SPARK || k === K_GLOW) continue;
      const f = this.pl[i] / this.pm[i];
      ctx.fillStyle = pal[this.pc[i]];
      if (k === K_DUST) {
        ctx.globalAlpha = f * 0.35;
        ctx.beginPath();
        ctx.arc(this.px[i], this.py[i], this.ps[i] * (1.6 - f * 0.6), 0, 6.2832);
        ctx.fill();
      } else {
        ctx.globalAlpha = Math.min(1, f * 1.5);
        ctx.save();
        ctx.translate(this.px[i], this.py[i]);
        ctx.rotate(this.pr[i]);
        const s = this.ps[i];
        ctx.fillRect(-s / 2, -s / 2, s, s * 0.6);
        ctx.restore();
      }
    }
    // floating numbers / names: outline instead of shadowBlur
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    for (const t of this.texts) {
      if (!t.on) continue;
      const f = t.life / t.max;
      ctx.globalAlpha = Math.min(1, f * 2.5);
      const pop = 1 + Math.max(0, f - 0.85) * 3;
      ctx.font = `bold ${Math.round(t.size * pop)}px Orbitron, sans-serif`;
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.strokeText(t.s, t.x, t.y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.s, t.x, t.y);
    }
    ctx.restore();
  }

  /** Camera zoom for the round-start countdown: starts pushed in, settles to 1. */
  zoom(ticksLeft: number): number {
    if (this.reduce || ticksLeft <= 0) return 1;
    const into = (ticksLeft % 50) / 50; // 1 -> 0 inside each number
    return 1 + 0.05 * (ticksLeft / COUNTDOWN_TICKS) + 0.025 * into * into;
  }

  /** Screen-space overlays on the full canvas: vignette, flashes, countdown, round banner. */
  drawScreen(ctx: CanvasRenderingContext2D, cw: number, ch: number, scale: number, ticksLeft: number): void {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (!this.reduce) {
      if (this.lowHp > 0) {
        ctx.globalAlpha = this.lowHp * (0.32 + 0.22 * Math.sin(this.clock * 6));
        ctx.drawImage(vignetteSprite(), 0, 0, cw, ch);
      }
      if (this.screenFlash > 0) {
        ctx.globalAlpha = this.screenFlash;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, cw, ch);
      }
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cx = cw / 2, cy = ch / 2;
    if (ticksLeft > 0) {
      const n = Math.ceil(ticksLeft / 50);
      const into = 1 - (ticksLeft % 50 || 50) / 50; // 0 -> 1 inside each number
      const s = (1.7 - 0.7 * Math.min(1, into * 3)) * scale;
      ctx.globalAlpha = 1 - Math.max(0, into - 0.75) * 4;
      ctx.font = `900 ${Math.round(150 * s)}px Orbitron, sans-serif`;
      ctx.lineWidth = 4 * scale;
      ctx.strokeStyle = '#00ffff';
      ctx.fillStyle = '#fff';
      ctx.strokeText(String(n), cx, cy);
      ctx.fillText(String(n), cx, cy);
    } else if (this.clock < this.goUntil) {
      const f = (this.goUntil - this.clock) / 0.7;
      ctx.globalAlpha = Math.min(1, f * 2);
      ctx.font = `900 ${Math.round((110 + (1 - f) * 70) * scale)}px Orbitron, sans-serif`;
      ctx.fillStyle = '#00ff88';
      ctx.fillText('GO!', cx, cy);
    }
    const b = this.beat;
    if (b) {
      const k = Math.min(1, 1 - (b.until - this.clock) / (END_BEAT_MS / 1000));
      if (b.lost && !this.reduce) {
        ctx.globalCompositeOperation = 'saturation';
        ctx.globalAlpha = Math.min(1, k * 1.6);
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, cw, ch);
        ctx.globalCompositeOperation = 'source-over';
      }
      const color = b.winner === 1 ? Constants.PLAYER1_COLOR : Constants.PLAYER2_COLOR;
      if (!this.reduce) {
        ctx.globalAlpha = Math.min(0.22, k * 0.4);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, cw, ch);
      }
      const pop = 1 + Math.max(0, 1 - k * 5) * 0.5;
      ctx.globalAlpha = Math.min(1, k * 4);
      ctx.font = `900 ${Math.round(84 * scale * pop)}px Orbitron, sans-serif`;
      ctx.lineWidth = 5 * scale;
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.fillStyle = color;
      const msg = `${b.label} +1`;
      ctx.strokeText(msg, cx, cy - 20 * scale);
      ctx.fillText(msg, cx, cy - 20 * scale);
      ctx.font = `700 ${Math.round(34 * scale)}px Orbitron, sans-serif`;
      ctx.fillStyle = '#fff';
      ctx.fillText(`${b.s1}  -  ${b.s2}`, cx, cy + 50 * scale);
    }
    ctx.restore();
  }
}
