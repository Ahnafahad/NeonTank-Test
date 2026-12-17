// Exercises the Turso-backed route handlers directly against a temp local file DB (no server, no network).
// Run: npx tsx scripts/check-api.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main() {
const dir = mkdtempSync(join(tmpdir(), 'ntd-api-'));
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'test.db')}`;
process.env.TURSO_AUTH_TOKEN = 'dummy';

const rooms = await import('../src/app/api/rooms/route');
const room = await import('../src/app/api/rooms/[code]/route');
const qm = await import('../src/app/api/quickmatch/route');
const errors = await import('../src/app/api/errors/route');
const me = await import('../src/app/api/me/route');
const { getDb } = await import('../src/lib/db');
const { scrub } = await import('../src/lib/scrub');

const post = (h: (r: Request) => Promise<Response>, body: unknown) =>
  h(new Request('http://x/', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }));
const J = async (r: Response) => r.json();
const A = 'ABCDEFG', B = 'HJKLMNP', C = 'QRSTUVW';
const db = (await getDb())!;

try {
  // rooms: validation, upsert, list, full rooms hidden, expiry, delete
  assert.equal((await post(rooms.POST, { code: 'bad', host_name: 'x' })).status, 400);
  assert.equal((await post(rooms.POST, { code: A, host_name: 'x'.repeat(17) })).status, 400);
  assert.equal((await post(rooms.POST, { code: A, host_name: 'x', max_players: 5 })).status, 400);
  assert.equal((await post(rooms.POST, { code: A, host_name: 'x', mode: '3v3' })).status, 400);
  assert.equal((await post(rooms.POST, 'not json')).status, 400);
  assert.equal((await post(rooms.POST, { code: A, host_name: 'Alice', map: 'random' })).status, 200);
  await post(rooms.POST, { code: A, host_name: 'Alice2' }); // heartbeat = upsert, not a second row
  let list = (await J(await rooms.GET())).rooms;
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]).sort(), ['code', 'host_name', 'map', 'max_players', 'mode', 'players']);
  assert.equal(list[0].host_name, 'Alice2');
  await db.execute({ sql: 'UPDATE rooms SET last_seen=? WHERE code=?', args: [Date.now() - 31_000, A] });
  assert.equal((await J(await rooms.GET())).rooms.length, 0, 'expired room hidden');
  await post(rooms.POST, { code: A, host_name: 'Alice' }); // heartbeat revives
  assert.equal((await J(await rooms.GET())).rooms.length, 1);
  assert.equal((await room.DELETE(new Request('http://x/'), { params: Promise.resolve({ code: A }) })).status, 200);
  assert.equal((await J(await rooms.GET())).rooms.length, 0, 'deleted');
  await db.execute({ sql: 'UPDATE rooms SET last_seen=?', args: [0] });
  await post(rooms.POST, { code: B, host_name: 'Bob' });
  assert.equal((await db.execute('SELECT 1 FROM rooms WHERE last_seen=0')).rows.length, 0, 'stale rooms are pruned on list');

  // quickmatch: exactly one of two concurrent claims wins; own room ignored; full room unlisted
  await db.execute('DELETE FROM rooms');
  await post(rooms.POST, { code: A, host_name: 'Alice' });
  const [r1, r2] = await Promise.all([post(qm.POST, {}), post(qm.POST, {})]);
  const codes = [(await J(r1)).code, (await J(r2)).code];
  assert.deepEqual(codes.filter(Boolean), [A], `one claim wins: ${codes}`);
  assert.equal((await J(await rooms.GET())).rooms.length, 0, 'full room unlisted');
  await db.execute('DELETE FROM rooms');
  await post(rooms.POST, { code: A, host_name: 'Alice' });
  assert.equal((await J(await post(qm.POST, { own: A }))).code, null, 'own room ignored');
  await new Promise((r) => setTimeout(r, 5));
  await post(rooms.POST, { code: B, host_name: 'Bob' });
  assert.equal((await J(await post(qm.POST, { own: A }))).code, null, 'a host may only claim OLDER rooms');
  assert.equal((await J(await post(qm.POST, { own: B }))).code, A, 'the newer host claims the older');
  assert.equal((await post(qm.POST, { own: 'nope' })).status, 400);

  // errors: validation, scrubbing, rate limit
  const good = { kind: 'connect', anonId: 'anon-12345678', detail: 'ice.candidate host/udp from 192.168.1.20 and fe80::1ff:fe23:4567:890a via abc-123.local, https://x.example.com/a, relay 10.0.0.5:3478' };
  assert.equal((await post(errors.POST, { ...good, kind: 'nope' })).status, 400);
  assert.equal((await post(errors.POST, { ...good, detail: 'x'.repeat(8193) })).status, 400);
  assert.equal((await post(errors.POST, { ...good, anonId: 'x' })).status, 400);
  assert.equal((await post(errors.POST, good)).status, 200);
  const stored = String((await db.execute('SELECT detail FROM errors')).rows[0].detail);
  assert.ok(!/\d+\.\d+\.\d+\.\d+|fe80|\.local|example\.com/.test(stored), `scrubbed: ${stored}`);
  assert.ok(stored.includes('ice.candidate host/udp'), 'stages kept');
  assert.equal(scrub('ice.selected relay'), 'ice.selected relay');
  const statuses: number[] = [];
  for (let i = 0; i < 8; i++) statuses.push((await post(errors.POST, good)).status);
  assert.ok(statuses.includes(429), 'per-id rate limit');
  assert.equal((await post(errors.POST, { ...good, anonId: 'other-87654321' })).status, 200, 'other ids unaffected');

  // me: create, nickname, stats increments + validation, privacy of shape
  const id = 'device-aaaaaaaa';
  let m = await J(await me.GET(new Request(`http://x/?id=${id}`)));
  assert.deepEqual(m, { nickname: '', games: 0, wins: 0, kills: 0, signedIn: false });
  m = await J(await post(me.POST, { id, nickname: 'Zed' }));
  assert.equal(m.nickname, 'Zed');
  m = await J(await post(me.POST, { id, game: { win: true, kills: 3 } }));
  m = await J(await post(me.POST, { id, game: { win: false, kills: 1 } }));
  assert.deepEqual([m.games, m.wins, m.kills], [2, 1, 4]);
  assert.equal((await post(me.POST, { id, game: { win: true, kills: 99 } })).status, 400);
  assert.equal((await post(me.POST, { id, game: { win: 'yes', kills: 1 } })).status, 400);
  assert.equal((await post(me.POST, { id, nickname: 'x'.repeat(17) })).status, 400);
  assert.equal((await me.GET(new Request('http://x/?id=s'))).status, 400);
  const other = await J(await me.GET(new Request('http://x/?id=device-bbbbbbbb')));
  assert.equal(other.games, 0, 'stats are per owner');

  // sign-in linking (session cookie): adopt an existing google profile on a new device
  process.env.AUTH_SECRET = 'test-secret';
  const { makeToken, SESSION_COOKIE } = await import('../src/lib/session');
  const cookie = `${SESSION_COOKIE}=${makeToken({ sub: 'g123' }, 60_000)}`;
  const withSession = (url: string, init?: RequestInit) => new Request(url, { ...init, headers: { cookie } });
  m = await J(await me.GET(withSession(`http://x/?id=${id}`)));
  assert.equal(m.signedIn, true);
  assert.equal(m.nickname, 'Zed', 'device profile linked to the account');
  m = await J(await me.GET(withSession('http://x/?id=device-cccccccc')));
  assert.deepEqual([m.nickname, m.games], ['Zed', 2], 'second device adopts the account profile');
  const forged = new Request(`http://x/?id=device-dddddddd`, { headers: { cookie: `${SESSION_COOKIE}=${makeToken({ sub: 'g123' }, 60_000)}x` } });
  assert.equal((await J(await me.GET(forged))).signedIn, false, 'bad signature ignored');

  console.log('api OK');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
