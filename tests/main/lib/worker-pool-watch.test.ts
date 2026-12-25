import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  watchWorkerPool,
  WORKER_POOL_PROBE_MS,
  WORKER_POOL_RECAPTURE_MS,
  workerPoolAnswers,
} from '../../../src/main/lib/worker-pool-watch';

describe('watchWorkerPool', () => {
  let clock: number;
  let pending: Record<'stat' | 'crypto', Array<() => void>>;
  let logger: { warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn> };
  let capture: ReturnType<typeof vi.fn>;
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 0;
    pending = { stat: [], crypto: [] };
    logger = { warn: vi.fn(), info: vi.fn() };
    capture = vi.fn((reason: string) => `threads-${reason}.txt`);
    stop = watchWorkerPool(logger, {
      probes: {
        stat: (done) => pending.stat.push(done),
        crypto: (done) => pending.crypto.push(done),
      },
      activeResources: () => ['FSReqCallback', 'GetAddrInfoReqWrap', 'GetAddrInfoReqWrap'],
      details: () => ({ watcherCalls: { subscribe: 3, unsubscribe: 1 } }),
      capture,
      now: () => clock,
    });
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  const tick = (): void => {
    clock += WORKER_POOL_PROBE_MS;
    vi.advanceTimersByTime(WORKER_POOL_PROBE_MS);
  };
  const answer = (probe: 'stat' | 'crypto'): void => pending[probe].shift()?.();

  it('stays quiet while probes come back', () => {
    for (let i = 0; i < 5; i++) {
      tick();
      answer('stat');
      answer('crypto');
    }
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });

  it('warns once with which probes wait and what holds the pool, then says when it frees', () => {
    tick();
    answer('crypto');
    tick();
    tick();
    expect(pending.stat).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][1]).toMatchObject({
      stuckMs: WORKER_POOL_PROBE_MS,
      pendingProbes: ['stat'],
      activeResources: { FSReqCallback: 1, GetAddrInfoReqWrap: 2 },
      watcherCalls: { subscribe: 3, unsubscribe: 1 },
      threadCapture: 'threads-stuck.txt',
    });

    answer('stat');
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('free again'), {
      stuckMs: 2 * WORKER_POOL_PROBE_MS,
    });

    tick();
    answer('stat');
    answer('crypto');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it('captures the threads again once if the pool stays stuck', () => {
    tick();
    const ticks = (WORKER_POOL_PROBE_MS + WORKER_POOL_RECAPTURE_MS) / WORKER_POOL_PROBE_MS;
    for (let i = 0; i < ticks + 4; i++) tick();
    expect(capture.mock.calls.map(([reason]) => reason)).toEqual(['stuck', 'still-stuck']);
    expect(logger.warn).toHaveBeenLastCalledWith('Worker pool still stuck', {
      stuckMs: WORKER_POOL_PROBE_MS + WORKER_POOL_RECAPTURE_MS,
      pendingProbes: ['stat', 'crypto'],
      watcherCalls: { subscribe: 3, unsubscribe: 1 },
      threadCapture: 'threads-still-stuck.txt',
    });
  });

  it('still warns when a capture fails', () => {
    capture.mockImplementation(() => {
      throw new Error('no sample');
    });
    tick();
    tick();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][1]).not.toHaveProperty('threadCapture');
  });
});

describe('workerPoolAnswers', () => {
  it('is true once a file operation comes back', async () => {
    vi.useRealTimers();
    await expect(workerPoolAnswers(10_000)).resolves.toBe(true);
  });

  it('is false when none has in time', async () => {
    vi.useFakeTimers();
    const answers = workerPoolAnswers(2_000, () => {});
    vi.advanceTimersByTime(2_000);
    await expect(answers).resolves.toBe(false);
    vi.useRealTimers();
  });
});
