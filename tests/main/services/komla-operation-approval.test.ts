import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ASK_TIMED_OUT,
  askForApproval,
  askUntil,
  type ApprovalDecision,
  type ApprovalRequest,
} from '../../../src/main/services/komla-operation/approval';

function approval(decision: ApprovalDecision, overrides: Partial<ApprovalRequest<string>> = {}) {
  const calls: string[] = [];
  const request: ApprovalRequest<string> = {
    capabilities: ['terminal.send'],
    signal: undefined,
    timeoutMs: 1000,
    ask: async () => decision,
    refused: (refusal) => new Error(refusal),
    recheck: () => {
      calls.push('recheck');
      return 'as it is now';
    },
    allowAlways: () => void calls.push('allowAlways'),
    ...overrides,
  };
  const requireCapability = vi.fn((capability: string) => void calls.push(capability));
  return { calls, requireCapability, run: () => askForApproval(requireCapability, request) };
}

describe('askForApproval', () => {
  afterEach(() => vi.useRealTimers());

  it('rechecks the capability, then what the prompt showed', async () => {
    const { calls, run } = approval('apply');
    await expect(run()).resolves.toEqual({ always: false, current: 'as it is now' });
    expect(calls).toEqual(['terminal.send', 'recheck']);
  });

  it('saves Always allow last', async () => {
    const { calls, run } = approval('always');
    await expect(run()).resolves.toEqual({ always: true, current: 'as it is now' });
    expect(calls).toEqual(['terminal.send', 'recheck', 'allowAlways']);
  });

  it.each(['cancel', 'unanswered'] as const)('throws the refusal for %s', async (decision) => {
    const { calls, run } = approval(decision);
    await expect(run()).rejects.toThrow(decision);
    expect(calls).toEqual([]);
  });

  it('saves nothing when the capability was turned off meanwhile', async () => {
    const { calls, requireCapability, run } = approval('always');
    requireCapability.mockImplementation(() => {
      throw new Error('turned off');
    });
    await expect(run()).rejects.toThrow('turned off');
    expect(calls).toEqual([]);
  });

  it('saves nothing when what the prompt showed changed meanwhile', async () => {
    const { calls, run } = approval('always', {
      recheck: () => {
        throw new Error('changed');
      },
    });
    await expect(run()).rejects.toThrow('changed');
    expect(calls).toEqual(['terminal.send']);
  });
});

describe('askUntil', () => {
  afterEach(() => vi.useRealTimers());

  /** A prompt that stays open until its signal aborts, then gives why. */
  const untilAborted = (signal: AbortSignal) =>
    new Promise<unknown>((resolve) => {
      if (signal.aborted) resolve(signal.reason);
      signal.addEventListener('abort', () => resolve(signal.reason), { once: true });
    });

  it('gives up once the time passes', async () => {
    vi.useFakeTimers();
    const asked = askUntil(undefined, 1000, untilAborted);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(asked).resolves.toBe(ASK_TIMED_OUT);
  });

  it('gives up once the caller does, even before it asks', async () => {
    const caller = new AbortController();
    const asked = askUntil(caller.signal, undefined, untilAborted);
    caller.abort();
    await expect(asked).resolves.not.toBe(ASK_TIMED_OUT);
    await expect(askUntil(caller.signal, undefined, untilAborted)).resolves.toBeDefined();
  });

  it('closes a prompt left open', async () => {
    let open: AbortSignal | undefined;
    await askUntil(undefined, 1000, async (signal) => void (open = signal));
    expect(open?.aborted).toBe(true);
  });
});
