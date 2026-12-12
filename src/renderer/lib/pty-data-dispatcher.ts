type PtyDataCallback = (data: string, seq: number) => void;

type PtyObserver = (terminalId: string, data: string, seq: number) => void;

const observers = new Set<PtyObserver>();
const listeners = new Map<string, PtyDataCallback>();
let cleanup: (() => void) | null = null;

function ensureListener(): void {
  if (cleanup) return;
  cleanup = window.api.onPtyData((terminalId, data, seq) => {
    const callback = listeners.get(terminalId);
    if (callback) callback(data, seq);
    for (const observe of observers) observe(terminalId, data, seq);
  });
}

export function subscribePtyData(terminalId: string, callback: PtyDataCallback): () => void {
  listeners.set(terminalId, callback);
  ensureListener();
  return () => {
    listeners.delete(terminalId);
    releaseIfUnused();
  };
}

/** Share the preload bridge with terminal views, including for output with no mounted view. */
export function observePtyData(observer: PtyObserver): () => void {
  observers.add(observer);
  ensureListener();
  return () => {
    observers.delete(observer);
    releaseIfUnused();
  };
}

function releaseIfUnused() {
  if (listeners.size === 0 && observers.size === 0 && cleanup) {
    cleanup();
    cleanup = null;
  }
}
