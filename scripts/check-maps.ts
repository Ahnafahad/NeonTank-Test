// Arena self-check: every hand-made arena is point-symmetric about (500,350), deterministic per seed,
// keeps both spawns clear of cover, and 'rotate' resolves identically for a seed.
import assert from 'node:assert/strict';
import { MapGenerator, chooseSpawns } from '../src/engine/map/MapGenerator';
import { ARENAS, MAP_VARIANTS, resolveVariant } from '../src/engine/map/MapPresets';
import { mulberry32 } from '../src/engine/utils/seededRandom';

const key = (r: { x: number; y: number; w: number; h: number }) => `${r.x},${r.y},${r.w},${r.h}`;
const twin = (r: { x: number; y: number; w: number; h: number }) => key({ x: 1000 - r.x - r.w, y: 700 - r.y - r.h, w: r.w, h: r.h });
for (const v of ARENAS) {
  const m = new MapGenerator(7).generateMap(v);
  for (const list of [m.walls, m.crates, m.hazards]) {
    const set = new Set(list.map(key));
    assert.equal(set.size, list.length, `${v}: duplicate rect`);
    for (const r of list) assert.ok(set.has(twin(r)), `${v}: ${key(r)} has no 180deg twin`);
  }
  const pads = new Set(m.pads.map((p) => `${p.x},${p.y}`));
  for (const p of m.pads) assert.ok(pads.has(`${1000 - p.x},${700 - p.y}`), `${v}: pad not symmetric`);
  assert.ok(m.lasers.length % 2 === 0, `${v}: lasers must come in mirrored pairs`);
  assert.deepEqual(new MapGenerator(7).generateMap(v).walls.map(key), m.walls.map(key), `${v}: not deterministic`);
  for (let seed = 0; seed < 50; seed++) {
    const sp = chooseSpawns(new MapGenerator(seed).generateMap(v), mulberry32(seed));
    for (const s of [sp.p1, sp.p2, sp.p1b, sp.p2b]) {
      for (const w of [...m.walls, ...m.crates]) assert.ok(!(s.x > w.x - 30 && s.x < w.x + w.w + 30 && s.y > w.y - 30 && s.y < w.y + w.h + 30), `${v}: spawn ${s.x},${s.y} in ${key(w)}`);
      for (const h of m.hazards) assert.ok(!h.isPointInside(s.x, s.y), `${v}: spawn in hazard`);
    }
    assert.ok(sp.p1b.distanceTo(sp.p1) >= 60 && sp.p2b.distanceTo(sp.p2) >= 60, `${v}: partner spawn on top of its teammate`);
    assert.ok(Math.abs(sp.p1b.x + sp.p2b.x - 1000) < 1e-9 && Math.abs(sp.p1b.y + sp.p2b.y - 700) < 1e-9, `${v}: 2v2 spawns not mirrored`);
    assert.ok(Math.abs(sp.p1.x + sp.p2.x - 1000) < 1e-9 && Math.abs(sp.p1.y + sp.p2.y - 700) < 1e-9, `${v}: spawns not mirrored`);
  }
}
for (let s = 0; s < 20; s++) assert.ok((ARENAS as readonly string[]).includes(resolveVariant('rotate', s)));
assert.equal(new Set(Array.from({ length: 20 }, (_, s) => resolveVariant('rotate', s))).size, ARENAS.length);
assert.ok(MAP_VARIANTS.includes('rotate'));
console.log('maps OK');
