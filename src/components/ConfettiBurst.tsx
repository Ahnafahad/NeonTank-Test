'use client';

import { useState } from 'react';

const COLORS = ['#ff0055', '#00ffff', '#ffee00', '#00ff88', '#b266ff', '#ff6600'];

/** Neon confetti shower (pure CSS, no per-frame JS). Render only when the player won and effects aren't reduced. */
export function ConfettiBurst({ count = 60 }: { count?: number }) {
  const [bits] = useState(() =>
    Array.from({ length: count }, (_, i) => ({
      left: Math.random() * 100,
      delay: Math.random() * 0.8,
      dur: 2.2 + Math.random() * 1.8,
      size: 6 + Math.random() * 8,
      spin: (Math.random() < 0.5 ? -1 : 1) * (360 + Math.random() * 540),
      drift: (Math.random() - 0.5) * 160,
      color: COLORS[i % COLORS.length],
    }))
  );
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden z-0">
      <style>{`@keyframes ntd-confetti{0%{transform:translate3d(0,-10vh,0) rotate(0);opacity:1}100%{transform:translate3d(var(--dx),110vh,0) rotate(var(--spin));opacity:.9}}`}</style>
      {bits.map((b, i) => (
        <span
          key={i}
          style={{
            position: 'absolute',
            top: 0,
            left: `${b.left}%`,
            width: b.size,
            height: b.size * 0.5,
            background: b.color,
            boxShadow: `0 0 8px ${b.color}`,
            animation: `ntd-confetti ${b.dur}s ${b.delay}s linear forwards`,
            ['--dx' as string]: `${b.drift}px`,
            ['--spin' as string]: `${b.spin}deg`,
          }}
        />
      ))}
    </div>
  );
}
