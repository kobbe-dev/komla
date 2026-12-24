export interface CallBatcher<T> {
  add(item: T): void;
  /** Hands over what still waits now. */
  flush(): void;
}

/**
 * Hands items to `handle` together when they come in a burst. One after a quiet spell is handled
 * at once; those within `gapMs` of the last hand-over wait for the gap to end and share the next.
 * Each IPC message is its own task, so without this a burst redraws the window once per message.
 */
export function batchCalls<T>(handle: (items: T[]) => void, gapMs: number): CallBatcher<T> {
  let waiting: T[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let handledAt = Number.NEGATIVE_INFINITY;

  const flush = (): void => {
    clearTimeout(timer);
    timer = undefined;
    if (waiting.length === 0) return;
    const items = waiting;
    waiting = [];
    handledAt = performance.now();
    handle(items);
  };

  return {
    add(item) {
      waiting.push(item);
      if (timer !== undefined) return;
      const wait = handledAt + gapMs - performance.now();
      if (wait <= 0) flush();
      else timer = setTimeout(flush, wait);
    },
    flush,
  };
}
