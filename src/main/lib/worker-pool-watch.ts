import { stat } from 'fs';

import { WORKER_POOL_SIZE } from './worker-pool-size';

import type { Logger } from './logger';

/** How often a probe is queued on the worker pool, and how long one may take before it's stuck. */
export const WORKER_POOL_PROBE_MS = 5_000;

/**
 * Watches Node's worker pool, which carries every keystroke to a terminal (see worker-pool-size):
 * while every worker is held, terminals take no input. It queues a cheap stat on the pool every
 * few seconds and, when one isn't back in time, logs what holds the pool, e.g. hostname lookups
 * (GetAddrInfoReqWrap) or file operations (FSReqCallback), then how long it was stuck.
 */
export function watchWorkerPool(
  logger: Pick<Logger, 'warn' | 'info'>,
  options: {
    probeMs?: number;
    probe?: (done: () => void) => void;
    activeResources?: () => string[];
    now?: () => number;
  } = {}
): () => void {
  const probeMs = options.probeMs ?? WORKER_POOL_PROBE_MS;
  const probe = options.probe ?? ((done) => stat(process.execPath, () => done()));
  const activeResources = options.activeResources ?? (() => process.getActiveResourcesInfo());
  const now = options.now ?? Date.now;
  let pendingSince: number | null = null;
  let reported = false;

  const timer = setInterval(() => {
    if (pendingSince === null) {
      const startedAt = now();
      pendingSince = startedAt;
      probe(() => {
        if (pendingSince !== startedAt) return;
        if (reported) {
          logger.info('Worker pool free again; terminals take input', {
            stuckMs: now() - startedAt,
          });
        }
        pendingSince = null;
        reported = false;
      });
      return;
    }
    if (reported || now() - pendingSince < probeMs) return;
    reported = true;
    logger.warn('Worker pool is stuck; terminals take no input until it frees', {
      stuckMs: now() - pendingSince,
      poolSize: WORKER_POOL_SIZE,
      activeResources: countResources(activeResources()),
    });
  }, probeMs);
  timer.unref();
  return () => clearInterval(timer);
}

function countResources(resources: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const resource of resources) counts[resource] = (counts[resource] ?? 0) + 1;
  return counts;
}
