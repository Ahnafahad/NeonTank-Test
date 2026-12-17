// PowerUp class (extracted from HTML lines 473-520)
import { Vector } from '../utils/Vector';
import { Constants } from '../utils/Constants';
import { BALANCE } from '../utils/Balance';

export type PowerUpType = 'HEALTH' | 'SPEED' | 'SHOTGUN' | 'LASER' | 'SHIELD' | 'BOUNCE' | 'SPREAD' | 'MINE' | 'CLOAK';
// Index = wire id in the snapshot codec. Append only.
export const POWERUP_TYPES: PowerUpType[] = ['HEALTH', 'SPEED', 'SHOTGUN', 'LASER', 'SHIELD', 'BOUNCE', 'SPREAD', 'MINE', 'CLOAK'];

export const POWERUP_LIFE = 720; // ticks (12 s) a collectable power-up stays before it despawns
const BLINK_AT = POWERUP_LIFE - 120; // blink for the last 2 s

export class PowerUp {
  public netStamp = 0; // guest: last interpolation frame that saw this entity
  public pos: Vector;
  public type: PowerUpType;
  public radius: number;
  public pulse: number;
  public active: boolean;
  public life = 0; // ticks spent collectable (host-simulated; the guest just sees the removal)
  public blinking = false; // last 2 s before despawn
  public spawnTimer = 0; // >0: telegraph ghost, not collectable yet (frames)
  public id: string;
  public netId: number = 0; // small numeric id used by the P2P snapshot codec

  constructor(x: number, y: number, type: PowerUpType, id?: string) {
    this.pos = new Vector(x, y);
    this.type = type;
    this.radius = Constants.POWERUP_RADIUS;
    this.pulse = Math.random() * Math.PI;
    this.active = true;
    // Use provided ID if given (from server), otherwise generate new one
    this.id = id || `powerup-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  update(): void {
    this.pulse += 0.05;
    if (this.spawnTimer > 0) this.spawnTimer--;
    else {
      this.life++;
      this.blinking = this.life >= BLINK_AT;
    }
  }

  get expired(): boolean {
    return this.life >= POWERUP_LIFE;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    if (!this.active) return;

    if (this.spawnTimer > 0) {
      // Telegraph: a ring that contracts onto the spot until the power-up materialises
      const k = Math.min(1, this.spawnTimer / BALANCE.telegraphFrames);
      ctx.save();
      ctx.strokeStyle = `rgba(255,255,255,${0.9 - k * 0.6})`;
      ctx.shadowBlur = 10;
      ctx.shadowColor = '#fff';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(this.pos.x, this.pos.y, 14 + k * 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (this.blinking && Math.floor(performance.now() / 120) % 2 === 0) return; // about to vanish
    const s = 1 + Math.sin(this.pulse) * 0.2;
    ctx.save();
    ctx.translate(this.pos.x, this.pos.y);
    ctx.scale(s, s);

    let color = '#fff';
    let label = '';

    switch (this.type) {
      case 'SPEED':
        color = '#b6ff00';
        label = '>>';
        break;
      case 'HEALTH':
        color = '#00ff00';
        label = '+';
        break;
      case 'SHOTGUN':
        color = '#ffaa00';
        label = 'SG';
        break;
      case 'LASER':
        color = '#ff00ff';
        label = 'LZ';
        break;
      case 'SHIELD':
        color = '#0088ff';
        label = 'SH';
        break;
      case 'BOUNCE':
        color = '#ffee00';
        label = 'BN';
        break;
      case 'SPREAD':
        color = '#ff6600';
        label = 'SP';
        break;
      case 'MINE':
        color = '#ff3333';
        label = 'MN';
        break;
      case 'CLOAK':
        color = '#aa88ff';
        label = 'CL';
        break;
    }

    ctx.shadowBlur = 15;
    ctx.shadowColor = color;
    ctx.fillStyle = 'rgba(20,20,20,0.8)';
    ctx.beginPath();
    ctx.arc(0, 0, 14, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = 'bold 12px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, 1);

    ctx.restore();
  }

  isCollidingWith(pos: Vector, radius: number): boolean {
    if (!this.active || this.spawnTimer > 0) return false;
    return this.pos.distanceTo(pos) < this.radius + radius;
  }
}
