import assert from 'node:assert';
import {
  encodeSnapshot, decodeSnapshot, encodeInputs, decodeInputs, msgType,
  MSG_SNAPSHOT, MSG_INPUT, type NetSnapshot, type NetTank,
} from '../src/engine/multiplayer/netcodec';
import { mulberry32 } from '../src/engine/utils/seededRandom';

const near = (a: number, b: number, eps: number) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);
const tank = (x: number, alive: boolean): NetTank => ({
  x, y: 200.25, rot: 1.57, vx: -2.5, vy: 3.1, health: 87, ammo: 4, charge: 0.6,
  alive, shield: true, speed: false, rapid: true, reloading: false,
});

const snap: NetSnapshot = {
  tick: 123456, ack: 65530, score1: 3, score2: 4, timeLeft: 87.5,
  tanks: [tank(100.5, true), tank(700.75, false)],
  bullets: [
    { id: 1, x: 10, y: 20, vx: 5, vy: -5, owner: 0 },
    { id: 2, x: 30, y: 40, vx: -6, vy: 6, owner: 1 },
    { id: 65535, x: 50.5, y: 60.5, vx: 0, vy: 7, owner: 1 },
  ],
  powerups: [{ id: 7, type: 2, x: 400, y: 300 }, { id: 8, type: 4, x: 410, y: 310 }],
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
  for (const k of ['alive', 'shield', 'speed', 'rapid', 'reloading'] as const) assert.equal(a[k], b[k]);
}
assert.equal(d.bullets.length, 3);
d.bullets.forEach((b, i) => { assert.equal(b.id, snap.bullets[i].id); assert.equal(b.owner, snap.bullets[i].owner); near(b.x, snap.bullets[i].x, 1e-3); near(b.vy, snap.bullets[i].vy, 1e-3); });
assert.deepEqual(d.powerups, snap.powerups);
assert.deepEqual(d.crates, snap.crates);

const inputs = [
  { mx: -1, my: 0, shoot: true, charge: 0.3 },
  { mx: 0.5, my: -0.5, shoot: false, charge: 0.3 },
  { mx: 1, my: 1, shoot: true, charge: 0.3 },
];
const ib = encodeInputs(65535, inputs);
assert.equal(msgType(ib), MSG_INPUT);
const di = decodeInputs(ib);
assert.equal(di.latestSeq, 65535); assert.equal(di.inputs.length, 3);
di.inputs.forEach((x, i) => {
  near(x.mx, inputs[i].mx, 1 / 127); near(x.my, inputs[i].my, 1 / 127);
  assert.equal(x.shoot, inputs[i].shoot); near(x.charge, 0.3, 1 / 255);
});
assert.equal(decodeInputs(encodeInputs(1, [...inputs, ...inputs])).inputs.length, 4, 'caps at 4');

const r1 = mulberry32(42), r2 = mulberry32(42);
for (let i = 0; i < 1000; i++) { const v = r1(); assert.equal(v, r2()); assert.ok(v >= 0 && v < 1); }

console.log('netcodec OK');
