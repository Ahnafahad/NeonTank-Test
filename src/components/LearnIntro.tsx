'use client';

import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import type { Game } from '@/engine/core/Game';
import { Constants } from '@/engine/utils/Constants';

// Learn-as-you-play: the first Practice vs AI match doubles as the tutorial. The AI stands still while
// one tiny prompt at a time follows the player's tank and advances when the player does the thing.
type Step = 'move' | 'shoot' | 'charge' | 'powerup' | 'go';
const CAP_MS = 30000; // hard cap for the whole intro
const GO_MS = 1100;

interface Props {
  gameRef: MutableRefObject<Game | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  isMobile: boolean;
  onDone: () => void;
}

export function LearnIntro({ gameRef, canvasRef, isMobile, onDone }: Props) {
  const [step, setStep] = useState<Step>('move');
  const promptRef = useRef<HTMLDivElement>(null);
  const stepRef = useRef<Step>('move');
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const text: Record<Step, string> = {
    move: isMobile ? 'Drag the left stick' : 'WASD',
    shoot: isMobile ? 'Tap FIRE' : 'SPACE',
    charge: isMobile ? 'Hold FIRE to charge a stronger shot' : 'Hold SPACE to charge a stronger shot',
    powerup: 'Grab it',
    go: 'Go!',
  };

  useEffect(() => {
    let raf = 0;
    let armed = false;
    let start0: { x: number; y: number } | null = null;
    let t0 = 0;
    let goAt = 0;
    const to = (s: Step) => { stepRef.current = s; setStep(s); if (s === 'go') goAt = performance.now(); };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const g = gameRef.current;
      if (!g) return;
      if (!armed) { armed = true; t0 = now; g.setAIPassive(true); }
      const p = g.getIntroProbe();
      start0 ??= { x: p.x, y: p.y };

      let s = stepRef.current;
      if (s === 'go') {
        if (now - goAt > GO_MS) { g.setAIPassive(false); doneRef.current(); cancelAnimationFrame(raf); return; }
      } else if (now - t0 > CAP_MS) {
        to('go'); s = 'go';
      } else if (p.playing) {
        if (s === 'move' && Math.hypot(p.x - start0.x, p.y - start0.y) > 25) { to('shoot'); s = 'shoot'; }
        else if (s === 'shoot' && p.shot) { if (p.charging) { to('charge'); s = 'charge'; } else { g.spawnIntroPowerUp(); to('powerup'); s = 'powerup'; } }
        else if (s === 'charge' && p.charge > 0.5) { g.spawnIntroPowerUp(); to('powerup'); s = 'powerup'; }
        else if (s === 'powerup' && p.puTaken) { to('go'); s = 'go'; }
      }

      // Anchor above the tank: world -> screen through the same letterbox the renderer uses
      const el = promptRef.current;
      const cv = canvasRef.current;
      if (el && cv) {
        const r = cv.getBoundingClientRect();
        const k = Math.min(r.width / Constants.GAME_WIDTH, r.height / Constants.GAME_HEIGHT);
        const x = r.left + (r.width - Constants.GAME_WIDTH * k) / 2 + p.x * k;
        const y = r.top + (r.height - Constants.GAME_HEIGHT * k) / 2 + p.y * k;
        const hw = el.offsetWidth / 2;
        const cx = Math.max(r.left + hw + 4, Math.min(r.right - hw - 4, x));
        const cy = Math.max(r.top + 30, y - 38 * Math.max(k, 0.6));
        el.style.transform = `translate(${cx}px, ${cy}px) translate(-50%, -100%)`;
        el.style.opacity = '1';
      }
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); gameRef.current?.setAIPassive(false); };
  }, [gameRef, canvasRef]);

  return (
    <>
      <div
        ref={promptRef}
        role="status"
        aria-live="polite"
        data-testid="intro-prompt"
        data-step={step}
        className="fixed left-0 top-0 z-40 pointer-events-none opacity-0 px-3 py-1 rounded-full border-2 text-sm font-black tracking-wider whitespace-nowrap bg-black/80 text-[#00ffff] border-[#00ffff] shadow-[0_0_14px_#00ffff] animate-pulse"
      >
        {text[step]}
      </div>
      <button
        onClick={() => { gameRef.current?.setAIPassive(false); onDone(); }}
        data-testid="intro-skip"
        className="fixed z-40 right-[max(0.75rem,env(safe-area-inset-right))] bottom-[max(0.75rem,env(safe-area-inset-bottom))] px-3 py-1 text-xs font-bold uppercase tracking-wider text-gray-300 border border-gray-500 rounded-full bg-black/70 hover:border-white hover:text-white"
      >
        Skip
      </button>
    </>
  );
}
