import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TerminalInputWatch, writeQueue } from '../../../src/main/lib/terminal-input-watch';
import { terminalInputReportSchema } from '../../../src/shared/ipc/schemas/terminal-ipc.schemas';

const report = { terminalTarget: true, rendererKey: true, xtermData: false, inputSent: false };

function setup() {
  const logger = { warn: vi.fn(), info: vi.fn() };
  const probe = vi.fn();
  const state = { seq: 1, queue: 'empty' as ReturnType<typeof writeQueue>, paused: false };
  const watch = new TerminalInputWatch(() => state, probe, logger);
  function type(id?: string) {
    for (const key of 'private') {
      watch.key(id, {
        type: 'keyDown',
        key,
        control: false,
        meta: false,
        alt: false,
        isComposing: false,
      });
    }
  }
  return { watch, type, state, logger, probe };
}

describe('terminal input diagnostics', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('leaves healthy typing alone without polling the renderer', () => {
    const { watch, type, state, probe, logger } = setup();
    type('a');
    watch.input('a', true);
    state.seq++;
    vi.advanceTimersByTime(8000);
    expect(probe).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('distinguishes lost xterm input from another terminal sending data, without logging IDs or keys', () => {
    const { watch, type, probe, logger } = setup();
    const started = Date.now();
    type('sensitive-id');
    watch.input('other', true);
    vi.advanceTimersByTime(5000);
    expect(probe).toHaveBeenCalledWith(started, 'sensitive-id');
    watch.report(started, report);
    vi.advanceTimersByTime(2000);
    expect(logger.warn).toHaveBeenCalledWith('Possible terminal input stall', {
      ...report,
      terminalFocused: true,
      rendererReplied: true,
      inputReceived: false,
      writeAccepted: undefined,
      ptyPresent: true,
      writeQueue: 'empty',
      outputAdvanced: undefined,
      outputPaused: false,
    });
    type('sensitive-id');
    vi.advanceTimersByTime(8000);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(terminalInputReportSchema.safeParse({ ...report, text: 'private' }).success).toBe(false);
  });

  it('times out an unresponsive renderer, ignoring stale replies', () => {
    const { watch, type, logger } = setup();
    type('a');
    vi.advanceTimersByTime(5000);
    watch.report(Date.now(), report);
    vi.advanceTimersByTime(2000);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ rendererReplied: false })
    );
  });

  it('reports a pending node-pty queue even if output continues', () => {
    const { watch, type, state, logger } = setup();
    const started = Date.now();
    type('a');
    watch.input('a', true);
    state.seq++;
    state.queue = 'pending';
    vi.advanceTimersByTime(5000);
    watch.report(started, { ...report, xtermData: true, inputSent: true });
    vi.advanceTimersByTime(2000);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ writeQueue: 'pending', outputAdvanced: true, inputReceived: true })
    );
  });

  it('distinguishes rejected writes from missing input even while output continues', () => {
    const { watch, type, state, logger } = setup();
    type('a');
    watch.input('a', false);
    state.seq++;
    vi.advanceTimersByTime(7000);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ inputReceived: true, writeAccepted: false })
    );
  });

  it('does not call a quiet prompt a blocked write', () => {
    const { watch, type, logger } = setup();
    type('a');
    watch.input('a', true);
    vi.advanceTimersByTime(7000);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledOnce();
  });

  it('checks for missing focus only when typing targets a terminal', () => {
    const { watch, type, logger } = setup();
    for (const terminalTarget of [false, true]) {
      const started = Date.now();
      type();
      vi.advanceTimersByTime(5000);
      watch.report(started, { ...report, terminalTarget });
      vi.advanceTimersByTime(2000);
    }
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ terminalFocused: false, terminalTarget: true })
    );
  });

  it('cancels pending work on navigation or close', () => {
    const { watch, type, probe, logger } = setup();
    type('a');
    watch.reset();
    vi.advanceTimersByTime(7000);
    expect(probe).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reads only queue occupancy and tolerates other node-pty versions', () => {
    expect(writeQueue({ _writeStream: { _writeQueue: [{}] } })).toBe('pending');
    expect(writeQueue({ _writeStream: { _writeQueue: [] } })).toBe('empty');
    expect(writeQueue({ _agent: { inSocket: { writableLength: 1 } } })).toBe('pending');
    expect(writeQueue({})).toBe('unknown');
  });
});
