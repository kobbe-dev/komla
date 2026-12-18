import * as parcelWatcher from '@parcel/watcher';

export type { AsyncSubscription, Event, Options, SubscribeCallback } from '@parcel/watcher';

/**
 * @parcel/watcher with its calls counted. Each subscribe and unsubscribe holds one of Node's worker
 * threads until it returns, and they run one at a time per backend, so a stuck one can leave others
 * holding workers behind it. The worker pool watch reports what is still running when the pool is
 * stuck.
 */

interface Call {
  kind: 'subscribe' | 'unsubscribe';
  startedAt: number;
}

const calls = new Set<Call>();

async function track<T>(kind: Call['kind'], run: () => Promise<T>): Promise<T> {
  const call: Call = { kind, startedAt: Date.now() };
  calls.add(call);
  try {
    return await run();
  } finally {
    calls.delete(call);
  }
}

export function subscribe(
  ...args: Parameters<typeof parcelWatcher.subscribe>
): Promise<parcelWatcher.AsyncSubscription> {
  return track('subscribe', () => parcelWatcher.subscribe(...args)).then((subscription) => ({
    unsubscribe: () => track('unsubscribe', () => subscription.unsubscribe()),
  }));
}

/** The watcher calls still running, and how long the oldest has been. */
export function watcherCallsInFlight(now = Date.now()): {
  subscribe: number;
  unsubscribe: number;
  oldestMs?: number;
} {
  let subscribeCount = 0;
  let unsubscribeCount = 0;
  let oldest: number | undefined;
  for (const call of calls) {
    if (call.kind === 'subscribe') subscribeCount++;
    else unsubscribeCount++;
    oldest = oldest === undefined ? call.startedAt : Math.min(oldest, call.startedAt);
  }
  return {
    subscribe: subscribeCount,
    unsubscribe: unsubscribeCount,
    ...(oldest === undefined ? {} : { oldestMs: now - oldest }),
  };
}
