// Turso (libSQL) access. SERVER ONLY: import from route handlers, never from client code.
import { createClient, type Client } from '@libsql/client';

let ready: Promise<Client | null> | null = null;

/** The shared client, or null when TURSO_* is not configured (callers answer 503 {disabled:true}). */
export function getDb(): Promise<Client | null> {
  ready ??= (async () => {
    const url = process.env.TURSO_DATABASE_URL;
    if (!url || !process.env.TURSO_AUTH_TOKEN) return null;
    const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
    await db.batch([
      'CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, host_name TEXT, is_public INT, players INT, max_players INT, mode TEXT, map TEXT, created_at INT, last_seen INT)',
      'CREATE INDEX IF NOT EXISTS rooms_open ON rooms (is_public, last_seen)',
      'CREATE TABLE IF NOT EXISTS errors (id INTEGER PRIMARY KEY, at INT, kind TEXT, ua TEXT, detail TEXT)',
      'CREATE INDEX IF NOT EXISTS errors_at ON errors (at)',
      'CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, google_sub TEXT UNIQUE, nickname TEXT, games INT, wins INT, kills INT, updated_at INT)',
    ]);
    return db;
  })().catch((e) => {
    ready = null; // retry on the next request
    throw e;
  });
  return ready;
}

export const disabled = () => Response.json({ disabled: true }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
export const bad = (msg: string, status = 400) => Response.json({ error: msg }, { status, headers: { 'Cache-Control': 'no-store' } });
export const ok = (body: unknown) => Response.json(body, { headers: { 'Cache-Control': 'no-store' } });

/** Parse a JSON object body (≤ 16 KB) or return null. */
export async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const text = await req.text();
    if (text.length > 16_384) return null;
    const j = JSON.parse(text);
    return j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const MODES = ['1v1', '2v2'] as const;
export const ROOM_TTL_MS = 30_000; // a room is listed while its host heartbeat is this fresh
