// Bullet class (extracted from HTML lines 546-652)
import { Vector } from '../utils/Vector';
import { Wall, coverAt } from './Wall';
import { Constants, MAX_BOUNCES } from '../utils/Constants';
import { BALANCE } from '../utils/Balance';

export type BulletType = 'NORMAL' | 'CHARGE' | 'SHOTGUN' | 'LASER';

export class Bullet {
  public netStamp = 0; // guest: last interpolation frame that saw this entity
  public pos: Vector;
  public vel: Vector;
  public radius: number;
  public color: string;
  public ownerId: number;
  public id: string;
  public active: boolean;
  public type: BulletType;
  public damage: number;
  public bounces: number;
  public netId: number = 0; // small numeric id used by the P2P snapshot codec

  // Trail system
  public positionHistory: Vector[] = [];
  public trailLength: number = 5;
  public trailsEnabled: boolean = false;

  // Client-side prediction
  public isPredicted: boolean = false;
  public predictionId?: string;

  public life = 0; // frames left; 0 = unlimited (shotgun pellets expire)

  constructor(
    x: number, y: number, angle: number, ownerColor: string, ownerId: number,
    type: BulletType = 'NORMAL', opts: { damage?: number; extraBounces?: number } = {}
  ) {
    this.pos = new Vector(x, y);

    const stats = BALANCE.bullet[type];
    this.vel = new Vector(Math.cos(angle) * stats.speed, Math.sin(angle) * stats.speed);

    this.radius = stats.radius;
    this.color = ownerColor;
    this.ownerId = ownerId;
    this.id = `${ownerId}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    this.active = true;
    this.type = type;
    this.damage = opts.damage ?? stats.damage;
    this.life = stats.life;
    this.bounces = (stats.bounces < 0 ? MAX_BOUNCES : stats.bounces) + (opts.extraBounces ?? 0);
  }

  // Configure trail settings
  public setTrailSettings(enabled: boolean, length: number): void {
    this.trailsEnabled = enabled;
    this.trailLength = length;
  }

  update(walls: Wall[], crates: Wall[]): void {
    // Update position history for trails
    if (this.trailsEnabled) {
      this.positionHistory.push(this.pos.clone());
      // Keep only the last trailLength positions
      if (this.positionHistory.length > this.trailLength) {
        this.positionHistory.shift();
      }
    }

    this.pos = this.pos.add(this.vel);
    if (this.life > 0 && --this.life === 0) {
      this.active = false;
      return;
    }

    // Boundary collisions (Ricochet)
    if (this.pos.x < 0 || this.pos.x > Constants.GAME_WIDTH) {
      if (this.bounces > 0) {
        this.vel.x *= -1;
        this.bounces--;
        this.pos.x = Math.max(0, Math.min(Constants.GAME_WIDTH, this.pos.x));
      } else {
        this.active = false;
      }
    }
    if (this.pos.y < 0 || this.pos.y > Constants.GAME_HEIGHT) {
      if (this.bounces > 0) {
        this.vel.y *= -1;
        this.bounces--;
        this.pos.y = Math.max(0, Math.min(Constants.GAME_HEIGHT, this.pos.y));
      } else {
        this.active = false;
      }
    }

    // Wall/Crate Collisions
    for (let i = 0, n = walls.length + crates.length; i < n; i++) {
      const w = coverAt(walls, crates, i);
      if (!w.active) continue;

      if (
        this.pos.x > w.x &&
        this.pos.x < w.x + w.w &&
        this.pos.y > w.y &&
        this.pos.y < w.y + w.h
      ) {
        if (this.bounces > 0) {
          const prevX = this.pos.x - this.vel.x;
          if (prevX <= w.x || prevX >= w.x + w.w) {
            this.vel.x *= -1;
          } else {
            this.vel.y *= -1;
          }
          this.bounces--;
          this.pos = this.pos.add(this.vel);
        } else {
          this.active = false;
        }

        if (w.destructible) {
          w.takeDamage(this.damage);
        }
        return;
      }
    }
  }

  draw(ctx: CanvasRenderingContext2D): void {
    // Draw trail if enabled and we have history
    if (this.trailsEnabled && this.positionHistory.length > 1) {
      this.drawTrail(ctx);
    }

    ctx.fillStyle = '#fff';
    ctx.shadowBlur = 10;
    ctx.shadowColor = this.color;
    ctx.beginPath();
    ctx.arc(this.pos.x, this.pos.y, this.radius, 0, Math.PI * 2);
    ctx.fill();

    // Charge Shot Extra Glow
    if (this.type === 'CHARGE') {
      ctx.strokeStyle = this.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(this.pos.x, this.pos.y, this.radius + 2, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.shadowBlur = 0;
  }

  private drawTrail(ctx: CanvasRenderingContext2D): void {
    const historyLen = this.positionHistory.length;
    if (historyLen < 2) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Draw gradient line from oldest to newest position
    for (let i = 0; i < historyLen - 1; i++) {
      const start = this.positionHistory[i];
      const end = this.positionHistory[i + 1];

      // Calculate alpha based on position in history (older = more faded)
      const alpha = (i + 1) / historyLen;
      // Calculate line width (thinner at the tail)
      const lineWidth = this.radius * 2 * alpha;

      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);

      ctx.strokeStyle = this.color;
      ctx.globalAlpha = alpha * 0.7;
      ctx.lineWidth = lineWidth;
      ctx.shadowBlur = 5;
      ctx.shadowColor = this.color;
      ctx.stroke();
    }

    // Draw final segment from last history point to current position
    if (historyLen > 0) {
      const lastHistoryPos = this.positionHistory[historyLen - 1];
      ctx.beginPath();
      ctx.moveTo(lastHistoryPos.x, lastHistoryPos.y);
      ctx.lineTo(this.pos.x, this.pos.y);
      ctx.strokeStyle = this.color;
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = this.radius * 2;
      ctx.shadowBlur = 8;
      ctx.shadowColor = this.color;
      ctx.stroke();
    }

    ctx.restore();
  }
}
