import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let now = Date.now();

function tick() {
  now = Date.now();
  for (const notify of listeners) notify();
}

function syncVisibility() {
  clearInterval(timer);
  if (!document.hidden) {
    timer = setInterval(tick, 1000);
    tick();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', syncVisibility);
    syncVisibility();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', syncVisibility);
    }
  };
}

/** Share one visible-window clock. React only renders when the displayed value changes. */
export function useClockLabel<T extends string | undefined>(format: (now: number) => T): T {
  return useSyncExternalStore(subscribe, () => format(now));
}
