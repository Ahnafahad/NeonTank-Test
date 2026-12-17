'use client';

import { memo, useEffect, useState, type MutableRefObject } from 'react';
import type { Game } from '@/engine/core/Game';
import type { LANNetworkManager } from '@/engine/multiplayer/LANNetworkManager';
import type { AIDifficulty } from '@/engine/ai';

type Hud = ReturnType<Game['getHud']>;
const EMPTY: Hud = {
  p1Health: 100, p2Health: 100, p1Reloading: false, p2Reloading: false, p1Charge: 0, p2Charge: 0,
  scores: { p1: 0, p2: 0 }, elapsedSec: 0, suddenDeath: false,
  overtime: false, p1Mines: 0, p2Mines: 0, p1Dash: true, p2Dash: true,
};
const sameHud = (a: Hud, b: Hud) =>
  a.p1Health === b.p1Health && a.p2Health === b.p2Health && a.scores.p1 === b.scores.p1 &&
  a.scores.p2 === b.scores.p2 && a.elapsedSec === b.elapsedSec && a.suddenDeath === b.suddenDeath && a.overtime === b.overtime;

const formatTime = (sec: number) =>
  `${Math.floor(sec / 60).toString().padStart(2, '0')}:${(sec % 60).toString().padStart(2, '0')}`;

interface Props {
  gameRef: MutableRefObject<Game | null>;
  netRef: MutableRefObject<LANNetworkManager | null>;
  mode: string;
  isOnlineHost: boolean;
  aiDifficulty: AIDifficulty;
  isMobile: boolean;
  onLeave: () => void;
}

/**
 * Top bar. Polls the engine ~10x/s and calls setState only when a shown value changed, so the
 * 60 Hz game loop never re-renders React. Memoized: the page re-rendering doesn't touch it.
 */
function GameHudImpl({ gameRef, netRef, mode, isOnlineHost, aiDifficulty, isMobile, onLeave }: Props) {
  const [hud, setHud] = useState<Hud>(EMPTY);
  const [net, setNet] = useState<{ rtt: number; route: string | null }>({ rtt: 0, route: null });

  useEffect(() => {
    const id = window.setInterval(() => {
      const g = gameRef.current;
      if (g) {
        const next = g.getHud();
        setHud((prev) => (sameHud(prev, next) ? prev : next));
      }
      const n = netRef.current;
      if (n) {
        const rtt = Math.round(n.getRtt() / 5) * 5;
        const route = n.getRoute();
        setNet((prev) => (prev.rtt === rtt && prev.route === route ? prev : { rtt, route }));
      }
    }, 100);
    return () => clearInterval(id);
  }, [gameRef, netRef]);

  const lan = mode === 'lan';
  const badge = net.route === 'relay' ? 'Relay' : net.route ? 'Direct' : '';
  const pingColor = net.rtt > 150 ? 'text-red-400' : net.rtt > 80 ? 'text-yellow-400' : 'text-green-400';

  return (
    <div
      className="w-full px-3 md:px-4 py-1 md:py-2 flex justify-between items-center shrink-0"
      style={{ height: isMobile ? '56px' : '80px' }}
    >
      <div className="text-left">
        <div className="text-[#ff0055] font-bold text-xs md:text-sm mb-0.5 md:mb-1">
          {lan ? (isOnlineHost ? 'YOU' : 'OPPONENT') : 'PLAYER 1'}
        </div>
        <div className="w-28 md:w-48 h-3 md:h-4 bg-black border border-[#ff0055] rounded overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-[#88002d] to-[#ff0055] transition-all duration-200"
            style={{ width: `${hud.p1Health}%` }}
          />
        </div>
      </div>

      <div className="text-center leading-tight">
        <div className="text-xl md:text-2xl font-bold">
          <span className="text-[#ff0055]">{hud.scores.p1}</span>
          <span className="text-white mx-2">-</span>
          <span className="text-[#00ffff]">{hud.scores.p2}</span>
        </div>
        <div className={`text-xs md:text-sm ${hud.suddenDeath || hud.overtime ? 'text-red-500 animate-pulse font-bold' : 'text-gray-400'}`}>
          {hud.overtime ? 'OVERTIME: NEXT HIT WINS' : hud.suddenDeath ? 'SUDDEN DEATH!' : `Time: ${formatTime(hud.elapsedSec)}`}
        </div>
        <div className="text-[11px] md:text-xs text-gray-500 flex items-center justify-center gap-3">
          {lan && (
            <span className="flex items-center gap-1.5">
              <span className={pingColor}>Ping: {net.rtt} ms</span>
              {badge && (
                <span
                  title={net.route === 'relay' ? 'Playing through a relay server (adds latency)' : 'Direct peer-to-peer connection'}
                  className={`px-1.5 rounded border ${net.route === 'relay' ? 'border-yellow-500 text-yellow-400' : 'border-green-600 text-green-400'}`}
                >
                  {badge}
                </span>
              )}
            </span>
          )}
          <button onClick={onLeave} className="hover:text-white transition-colors uppercase">Leave</button>
        </div>
      </div>

      <div className="text-right">
        <div className="text-[#00ffff] font-bold text-xs md:text-sm mb-0.5 md:mb-1">
          {mode === 'ai'
            ? `CPU (${aiDifficulty === 'expert' ? 'X' : aiDifficulty.charAt(0).toUpperCase()})`
            : lan
              ? (isOnlineHost ? 'OPPONENT' : 'YOU')
              : 'PLAYER 2'}
        </div>
        <div className="w-28 md:w-48 h-3 md:h-4 bg-black border border-[#00ffff] rounded overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-[#008888] to-[#00ffff] transition-all duration-200"
            style={{ width: `${hud.p2Health}%` }}
          />
        </div>
      </div>
    </div>
  );
}

export const GameHud = memo(GameHudImpl);
