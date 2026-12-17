// Game rules and win condition system
import { BALANCE } from '../utils/Balance';
import type { GameSettings } from '../core/Game';

export interface GameScores {
  p1: number;
  p2: number;
}

export interface SuddenDeathState {
  active: boolean; // ring is closing
  radius: number; // safe radius around the arena centre
  warn: boolean; // a few seconds before the ring starts
}

const INITIAL_RING: SuddenDeathState = { active: false, radius: BALANCE.ring.startRadius, warn: false };

export class GameRulesSystem {
  private gameStartTime: number = 0;
  private suddenDeathState: SuddenDeathState = { ...INITIAL_RING };
  public overtime = false; // time ran out level: the next hit wins

  // `now` lets the game drive time from its fixed-step tick counter instead of the wall clock.
  constructor(startTime: number, private now: () => number = Date.now) {
    this.gameStartTime = startTime;
  }

  /**
   * Time-limit result: 1 / 2 = winner, 'OT' = dead level (starts overtime, once), null = keep playing.
   * Higher score wins, then higher health; equal on both means overtime (no coin flips).
   */
  public checkTimeLimit(
    settings: GameSettings,
    scores: GameScores,
    p1Health: number,
    p2Health: number
  ): 1 | 2 | 'OT' | null {
    if (!settings.timeLimitEnabled || this.overtime) return null;
    if (this.now() - this.gameStartTime < settings.timeLimitSeconds * 1000) return null;

    if (scores.p1 !== scores.p2) return scores.p1 > scores.p2 ? 1 : 2;
    if (Math.round(p1Health) !== Math.round(p2Health)) return p1Health > p2Health ? 1 : 2;
    this.overtime = true;
    return 'OT';
  }

  /** The ring is a pure function of match time, so host and guest agree without syncing it. */
  public updateSuddenDeath(settings: GameSettings): SuddenDeathState {
    if (!settings.suddenDeath) return this.suddenDeathState;
    const { startMs, startRadius, minRadius, speedPxPerSec, warnMs } = BALANCE.ring;
    const elapsed = this.now() - this.gameStartTime;
    const s = this.suddenDeathState;
    s.active = elapsed >= startMs;
    s.warn = !s.active && elapsed >= startMs - warnMs;
    s.radius = s.active ? Math.max(minRadius, startRadius - (speedPxPerSec * (elapsed - startMs)) / 1000) : startRadius;
    return s;
  }

  /**
   * Check if score limit has been reached
   */
  public checkScoreLimit(settings: GameSettings, scores: GameScores): number | null {
    if (!settings.scoreLimitEnabled) {
      return null;
    }

    if (scores.p1 >= settings.scoreLimitValue) {
      return 1;
    } else if (scores.p2 >= settings.scoreLimitValue) {
      return 2;
    }

    return null;
  }

  /**
   * Get current game time in milliseconds
   */
  public getGameTime(): number {
    return this.now() - this.gameStartTime;
  }

  /**
   * Get sudden death state
   */
  public getSuddenDeathState(): SuddenDeathState {
    return this.suddenDeathState;
  }

  /**
   * Reset sudden death state (for new round)
   */
  public reset(newStartTime: number): void {
    this.gameStartTime = newStartTime;
    this.suddenDeathState = { ...INITIAL_RING };
    this.overtime = false;
  }
}
