// Compact little-endian binary messages for the 'fast' (unreliable) DataChannel.
// aim: explicit aim angle in radians (twin-stick / touch assist) or null = face the movement direction
export interface NetInput { mx: number; my: number; shoot: boolean; charge: number; dash: boolean; mine: boolean; aim: number | null }
export interface NetTank {
  x: number; y: number; rot: number; vx: number; vy: number;
  health: number; ammo: number; charge: number;
  alive: boolean; shield: boolean; speed: boolean; reloading: boolean;
  weapon: number; // 0 NORMAL, 1 SHOTGUN, 2 LASER, 3 SPREAD
  bounce: boolean; cloak: boolean; protect: boolean; // Bounce+ active, cloaked, spawn-protected
  mines: number; // mines carried, 0..3
  dash: number; // dash cooldown counter in frames (0 = ready)
  slot: number; // 0 = host, 1..3 = guests; also the tank's index in the snapshot
  team: number; // 0 = A (cyan family), 1 = B (orange family)
}
// type: 0 NORMAL, 1 CHARGE, 2 SHOTGUN, 3 LASER
export interface NetBullet { id: number; x: number; y: number; vx: number; vy: number; owner: number; type: number }
export interface NetPowerUp { id: number; type: number; x: number; y: number; tele: boolean; blink: boolean } // tele: spawn telegraph, not collectable yet; blink: about to despawn
export interface NetMine { id: number; x: number; y: number; owner: number; armed: boolean }
export interface NetCrate { index: number; hp: number }
export interface NetSnapshot {
  tick: number; ack: number; score1: number; score2: number; timeLeft: number;
  tanks: NetTank[]; bullets: NetBullet[]; powerups: NetPowerUp[]; mines: NetMine[]; crates: NetCrate[];
}

export const MSG_SNAPSHOT = 1;
export const MSG_INPUT = 2;
// Bump on ANY wire-format or gameplay-protocol change. Byte 1 of every binary message, and
// `ver` in ctrl ready/start, so an old tab against a new deploy gets "Reload to update".
export const PROTOCOL_VERSION = 6;
export const MAX_TANKS = 4; // 1v1 = 2, 2v2 = 4

// Hard caps keep the worst-case snapshot well inside the scratch buffer (~11 KB) and bound decode loops.
export const MAX_BULLETS = 256;
export const MAX_POWERUPS = 32;
export const MAX_MINES = 16;
export const MAX_CRATES = 1024;

// One shared scratch buffer: encode writes here, then returns a right-sized copy.
const scratch = new ArrayBuffer(16 * 1024);
const w = new DataView(scratch);
const LE = true;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function msgType(buf: ArrayBuffer): number {
  if (buf.byteLength < 2) throw new Error('short message');
  const v = new DataView(buf);
  if (v.getUint8(1) !== PROTOCOL_VERSION) throw new Error(`protocol version ${v.getUint8(1)} != ${PROTOCOL_VERSION}`);
  return v.getUint8(0);
}

const INPUT_BYTES = 5;
// Aim angle -> 1..255 (0 = none), ~1.4 degree steps
const encodeAim = (a: number | null) =>
  a === null || !Number.isFinite(a) ? 0 : 1 + Math.round((((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI) * 254) % 255;
const decodeAim = (q: number) => (q === 0 ? null : ((q - 1) / 254) * 2 * Math.PI);

const num = (v: number) => (Number.isFinite(v) ? v : 0);
const finite = (...n: number[]) => n.every(Number.isFinite);

export function encodeSnapshot(s: NetSnapshot): ArrayBuffer {
  let o = 0;
  w.setUint8(o, MSG_SNAPSHOT); o += 1;
  w.setUint8(o, PROTOCOL_VERSION); o += 1;
  w.setUint32(o, s.tick >>> 0, LE); o += 4;
  w.setUint16(o, s.ack & 0xffff, LE); o += 2;
  w.setUint8(o, s.score1); o += 1;
  w.setUint8(o, s.score2); o += 1;
  w.setFloat32(o, num(s.timeLeft), LE); o += 4;
  const tanks = s.tanks.length > MAX_TANKS ? s.tanks.slice(0, MAX_TANKS) : s.tanks;
  w.setUint8(o, tanks.length); o += 1;
  for (const t of tanks) {
    w.setUint8(o, (t.slot & 3) | ((t.team & 1) << 2)); o += 1;
    w.setFloat32(o, num(t.x), LE); o += 4;
    w.setFloat32(o, num(t.y), LE); o += 4;
    w.setFloat32(o, num(t.rot), LE); o += 4;
    w.setFloat32(o, num(t.vx), LE); o += 4;
    w.setFloat32(o, num(t.vy), LE); o += 4;
    w.setInt16(o, Math.round(t.health), LE); o += 2;
    w.setUint8(o, clamp(Math.round(t.ammo), 0, 255)); o += 1;
    w.setUint8(o, Math.round(clamp(t.charge, 0, 1) * 255)); o += 1;
    w.setUint16(o, (+t.alive) | (+t.shield << 1) | (+t.speed << 2) | (+t.reloading << 3) | ((t.weapon & 3) << 4)
      | (+t.bounce << 6) | (+t.cloak << 7) | (+t.protect << 8) | ((t.mines & 3) << 9), LE); o += 2;
    w.setUint8(o, clamp(Math.round(t.dash), 0, 255)); o += 1;
  }
  const bullets = s.bullets.length > MAX_BULLETS ? s.bullets.slice(0, MAX_BULLETS) : s.bullets;
  w.setUint16(o, bullets.length, LE); o += 2;
  for (const b of bullets) {
    w.setUint16(o, b.id & 0xffff, LE); o += 2;
    w.setFloat32(o, b.x, LE); o += 4;
    w.setFloat32(o, b.y, LE); o += 4;
    w.setFloat32(o, b.vx, LE); o += 4;
    w.setFloat32(o, b.vy, LE); o += 4;
    w.setUint8(o, (b.owner & 3) | ((b.type & 3) << 2)); o += 1;
  }
  const powerups = s.powerups.length > MAX_POWERUPS ? s.powerups.slice(0, MAX_POWERUPS) : s.powerups;
  w.setUint8(o, powerups.length); o += 1;
  for (const p of powerups) {
    w.setUint16(o, p.id & 0xffff, LE); o += 2;
    w.setUint8(o, (p.type & 0x3f) | (p.blink ? 0x40 : 0) | (p.tele ? 0x80 : 0)); o += 1;
    w.setFloat32(o, p.x, LE); o += 4;
    w.setFloat32(o, p.y, LE); o += 4;
  }
  const mines = s.mines.length > MAX_MINES ? s.mines.slice(0, MAX_MINES) : s.mines;
  w.setUint8(o, mines.length); o += 1;
  for (const m of mines) {
    w.setUint16(o, m.id & 0xffff, LE); o += 2;
    w.setUint16(o, clamp(Math.round(m.x), 0, 0xffff), LE); o += 2;
    w.setUint16(o, clamp(Math.round(m.y), 0, 0xffff), LE); o += 2;
    w.setUint8(o, (m.owner & 3) | (+m.armed << 2)); o += 1;
  }
  const crates = s.crates.length > MAX_CRATES ? s.crates.slice(0, MAX_CRATES) : s.crates;
  w.setUint16(o, crates.length, LE); o += 2;
  for (const c of crates) {
    w.setUint16(o, c.index, LE); o += 2;
    w.setInt16(o, Math.round(c.hp), LE); o += 2;
  }
  return scratch.slice(0, o);
}

/** A copy of an encoded snapshot with a different input ack (each guest acks its own input stream). */
export function withAck(buf: ArrayBuffer, ack: number): ArrayBuffer {
  const c = buf.slice(0);
  new DataView(c).setUint16(6, ack & 0xffff, LE);
  return c;
}

/** Throws on a wrong version, wrong message type, bad counts, NaN/Infinity, or a length mismatch. */
export function decodeSnapshot(buf: ArrayBuffer): NetSnapshot {
  if (msgType(buf) !== MSG_SNAPSHOT) throw new Error('not a snapshot');
  const r = new DataView(buf);
  let o = 2;
  const tick = r.getUint32(o, LE); o += 4;
  const ack = r.getUint16(o, LE); o += 2;
  const score1 = r.getUint8(o); o += 1;
  const score2 = r.getUint8(o); o += 1;
  const timeLeft = r.getFloat32(o, LE); o += 4;
  const nt = r.getUint8(o); o += 1;
  if (nt < 1 || nt > MAX_TANKS) throw new Error('bad tank count');
  const readTank = (): NetTank => {
    const meta = r.getUint8(o); o += 1;
    const x = r.getFloat32(o, LE); o += 4;
    const y = r.getFloat32(o, LE); o += 4;
    const rot = r.getFloat32(o, LE); o += 4;
    const vx = r.getFloat32(o, LE); o += 4;
    const vy = r.getFloat32(o, LE); o += 4;
    const health = r.getInt16(o, LE); o += 2;
    const ammo = r.getUint8(o); o += 1;
    const charge = r.getUint8(o) / 255; o += 1;
    const f = r.getUint16(o, LE); o += 2;
    const dash = r.getUint8(o); o += 1;
    if (!finite(x, y, rot, vx, vy)) throw new Error('bad tank');
    return {
      x, y, rot, vx, vy, health, ammo, charge,
      alive: !!(f & 1), shield: !!(f & 2), speed: !!(f & 4), reloading: !!(f & 8),
      weapon: (f >> 4) & 3, bounce: !!(f & 64), cloak: !!(f & 128), protect: !!(f & 256), mines: (f >> 9) & 3, dash, slot: meta & 3, team: (meta >> 2) & 1,
    };
  };
  const tanks: NetTank[] = Array.from({ length: nt }, readTank);
  const nb = r.getUint16(o, LE); o += 2;
  if (nb > MAX_BULLETS) throw new Error('too many bullets');
  const bullets: NetBullet[] = new Array(nb);
  for (let i = 0; i < bullets.length; i++) {
    const id = r.getUint16(o, LE); o += 2;
    const x = r.getFloat32(o, LE); o += 4;
    const y = r.getFloat32(o, LE); o += 4;
    const vx = r.getFloat32(o, LE); o += 4;
    const vy = r.getFloat32(o, LE); o += 4;
    const owner = r.getUint8(o); o += 1;
    if (!finite(x, y, vx, vy)) throw new Error('bad bullet');
    bullets[i] = { id, x, y, vx, vy, owner: owner & 3, type: (owner >> 2) & 3 };
  }
  const np = r.getUint8(o); o += 1;
  if (np > MAX_POWERUPS) throw new Error('too many powerups');
  const powerups: NetPowerUp[] = new Array(np);
  for (let i = 0; i < powerups.length; i++) {
    const id = r.getUint16(o, LE); o += 2;
    const tb = r.getUint8(o); o += 1;
    const x = r.getFloat32(o, LE); o += 4;
    const y = r.getFloat32(o, LE); o += 4;
    if (!finite(x, y)) throw new Error('bad powerup');
    powerups[i] = { id, type: tb & 0x3f, x, y, tele: !!(tb & 0x80), blink: !!(tb & 0x40) };
  }
  const nm = r.getUint8(o); o += 1;
  if (nm > MAX_MINES) throw new Error('too many mines');
  const mines: NetMine[] = new Array(nm);
  for (let i = 0; i < nm; i++) {
    const id = r.getUint16(o, LE); o += 2;
    const x = r.getUint16(o, LE); o += 2;
    const y = r.getUint16(o, LE); o += 2;
    const f = r.getUint8(o); o += 1;
    mines[i] = { id, x, y, owner: f & 3, armed: !!(f & 4) };
  }
  const nc = r.getUint16(o, LE); o += 2;
  if (nc > MAX_CRATES) throw new Error('too many crates');
  const crates: NetCrate[] = new Array(nc);
  for (let i = 0; i < crates.length; i++) {
    const index = r.getUint16(o, LE); o += 2;
    const hp = r.getInt16(o, LE); o += 2;
    crates[i] = { index, hp };
  }
  if (o !== buf.byteLength) throw new Error('length mismatch');
  if (!finite(timeLeft)) throw new Error('bad time');
  return { tick, ack, score1, score2, timeLeft, tanks, bullets, powerups, mines, crates };
}

export function encodeInputs(latestSeq: number, inputs: NetInput[]): ArrayBuffer {
  const n = Math.min(inputs.length, 4);
  const start = inputs.length - n;
  let o = 0;
  w.setUint8(o, MSG_INPUT); o += 1;
  w.setUint8(o, PROTOCOL_VERSION); o += 1;
  w.setUint16(o, latestSeq & 0xffff, LE); o += 2;
  w.setUint8(o, n); o += 1;
  for (let i = start; i < inputs.length; i++) {
    const inp = inputs[i];
    w.setInt8(o, Math.round(clamp(inp.mx || 0, -1, 1) * 127)); o += 1;
    w.setInt8(o, Math.round(clamp(inp.my || 0, -1, 1) * 127)); o += 1;
    w.setUint8(o, (inp.shoot ? 1 : 0) | (inp.dash ? 2 : 0) | (inp.mine ? 4 : 0)); o += 1;
    w.setUint8(o, Math.round(clamp(inp.charge || 0, 0, 1) * 255)); o += 1;
    w.setUint8(o, encodeAim(inp.aim)); o += 1;
  }
  return scratch.slice(0, o);
}

export function decodeInputs(buf: ArrayBuffer): { latestSeq: number; inputs: NetInput[] } {
  if (msgType(buf) !== MSG_INPUT) throw new Error('not an input');
  const r = new DataView(buf);
  const latestSeq = r.getUint16(2, LE);
  const n = r.getUint8(4);
  if (n > 4 || buf.byteLength !== 5 + n * INPUT_BYTES) throw new Error('bad input length');
  const inputs: NetInput[] = new Array(n);
  let o = 5;
  for (let i = 0; i < n; i++) {
    inputs[i] = {
      mx: r.getInt8(o) / 127,
      my: r.getInt8(o + 1) / 127,
      shoot: (r.getUint8(o + 2) & 1) === 1,
      dash: (r.getUint8(o + 2) & 2) === 2,
      mine: (r.getUint8(o + 2) & 4) === 4,
      charge: r.getUint8(o + 3) / 255,
      aim: decodeAim(r.getUint8(o + 4)),
    };
    o += INPUT_BYTES;
  }
  return { latestSeq, inputs };
}
