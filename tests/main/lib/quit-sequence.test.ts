import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createQuitSequence,
  HURRIED_PHASE_MS,
  LONG_PHASE_WAIT_MS,
  QUIT_WAIT_MS,
} from '../../../src/main/lib/quit-sequence';
import { createDeferred } from '../../setup';

import type { QuitPhase, QuitStepFailure } from '../../../src/main/lib/quit-sequence';

/** A turn of the event loop, by which every promise that could continue has. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A sequence over `phases` whose steps, failures and quit are written to `log` as they happen. */
function setUp(
  phases: (log: string[]) => QuitPhase[],
  options: { confirm?: () => boolean; fileWorkRuns?: () => Promise<boolean> } = {}
) {
  const log: string[] = [];
  const failures: QuitStepFailure[] = [];
  const outcomes: { clean: boolean }[] = [];
  const sequence = createQuitSequence({
    confirm: options.confirm ?? (() => true),
    phases: phases(log),
    quit: (outcome) => {
      log.push('quit');
      outcomes.push(outcome);
    },
    fileWorkRuns: options.fileWorkRuns,
    onStepFailed: (failure) => failures.push(failure),
  });
  return { sequence, log, failures, outcomes };
}

describe('createQuitSequence', () => {
  it('runs the phases in order, each once the one before has settled, then quits', async () => {
    const first = createDeferred<void>();
    const second = createDeferred<void>();
    const { sequence, log } = setUp((log) => [
      { name: 'first', steps: { a: () => (log.push('a'), first.promise) } },
      { name: 'second', steps: { b: () => (log.push('b'), second.promise) } },
      { name: 'third', steps: { c: () => log.push('c') } },
    ]);
    expect(sequence.state()).toEqual({ kind: 'running' });

    sequence.request();
    await turn();
    expect(log).toEqual(['a']);
    expect(sequence.state()).toEqual({ kind: 'cleaning-up', phase: 'first' });

    first.resolve();
    await turn();
    expect(log).toEqual(['a', 'b']);
    expect(sequence.state()).toEqual({ kind: 'cleaning-up', phase: 'second' });

    second.resolve();
    await turn();
    expect(log).toEqual(['a', 'b', 'c', 'quit']);
    expect(sequence.state()).toEqual({ kind: 'done' });
  });

  it("starts a phase's steps together, in the order written, and waits for them all", async () => {
    const slow = createDeferred<void>();
    const slower = createDeferred<void>();
    const { sequence, log } = setUp((log) => [
      {
        name: 'together',
        steps: {
          slow: () => (log.push('slow'), slow.promise),
          sync: () => log.push('sync'),
          slower: () => (log.push('slower'), slower.promise),
        },
      },
      { name: 'after', steps: { next: () => log.push('next') } },
    ]);

    sequence.request();
    expect(log).toEqual(['slow', 'sync', 'slower']);

    slower.resolve();
    await turn();
    expect(log).toEqual(['slow', 'sync', 'slower']);

    slow.resolve();
    await turn();
    expect(log).toEqual(['slow', 'sync', 'slower', 'next', 'quit']);
  });

  it('runs phases of synchronous steps, and one with no steps, without giving anything else a turn', () => {
    const pending = createDeferred<void>();
    const { sequence, log } = setUp((log) => [
      { name: 'first', steps: { a: () => log.push('a') } },
      { name: 'empty', steps: {} },
      { name: 'second', steps: { b: () => log.push('b') } },
      { name: 'third', steps: { c: () => (log.push('c'), pending.promise) } },
    ]);
    void Promise.resolve().then(() => log.push('something else'));

    sequence.request();

    expect(log).toEqual(['a', 'b', 'c']);
  });

  it('reports a step that fails by name and carries on with the rest', async () => {
    const rejected = new Error('rejected');
    const thrown = new Error('thrown');
    const slow = createDeferred<void>();
    const { sequence, log, failures, outcomes } = setUp((log) => [
      {
        name: 'failing',
        steps: {
          rejects: () => Promise.reject(rejected),
          throws: () => {
            throw thrown;
          },
          slow: () => (log.push('slow'), slow.promise),
        },
      },
      { name: 'after', steps: { next: () => log.push('next') } },
    ]);

    sequence.request();
    await turn();
    // A failure doesn't cut short the steps started with it.
    expect(log).toEqual(['slow']);

    slow.resolve();
    await turn();
    expect(log).toEqual(['slow', 'next', 'quit']);
    // Nothing is left running, so the app can tear down as usual.
    expect(outcomes).toEqual([{ clean: true }]);
    expect(failures).toEqual([
      { phase: 'failing', step: 'throws', error: thrown },
      { phase: 'failing', step: 'rejects', error: rejected },
    ]);
  });

  it('quits even when reporting a failure fails', async () => {
    const quit = vi.fn();
    const sequence = createQuitSequence({
      confirm: () => true,
      phases: [
        {
          name: 'failing',
          steps: {
            rejects: () => Promise.reject(new Error('rejected')),
            throws: () => {
              throw new Error('thrown');
            },
          },
        },
      ],
      quit,
      onStepFailed: () => {
        throw new Error('the log is gone');
      },
    });

    sequence.request();
    await turn();

    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('ignores a request made while it cleans up, and after it is done', async () => {
    const pending = createDeferred<void>();
    const confirm = vi.fn(() => true);
    const { sequence, log } = setUp(
      (log) => [{ name: 'only', steps: { a: () => (log.push('a'), pending.promise) } }],
      { confirm }
    );

    sequence.request();
    sequence.request();
    await turn();
    sequence.request();
    expect(sequence.state()).toEqual({ kind: 'cleaning-up', phase: 'only' });

    pending.resolve();
    await turn();
    sequence.request();
    await turn();

    expect(log).toEqual(['a', 'quit']);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('keeps running when the user declines, and asks again on the next request', () => {
    let answer = false;
    const { sequence, log } = setUp(
      (log) => [{ name: 'only', steps: { a: () => log.push('a') } }],
      {
        confirm: () => answer,
      }
    );

    sequence.request();
    expect(log).toEqual([]);
    expect(sequence.state()).toEqual({ kind: 'running' });

    answer = true;
    sequence.request();
    expect(log).toEqual(['a', 'quit']);
  });

  it('ignores a request made while the user is still being asked', () => {
    const states: string[] = [];
    let asked = 0;
    const { sequence, log } = setUp(
      (log) => [{ name: 'only', steps: { a: () => log.push('a') } }],
      {
        // A dialog runs the event loop while it is up, so another request can arrive under it.
        confirm: () => {
          asked += 1;
          states.push(sequence.state().kind);
          sequence.request();
          return true;
        },
      }
    );

    sequence.request();

    expect(asked).toBe(1);
    expect(states).toEqual(['confirming']);
    expect(log).toEqual(['a', 'quit']);
  });

  it('is running again when asking the user fails', () => {
    const { sequence } = setUp(() => [], {
      confirm: () => {
        throw new Error('no dialog');
      },
    });

    expect(() => sequence.request()).toThrow('no dialog');
    expect(sequence.state()).toEqual({ kind: 'running' });
  });

  describe('letsQuitThrough', () => {
    it('holds a quit until the phases are over, then lets it through', async () => {
      const pending = createDeferred<void>();
      const { sequence } = setUp(() => [{ name: 'only', steps: { a: () => pending.promise } }]);

      expect(sequence.letsQuitThrough()).toBe(false);
      sequence.request();
      pending.resolve();
      await turn();

      expect(sequence.letsQuitThrough()).toBe(true);
    });

    it('holds a quit asked for again while the phases run', async () => {
      const pending = createDeferred<void>();
      const { sequence, log, outcomes } = setUp((log) => [
        { name: 'first', steps: { a: () => pending.promise } },
        { name: 'save', steps: { save: () => log.push('save') } },
      ]);
      sequence.request();

      expect(sequence.letsQuitThrough()).toBe(false);
      expect(sequence.letsQuitThrough()).toBe(false);
      pending.resolve();
      await turn();

      expect(log).toEqual(['save', 'quit']);
      expect(outcomes).toEqual([{ clean: true }]);
    });
  });

  describe('with steps that never settle', () => {
    const never = (): Promise<void> => createDeferred<void>().promise;
    const stuckTwice = (log: string[]): QuitPhase[] => [
      { name: 'first', steps: { stuck: never, done: () => Promise.resolve() } },
      { name: 'second', steps: { alsoStuck: never, save: () => log.push('save') } },
    ];

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('leaves them behind by name once asked again, and still runs the later phases', async () => {
      const { sequence, log, failures, outcomes } = setUp(stuckTwice);
      sequence.request();
      sequence.letsQuitThrough();

      await vi.advanceTimersByTimeAsync(HURRIED_PHASE_MS - 1);
      expect(log).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(log).toEqual(['save']);
      await vi.advanceTimersByTimeAsync(HURRIED_PHASE_MS);

      expect(log).toEqual(['save', 'quit']);
      expect(failures.map(({ phase, step }) => [phase, step])).toEqual([
        ['first', 'stuck'],
        ['second', 'alsoStuck'],
      ]);
      expect(outcomes).toEqual([{ clean: false }]);
      expect(sequence.letsQuitThrough()).toBe(true);
    });

    it('hurries by itself once the phases have run too long', async () => {
      const { sequence, log } = setUp(stuckTwice);
      sequence.request();

      await vi.advanceTimersByTimeAsync(QUIT_WAIT_MS + HURRIED_PHASE_MS - 1);
      expect(log).toEqual([]);
      await vi.advanceTimersByTimeAsync(1 + HURRIED_PHASE_MS);

      expect(log).toEqual(['save', 'quit']);
    });

    it('waits longer for a phase that may take long, unless asked again', async () => {
      const { sequence, log } = setUp((log) => [
        { name: 'long', mayTakeLong: true, steps: { stuck: never } },
        { name: 'save', steps: { save: () => log.push('save') } },
      ]);
      sequence.request();
      await vi.advanceTimersByTimeAsync(LONG_PHASE_WAIT_MS - 1);
      expect(log).toEqual([]);

      sequence.letsQuitThrough();
      await vi.advanceTimersByTimeAsync(HURRIED_PHASE_MS);
      expect(log).toEqual(['save', 'quit']);
    });

    it('leaves a phase that may take long behind in the end', async () => {
      const { sequence, log } = setUp(() => [
        { name: 'long', mayTakeLong: true, steps: { stuck: never } },
      ]);
      sequence.request();

      await vi.advanceTimersByTimeAsync(LONG_PHASE_WAIT_MS + HURRIED_PHASE_MS);

      expect(log).toEqual(['quit']);
    });

    it('does not hurry for one late answer about file work', async () => {
      const fileWorkRuns = vi.fn(() => Promise.resolve(true)).mockResolvedValueOnce(false);
      const { sequence, log, outcomes } = setUp(
        () => [{ name: 'long', mayTakeLong: true, steps: { stuck: never } }],
        { fileWorkRuns }
      );
      sequence.request();

      await vi.advanceTimersByTimeAsync(LONG_PHASE_WAIT_MS);
      expect(log).toEqual([]);
      await vi.advanceTimersByTimeAsync(HURRIED_PHASE_MS);
      expect(outcomes).toEqual([{ clean: false }]);
    });

    it('hurries when file work gets stuck later on', async () => {
      let runs = true;
      const { sequence, log, outcomes } = setUp(
        () => [{ name: 'long', mayTakeLong: true, steps: { stuck: never } }],
        { fileWorkRuns: () => Promise.resolve(runs) }
      );
      sequence.request();
      await vi.advanceTimersByTimeAsync(10_000);
      runs = false;

      await vi.advanceTimersByTimeAsync(2_000 + HURRIED_PHASE_MS);

      expect(log).toEqual(['quit']);
      expect(outcomes).toEqual([{ clean: false }]);
    });

    it('limits a phase that may take long when the app asked to quit, as to install an update', async () => {
      const { sequence, log } = setUp(() => [
        { name: 'long', mayTakeLong: true, steps: { stuck: never } },
      ]);
      sequence.expectQuitFromApp();
      sequence.request();
      sequence.letsQuitThrough();

      await vi.advanceTimersByTimeAsync(QUIT_WAIT_MS + HURRIED_PHASE_MS);

      expect(log).toEqual(['quit']);
    });

    it('hurries when file work is stuck', async () => {
      const { sequence, log, outcomes } = setUp(stuckTwice, {
        fileWorkRuns: () => Promise.resolve(false),
      });
      sequence.request();

      await vi.advanceTimersByTimeAsync(2 * HURRIED_PHASE_MS);

      expect(log).toEqual(['save', 'quit']);
      expect(outcomes).toEqual([{ clean: false }]);
    });

    it('does not hurry for the one quit the app said it would ask for, as macOS updates do', async () => {
      const { sequence, log } = setUp(stuckTwice);
      sequence.expectQuitFromApp();
      sequence.request();

      expect(sequence.letsQuitThrough()).toBe(false);
      await vi.advanceTimersByTimeAsync(2 * HURRIED_PHASE_MS);
      expect(log).toEqual([]);

      expect(sequence.letsQuitThrough()).toBe(false);
      await vi.advanceTimersByTimeAsync(2 * HURRIED_PHASE_MS);
      expect(log).toEqual(['save', 'quit']);
    });

    it.each([
      ['told it no longer comes', false],
      ['the user declines quitting', true],
    ])('forgets the quit the app expected once %s', async (_, declines) => {
      let answer = !declines;
      const { sequence, log } = setUp(stuckTwice, { confirm: () => answer });
      sequence.expectQuitFromApp();
      if (declines) sequence.request();
      else sequence.forgetQuitFromApp();
      answer = true;
      sequence.request();
      sequence.letsQuitThrough();

      await vi.advanceTimersByTimeAsync(2 * HURRIED_PHASE_MS);

      expect(log).toEqual(['save', 'quit']);
    });
  });

  it('is not clean when file work turns out stuck although every step settled', async () => {
    const checked = createDeferred<boolean>();
    const { sequence, log, outcomes } = setUp(() => [], { fileWorkRuns: () => checked.promise });
    sequence.request();
    await turn();
    expect(log).toEqual([]);

    checked.resolve(false);
    await turn();

    expect(outcomes).toEqual([{ clean: false }]);
  });
});
