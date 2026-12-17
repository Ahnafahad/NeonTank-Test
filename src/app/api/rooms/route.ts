import { getDb, disabled, bad, ok, readBody, MODES, ROOM_TTL_MS } from '@/lib/db';
import { ROOM_CODE_RE } from '@/lib/socket/roomCode';

export const dynamic = 'force-dynamic';

// Public rooms. The host heartbeats (POST) every ~10 s; a room not heard from for 30 s drops off the list.
export async function GET() {
  const db = await getDb();
  if (!db) return disabled();
  const now = Date.now();
  await db.execute({ sql: 'DELETE FROM rooms WHERE last_seen < ?', args: [now - ROOM_TTL_MS * 4] }); // stale rooms
  const r = await db.execute({
    sql: 'SELECT code, host_name, players, max_players, mode, map FROM rooms WHERE is_public=1 AND last_seen > ? AND players < max_players ORDER BY created_at DESC LIMIT 30',
    args: [now - ROOM_TTL_MS],
  });
  return ok({ rooms: r.rows.map((x) => ({ code: x.code, host_name: x.host_name, players: x.players, max_players: x.max_players, mode: x.mode, map: x.map })) });
}

export async function POST(req: Request) {
  const db = await getDb();
  if (!db) return disabled();
  const b = await readBody(req);
  if (!b) return bad('invalid body');
  const { code, host_name, players, max_players, mode, map, reset } = b;
  if (typeof code !== 'string' || !ROOM_CODE_RE.test(code)) return bad('invalid code');
  if (typeof host_name !== 'string' || host_name.length > 16) return bad('invalid host_name');
  const maxP = max_players === undefined ? 2 : max_players;
  if (typeof maxP !== 'number' || !Number.isInteger(maxP) || maxP < 2 || maxP > 4) return bad('invalid max_players');
  const pl = players === undefined ? 1 : players;
  if (typeof pl !== 'number' || !Number.isInteger(pl) || pl < 1 || pl > maxP) return bad('invalid players');
  const m = mode === undefined ? '1v1' : mode;
  if (typeof m !== 'string' || !(MODES as readonly string[]).includes(m)) return bad('invalid mode');
  const mp = map === undefined ? '' : map;
  if (typeof mp !== 'string' || !/^[\w -]{0,24}$/.test(mp)) return bad('invalid map');
  const now = Date.now();
  // Heartbeats keep `players` (quick-match claims bump it) unless the host says it is really alone (`reset`).
  await db.execute({
    sql: `INSERT INTO rooms (code, host_name, is_public, players, max_players, mode, map, created_at, last_seen)
          VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(code) DO UPDATE SET host_name=excluded.host_name, mode=excluded.mode, map=excluded.map, max_players=excluded.max_players, last_seen=excluded.last_seen,
            players = CASE WHEN ? THEN excluded.players ELSE players END`,
    args: [code, host_name, pl, maxP, m, mp, now, now, reset === true ? 1 : 0],
  });
  return ok({ ok: true });
}
