'use client';

import { useEffect } from 'react';

/** Registers the offline app-shell worker, production builds only (a dev worker would cache stale HMR chunks). */
export function RegisterSW() {
  useEffect(() => {
    if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* offline support is optional */ });
    }
  }, []);
  return null;
}
