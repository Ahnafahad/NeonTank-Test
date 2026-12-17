'use client';

import { useSyncExternalStore } from 'react';

// Tiny toast system: call toast('text') from anywhere; <Toasts /> (mounted once in the layout) shows them.
interface ToastItem { id: number; text: string; kind: 'info' | 'error' }
let items: ToastItem[] = [];
let nextId = 1;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function toast(text: string, kind: ToastItem['kind'] = 'info', ms = 4000): void {
  const id = nextId++;
  items = [...items.slice(-3), { id, text, kind }];
  emit();
  setTimeout(() => dismiss(id), ms);
}
function dismiss(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const EMPTY: ToastItem[] = [];

export function Toasts() {
  const list = useSyncExternalStore(subscribe, () => items, () => EMPTY);
  return (
    <div role="status" aria-live="polite" className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[100] flex flex-col items-center gap-2 pointer-events-none px-3 w-full max-w-md">
      {list.map((t) => (
        <button
          key={t.id}
          onClick={() => dismiss(t.id)}
          className={`pointer-events-auto w-full px-4 py-2 rounded-lg text-sm bg-black/90 border backdrop-blur ${t.kind === 'error' ? 'border-red-500/70 text-red-200' : 'border-cyan-400/60 text-cyan-100'}`}
        >
          {t.text}
        </button>
      ))}
    </div>
  );
}
