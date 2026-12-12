/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useClockLabel } from '../../../src/renderer/hooks/useClockLabel';
import { formatElapsed } from '../../../src/shared/lib/format-time';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('renders only at label changes and catches up on return to the window', () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const since = Date.now();
  const render = vi.fn(() => useClockLabel((now) => formatElapsed(now - since)));
  const { result, unmount } = renderHook(render);
  expect(result.current).toBe('<1m');
  render.mockClear();
  for (let second = 1; second < 60; second++) act(() => vi.advanceTimersByTime(1000));
  expect(render).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current).toBe('1m');
  hidden.mockReturnValue(true);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  act(() => vi.advanceTimersByTime(120000));
  expect(result.current).toBe('1m');
  hidden.mockReturnValue(false);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(result.current).toBe('3m');
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
