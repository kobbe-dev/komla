import { randomUUID } from 'crypto';

import {
  automationScheduleError,
  nextAutomationOccurrence,
} from '../../shared/lib/automation-schedule';

import type {
  TerminalReminder,
  TerminalScheduleRequest,
  TerminalScheduleResult,
} from '../../shared/terminal-schedule';

export interface ReminderTarget {
  state(): 'ready' | 'busy' | 'ended';
  send(
    text: string,
    pressEnter: boolean,
    ready: () => boolean
  ): Promise<'sent' | 'blocked' | 'unknown'>;
  listen(cancel: () => void): () => void;
}

interface Entry {
  data: TerminalReminder;
  terminal: string;
  thread: string;
  target: ReminderTarget;
  dispose: () => void;
  timer?: ReturnType<typeof setTimeout>;
  active?: boolean;
}

function next(data: TerminalReminder, now: number) {
  if (data.calendar) return nextAutomationOccurrence(data.calendar, now);
  if (data.intervalMs)
    return data.dueAt + (Math.floor((now - data.dueAt) / data.intervalMs) + 1) * data.intervalMs;
  return undefined;
}
function schedule(
  request: Extract<TerminalScheduleRequest, { action: 'edit' | 'create' }>,
  now: number
): TerminalReminder {
  const { action, ...fields } = request;
  if (
    [fields.at, fields.delayMs, fields.intervalMs, fields.calendar].filter((x) => x !== undefined)
      .length !== 1
  )
    throw new Error('Choose exactly one schedule.');
  if (fields.calendar) {
    if (fields.calendar.cron.trim().startsWith('@'))
      throw new Error('Use five cron fields for calendar schedules.');
    const error = automationScheduleError(fields.calendar);
    if (error) throw new Error(error);
  }
  const start = Math.max(now, fields.startAt ?? now);
  const dueAt = fields.calendar
    ? nextAutomationOccurrence(fields.calendar, start)
    : (fields.at ?? start + (fields.delayMs ?? fields.intervalMs ?? 0));
  if (!dueAt || dueAt <= now || dueAt > 8640000000000000 || dueAt > (fields.endAt ?? Infinity))
    throw new Error('Choose a future run within the schedule dates.');
  return {
    ...fields,
    id: action === 'edit' ? request.id : randomUUID(),
    dueAt,
    expiresAt: dueAt + (fields.graceMs ?? 3600000),
    revision: 1,
    runs: 0,
    paused: false,
    history: [],
  };
}

/** Schedules live exactly as long as the terminal owner. Never replay an uncertain write. */
export class TerminalReminders {
  private entries = new Map<string, Entry>();
  private completed = new Map<
    string,
    { id: string; at: number; status: string; thread: string }[]
  >();
  private delivering = new Set<string>();

  async apply(
    terminal: string,
    thread: string,
    request: TerminalScheduleRequest,
    target?: ReminderTarget,
    shell = false
  ): Promise<TerminalScheduleResult> {
    const own = [...this.entries.values()].filter(
      (e) => e.terminal === terminal && (!thread || e.thread === thread)
    );
    if (request.action === 'list') {
      const completed = this.completed
        .get(terminal)
        ?.filter((item) => !thread || item.thread === thread)
        .map(({ id, at, status }) => ({ id, at, status }));
      return { reminders: own.map((e) => e.data), ...(completed?.length ? { completed } : {}) };
    }
    const existing = 'id' in request ? own.find((e) => e.data.id === request.id) : undefined;
    if (
      'revision' in request &&
      request.revision !== undefined &&
      request.revision !== existing?.data.revision
    )
      throw new Error('This schedule changed. Reopen it before editing.');
    if ('id' in request && !existing) throw new Error('No such pending reminder.');
    if (request.action === 'create' || request.action === 'edit') {
      if (!target || target.state() === 'ended') throw new Error('The terminal session has ended.');
      if (!existing && own.length >= 32) throw new Error('Cancel a pending reminder first.');
      const data = schedule(request, Date.now());
      data.shell = shell;
      if (existing) {
        if (existing.active) throw new Error('Input delivery is in progress.');
        data.revision = existing.data.revision + 1;
        data.history = existing.data.history;
        data.runs = existing.data.runs;
        this.remove(existing);
      }
      const entry: Entry = {
        data,
        terminal,
        thread,
        target,
        dispose: target.listen(() => this.remove(entry)),
      };
      this.entries.set(data.id, entry);
      this.arm(entry);
      return { reminders: [data] };
    }
    if (!existing) throw new Error('No such pending reminder.');
    const { data } = existing;
    if (request.action === 'delete') this.remove(existing);
    else if (request.action === 'run') {
      if (existing.active || this.delivering.has(terminal) || existing.target.state() !== 'ready')
        throw new Error('The terminal is busy.');
      await this.tick(existing, true);
    } else {
      data.revision++;
      data.paused = request.action === 'pause';
      if (!data.paused && data.dueAt <= Date.now() && (data.intervalMs || data.calendar))
        this.advance(existing);
      else this.arm(existing);
    }
    return { reminders: this.entries.has(data.id) ? [data] : [] };
  }
  private live(e: Entry) {
    return this.entries.get(e.data.id) === e;
  }
  private remove(e: Entry) {
    if (!this.live(e)) return;
    clearTimeout(e.timer);
    this.entries.delete(e.data.id);
    e.dispose();
  }
  private arm(e: Entry) {
    if (!this.live(e)) return;
    clearTimeout(e.timer);
    const left = e.data.dueAt - Date.now();
    e.timer = setTimeout(
      () => void this.tick(e).catch(() => this.remove(e)),
      e.data.paused ? 60000 : left > 0 ? Math.min(left, 60000) : 5000
    );
  }
  private complete(e: Entry, status: string) {
    const key = e.terminal;
    const previous = this.completed.get(key);
    if (!previous) {
      const off = e.target.listen(() => {
        this.completed.delete(key);
        off();
      });
    }
    this.completed.set(
      key,
      [{ id: e.data.id, thread: e.thread, status, at: Date.now() }, ...(previous ?? [])].slice(
        0,
        10
      )
    );
    this.remove(e);
  }
  private advance(e: Entry) {
    const { data } = e;
    const due = next(data, Date.now());
    if (!due || due > (data.endAt ?? Infinity) || data.runs >= (data.limit ?? Infinity))
      return this.complete(e, data.history[0]?.status ?? 'ended');
    data.dueAt = due;
    data.expiresAt = due + (data.graceMs ?? 3600000);
    this.arm(e);
  }
  private async tick(e: Entry, manual = false) {
    if (!this.live(e) || e.active) return;
    const { data: d, target, terminal } = e;
    const now = Date.now();
    const repeating = !!(d.calendar || d.intervalMs);
    if (target.state() === 'ended') return this.remove(e);
    if (now > (d.endAt ?? Infinity) || (!repeating && now >= d.expiresAt))
      return this.complete(e, 'expired');
    if (!manual && (d.paused || now < d.dueAt)) return this.arm(e);
    const record = (status: string) => {
      d.history = [{ at: now, status }, ...d.history].slice(0, 10);
    };
    const ready = () =>
      this.live(e) &&
      (manual || !d.paused) &&
      target.state() === 'ready' &&
      (manual || Date.now() < d.expiresAt);
    if (
      !manual &&
      repeating &&
      (now >= d.expiresAt || (now - d.dueAt >= 60000 && d.skipBusy !== false))
    ) {
      record('missed');
      return this.advance(e);
    }
    if (this.delivering.has(terminal) || !ready()) {
      if (!manual && repeating && d.skipBusy !== false) {
        record('skipped');
        return this.advance(e);
      }
      return this.arm(e);
    }
    e.active = true;
    this.delivering.add(terminal);
    try {
      const result = await target
        .send(d.text, d.pressEnter !== false, ready)
        .catch(() => 'unknown');
      record(result);
      if (result === 'sent') d.runs++;
      else {
        d.paused = true;
        return this.arm(e);
      }
      if (manual && repeating && d.dueAt > now && d.runs < (d.limit ?? Infinity)) this.arm(e);
      else this.advance(e);
    } finally {
      this.delivering.delete(terminal);
      e.active = false;
    }
  }
}
