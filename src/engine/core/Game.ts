// Main Game orchestrator (extracted from HTML game loop)
import { Logger } from '@/lib/logging/Logger';
import { Constants, setStartingHealth, setMaxBounces } from '../utils/Constants';
import { Tank, TankControls, type WeaponType } from '../entities/Tank';
import { Bullet, type BulletType } from '../entities/Bullet';
import { PowerUp, POWERUP_TYPES } from '../entities/PowerUp';
import { Mine } from '../entities/Mine';
import { SweepLaser, type Pad } from '../entities/MapGadgets';
import { MapGenerator, chooseSpawns } from '../map/MapGenerator';
import type { MapVariant } from '../map/MapPresets';
import { BALANCE } from '../utils/Balance';
import { Vector } from '../utils/Vector';
import { Wall } from '../entities/Wall';
import { Hazard } from '../entities/Hazard';
import { Particle } from '../entities/Particle';
import { Fx, COUNTDOWN_TICKS, END_BEAT_MS } from '../fx/Fx';
import { sfx } from '../fx/Sfx';
import { InputManager } from './InputManager';
import { TankAI, AIDifficulty } from '../ai';
import { NetworkManager } from '../multiplayer/NetworkManager';
import { GameRulesSystem } from '../systems/GameRulesSystem';
import { RenderSystem } from '../systems/RenderSystem';
import { EntitySystem } from '../systems/EntitySystem';
import type { GameStateSnapshot, SerializedTank } from '@/lib/socket/events';
import type { LANNetworkManager } from '../multiplayer/LANNetworkManager';
import { mulberry32 } from '../utils/seededRandom';
import { encodeSnapshot, type NetBullet, type NetMine, type NetInput, type NetSnapshot, type NetTank } from '../multiplayer/netcodec';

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
  bestOf: number; // series length: first to ceil(bestOf / 2) round wins
  swapSides?: boolean; // rematch: P1 and P2 trade spawn sides
  nickP1?: string;
  nickP2?: string;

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
  private aiPassive = false; // learn-as-you-play: the AI stands still (and can't lose) until the intro ends
  private introPowerUp: PowerUp | null = null;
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
  private pads: Pad[] = [];
  private lasers: SweepLaser[] = [];
  private mines: Mine[] = [];
  private spawns = { p1: new Vector(100, 350), p2: new Vector(900, 350) };
  private particles: Particle[] = []; // legacy; effects live in Fx
  private fx = new Fx();
  private countdown = 0; // sim ticks of round-start countdown left (firing is locked meanwhile)
  private finishing = false; // death/time-up beat: sim frozen ~1.3 s so the explosion and banner are seen
  private beatLeft = 0;
  private shakeO = { x: 0, y: 0 };

  // Scores
  private scores = { p1: 0, p2: 0 };

  // Timing
  private gameStartTime: number = 0;
  private lastPowerUpTime: number = 0;
  private suddenDeathActive: boolean = false;
  private ringRadius: number = BALANCE.ring.startRadius;
  private ringWarn = false;
  private roundWinner: number | null = null;

  // Animation frame + fixed-timestep simulation (60 ticks/s regardless of display refresh)
  private animationFrameId: number | null = null;
  private lastFrameTime: number = 0;
  private accumulator = 0;
  private static readonly TICK_MS = 1000 / 60;
  private static readonly IDLE_INPUT: NetInput = { mx: 0, my: 0, shoot: false, charge: 0, dash: false, mine: false, aim: null };
  private static readonly MAX_STEPS = 5; // cap catch-up ticks per frame (no spiral of death)
  private simTimeMs = 0; // simulated clock: advances exactly TICK_MS per tick
  private simTicks = 0;
  private rng: () => number;
  private seed = 0;
  private nextNetId = 1;
  private lastWinner: 1 | 2 | null = null;
  private seriesOver = false; // the round that just ended decided the series

  // P2P host: guest input queue (one consumed per tick)
  private guestQueue: { seq: number; input: NetInput }[] = [];
  private guestLast: NetInput = { ...Game.IDLE_INPUT };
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
  private netMines = new Map<number, Mine>();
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
      bestOf: 1,
      minimap: false,
      killcam: false,
      musicEnabled: false,
      musicVolume: 70,
      sfxVolume: 70,
      colorblindMode: 'none',
      aiDifficulty: 'medium',
      ...settings,
    };

    // Match-wide tunables read by entities (tank max health, default bullet bounces)
    setStartingHealth(this.settings.startingHealth);
    setMaxBounces(this.settings.maxBounces);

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
      dash: 'ShiftLeft',
      mine: 'KeyE',
    };

    const arrowControls: TankControls = {
      up: 'ArrowUp',
      down: 'ArrowDown',
      left: 'ArrowLeft',
      right: 'ArrowRight',
      shoot: 'Enter',
      dash: 'ShiftRight',
      mine: 'Slash',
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

    this.p1 = new Tank(1, this.spawns.p1.x, this.spawns.p1.y, Constants.PLAYER1_COLOR, p1Controls);
    this.p2 = new Tank(2, this.spawns.p2.x, this.spawns.p2.y, Constants.PLAYER2_COLOR, p2Controls);

    // Mark P2 as AI-controlled if in AI mode
    if (this.mode === 'ai') {
      this.p2.isAIControlled = true;
    }

    this.gameStartTime = Date.now();
    this.suddenDeathActive = false;
    this.ringRadius = BALANCE.ring.startRadius;

    // Initialize game rules system (driven by the simulated clock, not the wall clock)
    this.gameRulesSystem = new GameRulesSystem(0, () => this.simTimeMs);
  }

  private createMap(): void {
    this.walls = [];
    this.crates = [];
    this.hazards = [];
    this.pads = [];
    this.lasers = [];

    // In ONLINE mode, the server is authoritative for all entities
    // Client receives map data from server, don't create local copies with mismatched IDs
    // LAN mode works differently - host creates map locally, guest receives state from host
    if (this.mode === 'online') {
      return; // Server will send all entities with their IDs
    }

    // Same seed + mapVariant on both peers -> identical walls, crates, hazards, pads, lasers and spawns
    const variant = (['classic', 'maze', 'open', 'fortress', 'random'] as const).includes(this.settings.mapVariant as MapVariant)
      ? (this.settings.mapVariant as MapVariant)
      : 'classic';
    const map = new MapGenerator(this.seed).generateMap(variant);
    this.walls = map.walls;
    this.crates = this.settings.destructibleCrates ? map.crates : [];
    this.hazards = this.settings.hazards ? map.hazards : [];
    this.lasers = this.settings.hazards ? map.lasers : [];
    this.pads = map.pads;
    const sp = chooseSpawns(map, mulberry32((this.seed ^ 0x9e3779b9) >>> 0));
    this.spawns = this.settings.swapSides ? { p1: sp.p2, p2: sp.p1 } : { p1: sp.p1, p2: sp.p2 };
  }

  private spawnPowerUp(): void {
    if (!this.settings.powerUps || this.powerups.length >= Constants.POWERUP_MAX_COUNT) return;

    const powerup = this.entitySystem.spawnPowerUp(this.walls, this.crates, this.hazards, this.rng);
    if (powerup) {
      powerup.netId = this.nextNetId++ & 0xffff;
      powerup.spawnTimer = BALANCE.telegraphFrames; // 2 s telegraph before it can be taken
      this.powerups.push(powerup);
    }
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
        onRound: (t0) => {
          if (this.finishing && !this.seriesOver) this.resetRound(t0);
        },
        onGameOver: (winner, scores, over) => {
          this.scores = { p1: scores.p1, p2: scores.p2 };
          this.lastWinner = winner;
          this.seriesOver = over;
          // the host's last snapshot may never arrive: make sure the loser is shown dying
          (winner === 1 ? this.p2 : this.p1).dead = true;
          this.beginFinish();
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
      this.guestLast = { ...Game.IDLE_INPUT }; // ...but not forever (frozen/lagging guest)
    }
    const { mx, my, shoot, dash, mine, aim } = this.guestLast;
    const c = this.p2.controls;
    this.p2.aimInput = aim;
    const dz = Constants.INPUT_DEADZONE;
    const keys: Record<string, boolean> = {};
    if (mx > dz) keys[c.right] = true;
    else if (mx < -dz) keys[c.left] = true;
    if (my > dz) keys[c.down] = true;
    else if (my < -dz) keys[c.up] = true;
    if (shoot) keys[c.shoot] = true;
    if (dash) keys[c.dash] = true;
    if (mine) keys[c.mine] = true;
    return keys;
  }

  private pushBullets(list: Bullet[]): void {
    for (const b of list) b.netId = this.nextNetId++ & 0xffff;
    this.bullets.push(...list);
  }

  private static readonly WEAPONS: WeaponType[] = ['NORMAL', 'SHOTGUN', 'LASER', 'SPREAD'];
  private static readonly BULLET_TYPES: BulletType[] = ['NORMAL', 'CHARGE', 'SHOTGUN', 'LASER'];

  private toNetTank(t: Tank): NetTank {
    return {
      x: t.pos.x, y: t.pos.y, rot: t.angle, vx: 0, vy: 0,
      health: t.health, ammo: t.ammo,
      charge: Math.min(1, t.chargeLevel / t.chargeThreshold),
      alive: !t.dead, shield: t.shieldTimer > 0, speed: t.speedTimer > 0, reloading: t.isReloading,
      weapon: t.weaponTimer > 0 ? Math.max(0, Game.WEAPONS.indexOf(t.currentWeapon)) : 0,
      bounce: t.bounceTimer > 0, cloak: t.cloakTimer > 0, protect: t.spawnProt > 0, mines: t.mines, dash: t.dashCd,
    };
  }

  /** Host: broadcast the authoritative state. `timeLeft` carries elapsed match seconds. */
  private sendSnapshot(): void {
    const bullets: NetBullet[] = this.bullets.map((b) => ({
      id: b.netId, x: b.pos.x, y: b.pos.y, vx: b.vel.x, vy: b.vel.y, owner: b.ownerId - 1,
      type: Game.BULLET_TYPES.indexOf(b.type),
    }));
    const mines: NetMine[] = this.mines.map((m) => ({ id: m.netId, x: m.x, y: m.y, owner: m.ownerId - 1, armed: m.armed }));
    const snap: NetSnapshot = {
      tick: this.simTicks,
      ack: this.guestAckSeq,
      score1: this.scores.p1,
      score2: this.scores.p2,
      timeLeft: this.simTimeMs / 1000,
      tanks: [this.toNetTank(this.p1), this.toNetTank(this.p2)],
      bullets,
      powerups: this.powerups.map((p) => ({
        id: p.netId, type: POWERUP_TYPES.indexOf(p.type), x: p.pos.x, y: p.pos.y, tele: p.spawnTimer > 0, blink: p.blinking,
      })),
      mines,
      crates: this.crates.map((c, index) => ({ index, hp: c.active ? c.health : 0 })),
    };
    this.lanNetworkManager?.sendSnapshot(encodeSnapshot(snap));
  }

  private applyNetTank(tank: Tank, nt: NetTank, ownPose: boolean): void {
    tank.health = nt.health;
    tank.dead = !nt.alive;
    tank.ammo = nt.ammo;
    tank.chargeLevel = nt.charge * tank.chargeThreshold;
    tank.isCharging = nt.charge > 0;
    const on = (v: boolean) => (v ? Game.SENTINEL_TIMER : 0);
    tank.shieldTimer = on(nt.shield);
    tank.speedTimer = on(nt.speed);
    tank.weaponTimer = on(nt.weapon !== 0);
    tank.currentWeapon = Game.WEAPONS[nt.weapon] ?? 'NORMAL';
    tank.bounceTimer = on(nt.bounce);
    tank.cloakTimer = on(nt.cloak);
    tank.spawnProt = on(nt.protect);
    tank.mines = nt.mines;
    tank.dashCd = nt.dash;
    if (nt.reloading && !tank.isReloading) tank.reloadTimer = tank.reloadDuration;
    tank.isReloading = nt.reloading;
    if (ownPose) {
      tank.pos.x = nt.x;
      tank.pos.y = nt.y;
      tank.angle = nt.rot;
    }
  }

  /** Guest: same movement step the host uses (no shooting; the host spawns bullets). */
  private predictMove(input: NetInput): void {
    const dz = Constants.INPUT_DEADZONE;
    const mx = input.mx > dz ? 1 : input.mx < -dz ? -1 : 0;
    const my = input.my > dz ? 1 : input.my < -dz ? -1 : 0;
    this.p2.applyMovement(mx, my, this.walls, this.crates, this.p1, { aim: input.aim, dash: input.dash, pads: this.pads });
  }

  /** Guest: a snapshot arrived. Reconcile own tank, buffer the rest for interpolation. */
  private onSnapshot(s: NetSnapshot): void {
    if (this.state !== 'playing' || this.finishing) return; // between rounds the host sends nothing; late packets are stale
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
        bullet = new Bullet(
          x, y, Math.atan2(nb.vy, nb.vx),
          nb.owner === 0 ? Constants.PLAYER1_COLOR : Constants.PLAYER2_COLOR,
          nb.owner + 1, Game.BULLET_TYPES[nb.type] ?? 'NORMAL'
        );
        this.netBullets.set(nb.id, bullet);
      }
      bullet.pos.x = x;
      bullet.pos.y = y;
      seen.add(nb.id);
      bullets.push(bullet);
    }
    for (const id of this.netBullets.keys()) if (!seen.has(id)) this.netBullets.delete(id);
    this.bullets = bullets;

    const powerups: PowerUp[] = [];
    const livePu = new Set<number>();
    for (const np of b.s.powerups) {
      let pu = this.netPowerups.get(np.id);
      if (!pu) {
        pu = new PowerUp(np.x, np.y, POWERUP_TYPES[np.type] ?? 'HEALTH', `net-${np.id}`);
        this.netPowerups.set(np.id, pu);
      }
      pu.blinking = np.blink;
      pu.spawnTimer = np.tele ? Math.max(1, pu.spawnTimer || BALANCE.telegraphFrames) : 0; // counts down locally
      livePu.add(np.id);
      powerups.push(pu);
    }
    for (const id of this.netPowerups.keys()) if (!livePu.has(id)) this.netPowerups.delete(id);
    this.powerups = powerups;

    const mines: Mine[] = [];
    const liveMines = new Set<number>();
    for (const nm of b.s.mines) {
      let m = this.netMines.get(nm.id);
      if (!m) {
        m = new Mine(nm.x, nm.y, nm.owner + 1);
        this.netMines.set(nm.id, m);
      }
      m.armTimer = nm.armed ? 0 : 1;
      liveMines.add(nm.id);
      mines.push(m);
    }
    for (const id of this.netMines.keys()) if (!liveMines.has(id)) this.netMines.delete(id);
    this.mines = mines;
  }

  private updateGuest(keys: Record<string, boolean>): void {
    const c = this.p2.controls;
    const input: NetInput = {
      mx: (keys[c.right] ? 1 : 0) - (keys[c.left] ? 1 : 0),
      my: (keys[c.down] ? 1 : 0) - (keys[c.up] ? 1 : 0),
      shoot: !!keys[c.shoot],
      charge: 0,
      dash: !!keys[c.dash],
      mine: !!keys[c.mine],
      aim: this.touchAim(1, this.p2, this.p1),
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

    this.syncRing();
    this.mines.forEach((m) => m.update());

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
        this.suddenDeathActive ? this.ringRadius : null,
        this.settings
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
    if (this.state !== 'playing' || this.finishing) return;

    this.simTicks++;
    this.simTimeMs += Game.TICK_MS;
    // Round-start countdown: tanks may move but nobody can fire or lay mines
    const locked = this.countdown > 0;
    if (locked) this.countdown--;
    this.p1.fireLocked = this.p2.fireLocked = locked;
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
        this.suddenDeathActive ? this.ringRadius : null,
        this.settings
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

        if (!b.active) this.bullets.splice(i, 1);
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

    // Update tanks (the 2 s power-up telegraph, ring and map gadgets are part of the same fixed step)
    this.syncRing();
    const ring = this.suddenDeathActive ? this.ringRadius : null;
    this.p1.aimInput = this.touchAim(1, this.p1, this.p2);
    const p1Bullets = this.p1.update(
      p1Keys, this.walls, this.crates, this.hazards, this.p2, ring, this.settings, this.pads
    );
    this.pushBullets(p1Bullets);
    this.tryDropMine(this.p1, p1Keys);

    // Get P2 input (AI or keyboard)
    if (this.mode === 'ai' && this.aiPassive) {
      this.p2.health = this.p2.maxHealth;
      this.p2.aimInput = this.p2.angle;
      p2Keys = {};
    } else if (this.mode === 'ai' && this.tankAI) {
      const aiInput = this.tankAI.update(
        this.p2, this.p1, this.bullets, this.walls, this.crates, this.powerups, this.hazards, ring, this.mines
      );

      // The AI turns at tank speed like everyone else, and never reads the keyboard
      this.p2.aimInput = aiInput.targetAngle ?? this.p2.angle;
      p2Keys = this.tankAI.getVirtualKeyState(aiInput, this.p2.controls);
    } else if (this.mode === 'lan') {
      // P2P host: P2 is the remote guest (also sets p2.aimInput)
      p2Keys = this.nextGuestKeys();
    } else {
      this.p2.aimInput = this.touchAim(2, this.p2, this.p1);
    }

    const p2Bullets = this.p2.update(
      p2Keys, this.walls, this.crates, this.hazards, this.p1, ring, this.settings, this.pads
    );
    this.pushBullets(p2Bullets);
    this.tryDropMine(this.p2, p2Keys);

    this.stepWorld();

    // P2P host: 30 Hz snapshots (every 2nd tick)
    if (this.mode === 'lan' && this.state === 'playing' && this.simTicks % 2 === 0) this.sendSnapshot();
  }

  /** Ring radius / warning from the match clock (identical on host and guest). */
  private syncRing(): void {
    const sd = this.gameRulesSystem.updateSuddenDeath(this.settings);
    this.suddenDeathActive = sd.active;
    this.ringRadius = sd.radius;
    this.ringWarn = sd.warn;
  }

  private tryDropMine(t: Tank, keys: Record<string, boolean>): void {
    const held = !!keys[t.controls.mine];
    if (held && !t.mineHeld && t.mines > 0 && !t.dead && this.countdown === 0) {
      t.mines--;
      const mine = new Mine(t.pos.x, t.pos.y, t.id);
      mine.netId = this.nextNetId++ & 0xffff;
      this.mines.push(mine);
      if (this.mines.length > 16) this.mines.shift();
    }
    t.mineHeld = held;
  }

  /**
   * Aim for a touch player (twin-stick aim stick, or the move stick), lightly pulled toward the enemy.
   * null = no touch input in use, so the tank turns toward its movement like keyboard play.
   */
  private touchAim(slot: 1 | 2, me: Tank, enemy: Tank): number | null {
    const im = this.inputManager;
    const stick = im.getAimStick(slot);
    const move = im.getTouchMove(slot);
    let base: number | null = null;
    if (stick) base = Math.atan2(stick.y, stick.x);
    else if (im.twinStick && move) return me.angle; // twin-stick: hold the aim while only moving
    else if (move) base = Math.atan2(move.y, move.x);
    if (base === null) return null;
    const to = Math.atan2(enemy.pos.y - me.pos.y, enemy.pos.x - me.pos.x);
    let diff = to - base;
    while (diff <= -Math.PI) diff += Math.PI * 2;
    while (diff > Math.PI) diff -= Math.PI * 2;
    return Math.abs(diff) < 0.2 && !enemy.dead ? base + diff * 0.7 : base; // ~11 degree cone, light pull
  }

  /** Someone died this tick: end the match. A double kill is decided by the seeded RNG (explicit, host-only). */
  private resolveDeaths(): boolean {
    const d1 = this.p1.dead;
    const d2 = this.p2.dead;
    if (!d1 && !d2) return false;
    this.endGame(d1 && d2 ? (this.rng() < 0.5 ? 1 : 2) : d1 ? 2 : 1);
    return true;
  }

  /** Shared world step (rules, power-ups, bullets, mines, lasers) after the tanks have moved. */
  private stepWorld(): void {
    if (this.resolveDeaths()) return;

    // Time limit (local/AI/host): higher health wins, a dead level race goes to overtime
    if (this.mode !== 'online') {
      const result = this.gameRulesSystem.checkTimeLimit(this.settings, this.scores, this.p1.health, this.p2.health);
      if (result === 'OT') {
        this.p1.health = this.p2.health = 1; // overtime: the next hit wins
      } else if (result !== null) {
        this.endGame(result);
        return;
      }
    }

    // PowerUp Spawner - use settings.powerupSpawnRate (in seconds)
    const powerupSpawnInterval = this.settings.powerupSpawnRate * 1000;
    if (!this.aiPassive && this.simTimeMs - this.lastPowerUpTime > powerupSpawnInterval) {
      this.spawnPowerUp();
      this.lastPowerUpTime = this.simTimeMs;
    }

    // Update power-ups
    for (const p of this.powerups) {
      p.update();
    }

    // PowerUp Collection (and despawn: host/local only, the guest sees the removal in the next snapshot)
    for (let i = this.powerups.length - 1; i >= 0; i--) {
      const p = this.powerups[i];
      if (p.expired) {
        this.powerups.splice(i, 1);
        continue;
      }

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

    // Sweeping lasers: a tick of damage every few ticks while a tank is in the beam (shield blocks it)
    if (this.simTicks % BALANCE.laser.everyTicks === 0) {
      const t = this.simTimeMs / 1000;
      for (const laser of this.lasers) {
        for (const tank of [this.p1, this.p2]) {
          if (!tank.dead && laser.hits(tank.pos.x, tank.pos.y, t)) tank.hit(false, BALANCE.laser.damage);
        }
      }
    }

    // Mines: arm, then blow when a tank is close; the blast hurts everyone in range (shield blocks)
    for (let i = this.mines.length - 1; i >= 0; i--) {
      const m = this.mines[i];
      m.update();
      if (!m.armed || !([this.p1, this.p2].some((t) => !t.dead && Math.hypot(t.pos.x - m.x, t.pos.y - m.y) < BALANCE.mine.trigger))) continue;
      for (const t of [this.p1, this.p2]) {
        if (!t.dead && Math.hypot(t.pos.x - m.x, t.pos.y - m.y) < BALANCE.mine.blast) t.hit(false, BALANCE.mine.damage);
      }
      this.mines.splice(i, 1);
    }

    // Update bullets
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.update(this.walls, this.crates);

      if (!b.active) {
        this.bullets.splice(i, 1);
        continue;
      }

      // Hit detection
      for (const tank of [this.p1, this.p2]) {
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
          tank.hit(false, b.damage);
          b.active = false;
          break;
        }
      }

      if (!b.active) {
        this.bullets.splice(i, 1);
      }
    }

    this.resolveDeaths();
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
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const cappedDpr = Math.min(Math.max(dpr, 1), coarse ? 1.5 : 2);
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
    // Derive every visual/sound event from what changed on screen (identical on host, guest, local, AI)
    const tanks: [Tank, Tank] = [this.p1, this.p2];
    this.fx.observe(tanks, this.bullets, this.powerups, this.mines, this.crates);
    this.fx.update(tanks);
    this.fx.countdown(this.countdown);
    const o = this.renderOffset;
    const shifted = isGuest && (o.x !== 0 || o.y !== 0);
    if (shifted) {
      this.p2.pos.x += o.x;
      this.p2.pos.y += o.y;
    }

    // Cloak: the owner still sees their own tank; everyone else barely does
    const viewer = this.mode === 'ai' ? 1 : this.mode === 'lan' ? (isGuest ? 2 : 1) : 0;
    for (const t of [this.p1, this.p2]) t.cloakAlpha = viewer === 0 ? 0.3 : viewer === t.id ? 0.5 : 0.1;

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
    // Camera: round-start zoom settle + directional shake (both off with Reduce effects)
    const z = this.fx.zoom(this.countdown);
    this.fx.shakeOffset(this.shakeO);
    this.ctx.translate(Constants.GAME_WIDTH / 2 + this.shakeO.x, Constants.GAME_HEIGHT / 2 + this.shakeO.y);
    this.ctx.scale(z, z);
    this.ctx.translate(-Constants.GAME_WIDTH / 2, -Constants.GAME_HEIGHT / 2);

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
          particles: this.particles,
          mines: this.mines,
          pads: this.pads,
          lasers: this.lasers,
          time: this.simTimeMs / 1000,
        },
        {
          active: this.suddenDeathActive,
          radius: this.ringRadius,
          warn: this.ringWarn,
        },
        this.roundWinner,
        this.scores,
        this.fx
      );
    } finally {
      this.ctx.restore();
      this.fx.drawScreen(this.ctx, cw, ch, scale, this.countdown);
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

    // Hit-stop is purely visual: the sim above kept running, we just hold the previous picture briefly
    if (!this.fx.tick(currentTime)) this.draw();

    if (this.finishing && this.state === 'playing' && (this.beatLeft -= frameMs) <= 0) {
      if (this.seriesOver) {
        this.state = 'gameover';
        return;
      }
      // Series goes on: the host (or the local sim) starts the next round; the guest waits for the host's 'round' message
      if (!this.isGuest()) this.startNextRound();
      else this.beatLeft = 0;
    }
    if (this.state === 'playing') {
      this.animationFrameId = requestAnimationFrame(this.gameLoop);
    }
  };

  public start(): void {
    this.state = 'playing';
    this.finishing = false;
    this.countdown = COUNTDOWN_TICKS;
    const guest = this.mode === 'lan' && !!this.lanNetworkManager && !this.lanNetworkManager.isHost();
    this.fx.viewer = this.mode === 'local' ? -1 : guest ? 1 : 0;
    this.fx.hitDelayMs = guest ? Game.INTERP_DELAY_MS : 0;
    sfx.startMusic();
    this.lastPowerUpTime = this.simTimeMs;
    this.lastFrameTime = 0;
    this.accumulator = 0;
    this.animationFrameId = requestAnimationFrame(this.gameLoop);
  }

  private isGuest(): boolean {
    return this.mode === 'lan' && !!this.lanNetworkManager && !this.lanNetworkManager.isHost();
  }

  /** Round wins needed to take the series. */
  public getWinsNeeded(): number {
    return Math.ceil(Math.max(1, this.settings.bestOf || 1) / 2);
  }

  /** Same map and spawns, fresh tanks, power-ups, mines, ring and timer; then the usual countdown. */
  private resetRound(t0: number): void {
    this.bullets = [];
    this.powerups = [];
    this.mines = [];
    this.netMines.clear();
    this.netBullets.clear();
    this.netPowerups.clear();
    this.fx.reset();
    this.createMap(); // same seed: same walls; crates come back whole
    this.p1 = new Tank(1, this.spawns.p1.x, this.spawns.p1.y, Constants.PLAYER1_COLOR, this.p1.controls);
    this.p2 = new Tank(2, this.spawns.p2.x, this.spawns.p2.y, Constants.PLAYER2_COLOR, this.p2.controls);
    if (this.mode === 'ai') this.p2.isAIControlled = true;
    this.gameRulesSystem.reset(t0);
    this.suddenDeathActive = false;
    this.ringRadius = BALANCE.ring.startRadius;
    this.ringWarn = false;
    this.lastPowerUpTime = t0;
    this.guestQueue = [];
    this.guestLast = { ...Game.IDLE_INPUT };
    this.guestEmptyTicks = 0;
    this.pendingInputs = [];
    this.recentInputs = [];
    this.snapBuf = [];
    this.clockOffset = null; // the host clock stood still during the beat
    this.renderOffset = { x: 0, y: 0 };
    this.finishing = false;
    this.seriesOver = false;
    this.countdown = COUNTDOWN_TICKS;
    this.accumulator = 0;
  }

  private startNextRound(): void {
    this.resetRound(this.simTimeMs);
    if (this.mode === 'lan') this.lanNetworkManager?.sendRound(this.simTimeMs);
  }

  public getRound(): number {
    return this.scores.p1 + this.scores.p2 + 1;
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
    this.fx.reset();
    this.createMap();

    this.p1 = new Tank(1, this.spawns.p1.x, this.spawns.p1.y, Constants.PLAYER1_COLOR, this.p1.controls);
    this.p2 = new Tank(2, this.spawns.p2.x, this.spawns.p2.y, Constants.PLAYER2_COLOR, this.p2.controls);
    if (this.mode === 'ai') this.p2.isAIControlled = true;

    this.gameStartTime = Date.now();
    this.simTimeMs = 0;
    this.simTicks = 0;
    this.suddenDeathActive = false;
    this.ringRadius = BALANCE.ring.startRadius;
    this.ringWarn = false;
    this.mines = [];
    this.netMines.clear();
    this.lastWinner = null;
    this.seriesOver = false;
    this.guestQueue = [];
    this.guestLast = { ...Game.IDLE_INPUT };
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

  /** Freeze the sim for a short beat (explosion + "P1 +1" banner), then the loop moves to 'gameover'. */
  private beginFinish(): void {
    if (this.finishing) return;
    this.finishing = true;
    this.beatLeft = END_BEAT_MS;
    this.fx.roundEnd((this.lastWinner ?? 1) as 1 | 2, this.scores.p1, this.scores.p2);
  }

  private endGame(winnerId: number): void {
    if (this.finishing) return;
    if (winnerId === 1) this.scores.p1++;
    else this.scores.p2++;
    this.lastWinner = winnerId === 1 ? 1 : 2;

    // P2P host tells the guest how the match ended
    this.seriesOver = this.scores.p1 >= this.getWinsNeeded() || this.scores.p2 >= this.getWinsNeeded();
    if (this.mode === 'lan' && this.lanNetworkManager?.isHost()) {
      this.lanNetworkManager.sendGameOver(this.lastWinner, { p1: this.scores.p1, p2: this.scores.p2 }, this.seriesOver);
    }

    this.beginFinish();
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
    // Active effects as [kind, seconds left]; 0 seconds = unknown (guest sees only an "on" flag)
    const secs = (f: number) => (f >= Game.SENTINEL_TIMER ? 0 : Math.ceil(f / 60));
    const effects = (t: Tank): [string, number][] => {
      const out: [string, number][] = [];
      if (t.weaponTimer > 0 && t.currentWeapon !== 'NORMAL') out.push([t.currentWeapon, secs(t.weaponTimer)]);
      if (t.speedTimer > 0) out.push(['SPEED', secs(t.speedTimer)]);
      if (t.shieldTimer > 0) out.push(['SHIELD', secs(t.shieldTimer)]);
      if (t.bounceTimer > 0) out.push(['BOUNCE', secs(t.bounceTimer)]);
      if (t.cloakTimer > 0) out.push(['CLOAK', secs(t.cloakTimer)]);
      if (t.mines > 0) out.push(['MINE', t.mines]);
      return out;
    };
    const ammoOn = this.settings.ammoSystem && !this.settings.unlimitedAmmo;
    return {
      p1Hp: Math.max(0, Math.round(this.p1.health)), p2Hp: Math.max(0, Math.round(this.p2.health)),
      p1Max: Math.round(this.p1.maxHealth), p2Max: Math.round(this.p2.maxHealth),
      ammoOn, p1Ammo: this.p1.ammo, p2Ammo: this.p2.ammo, p1MaxAmmo: this.p1.maxAmmo, p2MaxAmmo: this.p2.maxAmmo,
      p1Fx: effects(this.p1), p2Fx: effects(this.p2),
      bestOf: this.settings.bestOf || 1, round: this.getRound(),
      p1Health: pct(this.p1), p2Health: pct(this.p2),
      p1Reloading: this.p1.isReloading, p2Reloading: this.p2.isReloading,
      p1Charge: this.settings.charging ? charge(this.p1) : 0,
      p2Charge: this.settings.charging ? charge(this.p2) : 0,
      scores: { p1: this.scores.p1, p2: this.scores.p2 },
      elapsedSec: Math.floor(this.gameRulesSystem.getGameTime() / 1000),
      suddenDeath: this.gameRulesSystem.getSuddenDeathState().active,
      overtime: this.settings.timeLimitEnabled && this.gameRulesSystem.getGameTime() >= this.settings.timeLimitSeconds * 1000,
      p1Mines: this.p1.mines, p2Mines: this.p2.mines,
      p1Dash: this.p1.dashCd === 0, p2Dash: this.p2.dashCd === 0,
    };
  }

  /** Learn-as-you-play hooks (AI mode only). */
  public setAIPassive(on: boolean): void {
    this.aiPassive = on && this.mode === 'ai';
  }

  /** Drop one collectable shield a short drive ahead of P1 (nearest clear spot). */
  public spawnIntroPowerUp(): void {
    const { x, y } = this.p1.pos;
    for (const d of [130, 100, 160, 70]) {
      for (const a of [0, 0.8, -0.8, 1.6, -1.6, Math.PI]) {
        const px = x + Math.cos(this.p1.angle + a) * d;
        const py = y + Math.sin(this.p1.angle + a) * d;
        if (px < 50 || py < 50 || px > Constants.GAME_WIDTH - 50 || py > Constants.GAME_HEIGHT - 50) continue;
        if (this.walls.some((w) => w.isPointInside(px, py)) || this.crates.some((c) => c.isPointInside(px, py))) continue;
        const pu = new PowerUp(px, py, 'SHIELD');
        pu.netId = this.nextNetId++ & 0xffff;
        pu.spawnTimer = 20;
        this.powerups.push(pu);
        this.introPowerUp = pu;
        return;
      }
    }
  }

  /** What the intro needs to watch: P1 world position, shot fired, charge fraction, power-up state. */
  public getIntroProbe() {
    const t = this.p1;
    return {
      x: t.pos.x, y: t.pos.y,
      shot: this.bullets.some((b) => b.ownerId === 1),
      charge: Math.min(1, t.chargeLevel / t.chargeThreshold),
      charging: this.settings.charging,
      puSpawned: !!this.introPowerUp,
      puTaken: !!this.introPowerUp && !this.powerups.includes(this.introPowerUp),
      playing: this.state === 'playing' && this.countdown <= 0,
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
    this.lanNetworkManager?.setCallbacks({ onInputs: undefined, onSnapshot: undefined, onGameOver: undefined, onRound: undefined });
    this.fx.reset();
    sfx.stopMusic();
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
