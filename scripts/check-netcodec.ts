import assert from 'node:assert';
import {
  encodeSnapshot, decodeSnapshot, encodeInputs, decodeInputs, msgType,
  MSG_SNAPSHOT, MSG_INPUT, PROTOCOL_VERSION, MAX_BULLETS, type NetSnapshot, type NetTank,
} from '../src/engine/multiplayer/netcodec';
import { mulberry32 } from '../src/engine/utils/seededRandom';

const near = (a: number, b: number, eps: number) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);
const tank = (x: number, alive: boolean): NetTank => ({
  x, y: 200.25, rot: 1.57, vx: -2.5, vy: 3.1, health: 87, ammo: 4, charge: 0.6,
  alive, shield: true, speed: false, reloading: false,
  weapon: alive ? 2 : 3, bounce: alive, cloak: !alive, protect: true, mines: alive ? 3 : 1, dash: alive ? 77 : 0,
});

const snap: NetSnapshot = {
  tick: 123456, ack: 65530, score1: 3, score2: 4, timeLeft: 87.5,
  tanks: [tank(100.5, true), tank(700.75, false)],
  bullets: [
    { id: 1, x: 10, y: 20, vx: 5, vy: -5, owner: 0, type: 0 },
    { id: 2, x: 30, y: 40, vx: -6, vy: 6, owner: 1, type: 1 },
    { id: 65535, x: 50.5, y: 60.5, vx: 0, vy: 7, owner: 1, type: 3 },
    { id: 4, x: 5, y: 6, vx: 1, vy: 1, owner: 0, type: 2 },
  ],
  powerups: [{ id: 7, type: 2, x: 400, y: 300, tele: false, blink: true }, { id: 8, type: 8, x: 410, y: 310, tele: true, blink: false }],
  mines: [{ id: 9, x: 123, y: 456, owner: 1, armed: true }, { id: 10, x: 700, y: 5, owner: 0, armed: false }],
  crates: [{ index: 12, hp: 30 }, { index: 13, hp: -1 }],
};

const buf = encodeSnapshot(snap);
assert.equal(msgType(buf), MSG_SNAPSHOT);
const d = decodeSnapshot(buf);
assert.equal(d.tick, snap.tick); assert.equal(d.ack, snap.ack);
assert.equal(d.score1, 3); assert.equal(d.score2, 4); near(d.timeLeft, 87.5, 1e-3);
for (let i = 0; i < 2; i++) {
  const a = d.tanks[i], b = snap.tanks[i];
  for (const k of ['x', 'y', 'rot', 'vx', 'vy'] as const) near(a[k], b[k], 1e-3);
  assert.equal(a.health, b.health); assert.equal(a.ammo, b.ammo); near(a.charge, b.charge, 1 / 255);
  for (const k of ['alive', 'shield', 'speed', 'reloading', 'weapon', 'bounce', 'cloak', 'protect', 'mines', 'dash'] as const) assert.equal(a[k], b[k], k);
}
assert.equal(d.bullets.length, 4);
d.bullets.forEach((b, i) => { assert.equal(b.id, snap.bullets[i].id); assert.equal(b.owner, snap.bullets[i].owner); assert.equal(b.type, snap.bullets[i].type); near(b.x, snap.bullets[i].x, 1e-3); near(b.vy, snap.bullets[i].vy, 1e-3); });
assert.deepEqual(d.powerups, snap.powerups);
assert.deepEqual(d.mines, snap.mines);
assert.deepEqual(d.crates, snap.crates);

const inputs = [
  { mx: -1, my: 0, shoot: true, charge: 0.3, dash: true, mine: false, aim: null },
  { mx: 0.5, my: -0.5, shoot: false, charge: 0.3, dash: false, mine: true, aim: 3.0 },
  { mx: 1, my: 1, shoot: true, charge: 0.3, dash: true, mine: true, aim: -2.0 },
];
const ib = encodeInputs(65535, inputs);
assert.equal(msgType(ib), MSG_INPUT);
const di = decodeInputs(ib);
assert.equal(di.latestSeq, 65535); assert.equal(di.inputs.length, 3);
di.inputs.forEach((x, i) => {
  near(x.mx, inputs[i].mx, 1 / 127); near(x.my, inputs[i].my, 1 / 127);
  assert.equal(x.shoot, inputs[i].shoot); near(x.charge, 0.3, 1 / 255);
  assert.equal(x.dash, inputs[i].dash); assert.equal(x.mine, inputs[i].mine);
  const want = inputs[i].aim;
  if (want === null) assert.equal(x.aim, null);
  else { const diff = Math.atan2(Math.sin(x.aim! - want), Math.cos(x.aim! - want)); near(diff, 0, 0.0125); }
});
assert.equal(decodeInputs(encodeInputs(1, [...inputs, ...inputs])).inputs.length, 4, 'caps at 4');

// Version byte + malformed-input rejection
assert.equal(new DataView(buf).getUint8(1), PROTOCOL_VERSION);
const wrongVer = buf.slice(0); new DataView(wrongVer).setUint8(1, PROTOCOL_VERSION + 1);
assert.throws(() => msgType(wrongVer), /version/);
assert.throws(() => decodeSnapshot(wrongVer), /version/);
assert.throws(() => decodeSnapshot(buf.slice(0, buf.byteLength - 1)), 'truncated snapshot');
assert.throws(() => decodeSnapshot(new Uint8Array([...new Uint8Array(buf), 0]).buffer), /length/, 'trailing bytes');
assert.throws(() => decodeSnapshot(new ArrayBuffer(0)), 'empty');
assert.throws(() => decodeSnapshot(ib), /not a snapshot/);
assert.throws(() => decodeInputs(buf), /not an input/);
assert.throws(() => decodeInputs(ib.slice(0, ib.byteLength - 2)), /length/);
const nanBuf = buf.slice(0); new DataView(nanBuf).setFloat32(14, NaN, true); // tank 0 x
assert.throws(() => decodeSnapshot(nanBuf), /bad tank/);
const badCount = buf.slice(0); new DataView(badCount).setUint16(14 + 2 * 27, 65535, true); // bullet count (2 tanks x 27 bytes)
assert.throws(() => decodeSnapshot(badCount), /too many/);
// Encoder never emits NaN and caps counts
const nanSnap = { ...snap, tanks: [tank(NaN, true), tank(1, true)] as NetSnapshot['tanks'] };
assert.equal(decodeSnapshot(encodeSnapshot(nanSnap)).tanks[0].x, 0);
const many = { ...snap, bullets: Array.from({ length: 5000 }, (_, i) => ({ id: i, x: 1, y: 1, vx: 1, vy: 1, owner: 0, type: 0 })) };
assert.equal(decodeSnapshot(encodeSnapshot(many)).bullets.length, MAX_BULLETS);

const r1 = mulberry32(42), r2 = mulberry32(42);
for (let i = 0; i < 1000; i++) { const v = r1(); assert.equal(v, r2()); assert.ok(v >= 0 && v < 1); }

console.log('netcodec OK');
