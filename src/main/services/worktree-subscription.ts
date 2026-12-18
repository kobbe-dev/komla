import { createLogger } from '../lib/logger';

import type * as watcher from '../lib/parcel-watcher';

const logger = createLogger('WorktreeSubscription');
const STABLE_MS = 30_000;

export function nextWatcherRetryMs(delay: number): number {
  return delay ? Math.min(30_000, delay * 2) : 1000;
}

// Parcel reports these FSEvents gaps without closing the stream. Other backends
// can actually unwatch on overflow (e.g. Windows), so default to reconnecting.
const EVENT_GAP =
  /^dropped$|dropped events?\b|events? (?:were |was )?dropped\b|too many events.*re-scanned/i;

interface SubscriptionHandle extends watcher.AsyncSubscription {
  // A fallback stream can deliver edits while its ignore rules are unavailable.
  fallback?: boolean;
}

interface SubscriptionStats {
  failures: number;
  retries: number;
  recoveries: number;
  droppedEvents: number;
}

export type SubscriptionGuard = (
  deliver: (events: watcher.Event[]) => void
) => watcher.SubscribeCallback;

// Own one native subscription, including its retry timer. While replacing ignore
// rules, both the installed callback and the newest candidate can receive events.
export class WorktreeSubscription {
  private active?: {
    token: symbol;
    handle: watcher.AsyncSubscription;
    connectedAt: number;
    priorDelay: number;
  };
  private pending?: symbol;
  private timer?: NodeJS.Timeout;
  private delay = 0;
  private stopped = false;
  private partialInstalls = 0;
  private connecting = false;
  private queued = false;

  get exhausted(): boolean {
    return this.partialInstalls >= 4;
  }

  constructor(
    private readonly stats: SubscriptionStats,
    private readonly subscribe: (
      guard: SubscriptionGuard,
      active: boolean
    ) => Promise<SubscriptionHandle>,
    private readonly reconcile: (reason: 'gap' | 'swap' | 'dropped') => void
  ) {}

  get healthy(): boolean {
    return !!this.active && !this.delay;
  }

  get retryScheduled(): boolean {
    return !!this.timer;
  }

  async retryIfExhausted(): Promise<void> {
    if (!this.exhausted || this.stopped) return;
    this.partialInstalls = 0;
    this.stats.retries++;
    await this.connect();
  }

  async connect(): Promise<void> {
    if (this.stopped || this.exhausted) return;
    // A burst of ignore edits needs one follow-up using the latest rules.
    // Never start concurrent native installs, even before a handle arrives.
    if (this.connecting) {
      this.queued = true;
      return;
    }
    this.connecting = true;
    try {
      do {
        this.queued = false;
        await this.install();
      } while (this.queued && !this.stopped && !this.exhausted);
    } finally {
      this.connecting = false;
    }
  }

  private async install(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const token = Symbol();
    this.pending = token;
    let handle: SubscriptionHandle;
    try {
      handle = await this.subscribe(
        (deliver) => (error, events) => {
          if (this.pending !== token && this.active?.token !== token) return;
          if (!error) return deliver(events);
          if (EVENT_GAP.test(error.message)) {
            this.stats.droppedEvents++;
            return this.reconcile('dropped');
          }
          if (this.pending === token) this.pending = undefined;
          else {
            const dead = this.active!;
            this.active = undefined;
            // A stream that opens and immediately dies is still in the same outage.
            if (performance.now() - dead.connectedAt < STABLE_MS) {
              this.delay = Math.max(this.delay, dead.priorDelay);
            }
            void this.discard(dead.handle);
          }
          this.failed(error);
          this.reconcile('gap');
        },
        !!this.active
      );
    } catch (error) {
      // A native callback can invalidate the token before subscribe rejects.
      // Parcel retains partial inotify registrations on a failed directory
      // walk. Limit these to three retries per watcher until manual restart.
      if (error instanceof Error && error.message.includes('inotify_add_watch')) {
        this.partialInstalls++;
        if (this.exhausted) {
          clearTimeout(this.timer);
          this.timer = undefined;
        }
      }
      if (this.pending === token) {
        this.pending = undefined;
        this.failed(error);
      }
      return;
    }

    if (this.pending !== token) return this.discard(handle);
    this.pending = undefined;
    const previous = this.active;
    this.active = { token, handle, connectedAt: performance.now(), priorDelay: this.delay };
    const recovered = this.delay > 0;
    if (handle.fallback) {
      this.failed(new Error('Unable to read .gitignore'));
      if (recovered) this.reconcile('gap');
      return;
    }
    this.delay = 0;
    if (recovered) this.stats.recoveries++;
    // The old ignore rules could have hidden changes even during a successful swap.
    if (previous || recovered) this.reconcile(previous ? 'swap' : 'gap');
    if (previous) await this.discard(previous.handle);
  }

  private failed(error: unknown): void {
    this.stats.failures++;
    this.delay = nextWatcherRetryMs(this.delay);
    logger.debug('Watcher subscription failed', { error, delay: this.delay });
    if (this.pending || this.timer || this.exhausted) return;
    this.timer = setTimeout(() => {
      this.stats.retries++;
      void this.connect();
    }, this.delay);
  }

  private async discard(handle: watcher.AsyncSubscription): Promise<void> {
    try {
      await handle.unsubscribe();
    } catch (error) {
      logger.debug('Failed to release obsolete watcher', { error });
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
    const active = this.active;
    this.active = undefined;
    await active?.handle.unsubscribe();
  }
}
