// Static map gadgets: teleport pads and a sweeping laser. Both are pure functions of the map
// and (for the laser) the synced match clock, so host and guest agree without extra wire data.
import { BALANCE } from '../utils/Balance';

export interface Pad {
  x: number;
  y: number;
  tx: number; // destination pad centre
  ty: number;
}

/** Pairs `[x1,y1,x2,y2]` become two one-way pads (A->B and B->A). */
export function makePads(pairs: readonly (readonly [number, number, number, number])[]): Pad[] {
  const pads: Pad[] = [];
  for (const [x1, y1, x2, y2] of pairs) {
    pads.push({ x: x1, y: y1, tx: x2, ty: y2 }, { x: x2, y: y2, tx: x1, ty: y1 });
  }
  return pads;
}

export function drawPad(ctx: CanvasRenderingContext2D, p: Pad, color: string): void {
  const t = Date.now() / 400;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.shadowBlur = 14;
  ctx.shadowColor = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 18, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.5;
  ctx.beginPath();
  ctx.arc(0, 0, 8 + Math.sin(t) * 4, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

export class SweepLaser {
  constructor(
    public axis: 'h' | 'v',
    public min: number,
    public max: number,
    public phase: number = 0
  ) {}

  /** Beam coordinate (y for 'h', x for 'v') at match time t seconds. */
  at(t: number): number {
    const u = (t / BALANCE.laser.period + this.phase) % 1;
    const tri = u < 0.5 ? u * 2 : 2 - u * 2;
    return this.min + (this.max - this.min) * tri;
  }

  hits(x: number, y: number, t: number): boolean {
    const c = this.at(t);
    return Math.abs((this.axis === 'h' ? y : x) - c) < BALANCE.laser.width / 2 + 12;
  }

  draw(ctx: CanvasRenderingContext2D, t: number, w: number, h: number): void {
    const c = this.at(t);
    ctx.save();
    ctx.shadowBlur = 18;
    ctx.shadowColor = '#ff2244';
    ctx.strokeStyle = '#ff2244';
    ctx.lineWidth = BALANCE.laser.width;
    ctx.beginPath();
    if (this.axis === 'h') { ctx.moveTo(0, c); ctx.lineTo(w, c); } else { ctx.moveTo(c, 0); ctx.lineTo(c, h); }
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.shadowBlur = 0;
    ctx.stroke();
    ctx.restore();
  }
}
