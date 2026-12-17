import { getDb, disabled, bad, ok, readBody, MODES, ROOM_TTL_MS } from '@/lib/db';
import { ROOM_CODE_RE } from '@/lib/socket/roomCode';

export const dynamic = 'force-dynamic';

// Atomically claim a seat in the oldest open public room. {code:null} = nothing to join: the caller hosts instead.
// A waiting host passes its own `own` code: it may only claim rooms OLDER than its own, so two waiting hosts
// can never claim each other.
export async function POST(req: Request) {
  const db = await getDb();
  if (!db) return disabled();
  const b = await readBody(req);
  if (!b) return bad('invalid body');
  const own = b.own === undefined || b.own === null ? '' : b.own;
  if (typeof own !== 'string' || (own !== '' && !ROOM_CODE_RE.test(own))) return bad('invalid own');
  const mode = b.mode === undefined ? '1v1' : b.mode;
  if (typeof mode !== 'string' || !(MODES as readonly string[]).includes(mode)) return bad('invalid mode');
  const older = own ? 'AND (created_at, code) < (SELECT created_at, code FROM rooms WHERE code = ?)' : '';
  const r = await db.execute({
    sql: `UPDATE rooms SET players = players + 1
          WHERE code = (SELECT code FROM rooms WHERE is_public=1 AND mode = ? AND last_seen > ? AND players < max_players AND code != ? ${older} ORDER BY created_at, code LIMIT 1)
            AND players < max_players
          RETURNING code`,
    args: own ? [mode, Date.now() - ROOM_TTL_MS, own, own] : [mode, Date.now() - ROOM_TTL_MS, ''],
  });
  return ok({ code: (r.rows[0]?.code as string | undefined) ?? null });
}
