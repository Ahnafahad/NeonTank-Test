// Per-instance in-memory limits (serverless instances are short-lived, so this is a best-effort brake, not a guarantee).
const buckets = new Map<string, { n: number; t: number }>();
let globalWin = { start: 0, n: 0 };
const PER_ID_BURST = 5, PER_ID_REFILL_MS = 60_000, GLOBAL_PER_MIN = 60;

/** Token bucket per id + a global cap per minute. */
export function allow(id: string, now = Date.now()): boolean {
  if (now - globalWin.start > 60_000) globalWin = { start: now, n: 0 };
  if (globalWin.n >= GLOBAL_PER_MIN) return false;
  const b = buckets.get(id) ?? { n: PER_ID_BURST, t: now };
  b.n = Math.min(PER_ID_BURST, b.n + (now - b.t) / PER_ID_REFILL_MS);
  b.t = now;
  if (b.n < 1) { buckets.set(id, b); return false; }
  b.n -= 1;
  buckets.set(id, b);
  if (buckets.size > 2000) buckets.clear();
  globalWin.n++;
  return true;
}

