'use client';

import { useEffect, useState } from 'react';
import { useIsMobile } from '@/hooks/useResponsiveCanvas';
import { useMenuNav } from '@/hooks/useMenuNav';
import { NICK_MAX } from '@/lib/identity';

interface Props {
  quickMatch: boolean; // Turso configured: Quick Match is available
  nick: string;
  onNick: (v: string) => void;
  onNickCommit: () => void;
  onQuickMatch: () => void;
  onFriend: () => void;
  onAI: () => void;
  onLocal: () => void;
  onOptions: () => void;
}

const BTN = 'w-full px-6 py-3 sm:py-4 text-lg sm:text-2xl font-black border-2 rounded-full text-white uppercase tracking-wider transition-all duration-200 ';

/** Main menu: five big, obvious choices. Quick Match only appears when the backend is configured. */
export function HomeMenu({ quickMatch, nick, onNick, onNickCommit, onQuickMatch, onFriend, onAI, onLocal, onOptions }: Props) {
  const root = useMenuNav();
  const isMobile = useIsMobile();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const items: { label: string; sub: string; cls: string; on: () => void; show: boolean }[] = [
    { label: 'Quick Match', sub: 'Random opponent', cls: 'border-[#00ffff] hover:bg-[#00ffff] hover:text-black hover:shadow-[0_0_30px_#00ffff] shadow-[0_0_14px_rgba(0,255,255,0.35)]', on: onQuickMatch, show: quickMatch },
    { label: 'Play a Friend', sub: 'Invite link or room code', cls: 'border-purple-500 hover:bg-purple-500 hover:shadow-[0_0_30px_rgba(168,85,247,0.6)] shadow-[0_0_14px_rgba(168,85,247,0.35)]', on: onFriend, show: true },
    { label: 'Practice vs AI', sub: 'Solo, any difficulty', cls: 'border-green-400 hover:bg-green-400 hover:text-black hover:shadow-[0_0_30px_rgba(74,222,128,0.6)] shadow-[0_0_14px_rgba(74,222,128,0.35)]', on: onAI, show: true },
    { label: 'Local 2P', sub: 'Two players, one screen', cls: 'border-[#ff8800] hover:bg-[#ff8800] hover:shadow-[0_0_30px_#ff8800] shadow-[0_0_14px_rgba(255,136,0,0.35)]', on: onLocal, show: true },
    { label: 'Options', sub: '', cls: 'border-gray-500 text-gray-300 hover:border-white hover:text-white', on: onOptions, show: true },
  ];

  return (
    <main ref={root} className="min-h-dvh bg-[#050505] flex flex-col items-center justify-center px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      <h1 className="text-3xl sm:text-5xl md:text-6xl font-black mb-5 sm:mb-8 text-center tracking-widest bg-gradient-to-r from-[#00ffff] to-[#ff8800] bg-clip-text text-transparent drop-shadow-lg">
        NEON TANK DUEL
      </h1>

      <nav aria-label="Main menu" className="grid grid-cols-1 [@media(max-height:520px)]:grid-cols-2 gap-3 w-full max-w-sm [@media(max-height:520px)]:max-w-xl">
        {items.filter((i) => i.show).map((i, idx) => (
          <button
            key={i.label}
            autoFocus={idx === 0}
            onClick={i.on}
            className={`${BTN}${i.cls}`}
          >
            {i.label}
            {i.sub && <span className="block text-[11px] sm:text-xs font-medium normal-case tracking-normal text-white/60">{i.sub}</span>}
          </button>
        ))}
      </nav>

      <p className="mt-5 text-gray-500 text-center text-xs sm:text-sm min-h-5">
        {mounted && (isMobile ? 'Left stick drives. FIRE shoots; hold it to charge.' : 'WASD + SPACE (P1)  ·  Arrows + ENTER (P2)  ·  arrow keys / D-pad to navigate')}
      </p>

      <label className="mt-3 flex items-center gap-2 text-sm text-gray-400">
        Nickname
        <input
          value={nick}
          maxLength={NICK_MAX}
          onChange={(e) => onNick(e.target.value)}
          onBlur={onNickCommit}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          placeholder="Player"
          data-testid="nickname"
          className="w-36 px-3 py-1 bg-black border border-gray-600 rounded-lg text-white text-center focus:border-cyan-400"
        />
      </label>
    </main>
  );
}
