const MAX_ENTRIES = 300;

interface NetworkInfoLike {
  type?: string;
  effectiveType?: string;
}

let entries: string[] = [];
let cachedLog = '';
let t0 = 0;
let hasHeader = false;
const listeners = new Set<() => void>();

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function formatDetail(detail: unknown): string {
  if (detail === undefined) return '';
  if (typeof detail === 'string') return detail.replace(/\r?\n/g, ' ');
  if (typeof detail === 'number' || typeof detail === 'boolean') return String(detail);
  if (detail instanceof Error) return `${detail.name}: ${detail.message}`.replace(/\r?\n/g, ' ');
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

function notify(): void {
  listeners.forEach((fn) => fn());
}

function appendEntry(stage: string, detail?: unknown): void {
  const now = nowMs();
  if (entries.length === 0 && !hasHeader) {
    t0 = now;
  }
  const elapsed = Math.max(0, Math.round(now - t0));
  const text = formatDetail(detail);
  const line = text ? `+${elapsed}ms [${stage}] ${text}` : `+${elapsed}ms [${stage}]`;

  if (entries.length >= MAX_ENTRIES) {
    entries.shift();
  }
  entries.push(line);
  cachedLog = entries.join('\n');
  console.info(`[net] ${line}`);
}

function emitHeader(): void {
  hasHeader = true;
  t0 = nowMs();
  if (typeof navigator === 'undefined') {
    appendEntry('env', 'ua=ssr online=unknown');
    return;
  }
  const nav = navigator as Navigator & { connection?: NetworkInfoLike };
  const conn = nav.connection
    ? [nav.connection.type, nav.connection.effectiveType].filter(Boolean).join('/') || 'present'
    : 'n/a';
  appendEntry(
    'env',
    `ua=${nav.userAgent} online=${String(nav.onLine)} conn=${conn}`
  );
}

export function netlog(stage: string, detail?: unknown): void {
  if (!hasHeader) {
    emitHeader();
  }
  appendEntry(stage, detail);
  notify();
}

export function getNetlog(): string {
  return cachedLog;
}

export function clearNetlog(): void {
  entries = [];
  cachedLog = '';
  t0 = 0;
  hasHeader = false;
  emitHeader();
  notify();
}

export function subscribeNetlog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Connection route of the live link: 'relay' (TURN), 'srflx'/'host' (direct). Types only, never addresses.
export type Route = 'relay' | 'srflx' | 'host' | null;
let route: Route = null;
export function setRoute(r: Route): void {
  route = r;
}
export function getRoute(): Route {
  return route;
}
