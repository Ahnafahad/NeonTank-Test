// Client helpers for the Turso-backed routes. Every call is best-effort: failures resolve to null/false and never throw.
import { getAnonId, getNickname } from './identity';
import { getNetlog } from './socket/netlog';
import { scrub } from './scrub';

export interface PublicRoom { code: string; host_name: string; players: number; max_players: number; mode: string; map: string }

const send = (url: string, method: string, body?: unknown, keepalive = false) =>
  fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body), keepalive, cache: 'no-store' }).catch(() => null);

export async function listRooms(): Promise<PublicRoom[] | null> {
  const r = await send('/api/rooms', 'GET');
  return r?.ok ? ((await r.json()) as { rooms: PublicRoom[] }).rooms : null;
}

export type RoomMode = '1v1' | '2v2';

/** `players` = seats really filled (host included); `reset` makes the server trust it over its claim counter. */
export const heartbeatRoom = (code: string, map: string, reset: boolean, mode: RoomMode = '1v1', players = 1) =>
  send('/api/rooms', 'POST', { code, host_name: getNickname() || 'Player', players, max_players: mode === '2v2' ? 4 : 2, mode, map, reset });

export const deleteRoom = (code: string) => send(`/api/rooms/${code}`, 'DELETE', undefined, true);

/** Claim a seat in an open room. Resolves to its code, or null when there is none (or no backend). */
export async function quickMatch(own?: string, mode: RoomMode = '1v1'): Promise<string | null> {
  const r = await send('/api/quickmatch', 'POST', { mode, ...(own ? { own } : {}) });
  return r?.ok ? ((await r.json()) as { code: string | null }).code : null;
}

export interface MyStats { nickname: string; games: number; wins: number; kills: number; signedIn: boolean }

export async function fetchMe(): Promise<MyStats | null> {
  const r = await fetch(`/api/me?id=${encodeURIComponent(getAnonId())}`, { cache: 'no-store' }).catch(() => null);
  return r?.ok ? ((await r.json()) as MyStats) : null;
}

async function postMe(extra: object): Promise<MyStats | null> {
  const r = await send('/api/me', 'POST', { id: getAnonId(), ...extra });
  return r?.ok ? ((await r.json()) as MyStats) : null;
}
export const syncNickname = (nickname: string) => postMe({ nickname });
export const reportGame = (win: boolean, kills: number) => postMe({ game: { win, kills: Math.min(10, Math.max(0, Math.round(kills))) } });

// ---- error reports (opt-in connection log, plus a few uncaught errors per session) ----
export const sendConnectionLog = async () => (await send('/api/errors', 'POST', { kind: 'connect', anonId: getAnonId(), detail: scrub(getNetlog()).slice(-8000) }))?.ok === true;

let installed = false;
/** Reports up to 5 distinct uncaught errors per session (half sampled). Only call when /api/config says turso is on. */
export function installErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const seen = new Set<string>();
  const report = (kind: 'js' | 'unhandled', msg: string) => {
    const key = msg.slice(0, 120);
    if (seen.size >= 5 || seen.has(key) || Math.random() < 0.5) return;
    seen.add(key);
    void send('/api/errors', 'POST', { kind, anonId: getAnonId(), detail: scrub(msg).slice(0, 2000) });
  };
  window.addEventListener('error', (e) => report('js', `${e.message} @${(e.filename || '').split('/').pop()}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => report('unhandled', String((e.reason as Error)?.stack ?? e.reason)));
}
