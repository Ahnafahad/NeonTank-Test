// Simulated bad network for testing: add ?lag=120&jitter=20&loss=3 to the URL.
export interface LagConfig { lag: number; jitter: number; loss: number }

export function readLagConfig(): LagConfig | null {
  // Dev builds only: a crafted invite link must not be able to sabotage a guest in production.
  if (typeof window === 'undefined' || process.env.NODE_ENV === 'production') return null;
  const q = new URLSearchParams(window.location.search);
  if (!q.has('lag') && !q.has('jitter') && !q.has('loss')) return null;
  return {
    lag: Number(q.get('lag')) || 0,
    jitter: Number(q.get('jitter')) || 0,
    loss: Number(q.get('loss')) || 0,
  };
}

export function withLag(send: (data: ArrayBuffer) => void, cfg: LagConfig | null): (data: ArrayBuffer) => void {
  if (!cfg) return send;
  return (data) => {
    if (Math.random() * 100 < cfg.loss) return;
    setTimeout(() => send(data), cfg.lag + Math.random() * cfg.jitter);
  };
}
