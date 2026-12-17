'use client';

import { useEffect, useState } from 'react';
import { CONTROLS_KEY, getFlag, setFlag } from '@/lib/flags';

/**
 * First-play controls overlay for Local 2P and online. Shown once; it never takes input
 * (pointer-events-none) and goes away on the first key press, touch, click or gamepad button.
 */
export function ControlsHint({ mode, isMobile }: { mode: 'local' | 'lan'; isMobile: boolean }) {
  const [open, setOpen] = useState(() => !getFlag(CONTROLS_KEY));
  useEffect(() => {
    if (!open) return;
    setFlag(CONTROLS_KEY);
    const off = () => setOpen(false);
    const t = window.setTimeout(off, 9000);
    // let the click that started the match pass before we start listening
    const arm = window.setTimeout(() => {
      window.addEventListener('keydown', off, { once: true });
      window.addEventListener('pointerdown', off, { once: true });
    }, 400);
    const pad = window.setInterval(() => {
      if ([...(navigator.getGamepads?.() ?? [])].some((p) => p?.buttons.some((b) => b.pressed))) off();
    }, 100);
    return () => { clearTimeout(t); clearTimeout(arm); clearInterval(pad); window.removeEventListener('keydown', off); window.removeEventListener('pointerdown', off); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!open) return null;

  const key = (k: string) => <kbd className="px-1.5 py-0.5 mx-0.5 rounded border border-white/60 bg-black/60 font-mono text-xs">{k}</kbd>;
  let body: React.ReactNode;
  if (isMobile) {
    body = mode === 'local'
      ? <>Each player uses their own stick (move) and FIRE button. Hold FIRE to charge.</>
      : <>Left stick drives. FIRE on the right shoots; hold it to charge.</>;
  } else if (mode === 'local') {
    body = <>
      <div><span className="text-[#00ffff] font-bold">P1</span> {key('W')}{key('A')}{key('S')}{key('D')} move {key('SPACE')} shoot {key('Shift')} dash {key('E')} mine</div>
      <div className="mt-1"><span className="text-[#ff8800] font-bold">P2</span> {key('↑')}{key('←')}{key('↓')}{key('→')} move {key('Enter')} shoot {key('R-Shift')} dash {key('/')} mine</div>
    </>;
  } else {
    body = <div>{key('W')}{key('A')}{key('S')}{key('D')} move {key('SPACE')} shoot (hold to charge) {key('Shift')} dash {key('E')} mine</div>;
  }
  return (
    <div role="status" data-testid="controls-hint" className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 flex justify-center px-4">
      <div className="max-w-xl rounded-xl border-2 border-[#00ffff] bg-black/85 px-4 py-3 text-center text-sm text-white shadow-[0_0_18px_rgba(0,255,255,0.5)]">
        <div className="text-[11px] uppercase tracking-widest text-[#00ffff] mb-1">Controls</div>
        {body}
        <div className="mt-1 text-[11px] text-gray-400">Press any key to hide</div>
      </div>
    </div>
  );
}
