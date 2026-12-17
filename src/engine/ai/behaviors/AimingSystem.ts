// Aiming System - Predictive targeting for AI
import { Vector } from '../../utils/Vector';
import { Tank } from '../../entities/Tank';
import { Wall, coverAt } from '../../entities/Wall';
import { Constants } from '../../utils/Constants';
import { BALANCE } from '../../utils/Balance';

export type AIDifficulty = 'easy' | 'medium' | 'hard' | 'expert';

interface AimResult {
  targetAngle: number;
  shouldShoot: boolean;
  confidence: number;
}

export class AimingSystem {
  private difficulty: AIDifficulty;
  private accuracyOffset: number;
  private lastTargetPos: Vector | null = null;
  private targetVelocity: Vector = Vector.zero();

  constructor(difficulty: AIDifficulty = 'medium') {
    this.difficulty = difficulty;
    this.accuracyOffset = Math.PI / 6;
    this.setDifficulty(difficulty);
  }

  setDifficulty(difficulty: AIDifficulty): void {
    this.difficulty = difficulty;
    switch (difficulty) {
      case 'easy':
        this.accuracyOffset = Math.PI / 3;
        break;
      case 'medium':
        this.accuracyOffset = Math.PI / 6;
        break;
      case 'hard':
        this.accuracyOffset = Math.PI / 18;
        break;
      case 'expert':
        this.accuracyOffset = Math.PI / 120; // 1.5 degrees
        break;
    }
  }

  calculateAim(aiTank: Tank, targetTank: Tank, walls: Wall[], crates: Wall[]): AimResult {
    if (this.lastTargetPos !== null) {
      const v = targetTank.pos.sub(this.lastTargetPos); // px per tick
      this.targetVelocity = this.difficulty === 'expert' ? this.targetVelocity.mult(0.6).add(v.mult(0.4)) : v;
    }
    this.lastTargetPos = targetTank.pos.clone();

    const distance = aiTank.pos.distanceTo(targetTank.pos);
    const bulletSpeed = this.getBulletSpeed(aiTank);
    const travelTime = distance / bulletSpeed;

    let predictedPos: Vector;
    if (this.difficulty === 'easy') {
      predictedPos = targetTank.pos;
    } else if (this.difficulty === 'expert') {
      // Lead the target: iterate the intercept time (ticks) against the real bullet speed
      predictedPos = targetTank.pos;
      for (let i = 0; i < 4; i++) {
        const ticks = aiTank.pos.distanceTo(predictedPos) / bulletSpeed;
        predictedPos = targetTank.pos.add(this.targetVelocity.mult(ticks));
      }
      predictedPos = new Vector(
        Math.max(20, Math.min(Constants.GAME_WIDTH - 20, predictedPos.x)),
        Math.max(20, Math.min(Constants.GAME_HEIGHT - 20, predictedPos.y))
      );
    } else {
      const predictionFrames = Math.min(travelTime * 60, 60);
      predictedPos = targetTank.pos.add(this.targetVelocity.mult(predictionFrames));
    }

    const direction = predictedPos.sub(aiTank.pos);
    let targetAngle = Math.atan2(direction.y, direction.x);
    // A cloaked target is guessed at, not tracked
    const randomOffset = (Math.random() - 0.5) * 2 * this.accuracyOffset * (targetTank.cloakTimer > 0 ? 6 : 1);
    targetAngle += randomOffset;

    const hasLineOfSight = this.hasLineOfSight(aiTank.pos, predictedPos, walls, crates);

    let confidence = 1.0;
    confidence *= Math.max(0.3, 1 - distance / 500);
    if (!hasLineOfSight) confidence *= 0.3;
    if (this.targetVelocity.mag() > 2) confidence *= 0.7;

    switch (this.difficulty) {
      case 'easy': confidence *= 0.4; break;
      case 'medium': confidence *= 0.7; break;
      case 'hard': confidence *= 0.95; break;
      case 'expert': confidence = Math.max(confidence, 0.6) * (targetTank.cloakTimer > 0 ? 0.5 : 1); break;
    }

    const shouldShoot =
      hasLineOfSight &&
      confidence > 0.3 &&
      !aiTank.isReloading &&
      aiTank.cooldown <= 0 &&
      (this.difficulty === 'hard' || this.difficulty === 'expert' || Math.random() < confidence);

    return { targetAngle, shouldShoot, confidence };
  }

  private hasLineOfSight(from: Vector, to: Vector, walls: Wall[], crates: Wall[]): boolean {
    const direction = to.sub(from).normalize();
    const distance = from.distanceTo(to);
    const steps = Math.ceil(distance / 10);

    for (let i = 1; i < steps; i++) {
      const checkPos = from.add(direction.mult(i * 10));
      for (let j = 0, n = walls.length + crates.length; j < n; j++) {
        const obstacle = coverAt(walls, crates, j);
        if (
          obstacle.active &&
          checkPos.x > obstacle.x - 5 &&
          checkPos.x < obstacle.x + obstacle.w + 5 &&
          checkPos.y > obstacle.y - 5 &&
          checkPos.y < obstacle.y + obstacle.h + 5
        ) {
          return false;
        }
      }
    }
    return true;
  }

  private getBulletSpeed(tank: Tank): number {
    return BALANCE.bullet[tank.currentWeapon === 'SPREAD' ? 'NORMAL' : tank.currentWeapon].speed;
  }

  shouldChargeShot(aiTank: Tank, targetTank: Tank): boolean {
    if (this.difficulty === 'easy') return false;
    const distance = aiTank.pos.distanceTo(targetTank.pos);
    if (distance > 150 && distance < 400 && aiTank.ammo >= Constants.CHARGE_AMMO_COST && !aiTank.isReloading) {
      return this.difficulty === 'hard' || this.difficulty === 'expert' || Math.random() < 0.3;
    }
    return false;
  }
}
