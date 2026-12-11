import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { watchWorkerPool, WORKER_POOL_PROBE_MS } from '../../../src/main/lib/worker-pool-watch';

describe('watchWorkerPool', () => {
  let clock: number;
  let pending: Array<() => void>;
  let logger: { warn: ReturnType<typeof vi.fn>; info: ReturnType<typeof vi.fn> };
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 0;
    pending = [];
    logger = { warn: vi.fn(), info: vi.fn() };
    stop = watchWorkerPool(logger, {
      probe: (done) => pending.push(done),
      activeResources: () => ['FSReqCallback', 'GetAddrInfoReqWrap', 'GetAddrInfoReqWrap'],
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

  it('stays quiet while probes come back', () => {
    for (let i = 0; i < 5; i++) {
      tick();
      pending.shift()?.();
    }
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('warns once, with what holds the pool, then says when it frees', () => {
    tick();
    expect(pending).toHaveLength(1);
    tick();
    tick();
    tick();
    expect(pending).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][1]).toMatchObject({
      stuckMs: WORKER_POOL_PROBE_MS,
      activeResources: { FSReqCallback: 1, GetAddrInfoReqWrap: 2 },
    });

    pending.shift()!();
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('free again'), {
      stuckMs: 3 * WORKER_POOL_PROBE_MS,
    });

    tick();
    pending.shift()?.();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledTimes(1);
  });
});
