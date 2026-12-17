// Minimal signed-cookie session for optional Google sign-in (server only). HMAC-SHA256 with AUTH_SECRET.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'ntd.session';
export const authEnabled = () => !!(process.env.AUTH_SECRET && process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);

const sign = (data: string) => createHmac('sha256', process.env.AUTH_SECRET ?? '').update(data).digest('base64url');

export function makeToken(payload: Record<string, unknown>, ttlMs: number): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString('base64url');
  return `${body}.${sign(body)}`;
}

export function readToken(token: string | undefined): Record<string, unknown> | null {
  if (!token || !process.env.AUTH_SECRET) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return typeof p.exp === 'number' && p.exp > Date.now() ? p : null;
  } catch {
    return null;
  }
}

export function cookieOf(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
}

/** The signed-in Google subject for this request, or null. */
export function sessionSub(req: Request): string | null {
  const p = readToken(cookieOf(req, SESSION_COOKIE));
  return p && typeof p.sub === 'string' ? p.sub : null;
}
