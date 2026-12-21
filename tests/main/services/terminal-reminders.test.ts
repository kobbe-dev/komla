import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  TerminalReminders,
  type ReminderTarget,
} from '../../../src/main/services/terminal-reminders';

describe('terminal schedules', () => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
  });
  afterEach(() => vi.useRealTimers());
  function fixture() {
    const schedules = new TerminalReminders();
    const state = vi.fn<ReminderTarget['state']>(() => 'ready');
    const send = vi.fn<ReminderTarget['send']>(async () => 'sent');
    const target = { state, send, listen: () => () => {} };
    const apply = (request: Parameters<TerminalReminders['apply']>[2]) =>
      schedules.apply('t', 'thread', request, target);
    const list = async () => (await apply({ action: 'list' })).reminders;
    return { state, send, apply, list };
  }
  it('anchors intervals, skips busy ticks and counts only successful runs', async () => {
    const { apply, list, state, send } = fixture();
    await apply({ action: 'create', text: 'check', intervalMs: 60000, limit: 2 });
    state.mockReturnValue('busy');
    await vi.advanceTimersByTimeAsync(65000);
    expect(send).not.toHaveBeenCalled();
    expect((await list())[0]).toMatchObject({
      dueAt: start + 120000,
      history: [{ status: 'skipped' }],
    });
    state.mockReturnValue('ready');
    await vi.advanceTimersByTimeAsync(115000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await list()).toEqual([]);
  });
  it('consumes an overdue interval when run manually while waiting for idle', async () => {
    const { apply, send, state, list } = fixture();
    const {
      reminders: [{ id }],
    } = await apply({ action: 'create', text: 'check', intervalMs: 60000, skipBusy: false });
    state.mockReturnValue('busy');
    await vi.advanceTimersByTimeAsync(61000);
    state.mockReturnValue('ready');
    await apply({ action: 'run', id });
    await vi.advanceTimersByTimeAsync(6000);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await list())[0].dueAt).toBe(start + 120000);
  });
  it('supports calendar edits, pause, resume, manual delivery and cancellation', async () => {
    const { apply, list, send } = fixture();
    const {
      reminders: [{ id }],
    } = await apply({ action: 'create', text: 'check', at: start + 60000 });
    await apply({
      action: 'edit',
      id,
      text: 'weekly',
      calendar: { cron: '1 0 * * 4', timeZone: 'UTC' },
    });
    await apply({ action: 'pause', id });
    await vi.advanceTimersByTimeAsync(120000);
    expect(send).not.toHaveBeenCalled();
    await apply({ action: 'resume', id });
    await apply({ action: 'run', id });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await list())[0].dueAt).toBe(start + 7 * 86400000 + 60000);
    await apply({ action: 'delete', id });
    expect(await list()).toEqual([]);
  });
  it('pauses after partial input, never resubmits automatically', async () => {
    const { apply, list, send } = fixture();
    send.mockResolvedValue('unknown');
    await apply({ action: 'create', text: 'check', intervalMs: 60000 });
    await vi.advanceTimersByTimeAsync(240000);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await list())[0].paused).toBe(true);
  });
});
