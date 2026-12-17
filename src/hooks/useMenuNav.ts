'use client';

import { useEffect, useRef } from 'react';

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), a[href], [data-nav]';

/**
 * Keyboard + gamepad navigation for a menu screen. Attach the returned ref to the menu root.
 * Arrows / D-pad / left stick move focus, Enter / A activate the focused control, Esc / B call onBack.
 * Focus rings come from globals.css (:focus-visible).
 */
export function useMenuNav<T extends HTMLElement = HTMLDivElement>(onBack?: () => void) {
  const root = useRef<T>(null);
  const back = useRef(onBack);
  back.current = onBack;

  useEffect(() => {
    const items = () => Array.from(root.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((e) => e.offsetParent !== null);
    const move = (dir: 1 | -1) => {
      const list = items();
      if (!list.length) return;
      const i = list.indexOf(document.activeElement as HTMLElement);
      list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length].focus({ focusVisible: true } as FocusOptions);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement;
      const typing = t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' && (t as HTMLInputElement).type !== 'checkbox';
      if (e.key === 'Escape') { if (back.current) { e.preventDefault(); back.current(); } return; }
      if (e.key === 'ArrowDown' && t.tagName !== 'SELECT') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp' && t.tagName !== 'SELECT') { e.preventDefault(); move(-1); }
      else if (!typing && t.tagName !== 'SELECT' && !(t as HTMLInputElement).type?.startsWith('range')) {
        if (e.key === 'ArrowRight') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); }
      }
    };
    window.addEventListener('keydown', onKey);

    // Gamepad: edge-triggered, polled on rAF only while this menu is mounted
    let raf = 0;
    let held = new Set<string>();
    const poll = () => {
      raf = requestAnimationFrame(poll);
      const now = new Set<string>();
      for (const pad of navigator.getGamepads?.() ?? []) {
        if (!pad) continue;
        const b = (i: number) => !!pad.buttons[i]?.pressed;
        if (b(13) || pad.axes[1] > 0.6 || b(15) || pad.axes[0] > 0.6) now.add('next');
        if (b(12) || pad.axes[1] < -0.6 || b(14) || pad.axes[0] < -0.6) now.add('prev');
        if (b(0)) now.add('a');
        if (b(1)) now.add('b');
      }
      if (now.has('next') && !held.has('next')) move(1);
      if (now.has('prev') && !held.has('prev')) move(-1);
      if (now.has('a') && !held.has('a')) (document.activeElement as HTMLElement | null)?.click?.();
      if (now.has('b') && !held.has('b')) back.current?.();
      held = now;
    };
    // Don't act on a button that was already down when the menu appeared
    held = new Set(['next', 'prev', 'a', 'b']);
    raf = requestAnimationFrame(poll);
    return () => { window.removeEventListener('keydown', onKey); cancelAnimationFrame(raf); };
  }, []);

  return root;
}
