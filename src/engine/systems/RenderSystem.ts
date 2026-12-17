// Rendering system for game canvas
import { Constants } from '../utils/Constants';
import type { Tank } from '../entities/Tank';
import type { Bullet } from '../entities/Bullet';
import type { PowerUp } from '../entities/PowerUp';
import type { Wall } from '../entities/Wall';
import type { Hazard } from '../entities/Hazard';
import type { Particle } from '../entities/Particle';
import type { Mine } from '../entities/Mine';
import type { Fx } from '../fx/Fx';
import { drawPad, type Pad, type SweepLaser } from '../entities/MapGadgets';

export interface RenderableEntities {
  tanks: Tank[];
  bullets: Bullet[];
  powerups: PowerUp[];
  walls: Wall[];
  crates: Wall[];
  hazards: Hazard[];
  particles: Particle[];
  mines: Mine[];
  pads: Pad[];
  lasers: SweepLaser[];
  time: number; // match clock in seconds (drives the lasers)
}

export interface SuddenDeathRenderState {
  active: boolean;
  radius: number;
  warn: boolean;
}

export interface GameScores {
  p1: number;
  p2: number;
}

export class RenderSystem {
  /** Device pixels per world unit (set by Game before render); sizes the pre-rendered static layer. */
  public scale = 1;
  private layer: HTMLCanvasElement | null = null;
  private layerWalls: Wall[] | null = null;
  private layerHazards: Hazard[] | null = null;
  private layerScale = 0;

  /** Grid + hazards + indestructible walls never change within a match: draw them once to an offscreen canvas. */
  private drawStatic(ctx: CanvasRenderingContext2D, walls: Wall[], hazards: Hazard[]): void {
    const sc = Math.max(0.5, Math.round(this.scale * 4) / 4);
    if (!this.layer || this.layerWalls !== walls || this.layerHazards !== hazards || this.layerScale !== sc) {
      this.layer ??= document.createElement('canvas');
      this.layer.width = Math.ceil(Constants.GAME_WIDTH * sc);
      this.layer.height = Math.ceil(Constants.GAME_HEIGHT * sc);
      const lc = this.layer.getContext('2d')!;
      lc.setTransform(sc, 0, 0, sc, 0, 0);
      lc.fillStyle = Constants.BACKGROUND_COLOR;
      lc.fillRect(0, 0, Constants.GAME_WIDTH, Constants.GAME_HEIGHT);
      this.drawGrid(lc);
      for (const h of hazards) h.draw(lc);
      for (const w of walls) w.draw(lc);
      this.layerWalls = walls;
      this.layerHazards = hazards;
      this.layerScale = sc;
    }
    ctx.drawImage(this.layer, 0, 0, Constants.GAME_WIDTH, Constants.GAME_HEIGHT);
  }

  /**
   * Main render method - draws all game elements to canvas
   */
  public render(
    ctx: CanvasRenderingContext2D,
    entities: RenderableEntities,
    suddenDeath: SuddenDeathRenderState,
    roundWinner: number | null,
    scores: GameScores,
    fx?: Fx
  ): void {
    // Background, grid, hazards, walls (pre-rendered)
    this.drawStatic(ctx, entities.walls, entities.hazards);
    fx?.drawUnder(ctx, entities.powerups);

    for (const p of entities.pads) drawPad(ctx, p, '#b266ff');
    for (const l of entities.lasers) l.draw(ctx, entities.time, Constants.GAME_WIDTH, Constants.GAME_HEIGHT);
    for (const m of entities.mines) m.draw(ctx);

    for (const c of entities.crates) {
      c.draw(ctx, false);
    }

    // Draw PowerUps
    for (const p of entities.powerups) {
      p.draw(ctx);
    }

    // Draw Tanks
    if (fx) {
      for (let i = 0; i < entities.tanks.length; i++) fx.drawTank(ctx, entities.tanks[i], i);
      fx.drawBullets(ctx);
      fx.drawOver(ctx);
    } else {
      for (const t of entities.tanks) t.draw(ctx);
      for (const b of entities.bullets) b.draw(ctx);
      for (const p of entities.particles) p.draw(ctx);
    }

    // 2v2: nicknames over the tanks, in team colours
    if (entities.tanks.length > 2) {
      ctx.save();
      ctx.font = '700 11px Orbitron, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      for (const t of entities.tanks) {
        if (t.dead || !t.nick || (t.cloakTimer > 0 && t.cloakAlpha < 0.3)) continue;
        ctx.fillStyle = t.color;
        ctx.strokeText(t.nick, t.pos.x, t.pos.y - 30);
        ctx.fillText(t.nick, t.pos.x, t.pos.y - 30);
      }
      ctx.restore();
    }

    // Draw Sudden Death Walls
    if (suddenDeath.active || suddenDeath.warn) {
      this.drawRing(ctx, suddenDeath.radius, suddenDeath.warn);
    }

    // Draw Round Winner Overlay
    if (roundWinner !== null) {
      this.drawRoundWinnerOverlay(ctx, roundWinner, scores);
    }
  }

  /**
   * Draw background grid
   */
  private drawGrid(ctx: CanvasRenderingContext2D): void {
    ctx.strokeStyle = Constants.GRID_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let x = 0; x < Constants.GAME_WIDTH; x += 50) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, Constants.GAME_HEIGHT);
    }

    for (let y = 0; y < Constants.GAME_HEIGHT; y += 50) {
      ctx.moveTo(0, y);
      ctx.lineTo(Constants.GAME_WIDTH, y);
    }

    ctx.stroke();
  }

  /** Shrinking safe circle: everything outside is red; blinks as a warning just before it starts. */
  private drawRing(ctx: CanvasRenderingContext2D, radius: number, warn: boolean): void {
    const cx = Constants.GAME_WIDTH / 2;
    const cy = Constants.GAME_HEIGHT / 2;
    ctx.save();
    if (!warn) {
      ctx.fillStyle = 'rgba(255, 0, 0, 0.2)';
      ctx.beginPath();
      ctx.rect(0, 0, Constants.GAME_WIDTH, Constants.GAME_HEIGHT);
      ctx.arc(cx, cy, radius, 0, Math.PI * 2, true); // hole
      ctx.fill('evenodd');
    }
    ctx.strokeStyle = '#ff0000';
    ctx.globalAlpha = warn ? 0.4 + 0.4 * Math.sin(Date.now() / 100) : 1;
    ctx.lineWidth = 2;
    ctx.shadowBlur = 12;
    ctx.shadowColor = '#ff0000';
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draw round winner overlay
   */
  private drawRoundWinnerOverlay(
    ctx: CanvasRenderingContext2D,
    roundWinner: number,
    scores: GameScores
  ): void {
    ctx.save();

    // Dark overlay
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.fillRect(0, 0, Constants.GAME_WIDTH, Constants.GAME_HEIGHT);

    // Winner text
    ctx.font = 'bold 48px Orbitron, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const text = roundWinner === 1 ? 'RED WINS ROUND' : 'BLUE WINS ROUND';
    const color = roundWinner === 1 ? Constants.PLAYER1_COLOR : Constants.PLAYER2_COLOR;

    ctx.fillStyle = color;
    ctx.shadowBlur = 20;
    ctx.shadowColor = color;
    ctx.fillText(text, Constants.GAME_WIDTH / 2, Constants.GAME_HEIGHT / 2);

    // Next round text
    ctx.font = '24px Orbitron, sans-serif';
    ctx.fillStyle = '#fff';
    ctx.shadowBlur = 0;
    ctx.fillText(
      `Round ${scores.p1 + scores.p2 + 1} starting soon...`,
      Constants.GAME_WIDTH / 2,
      Constants.GAME_HEIGHT / 2 + 50
    );

    ctx.restore();
  }
}
