// Proximity mine: arms after a short delay, then blows up when a tank walks close.
import { Constants } from '../utils/Constants';
import { BALANCE } from '../utils/Balance';

export class Mine {
  public netStamp = 0; // guest: last interpolation frame that saw this entity
  public armTimer: number = BALANCE.mine.arm;
  public active = true;
  public netId = 0;

  constructor(public x: number, public y: number, public ownerId: number) {}

  get armed(): boolean {
    return this.armTimer <= 0;
  }

  update(): void {
    if (this.armTimer > 0) this.armTimer--;
  }

  draw(ctx: CanvasRenderingContext2D): void {
    const color = this.ownerId === 1 ? Constants.PLAYER1_COLOR : Constants.PLAYER2_COLOR;
    const blink = this.armed ? 0.5 + 0.5 * Math.sin(Date.now() / 120) : 0.35;
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.shadowBlur = this.armed ? 14 : 4;
    ctx.shadowColor = color;
    ctx.fillStyle = '#000';
    ctx.strokeStyle = color;
    ctx.globalAlpha = this.armed ? 1 : 0.55;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = `rgba(255,60,60,${blink})`;
    ctx.beginPath();
    ctx.arc(0, 0, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
