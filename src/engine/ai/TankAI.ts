// TankAI - Main AI controller with behavior tree
import { Vector } from '../utils/Vector';
import { Tank } from '../entities/Tank';
import { Bullet } from '../entities/Bullet';
import { Wall, coverAt } from '../entities/Wall';
import { PowerUp } from '../entities/PowerUp';
import { Constants } from '../utils/Constants';
import { Hazard } from '../entities/Hazard';
import { Mine } from '../entities/Mine';
import { PathFinding } from './behaviors/PathFinding';
import { AimingSystem, AIDifficulty } from './behaviors/AimingSystem';

export interface AIInput {
  movement: Vector;
  shoot: boolean;
  chargeLevel: number;
  targetAngle?: number;
  dash?: boolean;
  dropMine?: boolean;
}

type AIState = 'idle' | 'chase' | 'attack' | 'evade' | 'collect' | 'patrol';

export class TankAI {
  private difficulty: AIDifficulty;
  private pathFinding: PathFinding;
  private aimingSystem: AimingSystem;

  // Behavior state
  private currentState: AIState = 'idle';
  private stateTimer: number = 0;
  private currentPath: Vector[] = [];
  private pathIndex: number = 0;
  private lastPathUpdateTime: number = 0;
  private pathUpdateInterval: number = 500; // Recalculate every 500ms
  private targetPowerUp: PowerUp | null = null;

  // Reaction timing
  private reactionTimer: number = 0;
  private reactionDelay: number = 15;

  // Charging state
  private isCharging: boolean = false;
  private chargeStartTime: number = 0;

  // Evasion
  private evadeDirection: Vector = Vector.zero();
  private lastDodgeTime: number = 0;

  constructor(difficulty: AIDifficulty = 'medium') {
    this.difficulty = difficulty;
    this.pathFinding = new PathFinding(50);
    this.aimingSystem = new AimingSystem(difficulty);
    this.setDifficulty(difficulty);
  }

  setDifficulty(difficulty: AIDifficulty): void {
    this.difficulty = difficulty;
    this.aimingSystem.setDifficulty(difficulty);

    switch (difficulty) {
      case 'easy':
        this.reactionDelay = 30;
        break;
      case 'medium':
        this.reactionDelay = 15;
        break;
      case 'hard':
        this.reactionDelay = 3;
        break;
      case 'expert':
        this.reactionDelay = 0;
        break;
    }
  }

  update(
    aiTank: Tank,
    playerTank: Tank,
    bullets: Bullet[],
    walls: Wall[],
    crates: Wall[],
    powerups: PowerUp[],
    hazards: Hazard[],
    ringRadius: number | null,
    mines: Mine[] = []
  ): AIInput {
    // Update pathfinding grid
    this.pathFinding.updateGridWithHazards(walls, crates, hazards);

    // Reaction delay
    if (this.reactionTimer > 0) {
      this.reactionTimer--;
      return { movement: Vector.zero(), shoot: false, chargeLevel: 0, targetAngle: undefined };
    }

    // Priority-based behavior tree
    const input = this.executeBehaviorTree(
      aiTank,
      playerTank,
      bullets,
      walls,
      crates,
      powerups,
      hazards,
      ringRadius,
      mines
    );

    // Avoid mines (every level but easy): push the move away from any mine that is close
    if (this.difficulty !== 'easy') {
      for (const m of mines) {
        const away = aiTank.pos.sub(new Vector(m.x, m.y));
        if (away.mag() < 80) input.movement = input.movement.add(away.normalize().mult(1.5)).normalize();
      }
    }
    // Expert lays a mine when the player is close and it has one
    if (this.difficulty === 'expert' && aiTank.mines > 0 && aiTank.pos.distanceTo(playerTank.pos) < 220) input.dropMine = true;

    return input;
  }

  private executeBehaviorTree(
    aiTank: Tank,
    playerTank: Tank,
    bullets: Bullet[],
    walls: Wall[],
    crates: Wall[],
    powerups: PowerUp[],
    hazards: Hazard[],
    ringRadius: number | null,
    _mines: Mine[]
  ): AIInput {
    // Priority 1: Evade incoming bullets (expert: predicted closest approach, sidestep + dash)
    if (this.difficulty === 'expert') {
      const dodge = this.expertDodge(aiTank, bullets, walls, crates);
      if (dodge) return dodge;
    } else {
      const dangerousBullet = this.findDangerousBullet(aiTank, bullets);
      if (dangerousBullet) {
        return this.evadeBullet(aiTank, dangerousBullet);
      }
    }

    // Priority 2: Escape sudden death zone
    if (ringRadius !== null) {
      const escapeMove = this.escapeSuddenDeath(aiTank, ringRadius);
      if (escapeMove) {
        return { movement: escapeMove, shoot: false, chargeLevel: 0, targetAngle: undefined };
      }
    }

    // Priority 3: Collect nearby power-ups (if beneficial)
    const nearbyPowerUp = this.findBestPowerUp(aiTank, powerups, playerTank);
    if (nearbyPowerUp && this.shouldCollectPowerUp(aiTank, nearbyPowerUp, playerTank)) {
      return this.collectPowerUp(aiTank, nearbyPowerUp, playerTank, walls, crates, hazards);
    }

    // Priority 4: Combat behavior
    return this.combatBehavior(aiTank, playerTank, walls, crates, hazards);
  }

  private findDangerousBullet(aiTank: Tank, bullets: Bullet[]): Bullet | null {
    const dangerRadius = this.difficulty === 'hard' || this.difficulty === 'expert' ? 150 : this.difficulty === 'medium' ? 100 : 60;

    for (const bullet of bullets) {
      if (bullet.ownerId === aiTank.id) continue;

      // Check if bullet is heading towards AI
      const toBullet = bullet.pos.sub(aiTank.pos);
      const distance = toBullet.mag();

      if (distance < dangerRadius) {
        // Check if bullet is moving towards us
        const bulletDir = bullet.vel.normalize();
        const toAI = aiTank.pos.sub(bullet.pos).normalize();
        const dot = bulletDir.x * toAI.x + bulletDir.y * toAI.y;

        if (dot > 0.5) {
          return bullet;
        }
      }
    }

    return null;
  }

  private evadeBullet(aiTank: Tank, bullet: Bullet): AIInput {
    // Calculate perpendicular direction to bullet path
    const bulletDir = bullet.vel.normalize();
    const perpendicular1 = new Vector(-bulletDir.y, bulletDir.x);
    const perpendicular2 = new Vector(bulletDir.y, -bulletDir.x);

    // Choose the direction that moves us further from bullet
    const pos1 = aiTank.pos.add(perpendicular1.mult(50));
    const pos2 = aiTank.pos.add(perpendicular2.mult(50));

    const dist1 = pos1.distanceTo(bullet.pos);
    const dist2 = pos2.distanceTo(bullet.pos);

    // Also check bounds
    const inBounds1 = pos1.x > 30 && pos1.x < Constants.GAME_WIDTH - 30 &&
      pos1.y > 30 && pos1.y < Constants.GAME_HEIGHT - 30;
    const inBounds2 = pos2.x > 30 && pos2.x < Constants.GAME_WIDTH - 30 &&
      pos2.y > 30 && pos2.y < Constants.GAME_HEIGHT - 30;

    let evadeDir: Vector;
    if (inBounds1 && (!inBounds2 || dist1 > dist2)) {
      evadeDir = perpendicular1;
    } else if (inBounds2) {
      evadeDir = perpendicular2;
    } else {
      // Move away from bullet
      evadeDir = aiTank.pos.sub(bullet.pos).normalize();
    }

    // Hard AI: serpentine evasion
    if (this.difficulty === 'hard') {
      const now = Date.now();
      if (now - this.lastDodgeTime > 200) {
        this.evadeDirection = evadeDir;
        this.lastDodgeTime = now;
      }
      evadeDir = this.evadeDirection;
    }

    return { movement: evadeDir, shoot: false, chargeLevel: 0, targetAngle: undefined };
  }

  private escapeSuddenDeath(aiTank: Tank, radius: number): Vector | null {
    const center = new Vector(Constants.GAME_WIDTH / 2, Constants.GAME_HEIGHT / 2);
    return aiTank.pos.distanceTo(center) > radius - 60 ? center.sub(aiTank.pos).normalize() : null;
  }

  /**
   * Expert dodge: for each enemy bullet find the closest approach over the next ~0.75 s (straight line,
   * ignoring bounces). If it would clip us, step sideways away from the line, and dash when it is imminent.
   */
  private expertDodge(aiTank: Tank, bullets: Bullet[], walls: Wall[], crates: Wall[]): AIInput | null {
    let best: { t: number; c: Vector; dir: Vector } | null = null;
    for (const b of bullets) {
      if (b.ownerId === aiTank.id) continue;
      const p = b.pos.sub(aiTank.pos);
      const vv = b.vel.x * b.vel.x + b.vel.y * b.vel.y;
      const t = Math.max(0, Math.min(45, -(p.x * b.vel.x + p.y * b.vel.y) / vv));
      const c = p.add(b.vel.mult(t));
      if (c.mag() < 26 + b.radius && (!best || t < best.t)) best = { t, c, dir: b.vel.normalize() };
    }
    if (!best) return null;

    // Sideways = perpendicular to the bullet, away from where it would pass; ties pick the open side
    const perp = new Vector(-best.dir.y, best.dir.x);
    let sign = best.c.x * perp.x + best.c.y * perp.y > 0 ? -1 : 1;
    const open = (sg: number) => {
      const q = aiTank.pos.add(perp.mult(sg * 45));
      return q.x > 30 && q.x < Constants.GAME_WIDTH - 30 && q.y > 30 && q.y < Constants.GAME_HEIGHT - 30 &&
        !this.coverHit(walls, crates, q.x, q.y, 16);
    };
    if (!open(sign)) sign = -sign;
    return {
      movement: perp.mult(sign),
      shoot: false,
      chargeLevel: 0,
      targetAngle: undefined,
      dash: best.t < 14 && aiTank.dashCd === 0,
    };
  }

  private findBestPowerUp(aiTank: Tank, powerups: PowerUp[], playerTank: Tank): PowerUp | null {
    if (powerups.length === 0) return null;

    const searchRadius = this.difficulty === 'expert' ? 450 : this.difficulty === 'hard' ? 400 : this.difficulty === 'medium' ? 250 : 150;
    let best: PowerUp | null = null;
    let bestScore = -Infinity;

    for (const powerup of powerups) {
      if (powerup.spawnTimer > 0) continue; // still telegraphing
      const distance = aiTank.pos.distanceTo(powerup.pos);
      if (distance > searchRadius) continue;

      // Score based on type and need
      let score = 100 - distance;

      switch (powerup.type) {
        case 'HEALTH':
          score += (100 - aiTank.health) * 2;
          break;
        case 'SHIELD':
          if (aiTank.shieldTimer <= 0) score += 80;
          break;
        case 'SPEED':
          if (aiTank.speedTimer <= 0) score += 50;
          break;
        case 'SHOTGUN':
        case 'LASER':
        case 'SPREAD':
          if (aiTank.currentWeapon === 'NORMAL') score += 60;
          break;
        case 'BOUNCE':
          score += 20;
          break;
        case 'MINE':
          if (aiTank.mines === 0) score += 40;
          break;
        case 'CLOAK':
          score += 30;
          break;
      }

      // Penalty if player is closer
      const playerDist = playerTank.pos.distanceTo(powerup.pos);
      if (playerDist < distance) score -= 50;

      if (score > bestScore) {
        bestScore = score;
        best = powerup;
      }
    }

    return best;
  }

  private shouldCollectPowerUp(aiTank: Tank, powerup: PowerUp, playerTank: Tank): boolean {
    const distance = aiTank.pos.distanceTo(powerup.pos);
    const playerDist = playerTank.pos.distanceTo(powerup.pos);

    // Always collect health if low
    if (powerup.type === 'HEALTH' && aiTank.health < 50) return true;

    // Don't go for power-ups if player is much closer
    if (playerDist < distance * 0.5) return false;

    // Difficulty affects collection willingness
    switch (this.difficulty) {
      case 'easy':
        return distance < 100;
      case 'medium':
        return distance < 200 || (powerup.type === 'HEALTH' && aiTank.health < 70);
      case 'hard':
      case 'expert':
        return true;
    }
  }

  private collectPowerUp(
    aiTank: Tank,
    powerup: PowerUp,
    playerTank: Tank,
    walls: Wall[],
    crates: Wall[],
    hazards: Hazard[]
  ): AIInput {
    // Check if we can move directly
    if (this.canMoveDirectly(aiTank.pos, powerup.pos, walls, crates, hazards)) {
      const direction = powerup.pos.sub(aiTank.pos).normalize();
      const aimResult = this.aimingSystem.calculateAim(aiTank, playerTank, walls, crates);
      return {
        movement: direction,
        shoot: aimResult.shouldShoot && aimResult.confidence > 0.5,
        chargeLevel: 0,
        targetAngle: aimResult.targetAngle,
      };
    }

    // Otherwise use pathfinding
    const pathDir = this.followPath(aiTank.pos, powerup.pos, walls, crates, hazards);
    const aimResult = this.aimingSystem.calculateAim(aiTank, playerTank, walls, crates);

    return {
      movement: pathDir,
      shoot: aimResult.shouldShoot && aimResult.confidence > 0.5,
      chargeLevel: 0,
      targetAngle: aimResult.targetAngle,
    };
  }

  private combatBehavior(
    aiTank: Tank,
    playerTank: Tank,
    walls: Wall[],
    crates: Wall[],
    hazards: Hazard[]
  ): AIInput {
    const distance = aiTank.pos.distanceTo(playerTank.pos);
    const aimResult = this.aimingSystem.calculateAim(aiTank, playerTank, walls, crates);

    // Determine optimal range based on difficulty
    const sharp = this.difficulty === 'hard' || this.difficulty === 'expert';
    const optimalMin = sharp ? 150 : 200;
    const optimalMax = sharp ? 350 : 300;

    let movement = Vector.zero();

    // Positioning
    if (distance < optimalMin) {
      // Too close - back away
      if (this.canMoveDirectly(aiTank.pos, playerTank.pos, walls, crates, hazards)) {
        movement = aiTank.pos.sub(playerTank.pos).normalize();
      } else {
        // If stuck, try pathfinding away? Or just strafe?
        // Simple backup:
        movement = aiTank.pos.sub(playerTank.pos).normalize();
      }
    } else if (distance > optimalMax) {
      // Too far - move closer
      if (this.canMoveDirectly(aiTank.pos, playerTank.pos, walls, crates, hazards)) {
        movement = playerTank.pos.sub(aiTank.pos).normalize();
      } else {
        // Use pathfinding
        movement = this.followPath(aiTank.pos, playerTank.pos, walls, crates, hazards);
      }
    } else {
      // In optimal range - strafe
      if (this.difficulty !== 'easy') {
        const perpendicular = new Vector(
          -(playerTank.pos.y - aiTank.pos.y),
          playerTank.pos.x - aiTank.pos.x
        ).normalize();

        // Check if strafe is blocked
        const strafePos = aiTank.pos.add(perpendicular.mult(40));
        if (this.canMoveDirectly(aiTank.pos, strafePos, walls, crates, hazards)) {
          movement = perpendicular.mult(Math.sin(Date.now() / 500));
        } else {
          // Wall behind/beside, move towards center or player
          movement = playerTank.pos.sub(aiTank.pos).normalize();
        }
      }
    }

    // Check for charge shot
    let chargeLevel = 0;
    if (this.aimingSystem.shouldChargeShot(aiTank, playerTank)) {
      if (!this.isCharging) {
        this.isCharging = true;
        this.chargeStartTime = Date.now();
      }
      chargeLevel = Math.min((Date.now() - this.chargeStartTime) / 500, 1);

      if (chargeLevel >= 1) {
        this.isCharging = false;
        return { movement, shoot: true, chargeLevel: 1, targetAngle: aimResult.targetAngle };
      }
      return { movement, shoot: false, chargeLevel, targetAngle: aimResult.targetAngle };
    } else {
      this.isCharging = false;
    }

    return {
      movement,
      shoot: aimResult.shouldShoot,
      chargeLevel: 0,
      targetAngle: aimResult.targetAngle,
    };
  }

  // Convert AI input to virtual keyboard state
  getVirtualKeyState(input: AIInput, controls: { up: string; down: string; left: string; right: string; shoot: string; dash: string; mine: string }): { [key: string]: boolean } {
    const keys: { [key: string]: boolean } = {};
    const threshold = 0.3;

    if (input.movement.y < -threshold) keys[controls.up] = true;
    if (input.movement.y > threshold) keys[controls.down] = true;
    if (input.movement.x < -threshold) keys[controls.left] = true;
    if (input.movement.x > threshold) keys[controls.right] = true;
    if (input.shoot) keys[controls.shoot] = true;
    if (input.dash) keys[controls.dash] = true;
    if (input.dropMine) keys[controls.mine] = true;

    return keys;
  }

  /** Does a box of half-size r at (x,y) overlap any active wall or crate? (allocation-free) */
  private coverHit(walls: Wall[], crates: Wall[], x: number, y: number, r: number): boolean {
    for (let i = 0, n = walls.length + crates.length; i < n; i++) {
      const w = coverAt(walls, crates, i);
      if (w.active && x + r > w.x && x - r < w.x + w.w && y + r > w.y && y - r < w.y + w.h) return true;
    }
    return false;
  }

  private canMoveDirectly(from: Vector, to: Vector, walls: Wall[], crates: Wall[], hazards: Hazard[]): boolean {
    const direction = to.sub(from).normalize();
    const distance = from.distanceTo(to);
    const steps = Math.ceil(distance / 20); // Check every 20 pixels
    const tankRadius = 18; // Tank radius

    for (let i = 1; i < steps; i++) {
      const checkPos = from.add(direction.mult(i * 20));
      if (this.coverHit(walls, crates, checkPos.x, checkPos.y, tankRadius)) return false;
      for (const h of hazards) {
        if (checkPos.x + tankRadius > h.x && checkPos.x - tankRadius < h.x + h.w && checkPos.y + tankRadius > h.y && checkPos.y - tankRadius < h.y + h.h) return false;
      }
    }
    return true;
  }

  private followPath(start: Vector, end: Vector, walls: Wall[], crates: Wall[], hazards: Hazard[]): Vector {
    const now = Date.now();

    // Update path if needed
    if (this.currentPath.length === 0 ||
      this.pathIndex >= this.currentPath.length ||
      now - this.lastPathUpdateTime > this.pathUpdateInterval) {

      this.currentPath = this.pathFinding.findPath(start, end);
      this.pathIndex = 0;
      this.lastPathUpdateTime = now;
    }

    if (this.currentPath.length === 0) {
      // Fallback if no path found
      return end.sub(start).normalize();
    }

    // Path Smoothing: Check if we can skip the current node and go directly to the next one
    // Only check if we have a next node
    if (this.pathIndex + 1 < this.currentPath.length) {
      const nextNode = this.currentPath[this.pathIndex + 1];
      if (this.canMoveDirectly(start, nextNode, walls, crates, hazards)) {
        this.pathIndex++;
      }
    }

    // Get target node
    let targetNode = this.currentPath[this.pathIndex];

    // Check if we reached the node
    if (start.distanceTo(targetNode) < 20) {
      this.pathIndex++;
      if (this.pathIndex >= this.currentPath.length) {
        return Vector.zero();
      }
      targetNode = this.currentPath[this.pathIndex];
    }

    return targetNode.sub(start).normalize();
  }
}
