'use client';

import { memo, useEffect, useState, type MutableRefObject } from 'react';
import type { Game } from '@/engine/core/Game';
import type { LANNetworkManager } from '@/engine/multiplayer/LANNetworkManager';
import { Constants } from '@/engine/utils/Constants';

type Hud = ReturnType<Game['getHud']>;
const EMPTY: Hud = {
  p1Hp: 100, p2Hp: 100, p1Max: 100, p2Max: 100, ammoOn: false, p1Ammo: 0, p2Ammo: 0, p1MaxAmmo: 0, p2MaxAmmo: 0,
  p1Fx: [], p2Fx: [], bestOf: 1, round: 1,
  p1Health: 100, p2Health: 100, p1Reloading: false, p2Reloading: false, p1Charge: 0, p2Charge: 0,
  scores: { p1: 0, p2: 0 }, elapsedSec: 0, suddenDeath: false,
  overtime: false, p1Mines: 0, p2Mines: 0, p1Dash: true, p2Dash: true, t4: [],
};
// The HUD object is small; comparing it as JSON keeps this in step with whatever getHud returns.
const sameHud = (a: Hud, b: Hud) => JSON.stringify(a) === JSON.stringify(b);

const formatTime = (sec: number) =>
  `${Math.floor(sec / 60).toString().padStart(2, '0')}:${(sec % 60).toString().padStart(2, '0')}`;

const FX_STYLE: Record<string, { label: string; color: string }> = {
  SHOTGUN: { label: 'SG', color: '#ffaa00' }, LASER: { label: 'LZ', color: '#ff00ff' }, SPREAD: { label: 'SP', color: '#ff6600' },
  SPEED: { label: '>>', color: '#b6ff00' }, SHIELD: { label: 'SH', color: '#0088ff' }, BOUNCE: { label: 'BN', color: '#ffee00' },
  CLOAK: { label: 'CL', color: '#aa88ff' }, MINE: { label: 'MN', color: '#ff3333' },
};

interface Props {
  gameRef: MutableRefObject<Game | null>;
  netRef: MutableRefObject<LANNetworkManager | null>;
  mode: string;
  p1Name: string;
  p2Name: string;
  mySlot?: number; // 2v2: which row is you
  isMobile: boolean;
  canPause: boolean; // local / AI only: an online match can't pause unilaterally
  onPause: () => void;
  onLeave: () => void;
  onFullscreen?: () => void;
}

function Side({ name, color, hp, max, fx, ammoOn, ammo, maxAmmo, right }: {
  name: string; color: string; hp: number; max: number; fx: [string, number][];
  ammoOn: boolean; ammo: number; maxAmmo: number; right: boolean;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (hp / max) * 100)) : 0;
  return (
    <div className={`min-w-0 w-[34%] max-w-[260px] ${right ? 'text-right' : 'text-left'}`}>
      <div className={`flex items-baseline gap-2 text-[11px] md:text-sm font-bold leading-tight ${right ? 'flex-row-reverse' : ''}`} style={{ color }}>
        <span className="truncate min-w-0" data-testid={right ? 'hud-name-p2' : 'hud-name-p1'}>{name}</span>
        <span className="text-white/80 font-mono text-[10px] md:text-xs shrink-0">{hp}/{max}</span>
      </div>
      <div className="h-2.5 md:h-4 mt-0.5 bg-black border rounded overflow-hidden" style={{ borderColor: color }}>
        <div
          className={`h-full transition-all duration-200 ${right ? 'ml-auto' : ''}`}
          style={{ width: `${pct}%`, background: `linear-gradient(to ${right ? 'left' : 'right'}, ${color}55, ${color})` }}
        />
      </div>
      <div className={`flex items-center gap-1 mt-0.5 h-3 md:h-4 overflow-hidden ${right ? 'justify-end' : ''}`}>
        {ammoOn && Array.from({ length: maxAmmo }, (_, i) => (
          <span key={i} className="inline-block w-1.5 h-2.5 md:w-2 md:h-3 rounded-sm" style={{ background: i < ammo ? '#fff' : '#333' }} />
        ))}
        {fx.map(([k, s]) => {
          const st = FX_STYLE[k] ?? { label: k.slice(0, 2), color: '#fff' };
          return (
            <span key={k} className="shrink-0 px-1 rounded border text-[9px] md:text-[11px] leading-[12px] md:leading-[14px] font-bold font-mono"
              style={{ color: st.color, borderColor: st.color }}>
              {st.label}{s > 0 ? ` ${s}${k === 'MINE' ? '' : 's'}` : ''}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** 2v2: one tank as a compact two-line row (name, effects, hp / health bar), team-coloured. */
function Compact({ t, color, right, ammoOn, you }: { t: Hud['t4'][number]; color: string; right: boolean; ammoOn: boolean; you: boolean }) {
  const pct = t.max > 0 ? Math.max(0, Math.min(100, (t.hp / t.max) * 100)) : 0;
  return (
    <div className={`min-w-0 ${t.hp <= 0 ? 'opacity-50' : ''}`}>
      <div className={`flex items-center gap-1.5 text-[10px] md:text-xs font-bold leading-tight ${right ? 'flex-row-reverse' : ''}`} style={{ color }}>
        <span className="truncate min-w-0" data-testid={`hud-name-${t.nick}`}>{t.out ? `${t.nick} (left)` : t.nick}{you ? ' (you)' : ''}</span>
        {ammoOn && <span className="shrink-0 font-mono text-[9px] md:text-[10px] text-white/70">{t.reloading ? 'RLD' : `${t.ammo}/${t.maxAmmo}`}</span>}
        {t.fx.slice(0, 3).map(([k]) => {
          const st = FX_STYLE[k] ?? { label: k.slice(0, 2), color: '#fff' };
          return <span key={k} className="shrink-0 px-0.5 rounded border text-[8px] md:text-[9px] leading-[10px] font-bold font-mono" style={{ color: st.color, borderColor: st.color }}>{st.label}</span>;
        })}
        <span className={`text-white/80 font-mono text-[9px] md:text-[10px] shrink-0 ${right ? 'mr-auto' : 'ml-auto'}`}>{t.hp}</span>
      </div>
      <div className="h-1.5 md:h-2.5 mt-0.5 bg-black border rounded overflow-hidden" style={{ borderColor: color }}>
        <div className={`h-full transition-all duration-200 ${right ? 'ml-auto' : ''}`} style={{ width: `${pct}%`, background: `linear-gradient(to ${right ? 'left' : 'right'}, ${color}55, ${color})` }} />
      </div>
    </div>
  );
}

/**
 * Top bar. Polls the engine ~10x/s and calls setState only when a shown value changed, so the
 * 60 Hz game loop never re-renders React. Memoized: the page re-rendering doesn't touch it.
 */
function GameHudImpl({ gameRef, netRef, mode, p1Name, p2Name, mySlot = 0, isMobile, canPause, onPause, onLeave, onFullscreen }: Props) {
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
  const four = hud.t4.length === 4;
  const badge = net.route === 'relay' ? 'Relay' : net.route ? 'Direct' : '';
  const pingColor = net.rtt > 150 ? 'text-red-400' : net.rtt > 80 ? 'text-yellow-400' : 'text-green-400';
  const btn = 'px-2 py-0.5 rounded border border-gray-600 hover:border-white hover:text-white transition-colors uppercase';

  return (
    <div
      className="w-full py-1 flex justify-between items-start gap-2 shrink-0"
      style={{
        height: '84px',
        paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
        paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
      }}
    >
      {four ? (
        <div className="min-w-0 w-[34%] max-w-[260px] flex flex-col gap-1.5">
          {[0, 1].map((i) => <Compact key={i} t={hud.t4[i]} color={Constants.TEAM_COLORS[i]} right={false} ammoOn={hud.ammoOn} you={i === mySlot} />)}
        </div>
      ) : (
        <Side name={p1Name} color={Constants.PLAYER1_COLOR} hp={hud.p1Hp} max={hud.p1Max} fx={hud.p1Fx} ammoOn={hud.ammoOn} ammo={hud.p1Ammo} maxAmmo={hud.p1MaxAmmo} right={false} />
      )}

      <div className="text-center leading-tight shrink-0">
        <div className="text-xl md:text-2xl font-bold" data-testid="hud-score">
          <span style={{ color: Constants.PLAYER1_COLOR }}>{hud.scores.p1}</span>
          <span className="text-white mx-2">-</span>
          <span style={{ color: Constants.PLAYER2_COLOR }}>{hud.scores.p2}</span>
        </div>
        <div className={`text-[11px] md:text-sm ${hud.suddenDeath || hud.overtime ? 'text-red-500 animate-pulse font-bold' : 'text-gray-400'}`}>
          {hud.overtime ? 'OVERTIME: NEXT HIT WINS' : hud.suddenDeath ? 'SUDDEN DEATH!' : formatTime(hud.elapsedSec)}
          {hud.bestOf > 1 && <span className="text-gray-500"> · {isMobile ? 'Bo' : 'Best of '}{hud.bestOf} · R{hud.round}</span>}
        </div>
        <div className="text-[11px] md:text-xs text-gray-500 flex items-center justify-center gap-1.5 md:gap-2 mt-1 mb-1">
          {lan && (
            <span className="flex items-center gap-1">
              <span className={pingColor}>{net.rtt} ms</span>
              {badge && (
                <span
                  title={net.route === 'relay' ? 'Playing through a relay server (adds latency)' : 'Direct peer-to-peer connection'}
                  className={`px-1 rounded border ${net.route === 'relay' ? 'border-yellow-500 text-yellow-400' : 'border-green-600 text-green-400'}`}
                >
                  {badge}
                </span>
              )}
            </span>
          )}
          {canPause && <button onClick={onPause} aria-label="Pause" title="Pause (Esc / P)" className={btn}>II</button>}
          {onFullscreen && <button onClick={onFullscreen} aria-label="Fullscreen" title="Fullscreen" className={btn}>[ ]</button>}
          <button onClick={onLeave} className={btn}>Leave</button>
        </div>
      </div>

      {four ? (
        <div className="min-w-0 w-[34%] max-w-[260px] flex flex-col gap-1.5">
          {[2, 3].map((i) => <Compact key={i} t={hud.t4[i]} color={Constants.TEAM_COLORS[i]} right ammoOn={hud.ammoOn} you={i === mySlot} />)}
        </div>
      ) : (
        <Side name={p2Name} color={Constants.PLAYER2_COLOR} hp={hud.p2Hp} max={hud.p2Max} fx={hud.p2Fx} ammoOn={hud.ammoOn} ammo={hud.p2Ammo} maxAmmo={hud.p2MaxAmmo} right />
      )}
    </div>
  );
}

export const GameHud = memo(GameHudImpl);
