// Device-bound identity: a nickname and an anonymous id, both kept in localStorage only.
const NICK_KEY = 'ntd.nick';
const ID_KEY = 'ntd.anonId';
export const NICK_MAX = 16;

/** Printable characters only, trimmed, at most NICK_MAX long. */
export function sanitizeNick(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^\x20-\x7e\u00a1-\uffff]/g, '').replace(/[\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, NICK_MAX);
}

export function getNickname(): string {
  try {
    return sanitizeNick(localStorage.getItem(NICK_KEY));
  } catch {
    return '';
  }
}

export function setNickname(nick: string): string {
  const n = sanitizeNick(nick);
  try {
    if (n) localStorage.setItem(NICK_KEY, n);
    else localStorage.removeItem(NICK_KEY);
  } catch { /* storage blocked */ }
  return n;
}

/** Anonymous per-device id (created on first use; used later for personal stats). */
export function getAnonId(): string {
  try {
    let id = localStorage.getItem(ID_KEY);
    if (!id || id.length > 64) {
      id = crypto.randomUUID();
      localStorage.setItem(ID_KEY, id);
    }
    return id;
  } catch {
    return '';
  }
}
