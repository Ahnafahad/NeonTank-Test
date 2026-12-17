import { getDb, disabled, bad, ok, readBody } from '@/lib/db';
import { scrub } from '@/lib/scrub';
import { allow } from '@/lib/ratelimit';

export const dynamic = 'force-dynamic';

const KINDS = ['connect', 'js', 'unhandled'];
const WEEK = 7 * 24 * 3600_000;

export async function POST(req: Request) {
  const db = await getDb();
  if (!db) return disabled();
  const b = await readBody(req);
  if (!b) return bad('invalid body');
  const { kind, detail, anonId } = b;
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return bad('invalid kind');
  if (typeof detail !== 'string' || detail.length > 8192) return bad('invalid detail');
  if (typeof anonId !== 'string' || anonId.length < 8 || anonId.length > 64) return bad('invalid anonId');
  if (!allow(anonId)) return bad('rate limited', 429);
  const now = Date.now();
  await db.execute({
    sql: 'INSERT INTO errors (at, kind, ua, detail) VALUES (?, ?, ?, ?)',
    args: [now, kind, (req.headers.get('user-agent') ?? '').slice(0, 200), scrub(detail).slice(0, 8192)],
  });
  if (Math.random() < 0.02) await db.execute({ sql: 'DELETE FROM errors WHERE at < ?', args: [now - WEEK] });
  return ok({ ok: true });
}
