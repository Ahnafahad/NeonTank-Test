// Compact little-endian binary messages for the 'fast' (unreliable) DataChannel.
export interface NetInput { mx: number; my: number; shoot: boolean; charge: number }
export interface NetTank {
  x: number; y: number; rot: number; vx: number; vy: number;
  health: number; ammo: number; charge: number;
  alive: boolean; shield: boolean; speed: boolean; rapid: boolean; reloading: boolean;
}
export interface NetBullet { id: number; x: number; y: number; vx: number; vy: number; owner: number }
export interface NetPowerUp { id: number; type: number; x: number; y: number }
export interface NetCrate { index: number; hp: number }
export interface NetSnapshot {
  tick: number; ack: number; score1: number; score2: number; timeLeft: number;
  tanks: [NetTank, NetTank]; bullets: NetBullet[]; powerups: NetPowerUp[]; crates: NetCrate[];
}

export const MSG_SNAPSHOT = 1;
export const MSG_INPUT = 2;

// One shared scratch buffer: encode writes here, then returns a right-sized copy.
const scratch = new ArrayBuffer(16 * 1024);
const w = new DataView(scratch);
const LE = true;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function msgType(buf: ArrayBuffer): number {
  return new DataView(buf).getUint8(0);
}

export function encodeSnapshot(s: NetSnapshot): ArrayBuffer {
  let o = 0;
  w.setUint8(o, MSG_SNAPSHOT); o += 1;
  w.setUint32(o, s.tick >>> 0, LE); o += 4;
  w.setUint16(o, s.ack & 0xffff, LE); o += 2;
  w.setUint8(o, s.score1); o += 1;
  w.setUint8(o, s.score2); o += 1;
  w.setFloat32(o, s.timeLeft, LE); o += 4;
  for (const t of s.tanks) {
    w.setFloat32(o, t.x, LE); o += 4;
    w.setFloat32(o, t.y, LE); o += 4;
    w.setFloat32(o, t.rot, LE); o += 4;
    w.setFloat32(o, t.vx, LE); o += 4;
    w.setFloat32(o, t.vy, LE); o += 4;
    w.setInt16(o, Math.round(t.health), LE); o += 2;
    w.setUint8(o, clamp(Math.round(t.ammo), 0, 255)); o += 1;
    w.setUint8(o, Math.round(clamp(t.charge, 0, 1) * 255)); o += 1;
    w.setUint8(o, (+t.alive) | (+t.shield << 1) | (+t.speed << 2) | (+t.rapid << 3) | (+t.reloading << 4)); o += 1;
  }
  // ponytail: no overflow guard; 16 KB fits ~700 bullets, far beyond any real match.
  w.setUint16(o, s.bullets.length, LE); o += 2;
  for (const b of s.bullets) {
    w.setUint16(o, b.id & 0xffff, LE); o += 2;
    w.setFloat32(o, b.x, LE); o += 4;
    w.setFloat32(o, b.y, LE); o += 4;
    w.setFloat32(o, b.vx, LE); o += 4;
    w.setFloat32(o, b.vy, LE); o += 4;
    w.setUint8(o, b.owner); o += 1;
  }
  w.setUint8(o, s.powerups.length); o += 1;
  for (const p of s.powerups) {
    w.setUint16(o, p.id & 0xffff, LE); o += 2;
    w.setUint8(o, p.type); o += 1;
    w.setFloat32(o, p.x, LE); o += 4;
    w.setFloat32(o, p.y, LE); o += 4;
  }
  w.setUint16(o, s.crates.length, LE); o += 2;
  for (const c of s.crates) {
    w.setUint16(o, c.index, LE); o += 2;
    w.setInt16(o, Math.round(c.hp), LE); o += 2;
  }
  return scratch.slice(0, o);
}

export function decodeSnapshot(buf: ArrayBuffer): NetSnapshot {
  const r = new DataView(buf);
  let o = 1;
  const tick = r.getUint32(o, LE); o += 4;
  const ack = r.getUint16(o, LE); o += 2;
  const score1 = r.getUint8(o); o += 1;
  const score2 = r.getUint8(o); o += 1;
  const timeLeft = r.getFloat32(o, LE); o += 4;
  const readTank = (): NetTank => {
    const x = r.getFloat32(o, LE); o += 4;
    const y = r.getFloat32(o, LE); o += 4;
    const rot = r.getFloat32(o, LE); o += 4;
    const vx = r.getFloat32(o, LE); o += 4;
    const vy = r.getFloat32(o, LE); o += 4;
    const health = r.getInt16(o, LE); o += 2;
    const ammo = r.getUint8(o); o += 1;
    const charge = r.getUint8(o) / 255; o += 1;
    const f = r.getUint8(o); o += 1;
    return {
      x, y, rot, vx, vy, health, ammo, charge,
      alive: !!(f & 1), shield: !!(f & 2), speed: !!(f & 4), rapid: !!(f & 8), reloading: !!(f & 16),
    };
  };
  const tanks: [NetTank, NetTank] = [readTank(), readTank()];
  const bullets: NetBullet[] = new Array(r.getUint16(o, LE)); o += 2;
  for (let i = 0; i < bullets.length; i++) {
    const id = r.getUint16(o, LE); o += 2;
    const x = r.getFloat32(o, LE); o += 4;
    const y = r.getFloat32(o, LE); o += 4;
    const vx = r.getFloat32(o, LE); o += 4;
    const vy = r.getFloat32(o, LE); o += 4;
    const owner = r.getUint8(o); o += 1;
    bullets[i] = { id, x, y, vx, vy, owner };
  }
  const powerups: NetPowerUp[] = new Array(r.getUint8(o)); o += 1;
  for (let i = 0; i < powerups.length; i++) {
    const id = r.getUint16(o, LE); o += 2;
    const type = r.getUint8(o); o += 1;
    const x = r.getFloat32(o, LE); o += 4;
    const y = r.getFloat32(o, LE); o += 4;
    powerups[i] = { id, type, x, y };
  }
  const crates: NetCrate[] = new Array(r.getUint16(o, LE)); o += 2;
  for (let i = 0; i < crates.length; i++) {
    const index = r.getUint16(o, LE); o += 2;
    const hp = r.getInt16(o, LE); o += 2;
    crates[i] = { index, hp };
  }
  return { tick, ack, score1, score2, timeLeft, tanks, bullets, powerups, crates };
}

export function encodeInputs(latestSeq: number, inputs: NetInput[]): ArrayBuffer {
  const n = Math.min(inputs.length, 4);
  const start = inputs.length - n;
  let o = 0;
  w.setUint8(o, MSG_INPUT); o += 1;
  w.setUint16(o, latestSeq & 0xffff, LE); o += 2;
  w.setUint8(o, n); o += 1;
  for (let i = start; i < inputs.length; i++) {
    const inp = inputs[i];
    w.setInt8(o, Math.round(clamp(inp.mx, -1, 1) * 127)); o += 1;
    w.setInt8(o, Math.round(clamp(inp.my, -1, 1) * 127)); o += 1;
    w.setUint8(o, inp.shoot ? 1 : 0); o += 1;
    w.setUint8(o, Math.round(clamp(inp.charge, 0, 1) * 255)); o += 1;
  }
  return scratch.slice(0, o);
}

export function decodeInputs(buf: ArrayBuffer): { latestSeq: number; inputs: NetInput[] } {
  const r = new DataView(buf);
  const latestSeq = r.getUint16(1, LE);
  const n = r.getUint8(3);
  const inputs: NetInput[] = new Array(n);
  let o = 4;
  for (let i = 0; i < n; i++) {
    inputs[i] = {
      mx: r.getInt8(o) / 127,
      my: r.getInt8(o + 1) / 127,
      shoot: (r.getUint8(o + 2) & 1) === 1,
      charge: r.getUint8(o + 3) / 255,
    };
    o += 4;
  }
  return { latestSeq, inputs };
}
