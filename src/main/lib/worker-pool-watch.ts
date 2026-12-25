import { randomFill } from 'crypto';
import { stat } from 'fs';

import { WORKER_POOL_SIZE } from './worker-pool-size';

import type { Logger } from './logger';

/** How often a probe is queued on the worker pool, and how long one may take before it's stuck. */
export const WORKER_POOL_PROBE_MS = 5_000;
/** How long after reporting a stuck pool its threads are captured again, to see what moved. */
export const WORKER_POOL_RECAPTURE_MS = 15_000;

type Probe = (done: () => void) => void;

const DEFAULT_PROBES = {
  // A file operation, like a terminal's input once was.
  stat: (done) => stat(process.execPath, () => done()),
  // No file system: a stuck stat alone means one slow file, both mean every worker is held.
  crypto: (done) => randomFill(Buffer.alloc(1), () => done()),
} satisfies Record<string, Probe>;

/**
 * Watches Node's worker pool (see worker-pool-size), which carries file operations, hostname
 * lookups and native modules' work such as @parcel/watcher's subscribe and unsubscribe. It queues
 * cheap probes on the pool every few seconds and, when one isn't back in time, logs which, what
 * holds the pool, and `details` from the caller, captures the main process's threads, captures them
 * again a little later if still stuck, then logs how long it was stuck.
 */
export function watchWorkerPool(
  logger: Pick<Logger, 'warn' | 'info'>,
  options: {
    probeMs?: number;
    probes?: Record<string, Probe>;
    activeResources?: () => string[];
    details?: () => Record<string, unknown>;
    capture?: (reason: 'stuck' | 'still-stuck') => string | null;
    now?: () => number;
  } = {}
): () => void {
  const probeMs = options.probeMs ?? WORKER_POOL_PROBE_MS;
  const probes: Record<string, Probe> = options.probes ?? DEFAULT_PROBES;
  const activeResources = options.activeResources ?? (() => process.getActiveResourcesInfo());
  const now = options.now ?? Date.now;
  let round: { startedAt: number; pending: Set<string> } | null = null;
  let reported = false;
  let recaptured = false;

  const capture = (reason: 'stuck' | 'still-stuck'): Record<string, string> => {
    try {
      const file = options.capture?.(reason);
      return file ? { threadCapture: file } : {};
    } catch {
      return {};
    }
  };

  const timer = setInterval(() => {
    if (round === null) {
      const current = { startedAt: now(), pending: new Set(Object.keys(probes)) };
      round = current;
      for (const [name, probe] of Object.entries(probes)) {
        probe(() => {
          if (round !== current) return;
          current.pending.delete(name);
          if (current.pending.size) return;
          if (reported) {
            logger.info('Worker pool free again', { stuckMs: now() - current.startedAt });
          }
          round = null;
          reported = false;
          recaptured = false;
        });
      }
      return;
    }
    const stuckMs = now() - round.startedAt;
    if (!reported && stuckMs >= probeMs) {
      reported = true;
      logger.warn('Worker pool is stuck; file operations and native work wait until it frees', {
        stuckMs,
        poolSize: WORKER_POOL_SIZE,
        pendingProbes: [...round.pending],
        activeResources: countResources(activeResources()),
        ...options.details?.(),
        ...capture('stuck'),
      });
    } else if (reported && !recaptured && stuckMs >= probeMs + WORKER_POOL_RECAPTURE_MS) {
      recaptured = true;
      logger.warn('Worker pool still stuck', {
        stuckMs,
        pendingProbes: [...round.pending],
        ...options.details?.(),
        ...capture('still-stuck'),
      });
    }
  }, probeMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** Whether the worker pool finishes a file operation within `withinMs`. A stuck one never does. */
export function workerPoolAnswers(
  withinMs: number,
  probe: Probe = DEFAULT_PROBES.stat
): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), withinMs);
    probe(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function countResources(resources: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const resource of resources) counts[resource] = (counts[resource] ?? 0) + 1;
  return counts;
}
