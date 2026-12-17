import { getDb, disabled, bad, ok } from '@/lib/db';
import { ROOM_CODE_RE } from '@/lib/socket/roomCode';

export const dynamic = 'force-dynamic';

export async function DELETE(_req: Request, ctx: { params: Promise<{ code: string }> }) {
  const db = await getDb();
  if (!db) return disabled();
  const { code } = await ctx.params;
  if (!ROOM_CODE_RE.test(code)) return bad('invalid code');
  await db.execute({ sql: 'DELETE FROM rooms WHERE code=?', args: [code] });
  return ok({ ok: true });
}
