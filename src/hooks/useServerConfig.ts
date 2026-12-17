'use client';

import { useEffect, useState } from 'react';

export interface ServerConfig { turso: boolean; auth: boolean; turn: boolean }
const NONE: ServerConfig = { turso: false, auth: false, turn: false };
let cached: ServerConfig | null = null;
let inflight: Promise<ServerConfig> | null = null;

/** Fetched once per page load; any failure means "nothing configured" so optional UI stays hidden. */
export function useServerConfig(): ServerConfig {
  const [cfg, setCfg] = useState<ServerConfig>(cached ?? NONE);
  useEffect(() => {
    if (cached) return;
    inflight ??= fetch('/api/config', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : NONE))
      .then((j) => ({ turso: j?.turso === true, auth: j?.auth === true, turn: j?.turn === true }))
      .catch(() => NONE);
    let live = true;
    inflight.then((c) => { cached = c; if (live) setCfg(c); });
    return () => { live = false; };
  }, []);
  return cfg;
}
