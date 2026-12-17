// Main Game orchestrator (extracted from HTML game loop)
import { Logger } from '@/lib/logging/Logger';
import { Constants, setStartingHealth, setMaxBounces } from '../utils/Constants';
import { Tank, TankControls, type WeaponType } from '../entities/Tank';
import { Bullet, type BulletType } from '../entities/Bullet';
import { PowerUp, POWERUP_TYPES } from '../entities/PowerUp';
import { Mine } from '../entities/Mine';
import { SweepLaser, type Pad } from '../entities/MapGadgets';
import { MapGenerator, chooseSpawns } from '../map/MapGenerator';
import { isMapVariant, resolveVariant, MAP_NAMES } from '../map/MapPresets';
import { BALANCE } from '../utils/Balance';
import { Vector } from '../utils/Vector';
import { Wall } from '../entities/Wall';
import { Hazard } from '../entities/Hazard';
import { Particle } from '../entities/Particle';
import { Fx, COUNTDOWN_TICKS, END_BEAT_MS } from '../fx/Fx';
import { sfx } from '../fx/Sfx';
import { InputManager } from './InputManager';
import { TankAI, AIDifficulty } from '../ai';
import { GameRulesSystem } from '../systems/GameRulesSystem';
import { RenderSystem } from '../systems/RenderSystem';
import { EntitySystem } from '../systems/EntitySystem';
import type { LANNetworkManager } from '../multiplayer/LANNetworkManager';
import { mulberry32 } from '../utils/seededRandom';
import { encodeSnapshot, MAX_TANKS, type NetBullet, type NetMine, type NetInput, type NetSnapshot, type NetTank } from '../multiplayer/netcodec';

export type GameMode = 'local' | 'ai' | 'lan';
export type GameState = 'menu' | 'playing' | 'paused' | 'gameover';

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
  swapSides?: boolean; // rematch: the two sides trade spawn sides
  teamSize?: number; // online: 1 = 1v1, 2 = 2v2 (synced from the host)
  nicks?: string[]; // online, by slot: drawn over the tanks in 2v2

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

interface GuestIn {
  queue: { seq: number; input: NetInput }[];
  last: NetInput;
  recvSeq: number; // newest seq received (u16)
  ackSeq: number; // last seq consumed by the sim (u16)
  emptyTicks: number; // consecutive ticks with no new input
}
const newGuestIn = (): GuestIn => ({ queue: [], last: { mx: 0, my: 0, shoot: false, charge: 0, dash: false, mine: false, aim: null }, recvSeq: 0, ackSeq: 0, emptyTicks: 0 });

const WASD: TankControls = { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', shoot: 'Space', dash: 'ShiftLeft', mine: 'KeyE' };
const ARROWS: TankControls = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', shoot: 'Enter', dash: 'ShiftRight', mine: 'Slash' };

export class Game {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private inputManager: InputManager;
  private tankAI: TankAI | null = null;
  private aiPassive = false; // learn-as-you-play: the AI stands still (and can't lose) until the intro ends
  private introPowerUp: PowerUp | null = null;
  private lanNetworkManager: LANNetworkManager | null = null;
  private assignedTankId: number | null = null;
  private nicks: string[] = [];
  private gameRulesSystem!: GameRulesSystem;
  private renderSystem: RenderSystem;
  private entitySystem: EntitySystem;

  // Game state
  public state: GameState = 'playing';
  private mode: GameMode;
  private settings: GameSettings;

  // Entities
  private p1!: Tank; // tanks[0]: the host (team A)
  private p2!: Tank; // tanks[1]: the 1v1 guest, or team A's second tank in 2v2
  private tanks: Tank[] = []; // by slot; 2 in 1v1, 4 in 2v2 (A = slots 0, 1; B = slots 2, 3)
  private teamSize: 1 | 2 = 1;
  private mySlot = 0; // online: the tank this screen drives
  private gone = new Set<number>(); // 2v2: slots whose player left for good (their tank stays dead)
  private bullets: Bullet[] = [];
  private powerups: PowerUp[] = [];
  private walls: Wall[] = [];
  private crates: Wall[] = [];
  private hazards: Hazard[] = [];
  private pads: Pad[] = [];
  private lasers: SweepLaser[] = [];
  private mines: Mine[] = [];
  private spawnList: Vector[] = [new Vector(100, 350), new Vector(900, 350)]; // by slot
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
  public mapName = ''; // resolved arena name (for 'rotate' too), shown at match start
  private nextNetId = 1;
  private lastWinner: 1 | 2 | null = null;
  private seriesOver = false; // the round that just ended decided the series

  // P2P host: per-guest input stream, by slot (one input consumed per tick)
  private guests: GuestIn[] = Array.from({ length: MAX_TANKS }, () => newGuestIn());
  private ackOf = (slot: number): number => this.guests[slot]?.ackSeq ?? 0; // each guest acks its own stream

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
  private stamp = 0;
  private scratchBullets: Bullet[] = [];
  private scratchPowerups: PowerUp[] = [];
  private scratchMines: Mine[] = [];
  private pruneStale = (v: { netStamp: number }, id: number, m: Map<number, unknown>): void => {
    if (v.netStamp !== this.stamp) m.delete(id);
  };
  private static readonly INTERP_DELAY_MS = 100;
  private static readonly SENTINEL_TIMER = 99999; // "effect active" for snapshot-driven flags

  constructor(
    canvas: HTMLCanvasElement,
    mode: GameMode = 'local',
    settings?: Partial<GameSettings>,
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

    // Setup LAN network manager for LAN mode
    if (this.mode === 'lan' && lanNetworkManager) {
      this.lanNetworkManager = lanNetworkManager;
      this.assignedTankId = lanNetworkManager.getAssignedTankId();
      this.mySlot = this.assignedTankId - 1;
      this.teamSize = this.settings.teamSize === 2 ? 2 : 1;
      this.nicks = this.settings.nicks ?? [];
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

    this.makeTanks();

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

    // Same seed + mapVariant on both peers -> identical walls, crates, hazards, pads, lasers and spawns
    const variant = resolveVariant(isMapVariant(this.settings.mapVariant) ? this.settings.mapVariant : 'classic', this.seed);
    this.mapName = MAP_NAMES[variant];
    const map = new MapGenerator(this.seed).generateMap(variant);
    this.walls = map.walls;
    this.crates = this.settings.destructibleCrates ? map.crates : [];
    this.hazards = this.settings.hazards ? map.hazards : [];
    this.lasers = this.settings.hazards ? map.lasers : [];
    this.pads = map.pads;
    const sp = chooseSpawns(map, mulberry32((this.seed ^ 0x9e3779b9) >>> 0));
    // Team A (slots 0, 1) spawns on one side, team B (2, 3) on the opposite one; a rematch swaps them
    const [a, ab, b, bb] = this.settings.swapSides ? [sp.p2, sp.p2b, sp.p1, sp.p1b] : [sp.p1, sp.p1b, sp.p2, sp.p2b];
    this.spawnList = this.teamSize === 2 ? [a, ab, b, bb] : [a, b];
  }

  /** (Re)create every tank at its spawn: 2 for 1v1 / local / AI, 4 for online 2v2. Controls survive a respawn. */
  private makeTanks(): void {
    const n = this.teamSize * 2;
    const old = this.tanks;
    const guest = this.isGuest();
    this.tanks = Array.from({ length: n }, (_, i) => {
      const sp = this.spawnList[i];
      const team = n === 2 ? i : i >> 1;
      const color = n === 2 ? (i === 0 ? Constants.PLAYER1_COLOR : Constants.PLAYER2_COLOR) : Constants.TEAM_COLORS[i];
      // the P2P guest drives its own tank with WASD + Space on its own machine
      const controls = old[i]?.controls ?? (i === 0 || (guest && i === this.mySlot) ? WASD : ARROWS);
      const t = new Tank(i + 1, sp.x, sp.y, color, controls);
      t.team = team;
      t.angle = team === 0 ? 0 : Math.PI;
      if (n > 2) t.nick = (this.nicks[i] || `P${i + 1}`).slice(0, 12);
      if (this.gone.has(i)) t.dead = true;
      return t;
    });
    this.p1 = this.tanks[0];
    this.p2 = this.tanks[1];
    // Mark P2 as AI-controlled if in AI mode
    if (this.mode === 'ai') this.p2.isAIControlled = true;
  }

  private teamAlive(team: number): boolean {
    for (const t of this.tanks) if (t.team === team && !t.dead) return true;
    return false;
  }

  private teamHealth(team: number): number {
    let h = 0;
    for (const t of this.tanks) if (t.team === team && !t.dead) h += t.health;
    return h;
  }

  /** Who `me` aims assist toward: the nearest living tank of the other team. */
  private nearestFoe(me: Tank): Tank {
    let best = this.tanks[0] === me ? this.tanks[1] : this.tanks[0];
    let bd = Infinity;
    for (const t of this.tanks) {
      if (t.team === me.team || t.dead) continue;
      const d = (t.pos.x - me.pos.x) ** 2 + (t.pos.y - me.pos.y) ** 2;
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  /** What a tank can bump into: every tank in 2v2, just the other one in 1v1 (unchanged behaviour). */
  private foesOf(t: Tank): Tank | readonly Tank[] {
    return this.tanks.length > 2 ? this.tanks : t === this.p1 ? this.p2 : this.p1;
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

  // ---------------------------------------------------------------------------------
  // P2P (mode 'lan'): host-authoritative. Host simulates everything and sends 30 Hz
  // snapshots; guest sends inputs, predicts its own tank, interpolates the rest.
  // ---------------------------------------------------------------------------------

  private setupLANCallbacks(): void {
    const net = this.lanNetworkManager;
    if (!net) return;

    if (net.isHost()) {
      net.setCallbacks({
        onInputs: (slot, latestSeq, inputs) => this.onGuestInputs(slot, latestSeq, inputs),
        onSlotLeft: (slot) => this.removeSlot(slot),
      });
    } else {
      net.setCallbacks({
        onSnapshot: (s) => this.onSnapshot(s),
        onRound: (t0) => {
          if (this.finishing && !this.seriesOver) this.resetRound(t0);
        },
        onSlotLeft: (slot) => this.removeSlot(slot),
        onGameOver: (winner, scores, over) => {
          this.scores = { p1: scores.p1, p2: scores.p2 };
          this.lastWinner = winner;
          this.seriesOver = over;
          // the host's last snapshot may never arrive: make sure the losing team is shown dying
          for (const t of this.tanks) if (t.team === (winner === 1 ? 1 : 0)) t.dead = true;
          this.beginFinish();
        },
      });
    }
  }

  /** 2v2: a player left for good. Its tank is out (counts as dead) for the rest of the match. */
  private removeSlot(slot: number): void {
    this.gone.add(slot);
    const t = this.tanks[slot];
    if (t) t.dead = true;
  }

  private onGuestInputs(slot: number, latestSeq: number, inputs: NetInput[]): void {
    const g = this.guests[slot];
    if (!g) return;
    const n = inputs.length;
    for (let i = 0; i < n; i++) {
      const seq = (latestSeq - (n - 1 - i)) & 0xffff;
      const ahead = (seq - g.recvSeq) & 0xffff;
      if (ahead === 0 || ahead >= 0x8000) continue; // duplicate or older than what we have
      g.recvSeq = seq;
      g.queue.push({ seq, input: inputs[i] });
    }
  }

  /** Host: the input of the guest in `slot` to use this tick (one queued input per tick). */
  private nextGuestKeys(slot: number): Record<string, boolean> {
    const g = this.guests[slot];
    const tank = this.tanks[slot];
    while (g.queue.length > 3) g.queue.shift(); // keep input latency bounded
    const next = g.queue.shift();
    if (next) {
      g.last = next.input; // queue empty -> repeat the last input...
      g.ackSeq = next.seq;
      g.emptyTicks = 0;
    } else if (++g.emptyTicks > 12) {
      g.last = { ...Game.IDLE_INPUT }; // ...but not forever (frozen/lagging guest)
    }
    const { mx, my, shoot, dash, mine, aim } = g.last;
    const c = tank.controls;
    tank.aimInput = aim;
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
      slot: t.id - 1, team: t.team,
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
      ack: 0, // patched per guest on send (ackOf)
      score1: this.scores.p1,
      score2: this.scores.p2,
      timeLeft: this.simTimeMs / 1000,
      tanks: this.tanks.map((t) => this.toNetTank(t)),
      bullets,
      powerups: this.powerups.map((p) => ({
        id: p.netId, type: POWERUP_TYPES.indexOf(p.type), x: p.pos.x, y: p.pos.y, tele: p.spawnTimer > 0, blink: p.blinking,
      })),
      mines,
      crates: this.crates.map((c, index) => ({ index, hp: c.active ? c.health : 0 })),
    };
    this.lanNetworkManager?.sendSnapshot(encodeSnapshot(snap), this.ackOf);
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
    this.tanks[this.mySlot].applyMovement(mx, my, this.walls, this.crates, this.tanks, { aim: input.aim, dash: input.dash, pads: this.pads });
  }

  /** Guest: a snapshot arrived. Reconcile own tank, buffer the rest for interpolation. */
  private onSnapshot(s: NetSnapshot): void {
    if (this.state !== 'playing' || this.finishing) return; // between rounds the host sends nothing; late packets are stale
    if (s.tanks.length !== this.tanks.length) return; // not this match's roster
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
    const me = this.tanks[this.mySlot];
    const shownX = me.pos.x + this.renderOffset.x;
    const shownY = me.pos.y + this.renderOffset.y;
    this.applyNetTank(me, s.tanks[this.mySlot], true);
    while (this.pendingInputs.length && this.pendingInputs[0].seq <= this.ackSeq) this.pendingInputs.shift();
    if (!me.dead) for (const p of this.pendingInputs) this.predictMove(p.input);
    this.renderOffset.x = shownX - me.pos.x;
    this.renderOffset.y = shownY - me.pos.y;
    if (Math.hypot(this.renderOffset.x, this.renderOffset.y) > 120) this.renderOffset = { x: 0, y: 0 };

    for (let i = 0; i < this.tanks.length; i++) if (i !== this.mySlot) this.applyNetTank(this.tanks[i], s.tanks[i], false);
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

    for (let i = 0; i < this.tanks.length; i++) {
      if (i === this.mySlot) continue;
      const ra = a.s.tanks[i];
      const rb = b.s.tanks[i];
      const t = this.tanks[i];
      t.pos.x = this.lerp(ra.x, rb.x, k);
      t.pos.y = this.lerp(ra.y, rb.y, k);
      t.angle = this.lerpAngle(ra.rot, rb.rot, k);
    }

    // No per-frame allocation: scratch arrays are reused and stale entities are pruned by frame stamp
    const stamp = ++this.stamp;
    const bullets = this.scratchBullets;
    bullets.length = 0;
    for (const nb of b.s.bullets) {
      let pa: NetBullet | undefined;
      for (const x of a.s.bullets) if (x.id === nb.id) { pa = x; break; }
      const x = pa ? this.lerp(pa.x, nb.x, k) : nb.x;
      const y = pa ? this.lerp(pa.y, nb.y, k) : nb.y;
      let bullet = this.netBullets.get(nb.id);
      if (!bullet) {
        bullet = new Bullet(
          x, y, Math.atan2(nb.vy, nb.vx),
          this.tanks[nb.owner]?.color ?? Constants.PLAYER1_COLOR,
          nb.owner + 1, Game.BULLET_TYPES[nb.type] ?? 'NORMAL'
        );
        this.netBullets.set(nb.id, bullet);
      }
      bullet.pos.x = x;
      bullet.pos.y = y;
      bullet.netStamp = stamp;
      bullets.push(bullet);
    }
    this.netBullets.forEach(this.pruneStale);
    this.bullets = bullets;

    const powerups = this.scratchPowerups;
    powerups.length = 0;
    for (const np of b.s.powerups) {
      let pu = this.netPowerups.get(np.id);
      if (!pu) {
        pu = new PowerUp(np.x, np.y, POWERUP_TYPES[np.type] ?? 'HEALTH', `net-${np.id}`);
        this.netPowerups.set(np.id, pu);
      }
      pu.blinking = np.blink;
      pu.spawnTimer = np.tele ? Math.max(1, pu.spawnTimer || BALANCE.telegraphFrames) : 0; // counts down locally
      pu.netStamp = stamp;
      powerups.push(pu);
    }
    this.netPowerups.forEach(this.pruneStale);
    this.powerups = powerups;

    const mines = this.scratchMines;
    mines.length = 0;
    for (const nm of b.s.mines) {
      let m = this.netMines.get(nm.id);
      if (!m) {
        m = new Mine(nm.x, nm.y, nm.owner + 1);
        this.netMines.set(nm.id, m);
      }
      m.armTimer = nm.armed ? 0 : 1;
      m.netStamp = stamp;
      mines.push(m);
    }
    this.netMines.forEach(this.pruneStale);
    this.mines = mines;
  }

  private updateGuest(keys: Record<string, boolean>): void {
    const me = this.tanks[this.mySlot];
    const c = me.controls;
    const input: NetInput = {
      mx: (keys[c.right] ? 1 : 0) - (keys[c.left] ? 1 : 0),
      my: (keys[c.down] ? 1 : 0) - (keys[c.up] ? 1 : 0),
      shoot: !!keys[c.shoot],
      charge: 0,
      dash: !!keys[c.dash],
      mine: !!keys[c.mine],
      aim: this.touchAim(1, me, this.nearestFoe(me)),
    };
    const seq = ++this.inputSeq;
    this.pendingInputs.push({ seq, input });
    if (this.pendingInputs.length > 120) this.pendingInputs.shift();
    this.recentInputs.push(input);
    if (this.recentInputs.length > 4) this.recentInputs.shift();
    this.lanNetworkManager?.sendInputs(seq & 0xffff, this.recentInputs);

    if (!me.dead) this.predictMove(input);

    // Reconciliation corrections fade out over ~100 ms instead of snapping
    this.renderOffset.x *= 0.85;
    this.renderOffset.y *= 0.85;
    if (Math.abs(this.renderOffset.x) < 0.01 && Math.abs(this.renderOffset.y) < 0.01) this.renderOffset = { x: 0, y: 0 };

    // Reload bar runs locally between snapshots
    for (const t of this.tanks) if (t.isReloading && t.reloadTimer > 0) t.reloadTimer--;

    this.syncRing();
    this.mines.forEach((m) => m.update());

    for (const p of this.powerups) p.update();
    for (let i = this.particles.length - 1; i >= 0; i--) {
      this.particles[i].update();
      if (this.particles[i].isDead()) this.particles.splice(i, 1);
    }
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
    for (const t of this.tanks) t.fireLocked = locked;
    const keys = this.inputManager.getKeyboardState();

    // P2P guest: predict own tank, render the host's world; the host runs the real sim
    if (this.mode === 'lan' && this.lanNetworkManager && !this.lanNetworkManager.isHost()) {
      this.updateGuest(keys);
      return;
    }

    // Local/AI mode - process locally
    let p1Keys = keys;
    let p2Keys = keys;

    // Update tanks (the 2 s power-up telegraph, ring and map gadgets are part of the same fixed step)
    this.syncRing();
    const ring = this.suddenDeathActive ? this.ringRadius : null;
    this.p1.aimInput = this.touchAim(1, this.p1, this.nearestFoe(this.p1));
    const p1Bullets = this.p1.update(
      p1Keys, this.walls, this.crates, this.hazards, this.foesOf(this.p1), ring, this.settings, this.pads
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
      // P2P host: P2 is the remote guest in slot 1 (also sets p2.aimInput)
      p2Keys = this.nextGuestKeys(1);
    } else {
      this.p2.aimInput = this.touchAim(2, this.p2, this.p1);
    }

    const p2Bullets = this.p2.update(
      p2Keys, this.walls, this.crates, this.hazards, this.foesOf(this.p2), ring, this.settings, this.pads
    );
    this.pushBullets(p2Bullets);
    this.tryDropMine(this.p2, p2Keys);

    // 2v2 host: the other team's tanks are remote guests too
    for (let i = 2; i < this.tanks.length; i++) {
      const t = this.tanks[i];
      const keys4 = this.nextGuestKeys(i);
      this.pushBullets(t.update(keys4, this.walls, this.crates, this.hazards, this.tanks, ring, this.settings, this.pads));
      this.tryDropMine(t, keys4);
    }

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
    const d1 = !this.teamAlive(0);
    const d2 = !this.teamAlive(1);
    if (!d1 && !d2) return false;
    this.endGame(d1 && d2 ? (this.rng() < 0.5 ? 1 : 2) : d1 ? 2 : 1);
    return true;
  }

  /** Shared world step (rules, power-ups, bullets, mines, lasers) after the tanks have moved. */
  private stepWorld(): void {
    if (this.resolveDeaths()) return;

    // Time limit (local/AI/host): higher health wins, a dead level race goes to overtime
    const result = this.gameRulesSystem.checkTimeLimit(this.settings, this.scores, this.teamHealth(0), this.teamHealth(1));
    if (result === 'OT') {
      for (const t of this.tanks) t.health = 1; // overtime: the next hit wins
    } else if (result !== null) {
      this.endGame(result);
      return;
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

      for (const t of this.tanks) {
        if (t.dead && this.tanks.length > 2) continue; // 2v2: a fallen tank can't take pick-ups
        if (p.isCollidingWith(t.pos, 25)) {
          t.applyPowerUp(p.type);
          this.powerups.splice(i, 1);
          break;
        }
      }
    }

    // Sweeping lasers: a tick of damage every few ticks while a tank is in the beam (shield blocks it)
    if (this.simTicks % BALANCE.laser.everyTicks === 0) {
      const t = this.simTimeMs / 1000;
      for (const laser of this.lasers) {
        for (const tank of this.tanks) {
          if (!tank.dead && laser.hits(tank.pos.x, tank.pos.y, t)) tank.hit(false, BALANCE.laser.damage);
        }
      }
    }

    // Mines: arm, then blow when a tank is close; the blast hurts everyone in range (shield blocks)
    for (let i = this.mines.length - 1; i >= 0; i--) {
      const m = this.mines[i];
      m.update();
      if (!m.armed || !(this.tanks.some((t) => !t.dead && Math.hypot(t.pos.x - m.x, t.pos.y - m.y) < BALANCE.mine.trigger))) continue;
      for (const t of this.tanks) {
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
      for (const tank of this.tanks) {
        if (tank.dead) continue;

        // Friendly fire is always off in 2v2 (teammates); in 1v1 the setting decides whether your own bullet can hit you
        if (this.teamSize === 2 ? this.tanks[b.ownerId - 1]?.team === tank.team : !this.settings.friendlyFire && b.ownerId === tank.id) continue;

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
    const tanks = this.tanks;
    this.fx.observe(tanks, this.bullets, this.powerups, this.mines, this.crates);
    this.fx.update(tanks);
    this.fx.countdown(this.countdown);
    const o = this.renderOffset;
    const shifted = isGuest && (o.x !== 0 || o.y !== 0);
    const me = this.tanks[this.mySlot];
    if (shifted) {
      me.pos.x += o.x;
      me.pos.y += o.y;
    }

    // Cloak: the owner (and in 2v2 their teammate) still sees the tank; everyone else barely does
    const viewer = this.mode === 'ai' ? 1 : this.mode === 'lan' ? this.mySlot + 1 : 0;
    const viewerTeam = this.tanks[viewer - 1]?.team ?? -1;
    for (const t of this.tanks) t.cloakAlpha = viewer === 0 ? 0.3 : viewer === t.id || (this.teamSize === 2 && t.team === viewerTeam) ? 0.5 : 0.1;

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

    this.renderSystem.scale = scale;
    try {
      // Delegate to RenderSystem
      this.renderSystem.render(
        this.ctx,
        {
          tanks: this.tanks,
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
        me.pos.x -= o.x;
        me.pos.y -= o.y;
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
    this.fx.viewer = this.mode === 'local' ? -1 : guest ? this.mySlot : 0;
    this.fx.viewerTeam = this.tanks[this.fx.viewer]?.team ?? -1;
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
    this.makeTanks();
    this.gameRulesSystem.reset(t0);
    this.suddenDeathActive = false;
    this.ringRadius = BALANCE.ring.startRadius;
    this.ringWarn = false;
    this.lastPowerUpTime = t0;
    for (const g of this.guests) {
      g.queue = [];
      g.last = { ...Game.IDLE_INPUT };
      g.emptyTicks = 0;
    }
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
      for (const g of this.guests) g.queue = [];
      this.animationFrameId = requestAnimationFrame(this.gameLoop);
    }
  }

  public reset(): void {
    this.bullets = [];
    this.particles = [];
    this.powerups = [];
    this.fx.reset();
    this.createMap();

    this.makeTanks();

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
    this.guests = Array.from({ length: MAX_TANKS }, () => newGuestIn());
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
    this.fx.roundEnd((this.lastWinner ?? 1) as 1 | 2, this.scores.p1, this.scores.p2, this.teamSize === 2 ? (this.lastWinner === 2 ? 'ORANGE' : 'CYAN') : undefined);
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
      // 2v2 only: every tank by slot (empty in 1v1, which keeps using the p1/p2 fields)
      t4: this.teamSize === 2
        ? this.tanks.map((t) => ({
          nick: t.nick, team: t.team, hp: Math.max(0, Math.round(t.health)), max: Math.round(t.maxHealth), fx: effects(t),
          ammo: t.ammo, maxAmmo: t.maxAmmo, reloading: t.isReloading, charge: this.settings.charging ? charge(t) : 0,
          mines: t.mines, dash: t.dashCd === 0, out: this.gone.has(t.id - 1),
        }))
        : [],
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

  /** The tank this screen drives (the host's, or the guest's own seat). */
  public getMyTank(): Tank {
    return this.tanks[this.mySlot];
  }

  /** Any tank by slot (test hook). */
  public getTank(slot: number): Tank | undefined {
    return this.tanks[slot];
  }

  /** 1 / 2: the team (A / B) this screen plays for. */
  public getMyTeam(): 1 | 2 {
    return (this.tanks[this.mySlot]?.team ?? 0) === 0 ? 1 : 2;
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
    this.lanNetworkManager?.setCallbacks({ onInputs: undefined, onSnapshot: undefined, onGameOver: undefined, onRound: undefined, onSlotLeft: undefined });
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

  public getAssignedTankId(): number | null {
    return this.assignedTankId;
  }
}
