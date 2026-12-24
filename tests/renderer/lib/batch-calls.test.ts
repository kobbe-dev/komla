import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { batchCalls } from '../../../src/renderer/lib/batch-calls';

describe('batchCalls', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('handles the first of a burst at once and the rest together', () => {
    const handle = vi.fn();
    const batch = batchCalls<number>(handle, 50);

    for (const item of [1, 2, 3, 4]) batch.add(item);
    expect(handle.mock.calls).toEqual([[[1]]]);

    vi.advanceTimersByTime(50);
    expect(handle.mock.calls).toEqual([[[1]], [[2, 3, 4]]]);

    vi.advanceTimersByTime(100);
    batch.add(5);
    expect(handle).toHaveBeenLastCalledWith([5]);
    expect(handle).toHaveBeenCalledTimes(3);
  });

  it('hands over what waits when flushed, once', () => {
    const handle = vi.fn();
    const batch = batchCalls<number>(handle, 50);

    batch.add(1);
    batch.add(2);
    batch.flush();
    vi.advanceTimersByTime(100);

    expect(handle.mock.calls).toEqual([[[1]], [[2]]]);
  });
});
