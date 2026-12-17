import { authEnabled, makeToken, readToken, cookieOf, sessionSub, SESSION_COOKIE } from '@/lib/session';
import { randomBytes } from 'node:crypto';

export const dynamic = 'force-dynamic';

// Optional Google sign-in (OAuth code flow, no library). /api/auth/{google,callback,session,signout}.
// 404 when AUTH_* is not configured. Only the Google subject id is kept, in a signed httpOnly cookie.
const COOKIE_FLAGS = 'Path=/; HttpOnly; SameSite=Lax; Secure';
const DAY = 24 * 3600_000;
const redirectUri = (req: Request) => `${new URL(req.url).origin}/api/auth/callback`;
const go = (to: string, cookies: string[] = []) => {
  const h = new Headers({ Location: to, 'Cache-Control': 'no-store' });
  cookies.forEach((c) => h.append('Set-Cookie', c));
  return new Response(null, { status: 302, headers: h });
};

export async function GET(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!authEnabled()) return new Response(null, { status: 404 });
  const url = new URL(req.url);

  if (action === 'session') return Response.json({ signedIn: !!sessionSub(req) }, { headers: { 'Cache-Control': 'no-store' } });

  if (action === 'google') {
    const state = randomBytes(16).toString('base64url');
    const q = new URLSearchParams({
      client_id: process.env.AUTH_GOOGLE_ID!, redirect_uri: redirectUri(req), response_type: 'code', scope: 'openid', state, prompt: 'select_account',
    });
    return go(`https://accounts.google.com/o/oauth2/v2/auth?${q}`, [`ntd.oauth=${makeToken({ state }, 10 * 60_000)}; ${COOKIE_FLAGS}; Max-Age=600`]);
  }

  if (action === 'callback') {
    const st = readToken(cookieOf(req, 'ntd.oauth'));
    const clear = `ntd.oauth=; ${COOKIE_FLAGS}; Max-Age=0`;
    const code = url.searchParams.get('code');
    if (!st || !code || st.state !== url.searchParams.get('state')) return go('/?signin=failed', [clear]);
    try {
      const t = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code, client_id: process.env.AUTH_GOOGLE_ID!, client_secret: process.env.AUTH_GOOGLE_SECRET!, redirect_uri: redirectUri(req), grant_type: 'authorization_code',
        }),
      }).then((r) => r.json());
      // The id_token came straight from Google over TLS in exchange for our secret, so its payload can be trusted.
      const sub = JSON.parse(Buffer.from(String(t.id_token).split('.')[1], 'base64url').toString()).sub;
      if (typeof sub !== 'string' || !sub) throw new Error('no sub');
      return go('/?signin=ok', [clear, `${SESSION_COOKIE}=${makeToken({ sub }, 30 * DAY)}; ${COOKIE_FLAGS}; Max-Age=${30 * 86400}`]);
    } catch {
      return go('/?signin=failed', [clear]);
    }
  }
  return new Response(null, { status: 404 });
}

export async function POST(req: Request, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!authEnabled() || action !== 'signout') return new Response(null, { status: 404 });
  return new Response(null, { status: 204, headers: { 'Set-Cookie': `${SESSION_COOKIE}=; ${COOKIE_FLAGS}; Max-Age=0` } });
}
