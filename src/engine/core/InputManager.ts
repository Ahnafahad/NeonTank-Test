// Input Manager - Unified keyboard and touch input handling
import { Vector } from '../utils/Vector';
import { Constants } from '../utils/Constants';

export interface PlayerInput {
  movement: Vector;
  shoot: boolean;
  chargeLevel: number;
}

export class InputManager {
  private keyboardState: Map<string, boolean> = new Map();
  private touchState: Map<number, { x: number; y: number }> = new Map();

  // Virtual joystick data (for mobile)
  private joystickData: {
    player1: { movement: Vector; active: boolean };
    player2: { movement: Vector; active: boolean };
  } = {
    player1: { movement: Vector.zero(), active: false },
    player2: { movement: Vector.zero(), active: false },
  };

  // Twin-stick: right stick aims independently of movement (per-device preference, set by the mobile UI)
  public twinStick = false;
  private aimStick: Record<1 | 2, Vector | null> = { 1: null, 2: null };
  // DASH / MINE touch buttons per player slot
  private extraButtons = { dash: { 1: false, 2: false }, mine: { 1: false, 2: false } };

  // Shoot button state (for mobile)
  private shootButtonState: {
    player1: boolean;
    player2: boolean;
  } = {
    player1: false,
    player2: false,
  };

  // Gamepad (standard mapping): pad 0 drives the WASD player, pad 1 the arrows player
  public onPadStart?: () => void; // Start pressed (edge)
  private padStartPrev = false;
  private static readonly PAD_KEYS = [
    { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', shoot: 'Space', dash: 'ShiftLeft', mine: 'KeyE' },
    { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', shoot: 'Enter', dash: 'ShiftRight', mine: 'Slash' },
  ] as const;

  /** Poll connected pads into virtual key states (and the aim stick when twin-stick is on). Cheap; safe to call often. */
  pollPads(into?: { [key: string]: boolean }): void {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const dz = Constants.INPUT_DEADZONE;
    let start = false;
    for (let i = 0; i < 2; i++) {
      const gp = pads[i];
      if (!gp || !gp.connected) continue;
      const b = (n: number) => !!gp.buttons[n]?.pressed;
      start = start || b(9);
      if (!into) continue;
      const k = InputManager.PAD_KEYS[i];
      const x = gp.axes[0] ?? 0;
      const y = gp.axes[1] ?? 0;
      const stick = Math.hypot(x, y) > dz;
      if ((stick && y < -dz) || b(12)) into[k.up] = true;
      if ((stick && y > dz) || b(13)) into[k.down] = true;
      if ((stick && x < -dz) || b(14)) into[k.left] = true;
      if ((stick && x > dz) || b(15)) into[k.right] = true;
      if (b(0) || b(7)) into[k.shoot] = true;
      if (b(1) || b(4)) into[k.dash] = true;
      if (b(2) || b(5)) into[k.mine] = true;
      if (this.twinStick) {
        const rx = gp.axes[2] ?? 0;
        const ry = gp.axes[3] ?? 0;
        this.setAimStick((i + 1) as 1 | 2, Math.hypot(rx, ry) > dz ? new Vector(rx, ry) : null);
      }
    }
    if (start && !this.padStartPrev) this.onPadStart?.();
    this.padStartPrev = start;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.keyboardState.set(e.code, true);

    // Prevent default for game keys
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Slash'].includes(e.code)) {
      e.preventDefault();
    }
  };
  private onKeyUp = (e: KeyboardEvent): void => {
    this.keyboardState.set(e.code, false);
  };
  // alt-tab / lost focus would otherwise leave keys stuck down
  private clearKeys = (): void => {
    this.keyboardState.clear();
  };

  constructor() {
    this.initKeyboard();
  }

  private initKeyboard(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('keyup', this.onKeyUp);
      window.addEventListener('blur', this.clearKeys);
    }
  }

  // Keyboard methods
  isKeyPressed(code: string): boolean {
    return this.keyboardState.get(code) || false;
  }

  getKeyboardState(): { [key: string]: boolean } {
    const state: { [key: string]: boolean } = {};
    this.keyboardState.forEach((value, key) => {
      state[key] = value;
    });

    // Synthesize virtual key states from joystick input for Player 1 (WASD + Space)
    if (this.joystickData.player1.active) {
      const m = this.joystickData.player1.movement;
      const threshold = Constants.INPUT_DEADZONE;
      state['KeyW'] = m.y < -threshold;
      state['KeyS'] = m.y > threshold;
      state['KeyA'] = m.x < -threshold;
      state['KeyD'] = m.x > threshold;
    }
    if (this.shootButtonState.player1) {
      state['Space'] = true;
    }
    this.pollPads(state);
    if (this.extraButtons.dash[1]) state['ShiftLeft'] = true;
    if (this.extraButtons.mine[1]) state['KeyE'] = true;
    if (this.extraButtons.dash[2]) state['ShiftRight'] = true;
    if (this.extraButtons.mine[2]) state['Slash'] = true;

    // Synthesize virtual key states from joystick input for Player 2 (Arrows + Enter)
    if (this.joystickData.player2.active) {
      const m = this.joystickData.player2.movement;
      const threshold = Constants.INPUT_DEADZONE;
      state['ArrowUp'] = m.y < -threshold;
      state['ArrowDown'] = m.y > threshold;
      state['ArrowLeft'] = m.x < -threshold;
      state['ArrowRight'] = m.x > threshold;
    }
    if (this.shootButtonState.player2) {
      state['Enter'] = true;
    }

    return state;
  }

  setAimStick(slot: 1 | 2, v: Vector | null): void {
    this.aimStick[slot] = v && v.mag() > Constants.INPUT_DEADZONE ? v : null;
  }

  getAimStick(slot: 1 | 2): Vector | null {
    return this.aimStick[slot];
  }

  /** Touch move stick direction when tilted past the deadzone, else null. */
  getTouchMove(slot: 1 | 2): Vector | null {
    const j = slot === 1 ? this.joystickData.player1 : this.joystickData.player2;
    return j.active && j.movement.mag() > Constants.INPUT_DEADZONE ? j.movement : null;
  }

  setDashButton(slot: 1 | 2, pressed: boolean): void {
    this.extraButtons.dash[slot] = pressed;
  }

  setMineButton(slot: 1 | 2, pressed: boolean): void {
    this.extraButtons.mine[slot] = pressed;
  }

  // Mobile joystick methods
  setJoystickMovement(playerIndex: number, movement: Vector): void {
    if (playerIndex === 1) {
      this.joystickData.player1.movement = movement;
      this.joystickData.player1.active = true;
    } else if (playerIndex === 2) {
      this.joystickData.player2.movement = movement;
      this.joystickData.player2.active = true;
    }
  }

  resetJoystick(playerIndex: number): void {
    if (playerIndex === 1) {
      this.joystickData.player1.movement = Vector.zero();
      this.joystickData.player1.active = false;
    } else if (playerIndex === 2) {
      this.joystickData.player2.movement = Vector.zero();
      this.joystickData.player2.active = false;
    }
  }

  setShootButton(playerIndex: number, pressed: boolean): void {
    if (playerIndex === 1) {
      this.shootButtonState.player1 = pressed;
    } else if (playerIndex === 2) {
      this.shootButtonState.player2 = pressed;
    }
  }

  // Unified API - works for both keyboard and touch
  getMovementVector(playerIndex: number, controls: { up: string; down: string; left: string; right: string }): Vector {
    // Check if mobile joystick is active
    if (playerIndex === 1 && this.joystickData.player1.active) {
      return this.joystickData.player1.movement;
    }
    if (playerIndex === 2 && this.joystickData.player2.active) {
      return this.joystickData.player2.movement;
    }

    // Keyboard input
    let x = 0;
    let y = 0;

    if (this.isKeyPressed(controls.up)) y = -1;
    if (this.isKeyPressed(controls.down)) y = 1;
    if (this.isKeyPressed(controls.left)) x = -1;
    if (this.isKeyPressed(controls.right)) x = 1;

    if (x === 0 && y === 0) return Vector.zero();

    return new Vector(x, y).normalize();
  }

  isShootPressed(playerIndex: number, shootKey: string): boolean {
    // Check mobile shoot button
    if (playerIndex === 1 && this.shootButtonState.player1) return true;
    if (playerIndex === 2 && this.shootButtonState.player2) return true;

    // Keyboard
    return this.isKeyPressed(shootKey);
  }

  // Platform detection
  isMobile(): boolean {
    if (typeof window === 'undefined') return false;

    // pointer:coarse also catches iPadOS (which reports a desktop user agent)
    return window.matchMedia?.('(pointer: coarse)').matches ||
      /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  }

  getOrientation(): 'portrait' | 'landscape' {
    if (typeof window === 'undefined') return 'landscape';

    return window.innerHeight > window.innerWidth ? 'portrait' : 'landscape';
  }

  // Cleanup
  destroy(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
      window.removeEventListener('keyup', this.onKeyUp);
      window.removeEventListener('blur', this.clearKeys);
    }
    this.keyboardState.clear();
    this.touchState.clear();
  }
}
