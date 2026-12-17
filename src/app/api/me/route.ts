import type { Client } from '@libsql/client';
import { getDb, disabled, bad, ok, readBody } from '@/lib/db';
import { sessionSub } from '@/lib/session';

export const dynamic = 'force-dynamic';

// Your own nickname + personal stats. Private: only ever returned to the owner (anon id, or the Google account).
// Nothing here is ranked or listed.
const MAX_KILLS_PER_REPORT = 10;
const COLS = 'nickname, games, wins, kills';

async function resolve(db: Client, anonId: string, sub: string | null): Promise<string> {
  const now = Date.now();
  if (sub) {
    const bySub = await db.execute({ sql: 'SELECT id FROM players WHERE google_sub=?', args: [sub] });
    if (bySub.rows[0]) return bySub.rows[0].id as string; // adopt the account's existing profile
    const mine = await db.execute({ sql: 'SELECT google_sub FROM players WHERE id=?', args: [anonId] });
    if (mine.rows[0] && !mine.rows[0].google_sub) {
      await db.execute({ sql: 'UPDATE players SET google_sub=?, updated_at=? WHERE id=?', args: [sub, now, anonId] }); // link this device
      return anonId;
    }
    const id = mine.rows[0] ? `g-${sub}` : anonId; // this device already belongs to another account: give this one its own row
    await db.execute({ sql: "INSERT OR IGNORE INTO players (id, google_sub, nickname, games, wins, kills, updated_at) VALUES (?, ?, '', 0, 0, 0, ?)", args: [id, sub, now] });
    return id;
  }
  await db.execute({ sql: 'INSERT OR IGNORE INTO players (id, google_sub, nickname, games, wins, kills, updated_at) VALUES (?, NULL, \'\', 0, 0, 0, ?)', args: [anonId, now] });
  return anonId;
}

const validId = (v: unknown): v is string => typeof v === 'string' && v.length >= 8 && v.length <= 64;
const view = async (db: Client, id: string, signedIn: boolean) => {
  const r = (await db.execute({ sql: `SELECT ${COLS} FROM players WHERE id=?`, args: [id] })).rows[0];
  return ok({ nickname: r?.nickname ?? '', games: r?.games ?? 0, wins: r?.wins ?? 0, kills: r?.kills ?? 0, signedIn });
};

export async function GET(req: Request) {
  const db = await getDb();
  if (!db) return disabled();
  const anonId = new URL(req.url).searchParams.get('id');
  if (!validId(anonId)) return bad('invalid id');
  const sub = sessionSub(req);
  return view(db, await resolve(db, anonId, sub), !!sub);
}

export async function POST(req: Request) {
  const db = await getDb();
  if (!db) return disabled();
  const b = await readBody(req);
  if (!b || !validId(b.id)) return bad('invalid body');
  const { nickname, game } = b;
  if (nickname !== undefined && (typeof nickname !== 'string' || nickname.length > 16)) return bad('invalid nickname');
  let g: { win: boolean; kills: number } | null = null;
  if (game !== undefined) {
    const x = game as { win?: unknown; kills?: unknown } | null;
    if (!x || typeof x !== 'object' || typeof x.win !== 'boolean' || typeof x.kills !== 'number' || !Number.isInteger(x.kills) || x.kills < 0 || x.kills > MAX_KILLS_PER_REPORT) return bad('invalid game');
    g = { win: x.win, kills: x.kills };
  }
  const sub = sessionSub(req);
  const id = await resolve(db, b.id, sub);
  const sets: string[] = ['updated_at=?'];
  const args: (string | number)[] = [Date.now()];
  if (nickname !== undefined) { sets.push('nickname=?'); args.push(nickname); }
  if (g) { sets.push('games=games+1', 'wins=wins+?', 'kills=kills+?'); args.push(g.win ? 1 : 0, g.kills); }
  await db.execute({ sql: `UPDATE players SET ${sets.join(', ')} WHERE id=?`, args: [...args, id] });
  return view(db, id, !!sub);
}
