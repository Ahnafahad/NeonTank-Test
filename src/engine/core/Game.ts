// Main Game orchestrator (extracted from HTML game loop)
import { Logger } from '@/lib/logging/Logger';
import { Constants } from '../utils/Constants';
import { Tank, TankControls } from '../entities/Tank';
import { Bullet } from '../entities/Bullet';
import { PowerUp, PowerUpType } from '../entities/PowerUp';
import { Wall } from '../entities/Wall';
import { Hazard } from '../entities/Hazard';
import { Particle } from '../entities/Particle';
import { InputManager } from './InputManager';
import { TankAI, AIDifficulty } from '../ai';
import { NetworkManager } from '../multiplayer/NetworkManager';
import { GameRulesSystem } from '../systems/GameRulesSystem';
import { RenderSystem } from '../systems/RenderSystem';
import { EntitySystem } from '../systems/EntitySystem';
import type { GameStateSnapshot, SerializedTank } from '@/lib/socket/events';
import type { LANNetworkManager } from '../multiplayer/LANNetworkManager';
import { mulberry32 } from '../utils/seededRandom';
import { encodeSnapshot, type NetBullet, type NetInput, type NetSnapshot, type NetTank } from '../multiplayer/netcodec';

export type GameMode = 'local' | 'ai' | 'online' | 'lan';
export type GameState = 'menu' | 'playing' | 'paused' | 'gameover';

// Client-side prediction state
interface PredictedState {
  timestamp: number;
  sequenceNumber: number;
  position: { x: number; y: number };
  angle: number;
  velocity: { x: number; y: number };
  health: number;
  ammo: number;
  chargeLevel: number;
}

// Remote player interpolation state
interface RemotePlayerState {
  fromState: SerializedTank;
  toState: SerializedTank;
  startTime: number;
  duration: number;
}

// Server state buffer for interpolation
interface BufferedServerState {
  state: GameStateSnapshot;
  receivedTime: number;
}

export interface GameSettings {
  // Existing features
  charging: boolean;
  ammoSystem: boolean;
  powerUps: boolean;
  destructibleCrates: boolean;
  hazards: boolean;
  suddenDeath: boolean;
  bulletRicochet: boolean;
  recoil: boolean;
  particleEffects: boolean;
  soundEffects: boolean;

  // Visual effects
  bulletTrails: boolean;
  bulletTrailLength: number;
  screenShake: boolean;
  screenShakeIntensity: number;
  weather: string;
  particleDensity: number;
  damageNumbers: boolean;

  // Gameplay modification features
  friendlyFire: boolean;
  gameSpeed: number;
  unlimitedAmmo: boolean;
  lowGravity: boolean;
  maxBounces: number;
  startingHealth: number;
  powerupSpawnRate: number;
  mapVariant: string;

  // Game rules
  timeLimitEnabled: boolean;
  timeLimitSeconds: number;
  scoreLimitEnabled: boolean;
  scoreLimitValue: number;

  // UI features
  minimap: boolean;
  killcam: boolean;

  // Audio
  musicEnabled: boolean;
  musicVolume: number;
  sfxVolume: number;

  // Accessibility
  colorblindMode: string;

  // AI settings
  aiDifficulty: AIDifficulty;

  // Online multiplayer settings
  localPlayerControls?: 'wasd' | 'arrows'; // For online mode: which controls this client uses
}

export class Game {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private inputManager: InputManager;
  private tankAI: TankAI | null = null;
  private networkManager: NetworkManager | null = null;
  private lanNetworkManager: LANNetworkManager | null = null;
  private assignedTankId: number | null = null;
  private gameRulesSystem!: GameRulesSystem;
  private renderSystem: RenderSystem;
  private entitySystem: EntitySystem;

  // Game state
  public state: GameState = 'playing';
  private mode: GameMode;
  private settings: GameSettings;

  // Entities
  private p1!: Tank;
  private p2!: Tank;
  private bullets: Bullet[] = [];
  private powerups: PowerUp[] = [];
  private walls: Wall[] = [];
  private crates: Wall[] = [];
  private hazards: Hazard[] = [];
  private particles: Particle[] = [];

  // Scores
  private scores = { p1: 0, p2: 0 };

  // Timing
  private gameStartTime: number = 0;
  private lastPowerUpTime: number = 0;
  private suddenDeathActive: boolean = false;
  private suddenDeathInset: number = 0;
  private roundWinner: number | null = null;

  // Animation frame + fixed-timestep simulation (60 ticks/s regardless of display refresh)
  private animationFrameId: number | null = null;
  private lastFrameTime: number = 0;
  private accumulator = 0;
  private static readonly TICK_MS = 1000 / 60;
  private static readonly MAX_STEPS = 5; // cap catch-up ticks per frame (no spiral of death)
  private simTimeMs = 0; // simulated clock: advances exactly TICK_MS per tick
  private simTicks = 0;
  private rng: () => number;
  private seed = 0;
  private nextNetId = 1;
  private lastWinner: 1 | 2 | null = null;

  // P2P host: guest input queue (one consumed per tick)
  private guestQueue: { seq: number; input: NetInput }[] = [];
  private guestLast: NetInput = { mx: 0, my: 0, shoot: false, charge: 0 };
  private guestRecvSeq = 0; // newest seq received (u16)
  private guestAckSeq = 0; // last seq consumed by the sim (u16)
  private guestEmptyTicks = 0; // consecutive ticks with no new guest input

  // P2P guest: prediction, reconciliation, interpolation
  private inputSeq = 0;
  private ackSeq = 0;
  private pendingInputs: { seq: number; input: NetInput }[] = [];
  private recentInputs: NetInput[] = [];
  private snapBuf: { t: number; s: NetSnapshot }[] = [];
  private clockOffset: number | null = null; // local performance.now() minus host tick time (ms), smoothed
  private renderOffset = { x: 0, y: 0 }; // visual smoothing of reconciliation corrections
  private netBullets = new Map<number, Bullet>();
  private netPowerups = new Map<number, PowerUp>();
  private static readonly INTERP_DELAY_MS = 100;
  private static readonly SENTINEL_TIMER = 99999; // "effect active" for snapshot-driven flags

  // Client-side prediction & reconciliation
  private predictionHistory: PredictedState[] = [];
  private readonly MAX_PREDICTION_HISTORY = 60; // Keep last 60 states (1 second at 60fps)
  private remotePlayerState: RemotePlayerState | null = null;
  private serverStateBuffer: BufferedServerState[] = [];
  private readonly MIN_INTERPOLATION_DELAY = 15; // Minimum buffer (ms) - ~1 tick at 60Hz
  private readonly MAX_INTERPOLATION_DELAY = 50; // Maximum buffer (ms) - ~3 ticks at 60Hz
  private interpolationDelay = 20; // Dynamic interpolation delay (starts at 1.2 ticks at 60Hz), 0 for LAN
  private jitterSamples: number[] = []; // Track jitter over time
  private readonly MAX_JITTER_SAMPLES = 60; // 1 second at 60fps
  private lastStateReceivedTime = 0; // Track when states arrive
  private readonly MAX_BUFFER_SIZE = 10; // Keep last 10 server states
  private lastServerState: GameStateSnapshot | null = null;
  private readonly RECONCILIATION_THRESHOLD_SMOOTH = 5; // Smooth correction for small errors (pixels) - tighter for Valorant-level precision
  private readonly RECONCILIATION_THRESHOLD_SNAP = 200; // Instant snap only for major desync (pixels) - more forgiving to reduce rubber-banding
  // Dead reckoning
  private remotePlayerVelocity = { x: 0, y: 0 }; // Track remote player velocity
  private readonly MAX_EXTRAPOLATION_TIME = 100; // Max time to extrapolate (ms)

  constructor(
    canvas: HTMLCanvasElement,
    mode: GameMode = 'local',
    settings?: Partial<GameSettings>,
    networkManager?: NetworkManager,
    lanNetworkManager?: LANNetworkManager,
    seed?: number // shared match seed (P2P): same value on host and guest
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get 2D context');
    this.ctx = ctx;

    this.mode = mode;
    this.seed = seed ?? (Math.random() * 0x100000000) >>> 0;
    this.rng = mulberry32(this.seed);
    this.renderSystem = new RenderSystem();
    this.entitySystem = new EntitySystem();
    this.inputManager = new InputManager();

    // Default settings (all features enabled)
    this.settings = {
      charging: true,
      ammoSystem: true,
      powerUps: true,
      destructibleCrates: true,
      hazards: true,
      suddenDeath: true,
      bulletRicochet: true,
      recoil: true,
      particleEffects: true,
      soundEffects: false,
      bulletTrails: true,
      bulletTrailLength: 10,
      screenShake: true,
      screenShakeIntensity: 1.0,
      weather: 'none',
      particleDensity: 100,
      damageNumbers: true,
      friendlyFire: false,
      gameSpeed: 1.0,
      unlimitedAmmo: false,
      lowGravity: false,
      maxBounces: Constants.BULLET_MAX_BOUNCES,
      startingHealth: Constants.TANK_MAX_HEALTH,
      powerupSpawnRate: Constants.POWERUP_SPAWN_INTERVAL / 1000,
      mapVariant: 'classic',
      timeLimitEnabled: false,
      timeLimitSeconds: 120,
      scoreLimitEnabled: false,
      scoreLimitValue: 5,
      minimap: false,
      killcam: false,
      musicEnabled: false,
      musicVolume: 70,
      sfxVolume: 70,
      colorblindMode: 'none',
      aiDifficulty: 'medium',
      ...settings,
    };

    // Initialize AI if in AI mode
    if (this.mode === 'ai') {
      this.tankAI = new TankAI(this.settings.aiDifficulty);
    }

    // Setup network manager for online mode
    if (this.mode === 'online' && networkManager) {
      this.networkManager = networkManager;
      this.assignedTankId = networkManager.getAssignedTankId();
      this.setupNetworkCallbacks();
    }

    // Setup LAN network manager for LAN mode
    if (this.mode === 'lan' && lanNetworkManager) {
      this.lanNetworkManager = lanNetworkManager;
      this.assignedTankId = lanNetworkManager.getAssignedTankId();
      this.setupLANCallbacks();
    }

    this.initGame();

    if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
      (window as unknown as { __game?: Game }).__game = this;
    }
  }

  private initGame(): void {
    // Preserve externally managed backing size, or default to world dimensions
    if (!this.canvas.width || !this.canvas.height) {
      this.canvas.width = Constants.GAME_WIDTH;
      this.canvas.height = Constants.GAME_HEIGHT;
    }

    // Create map
    this.createMap();

    // Create players
    // Define control schemes
    const wasdControls: TankControls = {
      up: 'KeyW',
      down: 'KeyS',
      left: 'KeyA',
      right: 'KeyD',
      shoot: 'Space',
    };

    const arrowControls: TankControls = {
      up: 'ArrowUp',
      down: 'ArrowDown',
      left: 'ArrowLeft',
      right: 'ArrowRight',
      shoot: 'Enter',
    };

    // Assign controls based on mode and settings
    let p1Controls: TankControls;
    let p2Controls: TankControls;

    if (this.mode === 'online' && this.assignedTankId && this.settings.localPlayerControls) {
      // Online mode: assign based on user choice and tank assignment
      const localControls = this.settings.localPlayerControls === 'wasd' ? wasdControls : arrowControls;
      const remoteControls = this.settings.localPlayerControls === 'wasd' ? arrowControls : wasdControls;

      if (this.assignedTankId === 1) {
        p1Controls = localControls;  // Local player is red tank
        p2Controls = remoteControls; // Remote player is blue tank
      } else {
        p1Controls = remoteControls; // Remote player is red tank
        p2Controls = localControls;  // Local player is blue tank
      }
    } else {
      // Local/AI mode: default assignment
      p1Controls = wasdControls;
      p2Controls = arrowControls;
    }

    // P2P guest drives its own (blue) tank with WASD + Space on its own machine
    if (this.mode === 'lan' && this.lanNetworkManager && !this.lanNetworkManager.isHost()) {
      p2Controls = wasdControls;
    }

    this.p1 = new Tank(1, 100, 350, Constants.PLAYER1_COLOR, p1Controls);
    this.p2 = new Tank(2, 900, 350, Constants.PLAYER2_COLOR, p2Controls);

    // Mark P2 as AI-controlled if in AI mode
    if (this.mode === 'ai') {
      this.p2.isAIControlled = true;
    }

    this.gameStartTime = Date.now();
    this.suddenDeathActive = false;
    this.suddenDeathInset = 0;

    // Initialize game rules system (driven by the simulated clock, not the wall clock)
    this.gameRulesSystem = new GameRulesSystem(0, () => this.simTimeMs);
  }

  private createMap(): void {
    this.walls = [];
    this.crates = [];
    this.hazards = [];

    // In ONLINE mode, the server is authoritative for all entities
    // Client receives map data from server, don't create local copies with mismatched IDs
    // LAN mode works differently - host creates map locally, guest receives state from host
    if (this.mode === 'online') {
      return; // Server will send all entities with their IDs
    }

    // Static layout: identical on host and guest (the shared seed drives host-side randomness)
    // Static Walls
    this.walls.push(new Wall(450, 300, 100, 100)); // Center

    this.walls.push(new Wall(150, 100, 50, 150));
    this.walls.push(new Wall(800, 100, 50, 150));
    this.walls.push(new Wall(150, 450, 50, 150));
    this.walls.push(new Wall(800, 450, 50, 150));

    // Hazard Zones (if enabled)
    if (this.settings.hazards) {
      this.hazards.push(new Hazard(425, 50, 150, 100, 'RADIATION'));
      this.hazards.push(new Hazard(425, 550, 150, 100, 'RADIATION'));
    }

    // Destructible Crates (if enabled)
    if (this.settings.destructibleCrates) {
      this.crates.push(new Wall(250, 200, 40, 40, true));
      this.crates.push(new Wall(250, 460, 40, 40, true));
      this.crates.push(new Wall(710, 200, 40, 40, true));
      this.crates.push(new Wall(710, 460, 40, 40, true));
      this.crates.push(new Wall(450, 200, 100, 40, true));
      this.crates.push(new Wall(450, 460, 100, 40, true));
    }
  }

  private spawnPowerUp(): void {
    if (!this.settings.powerUps || this.powerups.length >= Constants.POWERUP_MAX_COUNT) return;

    const powerup = this.entitySystem.spawnPowerUp(this.walls, this.crates, this.hazards, this.rng);
    if (powerup) {
      powerup.netId = this.nextNetId++ & 0xffff;
      this.powerups.push(powerup);
    }
  }

  private createExplosion(x: number, y: number, color: string, count: number): void {
    if (!this.settings.particleEffects) return;

    const explosionParticles = this.entitySystem.createExplosion(x, y, color, count);
    this.particles.push(...explosionParticles);
  }

  private setupNetworkCallbacks(): void {
    if (!this.networkManager) return;

    this.networkManager.setCallbacks({
      onGameState: (state: GameStateSnapshot) => {
        this.applyServerState(state);
      },
      onRoundOver: (round, winner, scores) => {
        this.roundWinner = winner;
        // Force new object reference for React state comparison
        this.scores = {
          p1: scores.p1,
          p2: scores.p2
        };
      },
      onRoundStart: (roundNumber) => {
        this.roundWinner = null;
      },
    });
  }

  // ---------------------------------------------------------------------------------
  // P2P (mode 'lan'): host-authoritative. Host simulates everything and sends 30 Hz
  // snapshots; guest sends inputs, predicts its own tank, interpolates the rest.
  // ---------------------------------------------------------------------------------

  private setupLANCallbacks(): void {
    const net = this.lanNetworkManager;
    if (!net) return;

    if (net.isHost()) {
      net.setCallbacks({ onInputs: (latestSeq, inputs) => this.onGuestInputs(latestSeq, inputs) });
    } else {
      net.setCallbacks({
        onSnapshot: (s) => this.onSnapshot(s),
        onGameOver: (winner, scores) => {
          this.scores = { p1: scores.p1, p2: scores.p2 };
          this.lastWinner = winner;
          this.state = 'gameover';
          if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);
        },
      });
    }
  }

  private onGuestInputs(latestSeq: number, inputs: NetInput[]): void {
    const n = inputs.length;
    for (let i = 0; i < n; i++) {
      const seq = (latestSeq - (n - 1 - i)) & 0xffff;
      const ahead = (seq - this.guestRecvSeq) & 0xffff;
      if (ahead === 0 || ahead >= 0x8000) continue; // duplicate or older than what we have
      this.guestRecvSeq = seq;
      this.guestQueue.push({ seq, input: inputs[i] });
    }
  }

  /** Host: the guest input to use this tick (one queued input per tick). */
  private nextGuestKeys(): Record<string, boolean> {
    while (this.guestQueue.length > 3) this.guestQueue.shift(); // keep input latency bounded
    const next = this.guestQueue.shift();
    if (next) {
      this.guestLast = next.input; // queue empty -> repeat the last input...
      this.guestAckSeq = next.seq;
      this.guestEmptyTicks = 0;
    } else if (++this.guestEmptyTicks > 12) {
      this.guestLast = { mx: 0, my: 0, shoot: false, charge: 0 }; // ...but not forever (frozen/lagging guest)
    }
    const { mx, my, shoot } = this.guestLast;
    const c = this.p2.controls;
    const dz = Constants.INPUT_DEADZONE;
    const keys: Record<string, boolean> = {};
    if (mx > dz) keys[c.right] = true;
    else if (mx < -dz) keys[c.left] = true;
    if (my > dz) keys[c.down] = true;
    else if (my < -dz) keys[c.up] = true;
    if (shoot) keys[c.shoot] = true;
    return keys;
  }

  private pushBullets(list: Bullet[]): void {
    for (const b of list) b.netId = this.nextNetId++ & 0xffff;
    this.bullets.push(...list);
  }

  private static readonly POWERUP_TYPES: PowerUpType[] = ['HEALTH', 'SPEED', 'SHOTGUN', 'LASER', 'SHIELD'];

  private toNetTank(t: Tank): NetTank {
    return {
      x: t.pos.x, y: t.pos.y, rot: t.angle, vx: 0, vy: 0,
      health: t.health, ammo: t.ammo,
      charge: Math.min(1, t.chargeLevel / t.chargeThreshold),
      alive: !t.dead, shield: t.shieldTimer > 0, speed: t.speedTimer > 0,
      rapid: t.weaponTimer > 0, reloading: t.isReloading,
    };
  }

  /** Host: broadcast the authoritative state. `timeLeft` carries elapsed match seconds. */
  private sendSnapshot(): void {
    const bullets: NetBullet[] = this.bullets.map((b) => ({
      id: b.netId, x: b.pos.x, y: b.pos.y, vx: b.vel.x, vy: b.vel.y, owner: b.ownerId - 1,
    }));
    const snap: NetSnapshot = {
      tick: this.simTicks,
      ack: this.guestAckSeq,
      score1: this.scores.p1,
      score2: this.scores.p2,
      timeLeft: this.simTimeMs / 1000,
      tanks: [this.toNetTank(this.p1), this.toNetTank(this.p2)],
      bullets,
      powerups: this.powerups.map((p) => ({
        id: p.netId, type: Game.POWERUP_TYPES.indexOf(p.type), x: p.pos.x, y: p.pos.y,
      })),
      crates: this.crates.map((c, index) => ({ index, hp: c.active ? c.health : 0 })),
    };
    this.lanNetworkManager?.sendSnapshot(encodeSnapshot(snap));
  }

  private applyNetTank(tank: Tank, nt: NetTank, ownPose: boolean): void {
    const wasDead = tank.dead;
    tank.health = nt.health;
    tank.dead = !nt.alive;
    tank.ammo = nt.ammo;
    tank.chargeLevel = nt.charge * tank.chargeThreshold;
    tank.isCharging = nt.charge > 0;
    tank.shieldTimer = nt.shield ? Game.SENTINEL_TIMER : 0;
    tank.speedTimer = nt.speed ? Game.SENTINEL_TIMER : 0;
    tank.weaponTimer = nt.rapid ? Game.SENTINEL_TIMER : 0;
    tank.currentWeapon = nt.rapid ? 'SHOTGUN' : 'NORMAL'; // snapshot has no weapon type
    if (nt.reloading && !tank.isReloading) tank.reloadTimer = tank.reloadDuration;
    tank.isReloading = nt.reloading;
    if (ownPose) {
      tank.pos.x = nt.x;
      tank.pos.y = nt.y;
      tank.angle = nt.rot;
    }
    if (!wasDead && tank.dead) this.createExplosion(nt.x, nt.y, tank.color, 50);
  }

  /** Guest: same movement step the host uses (no shooting; the host spawns bullets). */
  private predictMove(input: NetInput): void {
    const dz = Constants.INPUT_DEADZONE;
    const mx = input.mx > dz ? 1 : input.mx < -dz ? -1 : 0;
    const my = input.my > dz ? 1 : input.my < -dz ? -1 : 0;
    this.p2.applyMovement(mx, my, this.walls, this.crates, this.p1);
  }

  /** Guest: a snapshot arrived. Reconcile own tank, buffer the rest for interpolation. */
  private onSnapshot(s: NetSnapshot): void {
    if (this.state !== 'playing') return;
    const last = this.snapBuf[this.snapBuf.length - 1];
    if (last && ((s.tick - last.s.tick) | 0) <= 0) return; // stale or duplicate (unordered channel)

    // Timestamp by the host's tick, not by arrival: network jitter then can't clump the snapshots.
    const hostMs = s.tick * Game.TICK_MS;
    const sample = performance.now() - hostMs;
    this.clockOffset = this.clockOffset === null || sample < this.clockOffset
      ? sample // the fastest packet is the best clock estimate
      : this.clockOffset + (sample - this.clockOffset) * 0.02; // drift slowly upward
    this.snapBuf.push({ t: hostMs + this.clockOffset, s });
    if (this.snapBuf.length > 20) this.snapBuf.shift();

    // Unwrap the u16 ack into our monotonically increasing seq space
    const d = (s.ack - (this.ackSeq & 0xffff)) & 0xffff;
    if (d < 0x8000) this.ackSeq += d;

    // Reconcile: authoritative pose, then replay inputs the host hasn't consumed yet
    const me = this.p2;
    const shownX = me.pos.x + this.renderOffset.x;
    const shownY = me.pos.y + this.renderOffset.y;
    this.applyNetTank(me, s.tanks[1], true);
    while (this.pendingInputs.length && this.pendingInputs[0].seq <= this.ackSeq) this.pendingInputs.shift();
    if (!me.dead) for (const p of this.pendingInputs) this.predictMove(p.input);
    this.renderOffset.x = shownX - me.pos.x;
    this.renderOffset.y = shownY - me.pos.y;
    if (Math.hypot(this.renderOffset.x, this.renderOffset.y) > 120) this.renderOffset = { x: 0, y: 0 };

    this.applyNetTank(this.p1, s.tanks[0], false);
    this.scores = { p1: s.score1, p2: s.score2 };
    this.simTimeMs = s.timeLeft * 1000;
    for (const c of s.crates) {
      const crate = this.crates[c.index];
      if (crate) {
        crate.health = c.hp;
        crate.active = c.hp > 0;
      }
    }
  }

  /** Guest: draw remote tank, bullets and power-ups ~100 ms in the past, between snapshots. */
  private interpolateWorld(now: number): void {
    const buf = this.snapBuf;
    const n = buf.length;
    if (!n) return;
    const rt = now - Game.INTERP_DELAY_MS;
    let a = buf[0];
    let b = buf[0];
    if (rt >= buf[n - 1].t) {
      a = b = buf[n - 1];
    } else if (rt > buf[0].t) {
      for (let i = 0; i < n - 1; i++) {
        if (buf[i + 1].t >= rt) {
          a = buf[i];
          b = buf[i + 1];
          break;
        }
      }
    }
    const k = a === b || b.t <= a.t ? 1 : (rt - a.t) / (b.t - a.t);

    const ra = a.s.tanks[0];
    const rb = b.s.tanks[0];
    this.p1.pos.x = this.lerp(ra.x, rb.x, k);
    this.p1.pos.y = this.lerp(ra.y, rb.y, k);
    this.p1.angle = this.lerpAngle(ra.rot, rb.rot, k);

    const before = new Map(a.s.bullets.map((x) => [x.id, x]));
    const seen = new Set<number>();
    const bullets: Bullet[] = [];
    for (const nb of b.s.bullets) {
      const pa = before.get(nb.id);
      const x = pa ? this.lerp(pa.x, nb.x, k) : nb.x;
      const y = pa ? this.lerp(pa.y, nb.y, k) : nb.y;
      let bullet = this.netBullets.get(nb.id);
      if (!bullet) {
        const speed = Math.hypot(nb.vx, nb.vy); // bullet type is implied by its speed
        const type = speed >= Constants.LASER_SPEED - 0.5 ? 'LASER' : speed >= Constants.CHARGE_BULLET_SPEED - 0.5 ? 'CHARGE' : 'NORMAL';
        bullet = new Bullet(
          x, y, Math.atan2(nb.vy, nb.vx),
          nb.owner === 0 ? Constants.PLAYER1_COLOR : Constants.PLAYER2_COLOR,
          nb.owner + 1, type
        );
        this.netBullets.set(nb.id, bullet);
      }
      bullet.pos.x = x;
      bullet.pos.y = y;
      seen.add(nb.id);
      bullets.push(bullet);
    }
    for (const [id, bullet] of this.netBullets) {
      if (!seen.has(id)) {
        this.createExplosion(bullet.pos.x, bullet.pos.y, bullet.color, 5);
        this.netBullets.delete(id);
      }
    }
    this.bullets = bullets;

    const powerups: PowerUp[] = [];
    const livePu = new Set<number>();
    for (const np of b.s.powerups) {
      let pu = this.netPowerups.get(np.id);
      if (!pu) {
        pu = new PowerUp(np.x, np.y, Game.POWERUP_TYPES[np.type] ?? 'HEALTH', `net-${np.id}`);
        this.netPowerups.set(np.id, pu);
      }
      livePu.add(np.id);
      powerups.push(pu);
    }
    for (const id of this.netPowerups.keys()) if (!livePu.has(id)) this.netPowerups.delete(id);
    this.powerups = powerups;
  }

  private updateGuest(keys: Record<string, boolean>): void {
    const c = this.p2.controls;
    const input: NetInput = {
      mx: (keys[c.right] ? 1 : 0) - (keys[c.left] ? 1 : 0),
      my: (keys[c.down] ? 1 : 0) - (keys[c.up] ? 1 : 0),
      shoot: !!keys[c.shoot],
      charge: 0,
    };
    const seq = ++this.inputSeq;
    this.pendingInputs.push({ seq, input });
    if (this.pendingInputs.length > 120) this.pendingInputs.shift();
    this.recentInputs.push(input);
    if (this.recentInputs.length > 4) this.recentInputs.shift();
    this.lanNetworkManager?.sendInputs(seq & 0xffff, this.recentInputs);

    if (!this.p2.dead) this.predictMove(input);

    // Reconciliation corrections fade out over ~100 ms instead of snapping
    this.renderOffset.x *= 0.85;
    this.renderOffset.y *= 0.85;
    if (Math.abs(this.renderOffset.x) < 0.01 && Math.abs(this.renderOffset.y) < 0.01) this.renderOffset = { x: 0, y: 0 };

    // Reload bar runs locally between snapshots
    for (const t of [this.p1, this.p2]) if (t.isReloading && t.reloadTimer > 0) t.reloadTimer--;

    const sd = this.gameRulesSystem.updateSuddenDeath(this.settings, this.settings.gameSpeed);
    this.suddenDeathActive = sd.active;
    this.suddenDeathInset = sd.inset;

    for (const p of this.powerups) p.update();
    for (let i = this.particles.length - 1; i >= 0; i--) {
      this.particles[i].update();
      if (this.particles[i].isDead()) this.particles.splice(i, 1);
    }
  }

  private applyServerState(state: GameStateSnapshot): void {
    const now = Date.now();

    // Track jitter for adaptive buffer
    if (this.lastStateReceivedTime > 0) {
      const timeSinceLastState = now - this.lastStateReceivedTime;
      this.jitterSamples.push(timeSinceLastState);

      // Keep only recent samples
      if (this.jitterSamples.length > this.MAX_JITTER_SAMPLES) {
        this.jitterSamples.shift();
      }

      // Update adaptive interpolation delay
      this.updateInterpolationDelay();
    }
    this.lastStateReceivedTime = now;

    // Buffer the server state for interpolation
    this.serverStateBuffer.push({
      state: state,
      receivedTime: now,
    });

    // Keep buffer size manageable
    if (this.serverStateBuffer.length > this.MAX_BUFFER_SIZE) {
      this.serverStateBuffer.shift();
    }

    this.lastServerState = state;

    // Apply non-player game state first (bullets, powerups, walls, etc.)
    this.applyNonPlayerGameState(state);

    // Reconcile local player prediction with server state
    if (this.mode === 'online' && this.assignedTankId) {
      this.reconcileWithServer(state);
    }

    // Update remote player with interpolation
    this.updateRemotePlayerInterpolation(state);
  }

  private applyNonPlayerGameState(state: GameStateSnapshot): void {
    // Merge delta state with last full state
    const mergedState = this.mergeDeltaState(state, this.lastServerState);

    // VFX: Detect removed bullets from server state to trigger explosions
    if (state.removedBullets && state.removedBullets.length > 0) {
      for (const bulletId of state.removedBullets) {
        const bullet = this.bullets.find(b => b.id === bulletId);
        if (bullet) {
          this.createExplosion(bullet.pos.x, bullet.pos.y, bullet.color, 5);
        }
      }
    } else if (this.lastServerState) {
      // Fallback: compare full states if no removedBullets provided
      const currentBulletIds = new Set(mergedState.bullets.map(b => b.id));
      for (const prevBullet of this.lastServerState.bullets) {
        if (!currentBulletIds.has(prevBullet.id)) {
          this.createExplosion(prevBullet.x, prevBullet.y, prevBullet.color, 5);
        }
      }
    }

    // Apply bullet states - reuse existing instances to preserve trails
    const existingBullets = new Map<string, Bullet>();
    const predictedBullets: Bullet[] = [];

    this.bullets.forEach(b => {
      if (b.isPredicted) {
        predictedBullets.push(b);
      } else {
        existingBullets.set(b.id, b);
      }
    });

    this.bullets = mergedState.bullets.map((bulletData) => {
      let bullet = existingBullets.get(bulletData.id);

      if (bullet) {
        // Update existing bullet
        bullet.pos.x = bulletData.x;
        bullet.pos.y = bulletData.y;
        bullet.vel.x = bulletData.velX;
        bullet.vel.y = bulletData.velY;
        bullet.bounces = bulletData.bounces;
        bullet.active = true; // Ensure active
      } else {
        // Try to match with predicted bullet (same owner, close position)
        const matchedPredicted = predictedBullets.find(pb =>
          pb.ownerId === bulletData.ownerId &&
          Math.abs(pb.pos.x - bulletData.x) < 50 &&
          Math.abs(pb.pos.y - bulletData.y) < 50
        );

        if (matchedPredicted) {
          // Reuse predicted bullet, just update to server authority
          bullet = matchedPredicted;
          bullet.id = bulletData.id; // Use server ID
          bullet.isPredicted = false; // No longer predicted
          bullet.predictionId = undefined;
          // Smooth blend to server position (90% server, 10% predicted)
          bullet.pos.x = bulletData.x * 0.9 + bullet.pos.x * 0.1;
          bullet.pos.y = bulletData.y * 0.9 + bullet.pos.y * 0.1;
          bullet.vel.x = bulletData.velX;
          bullet.vel.y = bulletData.velY;
          bullet.bounces = bulletData.bounces;
          // Remove from predicted list
          const idx = predictedBullets.indexOf(matchedPredicted);
          if (idx !== -1) predictedBullets.splice(idx, 1);
        } else {
          // Create new bullet
          const angle = Math.atan2(bulletData.velY, bulletData.velX);
          bullet = new Bullet(
            bulletData.x,
            bulletData.y,
            angle,
            bulletData.color,
            bulletData.ownerId,
            bulletData.type
          );
          // Important: Sync ID and Velocity exactly
          bullet.id = bulletData.id;
          bullet.vel.x = bulletData.velX;
          bullet.vel.y = bulletData.velY;
          bullet.bounces = bulletData.bounces;
        }
      }
      return bullet;
    });

    // Remove any remaining predicted bullets that weren't matched
    // (likely server rejected them or they already hit something)
    // Keep them for a short while in case of packet loss
    for (const pb of predictedBullets) {
      const age = Date.now() - (parseInt(pb.predictionId?.split('-')[1] || '0'));
      if (age < 500) { // Keep for 500ms
        this.bullets.push(pb);
      }
    }

    // Apply powerup states - reuse existing instances to prevent blinking
    const existingPowerups = new Map<string, PowerUp>();
    this.powerups.forEach(p => existingPowerups.set(p.id, p));

    this.powerups = mergedState.powerups
      .filter((p) => p.active)
      .map((powerupData) => {
        let powerup = existingPowerups.get(powerupData.id);

        if (powerup) {
          // Update existing powerup (position shouldn't change, but update type if needed)
          powerup.type = powerupData.type;
        } else {
          // Create new powerup with server's ID
          powerup = new PowerUp(powerupData.x, powerupData.y, powerupData.type, powerupData.id);
        }
        return powerup;
      });

    // Apply wall states (crates can be destroyed) - reuse existing instances to prevent blinking
    const existingCrates = new Map<string, Wall>();
    this.crates.forEach(c => existingCrates.set(c.id, c));

    const updatedCrates: Wall[] = [];
    for (const wallData of mergedState.walls) {
      if (wallData.destructible && wallData.active) {
        let crate = existingCrates.get(wallData.id);

        if (crate) {
          // Update existing crate health
          if (wallData.health !== undefined) {
            crate.health = wallData.health;
          }
        } else {
          // Create new crate with server's ID
          crate = new Wall(wallData.x, wallData.y, wallData.w, wallData.h, true, wallData.id);
          if (wallData.health !== undefined) {
            crate.health = wallData.health;
          }
        }
        updatedCrates.push(crate);
      }
    }

    this.crates = updatedCrates;

    // Apply scores - create new object to ensure React detects change
    if (mergedState.scores) {
      // Force new object reference for React state comparison
      this.scores = {
        p1: mergedState.scores.p1,
        p2: mergedState.scores.p2
      };
    }

    // Apply sudden death state
    this.suddenDeathActive = mergedState.suddenDeath;
    this.suddenDeathInset = mergedState.suddenDeathInset;

    // Update game start time to match server game time (server sends in seconds, convert to ms)
    this.gameStartTime = Date.now() - (mergedState.gameTime * 1000);
  }

  private mergeDeltaState(
    deltaState: GameStateSnapshot,
    lastFullState: GameStateSnapshot | null
  ): GameStateSnapshot {
    // If not a delta or no previous state, return as-is
    if (!deltaState.isDelta || !lastFullState) {
      return deltaState;
    }

    // Merge delta with last full state
    const merged: GameStateSnapshot = {
      ...deltaState,
      tanks: [...lastFullState.tanks],
      bullets: [...lastFullState.bullets],
      powerups: [...lastFullState.powerups],
      walls: [...lastFullState.walls],
      hazards: [...lastFullState.hazards],
    };

    // Update tanks with delta changes
    for (const deltaTank of deltaState.tanks) {
      const index = merged.tanks.findIndex((t) => t.id === deltaTank.id);
      if (index >= 0) {
        merged.tanks[index] = deltaTank;
      } else {
        merged.tanks.push(deltaTank);
      }
    }

    // Update bullets with delta changes
    // First, remove bullets marked as removed
    if (deltaState.removedBullets && deltaState.removedBullets.length > 0) {
      const removedSet = new Set(deltaState.removedBullets);
      merged.bullets = merged.bullets.filter((b) => !removedSet.has(b.id));
    }

    // Then, add/update bullets from delta
    for (const deltaBullet of deltaState.bullets) {
      const index = merged.bullets.findIndex((b) => b.id === deltaBullet.id);
      if (index >= 0) {
        merged.bullets[index] = deltaBullet;
      } else {
        merged.bullets.push(deltaBullet);
      }
    }

    // Update powerups with delta changes
    for (const deltaPowerup of deltaState.powerups) {
      const index = merged.powerups.findIndex((p) => p.id === deltaPowerup.id);
      if (index >= 0) {
        merged.powerups[index] = deltaPowerup;
      } else {
        merged.powerups.push(deltaPowerup);
      }
    }

    // Update walls with delta changes
    for (const deltaWall of deltaState.walls) {
      const index = merged.walls.findIndex((w) => w.id === deltaWall.id);
      if (index >= 0) {
        merged.walls[index] = deltaWall;
      } else {
        merged.walls.push(deltaWall);
      }
    }

    return merged;
  }

  private reconcileWithServer(serverState: GameStateSnapshot): void {
    if (!this.assignedTankId || !this.networkManager) return;

    const localTank = this.assignedTankId === 1 ? this.p1 : this.p2;
    const serverTank = serverState.tanks.find((t) => t.id === this.assignedTankId);

    if (!serverTank) return;

    // Get the last processed input sequence from server
    const playerId = this.networkManager.getPlayerId();
    const lastProcessedSeq = serverState.lastProcessedInput[playerId] || 0;

    // Remove processed predictions from history
    this.predictionHistory = this.predictionHistory.filter(
      (p) => p.sequenceNumber > lastProcessedSeq
    );

    // Check for prediction error (mismatch between client and server)
    const positionError = Math.sqrt(
      Math.pow(localTank.pos.x - serverTank.x, 2) + Math.pow(localTank.pos.y - serverTank.y, 2)
    );

    // Hybrid reconciliation based on error magnitude
    if (positionError > this.RECONCILIATION_THRESHOLD_SNAP) {
      // Large error - instant snap + replay to prevent major desync
      Logger.debug(`[Reconciliation] SNAP: error=${positionError.toFixed(2)}px`);

      // Reset to server state
      localTank.pos.x = serverTank.x;
      localTank.pos.y = serverTank.y;
      localTank.angle = serverTank.angle;
      localTank.health = serverTank.health;
      localTank.ammo = serverTank.ammo;
      localTank.chargeLevel = serverTank.chargeLevel;
      localTank.isCharging = serverTank.isCharging;
      localTank.currentWeapon = serverTank.currentWeapon;
      localTank.speedTimer = serverTank.speedTimer;
      localTank.shieldTimer = serverTank.shieldTimer;
      localTank.weaponTimer = serverTank.weaponTimer;
      localTank.isReloading = serverTank.isReloading;
      if (serverTank.isReloading && serverTank.reloadProgress !== undefined) {
        localTank.reloadTimer = localTank.reloadDuration * (1 - serverTank.reloadProgress);
      }
      localTank.dead = serverTank.dead;

      // Replay unprocessed inputs on top of server state
      this.replayPredictions();
    } else if (positionError > this.RECONCILIATION_THRESHOLD_SMOOTH) {
      // Small error - smooth correction without replay
      Logger.debug(`[Reconciliation] SMOOTH: error=${positionError.toFixed(2)}px`);

      const alpha = 0.15; // 15% correction per frame - smooth over ~7 frames (100ms at 60fps) to eliminate rubber-banding
      localTank.pos.x += (serverTank.x - localTank.pos.x) * alpha;
      localTank.pos.y += (serverTank.y - localTank.pos.y) * alpha;

      // Smooth angle correction
      const angleDiff = serverTank.angle - localTank.angle;
      const normalizedDiff = Math.atan2(Math.sin(angleDiff), Math.cos(angleDiff));
      localTank.angle += normalizedDiff * alpha;

      // Update non-predicted properties
      localTank.health = serverTank.health;
      localTank.ammo = serverTank.ammo;
      localTank.currentWeapon = serverTank.currentWeapon;
      localTank.speedTimer = serverTank.speedTimer;
      localTank.shieldTimer = serverTank.shieldTimer;
      localTank.weaponTimer = serverTank.weaponTimer;
      localTank.isReloading = serverTank.isReloading;
      if (serverTank.isReloading && serverTank.reloadProgress !== undefined) {
        localTank.reloadTimer = localTank.reloadDuration * (1 - serverTank.reloadProgress);
      }
      localTank.dead = serverTank.dead;

      // Don't replay predictions for small corrections
    } else {
      // Error < 10px - no position correction needed
      // Just update non-predicted properties
      localTank.health = serverTank.health;
      localTank.ammo = serverTank.ammo;
      localTank.currentWeapon = serverTank.currentWeapon;
      localTank.speedTimer = serverTank.speedTimer;
      localTank.shieldTimer = serverTank.shieldTimer;
      localTank.weaponTimer = serverTank.weaponTimer;
      localTank.isReloading = serverTank.isReloading;
      if (serverTank.isReloading && serverTank.reloadProgress !== undefined) {
        localTank.reloadTimer = localTank.reloadDuration * (1 - serverTank.reloadProgress);
      }
      localTank.dead = serverTank.dead;
    }
  }

  private replayPredictions(): void {
    if (!this.assignedTankId || !this.networkManager) return;

    const localTank = this.assignedTankId === 1 ? this.p1 : this.p2;
    const remoteTank = this.assignedTankId === 1 ? this.p2 : this.p1;
    const pendingInputs = this.networkManager.getPendingInputs();

    // Replay each pending input to bring local state up to date
    for (const input of pendingInputs) {
      const keys = this.convertInputToKeys(input);

      // Simulate one update step with this input
      localTank.update(
        keys,
        this.walls,
        this.crates,
        this.hazards,
        remoteTank,
        this.suddenDeathActive,
        this.suddenDeathInset,
        this.settings,
        1.0
      );
    }
  }

  private convertInputToKeys(input: any): Record<string, boolean> {
    if (!this.assignedTankId) return {};

    const localTank = this.assignedTankId === 1 ? this.p1 : this.p2;
    const keys: Record<string, boolean> = {};

    // Convert movement vector to key presses
    if (input.movement.y < 0) keys[localTank.controls.up] = true;
    if (input.movement.y > 0) keys[localTank.controls.down] = true;
    if (input.movement.x < 0) keys[localTank.controls.left] = true;
    if (input.movement.x > 0) keys[localTank.controls.right] = true;
    if (input.shoot) keys[localTank.controls.shoot] = true;

    return keys;
  }

  private savePredictedState(sequenceNumber: number): void {
    if (!this.assignedTankId) return;

    const localTank = this.assignedTankId === 1 ? this.p1 : this.p2;

    const state: PredictedState = {
      timestamp: Date.now(),
      sequenceNumber,
      position: { x: localTank.pos.x, y: localTank.pos.y },
      angle: localTank.angle,
      velocity: { x: 0, y: 0 },
      health: localTank.health,
      ammo: localTank.ammo,
      chargeLevel: localTank.chargeLevel,
    };

    this.predictionHistory.push(state);

    // Limit history size
    if (this.predictionHistory.length > this.MAX_PREDICTION_HISTORY) {
      this.predictionHistory.shift();
    }
  }

  private updateInterpolationDelay(): void {
    if (this.jitterSamples.length < 10) return; // Need enough samples

    // Calculate average jitter (time between state updates)
    const avgJitter = this.jitterSamples.reduce((a, b) => a + b, 0) / this.jitterSamples.length;

    // Get server tick rate from last state (default 60Hz if not available)
    const serverTickRate = this.lastServerState?.tickRate || 60;
    const tickPeriod = 1000 / serverTickRate; // Time per tick in ms

    // ADAPTIVE INTERPOLATION STRATEGY (Valorant-inspired):
    // Good network (low jitter < 5ms): ZERO interpolation - instant state application
    // Decent network (5-15ms jitter): Minimal interpolation - half a tick
    // Bad network (>15ms jitter): Full interpolation + extrapolation

    if (avgJitter < 5) {
      // Perfect network - instant apply like Valorant
      this.interpolationDelay = 0;
    } else if (avgJitter < 15) {
      // Slight jitter - minimal buffer (half a tick for safety)
      this.interpolationDelay = tickPeriod * 0.5;
    } else {
      // High jitter - use adaptive buffer
      const targetDelay = Math.min(
        this.MAX_INTERPOLATION_DELAY,
        Math.max(this.MIN_INTERPOLATION_DELAY, tickPeriod * 1.5 + avgJitter)
      );
      // Smooth transition
      const alpha = 0.1;
      this.interpolationDelay = this.interpolationDelay * (1 - alpha) + targetDelay * alpha;
    }
  }

  private updateRemotePlayerInterpolation(serverState: GameStateSnapshot): void {
    if (!this.assignedTankId) return;

    const remoteTankId = this.assignedTankId === 1 ? 2 : 1;
    const serverRemoteTank = serverState.tanks.find((t) => t.id === remoteTankId);

    if (!serverRemoteTank) return;

    // Use adaptive interpolation buffer to smooth out remote player movement
    const renderTime = Date.now() - this.interpolationDelay;

    // Find two states to interpolate between
    let fromState: BufferedServerState | null = null;
    let toState: BufferedServerState | null = null;

    for (let i = 0; i < this.serverStateBuffer.length - 1; i++) {
      const current = this.serverStateBuffer[i];
      const next = this.serverStateBuffer[i + 1];

      if (current.receivedTime <= renderTime && next.receivedTime >= renderTime) {
        fromState = current;
        toState = next;
        break;
      }
    }

    // If we have states to interpolate between, use them
    if (fromState && toState) {
      const fromTank = fromState.state.tanks.find((t) => t.id === remoteTankId);
      const toTank = toState.state.tanks.find((t) => t.id === remoteTankId);

      if (fromTank && toTank) {
        const totalDuration = toState.receivedTime - fromState.receivedTime;
        const elapsed = renderTime - fromState.receivedTime;
        const t = Math.min(1, Math.max(0, elapsed / totalDuration));

        // Interpolate position and angle
        const remoteTank = remoteTankId === 1 ? this.p1 : this.p2;
        remoteTank.pos.x = this.lerp(fromTank.x, toTank.x, t);
        remoteTank.pos.y = this.lerp(fromTank.y, toTank.y, t);
        // Don't interpolate angle - snap it to prevent visual desync with bullets
        remoteTank.angle = toTank.angle;
        remoteTank.health = toTank.health;
        remoteTank.ammo = toTank.ammo;
        remoteTank.chargeLevel = toTank.chargeLevel;
        remoteTank.isCharging = toTank.isCharging;
        remoteTank.currentWeapon = toTank.currentWeapon;
        remoteTank.speedTimer = toTank.speedTimer;
        remoteTank.shieldTimer = toTank.shieldTimer;
        remoteTank.weaponTimer = toTank.weaponTimer;
        remoteTank.isReloading = toTank.isReloading;
        if (toTank.isReloading && toTank.reloadProgress !== undefined) {
          remoteTank.reloadTimer = remoteTank.reloadDuration * (1 - toTank.reloadProgress);
        }
        remoteTank.dead = toTank.dead;

        // Update velocity for dead reckoning
        const deltaTime = toState.receivedTime - fromState.receivedTime;
        if (deltaTime > 0) {
          this.remotePlayerVelocity.x = (toTank.x - fromTank.x) / deltaTime * 1000; // pixels/sec
          this.remotePlayerVelocity.y = (toTank.y - fromTank.y) / deltaTime * 1000;
        }

        return;
      }
    }

    // Fallback: No interpolation buffer available
    // Use dead reckoning if packet loss detected
    const remoteTank = remoteTankId === 1 ? this.p1 : this.p2;
    const timeSinceLastUpdate = Date.now() - this.lastStateReceivedTime;

    if (timeSinceLastUpdate < this.MAX_EXTRAPOLATION_TIME && this.lastServerState) {
      // Extrapolate position using last known velocity
      const lastRemoteTank = this.lastServerState.tanks.find((t) => t.id === remoteTankId);
      if (lastRemoteTank) {
        const dt = timeSinceLastUpdate / 1000; // Convert to seconds
        let extrapolatedX = lastRemoteTank.x + this.remotePlayerVelocity.x * dt;
        let extrapolatedY = lastRemoteTank.y + this.remotePlayerVelocity.y * dt;

        // Clamp to map bounds
        extrapolatedX = Math.max(20, Math.min(Constants.GAME_WIDTH - 20, extrapolatedX));
        extrapolatedY = Math.max(20, Math.min(Constants.GAME_HEIGHT - 20, extrapolatedY));

        remoteTank.pos.x = extrapolatedX;
        remoteTank.pos.y = extrapolatedY;
        // Keep other properties from last known state
        return;
      }
    }

    // Final fallback: use latest server state directly
    remoteTank.pos.x = serverRemoteTank.x;
    remoteTank.pos.y = serverRemoteTank.y;
    remoteTank.angle = serverRemoteTank.angle;
    remoteTank.health = serverRemoteTank.health;
    remoteTank.ammo = serverRemoteTank.ammo;
    remoteTank.chargeLevel = serverRemoteTank.chargeLevel;
    remoteTank.isCharging = serverRemoteTank.isCharging;
    remoteTank.currentWeapon = serverRemoteTank.currentWeapon;
    remoteTank.speedTimer = serverRemoteTank.speedTimer;
    remoteTank.shieldTimer = serverRemoteTank.shieldTimer;
    remoteTank.weaponTimer = serverRemoteTank.weaponTimer;
    remoteTank.isReloading = serverRemoteTank.isReloading;
    if (serverRemoteTank.isReloading && serverRemoteTank.reloadProgress !== undefined) {
      remoteTank.reloadTimer = remoteTank.reloadDuration * (1 - serverRemoteTank.reloadProgress);
    }
    remoteTank.dead = serverRemoteTank.dead;

    // Reset velocity if directly snapping to server state
    this.remotePlayerVelocity.x = 0;
    this.remotePlayerVelocity.y = 0;
  }

  // Linear interpolation helper
  private lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
  }

  // Angle interpolation (handles wraparound)
  private lerpAngle(a: number, b: number, t: number): number {
    let diff = b - a;
    while (diff < -Math.PI) diff += Math.PI * 2;
    while (diff > Math.PI) diff -= Math.PI * 2;
    return a + diff * t;
  }

  private update(deltaMultiplier: number = 1.0): void {
    if (this.state !== 'playing') return;

    this.simTicks++;
    this.simTimeMs += Game.TICK_MS;
    const keys = this.inputManager.getKeyboardState();

    // Handle online mode with client-side prediction
    if (this.mode === 'online' && this.networkManager && this.assignedTankId) {
      // Calculate movement vector from keyboard state
      const localTank = this.assignedTankId === 1 ? this.p1 : this.p2;
      const remoteTank = this.assignedTankId === 1 ? this.p2 : this.p1;
      const controls = localTank.controls;

      const movement = {
        x: (keys[controls.right] ? 1 : 0) - (keys[controls.left] ? 1 : 0),
        y: (keys[controls.down] ? 1 : 0) - (keys[controls.up] ? 1 : 0),
      };

      const shoot = keys[controls.shoot] || false;
      const chargeLevel = localTank.chargeLevel || 0;

      // Send input to server
      this.networkManager.sendInput(movement, shoot, chargeLevel);

      // CLIENT-SIDE PREDICTION: Apply local input immediately for instant feedback
      const localKeys: Record<string, boolean> = {};
      if (movement.y < 0) localKeys[controls.up] = true;
      if (movement.y > 0) localKeys[controls.down] = true;
      if (movement.x < 0) localKeys[controls.left] = true;
      if (movement.x > 0) localKeys[controls.right] = true;
      if (shoot) localKeys[controls.shoot] = true;

      // Update local player immediately (prediction)
      const newBullets = localTank.update(
        localKeys,
        this.walls,
        this.crates,
        this.hazards,
        remoteTank,
        this.suddenDeathActive,
        this.suddenDeathInset,
        this.settings,
        deltaMultiplier
      );

      // Mark new bullets as predicted for reconciliation
      for (const bullet of newBullets) {
        bullet.isPredicted = true;
        bullet.predictionId = `pred-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      }

      this.bullets.push(...newBullets);

      // Save predicted state for later reconciliation
      const pendingInputs = this.networkManager.getPendingInputs();
      if (pendingInputs.length > 0) {
        const lastInput = pendingInputs[pendingInputs.length - 1];
        this.savePredictedState(lastInput.sequenceNumber);
      }

      // Update particles and bullets locally for smooth visuals
      for (let i = this.bullets.length - 1; i >= 0; i--) {
        const b = this.bullets[i];
        b.update(this.walls, this.crates);

        if (!b.active) {
          this.createExplosion(b.pos.x, b.pos.y, b.color, 5);
          this.bullets.splice(i, 1);
        }
      }

      for (let i = this.particles.length - 1; i >= 0; i--) {
        this.particles[i].update();
        if (this.particles[i].isDead()) {
          this.particles.splice(i, 1);
        }
      }

      // Server will update remote player and game state via callbacks
      return;
    }

    // P2P guest: predict own tank, render the host's world; the host runs the real sim
    if (this.mode === 'lan' && this.lanNetworkManager && !this.lanNetworkManager.isHost()) {
      this.updateGuest(keys);
      return;
    }

    // Local/AI mode - process locally
    let p1Keys = keys;
    let p2Keys = keys;

    if (this.mode === 'online' && this.settings.localPlayerControls) {
      // Filter controls - only allow the chosen control scheme
      const emptyKeys: Record<string, boolean> = {};

      if (this.settings.localPlayerControls === 'wasd') {
        // Local player uses WASD (P1 controls), disable P2 arrow controls
        p2Keys = emptyKeys;
      } else {
        // Local player uses Arrows (P2 controls), disable P1 WASD controls
        p1Keys = emptyKeys;
      }
    }

    // Update tanks with game speed multiplier
    const p1Bullets = this.p1.update(
      p1Keys,
      this.walls,
      this.crates,
      this.hazards,
      this.p2,
      this.suddenDeathActive,
      this.suddenDeathInset,
      this.settings,
      deltaMultiplier
    );
    this.pushBullets(p1Bullets);

    // Get P2 input (AI or keyboard)
    if (this.mode === 'ai' && this.tankAI) {
      const aiInput = this.tankAI.update(
        this.p2,
        this.p1,
        this.bullets,
        this.walls,
        this.crates,
        this.powerups,
        this.hazards,
        this.suddenDeathActive,
        this.suddenDeathInset
      );

      // Apply AI aiming angle before tank update
      if (aiInput.targetAngle !== undefined) {
        this.p2.angle = aiInput.targetAngle;
      }

      p2Keys = {
        ...keys,
        ...this.tankAI.getVirtualKeyState(aiInput, this.p2.controls),
      };
    } else if (this.mode === 'lan') {
      // P2P host: P2 is the remote guest
      p2Keys = this.nextGuestKeys();
    }

    const p2Bullets = this.p2.update(
      p2Keys,
      this.walls,
      this.crates,
      this.hazards,
      this.p1,
      this.suddenDeathActive,
      this.suddenDeathInset,
      this.settings,
      deltaMultiplier
    );
    this.pushBullets(p2Bullets);

    this.stepWorld(deltaMultiplier);

    // P2P host: 30 Hz snapshots (every 2nd tick)
    if (this.mode === 'lan' && this.state === 'playing' && this.simTicks % 2 === 0) this.sendSnapshot();
  }

  /** Shared world step (rules, power-ups, bullets, particles) after the tanks have moved. */
  private stepWorld(deltaMultiplier: number): void {
    // Check deaths from hazards or sudden death during tank update
    if (this.p1.dead) {
      this.createExplosion(this.p1.pos.x, this.p1.pos.y, this.p1.color, 50);
      this.endGame(2);
      return;
    }
    if (this.p2.dead) {
      this.createExplosion(this.p2.pos.x, this.p2.pos.y, this.p2.color, 50);
      this.endGame(1);
      return;
    }

    // Timer & Sudden Death - delegate to GameRulesSystem
    const suddenDeathState = this.gameRulesSystem.updateSuddenDeath(this.settings, deltaMultiplier);
    this.suddenDeathActive = suddenDeathState.active;
    this.suddenDeathInset = suddenDeathState.inset;

    // Check time limit win condition (local/AI mode only - server handles online mode)
    if (this.mode !== 'online') {
      const timeLimitWinner = this.gameRulesSystem.checkTimeLimit(
        this.settings,
        this.scores,
        this.p1.health,
        this.p2.health
      );

      if (timeLimitWinner !== null) {
        this.endGame(timeLimitWinner);
        return;
      }
    }

    // PowerUp Spawner - use settings.powerupSpawnRate (in seconds)
    const powerupSpawnInterval = this.settings.powerupSpawnRate * 1000;
    if (this.simTimeMs - this.lastPowerUpTime > powerupSpawnInterval) {
      this.spawnPowerUp();
      this.lastPowerUpTime = this.simTimeMs;
    }

    // Update power-ups
    for (const p of this.powerups) {
      p.update();
    }

    // PowerUp Collection
    for (let i = this.powerups.length - 1; i >= 0; i--) {
      const p = this.powerups[i];

      // Check P1 collision
      if (p.isCollidingWith(this.p1.pos, 25)) {
        this.p1.applyPowerUp(p.type);
        this.powerups.splice(i, 1);
        continue;
      }

      // Check P2 collision
      if (p.isCollidingWith(this.p2.pos, 25)) {
        this.p2.applyPowerUp(p.type);
        this.powerups.splice(i, 1);
      }
    }

    // Update bullets
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.update(this.walls, this.crates);

      if (!b.active) {
        this.createExplosion(b.pos.x, b.pos.y, b.color, 5);
        this.bullets.splice(i, 1);
        continue;
      }

      // Hit detection
      const tanks = [this.p1, this.p2];
      for (const tank of tanks) {
        if (tank.dead) continue;

        // Skip self-hit if friendly fire is off
        if (!this.settings.friendlyFire && b.ownerId === tank.id) continue;

        // Collision check
        if (
          b.pos.x > tank.pos.x - 18 &&
          b.pos.x < tank.pos.x + 18 &&
          b.pos.y > tank.pos.y - 18 &&
          b.pos.y < tank.pos.y + 18
        ) {
          const damage = tank.hit(false, b.damage);
          b.active = false;
          this.createExplosion(b.pos.x, b.pos.y, b.color, 8);

          if (tank.dead) {
            this.createExplosion(tank.pos.x, tank.pos.y, tank.color, 50);
            this.endGame(tank.id === 1 ? 2 : 1);
          }
          break;
        }
      }

      if (!b.active) {
        this.bullets.splice(i, 1);
      }
    }

    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      this.particles[i].update();
      if (this.particles[i].isDead()) {
        this.particles.splice(i, 1);
      }
    }
  }

  /** React may remount the <canvas> (mobile layout / rotation); keep drawing to the live one. */
  public setCanvas(canvas: HTMLCanvasElement): void {
    if (canvas === this.canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    this.canvas = canvas;
    this.ctx = ctx;
  }

  public resize(
    displayWidth: number,
    displayHeight: number,
    dpr: number = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  ): void {
    const cappedDpr = Math.min(Math.max(dpr, 1), 2);
    const backingWidth = Math.max(1, Math.round(displayWidth * cappedDpr));
    const backingHeight = Math.max(1, Math.round(displayHeight * cappedDpr));
    if (this.canvas.width !== backingWidth) {
      this.canvas.width = backingWidth;
    }
    if (this.canvas.height !== backingHeight) {
      this.canvas.height = backingHeight;
    }
    if (this.state === 'playing' || this.state === 'paused') {
      this.draw();
    }
  }

  private draw(): void {
    // P2P guest: interpolate remote entities at render time and shift predicted tank by decaying offset
    const isGuest = this.mode === 'lan' && !!this.lanNetworkManager && !this.lanNetworkManager.isHost();
    if (isGuest) {
      this.interpolateWorld(performance.now());
    }
    const o = this.renderOffset;
    const shifted = isGuest && (o.x !== 0 || o.y !== 0);
    if (shifted) {
      this.p2.pos.x += o.x;
      this.p2.pos.y += o.y;
    }

    const cw = this.canvas.width || Constants.GAME_WIDTH;
    const ch = this.canvas.height || Constants.GAME_HEIGHT;
    const scale = Math.min(cw / Constants.GAME_WIDTH, ch / Constants.GAME_HEIGHT);
    const offsetX = (cw - Constants.GAME_WIDTH * scale) / 2;
    const offsetY = (ch - Constants.GAME_HEIGHT * scale) / 2;

    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.fillStyle = Constants.BACKGROUND_COLOR;
    this.ctx.fillRect(0, 0, cw, ch);
    this.ctx.setTransform(scale, 0, 0, scale, offsetX, offsetY);

    try {
      // Delegate to RenderSystem
      this.renderSystem.render(
        this.ctx,
        {
          tanks: [this.p1, this.p2],
          bullets: this.bullets,
          powerups: this.powerups,
          walls: this.walls,
          crates: this.crates,
          hazards: this.hazards,
          particles: this.particles
        },
        {
          active: this.suddenDeathActive,
          inset: this.suddenDeathInset
        },
        this.roundWinner,
        this.scores
      );
    } finally {
      this.ctx.restore();
      if (shifted) {
        this.p2.pos.x -= o.x;
        this.p2.pos.y -= o.y;
      }
    }
  }

  private gameLoop = (currentTime: number): void => {
    // Fixed-timestep simulation: N ticks of exactly 1/60 s per frame, then render once.
    const frameMs = this.lastFrameTime ? Math.min(currentTime - this.lastFrameTime, 250) : Game.TICK_MS;
    this.lastFrameTime = currentTime;
    this.accumulator += frameMs;

    let steps = 0;
    // 1 ms slack so a 60 Hz display (16.6 ms frames) doesn't skip a tick every few frames
    while (this.accumulator >= Game.TICK_MS - 1 && steps < Game.MAX_STEPS && this.state === 'playing') {
      this.update(this.settings.gameSpeed);
      this.accumulator -= Game.TICK_MS;
      steps++;
    }
    if (steps === Game.MAX_STEPS) this.accumulator = 0; // too far behind: drop the backlog

    this.draw();

    if (this.state === 'playing') {
      this.animationFrameId = requestAnimationFrame(this.gameLoop);
    }
  };

  public start(): void {
    this.state = 'playing';
    this.lastPowerUpTime = this.simTimeMs;
    this.lastFrameTime = 0;
    this.accumulator = 0;
    this.animationFrameId = requestAnimationFrame(this.gameLoop);
  }

  public pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }
  }

  public resume(): void {
    if (this.state === 'paused') {
      this.state = 'playing';
      this.lastFrameTime = 0;
      this.accumulator = 0;
      // Network timing is stale after a pause: re-learn the host clock, drop queued inputs.
      this.clockOffset = null;
      this.snapBuf = [];
      this.guestQueue = [];
      this.animationFrameId = requestAnimationFrame(this.gameLoop);
    }
  }

  public reset(): void {
    this.bullets = [];
    this.particles = [];
    this.powerups = [];
    this.createMap();

    this.p1 = new Tank(1, 100, 350, Constants.PLAYER1_COLOR, this.p1.controls);
    this.p2 = new Tank(2, 900, 350, Constants.PLAYER2_COLOR, this.p2.controls);

    this.gameStartTime = Date.now();
    this.simTimeMs = 0;
    this.simTicks = 0;
    this.suddenDeathActive = false;
    this.suddenDeathInset = 0;
    this.lastWinner = null;
    this.guestQueue = [];
    this.guestLast = { mx: 0, my: 0, shoot: false, charge: 0 };
    this.guestRecvSeq = this.guestAckSeq = this.guestEmptyTicks = 0;
    this.rng = mulberry32(this.seed);
    this.pendingInputs = [];
    this.recentInputs = [];
    this.snapBuf = [];
    this.clockOffset = null;
    this.renderOffset = { x: 0, y: 0 };
    this.netBullets.clear();
    this.netPowerups.clear();

    // Reset game rules system
    this.gameRulesSystem.reset(0);

    this.start();
  }

  private endGame(winnerId: number): void {
    this.state = 'gameover';

    if (winnerId === 1) this.scores.p1++;
    else this.scores.p2++;
    this.lastWinner = winnerId === 1 ? 1 : 2;

    // P2P host tells the guest how the match ended
    if (this.mode === 'lan' && this.lanNetworkManager?.isHost()) {
      this.lanNetworkManager.sendGameOver(this.lastWinner, { p1: this.scores.p1, p2: this.scores.p2 });
    }

    // Trigger game over callback (will be handled by React component)
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }
  }

  public getWinner(): 1 | 2 | null {
    return this.lastWinner;
  }

  public getScores() {
    return this.scores;
  }

  /** Everything the HUD shows, as plain numbers (health in %, charge 0..10), so the UI can diff cheaply. */
  public getHud() {
    const pct = (t: Tank) => Math.max(0, Math.min(100, Math.round((t.health / t.maxHealth) * 100)));
    const charge = (t: Tank) => Math.round(Math.min(1, t.chargeLevel / t.chargeThreshold) * 10);
    return {
      p1Health: pct(this.p1), p2Health: pct(this.p2),
      p1Reloading: this.p1.isReloading, p2Reloading: this.p2.isReloading,
      p1Charge: this.settings.charging ? charge(this.p1) : 0,
      p2Charge: this.settings.charging ? charge(this.p2) : 0,
      scores: { p1: this.scores.p1, p2: this.scores.p2 },
      elapsedSec: Math.floor(this.gameRulesSystem.getGameTime() / 1000),
      suddenDeath: this.gameRulesSystem.getSuddenDeathState().active,
    };
  }

  public getP1Health(): number {
    return this.p1.health;
  }

  public getP2Health(): number {
    return this.p2.health;
  }

  public getGameTime(): number {
    return this.gameRulesSystem.getGameTime();
  }

  public isSuddenDeath(): boolean {
    return this.gameRulesSystem.getSuddenDeathState().active;
  }

  public destroy(): void {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }
    this.lanNetworkManager?.setCallbacks({ onInputs: undefined, onSnapshot: undefined, onGameOver: undefined });
    this.inputManager.destroy();
  }

  // Expose InputManager for mobile controls
  public getInputManager(): InputManager {
    return this.inputManager;
  }

  // AI difficulty control
  public setAIDifficulty(difficulty: AIDifficulty): void {
    this.settings.aiDifficulty = difficulty;
    if (this.tankAI) {
      this.tankAI.setDifficulty(difficulty);
    }
  }

  public getAIDifficulty(): AIDifficulty {
    return this.settings.aiDifficulty;
  }

  // Network manager access for online mode
  public getNetworkManager(): NetworkManager | null {
    return this.networkManager;
  }

  public getAssignedTankId(): number | null {
    return this.assignedTankId;
  }
}
