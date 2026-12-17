// Procedural WebAudio: every sound and the synthwave loop are synthesised here, no asset files.
// The AudioContext is created/resumed on the first user gesture (autoplay policy). Volumes and the
// sound/music toggles are read live from the settings store, so the Options menu works mid-game.
import { useSettingsStore } from '@/store/useSettingsStore';

type Bus = GainNode;
const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);
// Am | F | C | G, triad notes (midi) + bass root, one chord per bar of 16 steps
const CHORDS = [
  { bass: 45, notes: [57, 60, 64] },
  { bass: 41, notes: [53, 57, 60] },
  { bass: 48, notes: [60, 64, 67] },
  { bass: 43, notes: [55, 59, 62] },
];
const ARP = [0, 1, 2, 1, 0, 1, 2, 1, 0, 2, 1, 2, 0, 1, 2, 3];
const STEP_S = 60 / 104 / 4; // 104 BPM sixteenths
const MAX_VOICES = 28;

class Sfx {
  private ac: AudioContext | null = null;
  private master!: Bus;
  private sfxBus!: Bus;
  private musicBus!: Bus;
  private noise: AudioBuffer | null = null;
  private voices = 0;
  private last: Record<string, number> = {};
  private charge: ({ osc: OscillatorNode; gain: GainNode } | null)[] = [null, null, null, null];
  private musicWanted = false;
  private musicTimer: number | null = null;
  private nextStep = 0;
  private step = 0;

  constructor() {
    if (typeof window === 'undefined') return;
    const unlock = () => {
      this.ensure();
      if (this.ac && this.ac.state === 'running') {
        for (const e of ['pointerdown', 'keydown', 'touchstart']) window.removeEventListener(e, unlock, true);
      }
    };
    for (const e of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(e, unlock, true);
    useSettingsStore.subscribe(() => this.applyVolumes());
  }

  /** Create / resume the context. Only does anything after a user gesture has happened. */
  private ensure(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ac) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      try { this.ac = new AC(); } catch { return null; }
      const ac = this.ac;
      this.master = ac.createGain();
      const comp = ac.createDynamicsCompressor();
      this.master.connect(comp);
      comp.connect(ac.destination);
      this.sfxBus = ac.createGain();
      this.musicBus = ac.createGain();
      this.sfxBus.connect(this.master);
      this.musicBus.connect(this.master);
      const len = ac.sampleRate;
      this.noise = ac.createBuffer(1, len, ac.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.applyVolumes();
    }
    if (this.ac.state === 'suspended') void this.ac.resume();
    if (this.musicWanted && this.musicTimer === null) this.startScheduler();
    return this.ac;
  }

  private applyVolumes(): void {
    if (!this.ac) return;
    const s = useSettingsStore.getState();
    const t = this.ac.currentTime;
    this.sfxBus.gain.setTargetAtTime(s.soundEffects ? (s.sfxVolume / 100) * 0.9 : 0, t, 0.02);
    this.musicBus.gain.setTargetAtTime(s.musicEnabled && this.musicWanted ? (s.musicVolume / 100) * 0.35 : 0, t, 0.15);
  }

  private ready(): AudioContext | null {
    const ac = this.ac;
    if (!ac || ac.state !== 'running') return null;
    return useSettingsStore.getState().soundEffects ? ac : null;
  }

  /** Same sound can't retrigger faster than `gapMs` (stops a shotgun's 5 pellets being 5 sounds). */
  private gate(key: string, gapMs: number): boolean {
    const now = performance.now();
    if (now - (this.last[key] ?? -1e9) < gapMs) return false;
    this.last[key] = now;
    return true;
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0, bus: Bus = this.sfxBus): void {
    const ac = this.ac;
    if (!ac || this.voices >= MAX_VOICES) return;
    const t = ac.currentTime + delay;
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(bus);
    o.start(t);
    o.stop(t + dur + 0.02);
    this.voices++;
    o.onended = () => { this.voices--; };
  }

  private hiss(dur: number, vol: number, kind: BiquadFilterType, f0: number, f1: number, delay = 0, bus: Bus = this.sfxBus): void {
    const ac = this.ac;
    if (!ac || !this.noise || this.voices >= MAX_VOICES) return;
    const t = ac.currentTime + delay;
    const s = ac.createBufferSource();
    s.buffer = this.noise;
    const f = ac.createBiquadFilter();
    f.type = kind;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f);
    f.connect(g);
    g.connect(bus);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
    this.voices++;
    s.onended = () => { this.voices--; };
  }

  // ---- effects -----------------------------------------------------------------------------

  fire(kind: 'NORMAL' | 'CHARGE' | 'SHOTGUN' | 'LASER', own: boolean): void {
    if (!this.ready() || !this.gate('fire' + (own ? 1 : 0), 35)) return;
    const v = own ? 1 : 0.6;
    if (kind === 'CHARGE') {
      this.tone('sawtooth', 260, 50, 0.3, 0.3 * v);
      this.hiss(0.22, 0.3 * v, 'lowpass', 2200, 200);
    } else if (kind === 'SHOTGUN') {
      this.hiss(0.2, 0.5 * v, 'lowpass', 2800, 250);
      this.tone('square', 150, 50, 0.14, 0.2 * v);
    } else if (kind === 'LASER') {
      this.tone('sawtooth', 1500, 260, 0.16, 0.16 * v);
      this.tone('sine', 2200, 600, 0.1, 0.08 * v);
    } else {
      this.tone('square', 600, 170, 0.1, 0.17 * v);
      this.hiss(0.05, 0.12 * v, 'highpass', 3000, 3000);
    }
  }

  /** Called every frame for each tank: pitch (and level) rise with the charge fraction. */
  chargeLevel(i: number, frac: number, own: boolean): void {
    const ac = this.ready();
    const c = this.charge[i];
    if (!ac || frac <= 0) {
      if (c) {
        c.gain.gain.setTargetAtTime(0, c.osc.context.currentTime, 0.03);
        c.osc.stop(c.osc.context.currentTime + 0.2);
        this.charge[i] = null;
      }
      return;
    }
    let v = c;
    if (!v) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'triangle';
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start();
      v = this.charge[i] = { osc, gain };
    }
    const t = ac.currentTime;
    v.osc.frequency.setTargetAtTime(160 + frac * frac * 900, t, 0.04);
    v.gain.gain.setTargetAtTime((0.02 + frac * 0.07) * (own ? 1 : 0.5), t, 0.04);
  }

  hit(crit: boolean, own: boolean): void {
    if (!this.ready() || !this.gate('hit', 40)) return;
    const v = own ? 1 : 0.8;
    this.tone('sawtooth', crit ? 300 : 230, 50, crit ? 0.3 : 0.18, 0.3 * v);
    this.hiss(crit ? 0.22 : 0.12, 0.3 * v, 'bandpass', 1800, 300);
    if (crit) this.tone('sine', 1400, 2800, 0.12, 0.12 * v, 0.02);
  }

  block(): void {
    if (!this.ready() || !this.gate('block', 60)) return;
    this.tone('sine', 1000, 1500, 0.14, 0.2);
    this.tone('triangle', 2000, 2400, 0.08, 0.08, 0.02);
  }

  wall(): void {
    if (!this.ready() || !this.gate('wall', 30)) return;
    this.tone('square', 1300, 800, 0.035, 0.07);
    this.hiss(0.04, 0.08, 'highpass', 4000, 4000);
  }

  ricochet(): void {
    if (!this.ready() || !this.gate('ric', 40)) return;
    this.tone('sine', 2100, 650, 0.1, 0.13);
    this.tone('square', 1500, 900, 0.03, 0.06);
  }

  pickup(type: string): void {
    if (!this.ready() || !this.gate('pick', 60)) return;
    const base = type === 'HEALTH' ? 392 : type === 'SHIELD' ? 330 : 440;
    const r = type === 'HEALTH' ? [1, 1.25, 1.5] : [1, 1.5, 2];
    r.forEach((k, i) => this.tone('triangle', base * k, base * k * 1.01, 0.12, 0.2, i * 0.055));
  }

  spawn(): void {
    if (!this.ready() || !this.gate('spawn', 120)) return;
    this.tone('sine', 520, 1100, 0.18, 0.1);
  }

  explode(big: boolean): void {
    if (!this.ready() || !this.gate('boom', 80)) return;
    this.hiss(big ? 0.9 : 0.5, big ? 0.7 : 0.5, 'lowpass', 2600, 70);
    this.tone('sine', big ? 110 : 140, 28, big ? 0.7 : 0.4, big ? 0.6 : 0.4);
    if (big) this.tone('sawtooth', 70, 25, 0.5, 0.2);
  }

  crate(): void {
    if (!this.ready() || !this.gate('crate', 50)) return;
    this.hiss(0.16, 0.25, 'bandpass', 900, 250);
    this.tone('square', 190, 90, 0.1, 0.12);
  }

  mineDrop(): void {
    if (!this.ready() || !this.gate('mine', 80)) return;
    this.tone('square', 320, 220, 0.06, 0.12);
    this.tone('square', 320, 220, 0.06, 0.12, 0.09);
  }

  dash(): void {
    if (!this.ready() || !this.gate('dash', 120)) return;
    this.hiss(0.16, 0.2, 'bandpass', 500, 3500);
    this.tone('sine', 300, 900, 0.12, 0.08);
  }

  heartbeat(): void {
    if (!this.ready() || !this.gate('beat', 700)) return;
    this.tone('sine', 70, 40, 0.12, 0.3);
    this.tone('sine', 62, 38, 0.14, 0.22, 0.17);
  }

  /** Countdown beep. n = 3,2,1 then 0 for GO. */
  beep(n: number): void {
    if (!this.ready()) return;
    if (n > 0) this.tone('sine', 660, 660, 0.14, 0.25);
    else {
      this.tone('sine', 990, 990, 0.38, 0.28);
      this.tone('triangle', 1980, 1980, 0.3, 0.1);
    }
  }

  win(): void {
    if (!this.ready()) return;
    [523, 659, 784, 1047].forEach((f, i) => this.tone('triangle', f, f, 0.22, 0.2, 0.25 + i * 0.1));
  }

  lose(): void {
    if (!this.ready()) return;
    [392, 330, 262, 196].forEach((f, i) => this.tone('sawtooth', f, f * 0.98, 0.28, 0.12, 0.3 + i * 0.14));
  }

  // ---- music --------------------------------------------------------------------------------

  /** Start (or keep running) the synthwave loop. Whether it is audible follows the Music setting. */
  startMusic(): void {
    this.musicWanted = true;
    if (!this.ensure()) return;
    this.applyVolumes();
    if (this.musicTimer === null && this.ac && this.ac.state === 'running') this.startScheduler();
  }

  stopMusic(): void {
    this.musicWanted = false;
    this.applyVolumes();
    if (this.musicTimer !== null) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
  }

  private startScheduler(): void {
    if (!this.ac) return;
    this.nextStep = this.ac.currentTime + 0.1;
    this.step = 0;
    this.musicTimer = window.setInterval(() => this.pump(), 60);
  }

  private pump(): void {
    const ac = this.ac;
    if (!ac) return;
    while (this.nextStep < ac.currentTime + 0.2) {
      this.scheduleStep(this.step, this.nextStep);
      this.nextStep += STEP_S;
      this.step = (this.step + 1) % 64;
    }
  }

  private scheduleStep(step: number, at: number): void {
    const ac = this.ac;
    if (!ac) return;
    const chord = CHORDS[(step >> 4) & 3];
    const s16 = step & 15;
    const note = (type: OscillatorType, f: number, dur: number, vol: number, cut: number) => {
      const o = ac.createOscillator();
      const flt = ac.createBiquadFilter();
      const g = ac.createGain();
      o.type = type;
      o.frequency.value = f;
      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(cut, at);
      flt.frequency.exponentialRampToValueAtTime(Math.max(80, cut * 0.25), at + dur);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(vol, at + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(flt);
      flt.connect(g);
      g.connect(this.musicBus);
      o.start(at);
      o.stop(at + dur + 0.02);
    };
    // driving 8th-note bass, octave jump on the off-beat
    if (s16 % 2 === 0) note('sawtooth', midi(chord.bass + (s16 % 4 === 2 ? 12 : 0)), STEP_S * 1.8, 0.5, 900);
    // 16th arpeggio, a bar of triad tones + octave
    const a = ARP[s16];
    const nn = a === 3 ? chord.notes[0] + 12 : chord.notes[a];
    note('square', midi(nn + 12), STEP_S * 0.9, 0.12, 2800);
    // drums: kick on the beat, snare on 2 and 4, closed hats on the 8ths
    if (s16 % 4 === 0) {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.frequency.setValueAtTime(150, at);
      o.frequency.exponentialRampToValueAtTime(40, at + 0.12);
      g.gain.setValueAtTime(0.7, at);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
      o.connect(g);
      g.connect(this.musicBus);
      o.start(at);
      o.stop(at + 0.2);
    }
    if (s16 === 4 || s16 === 12) this.noiseAt(at, 0.14, 0.3, 'bandpass', 1800);
    if (s16 % 2 === 0) this.noiseAt(at, 0.04, 0.1, 'highpass', 7000);
  }

  private noiseAt(at: number, dur: number, vol: number, kind: BiquadFilterType, freq: number): void {
    const ac = this.ac;
    if (!ac || !this.noise) return;
    const s = ac.createBufferSource();
    s.buffer = this.noise;
    const f = ac.createBiquadFilter();
    f.type = kind;
    f.frequency.value = freq;
    const g = ac.createGain();
    g.gain.setValueAtTime(vol, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    s.connect(f);
    f.connect(g);
    g.connect(this.musicBus);
    s.start(at, Math.random() * 0.5);
    s.stop(at + dur + 0.02);
  }
}

export const sfx = new Sfx();

/** Phone-only haptics. No-op on desktop and when Reduce effects is on. */
export function vibrate(ms: number): void {
  if (typeof navigator === 'undefined' || !navigator.vibrate) return;
  if (useSettingsStore.getState().reduceEffects) return;
  if (!window.matchMedia('(pointer: coarse)').matches) return;
  navigator.vibrate(ms);
}
