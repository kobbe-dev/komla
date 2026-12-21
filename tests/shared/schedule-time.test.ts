import { describe, expect, it } from 'vitest';

import {
  calendarScheduleError,
  fixedSchedule,
  nextAutomationOccurrence,
} from '../../src/shared/lib/automation-schedule';
import {
  nextFixedOccurrence,
  parseDuration,
  upcomingTimes,
} from '../../src/shared/lib/schedule-time';
import { terminalScheduleRequest } from '../../src/shared/terminal-schedule';

describe('terminal and workspace timing', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  it.each([
    ['1m', 60000],
    ['2h', 7200000],
    ['365d', 31536000000],
  ] as const)('accepts %s in both schedulers', (value, ms) => {
    expect(parseDuration(value)).toBe(ms);
    expect(fixedSchedule('@in ' + value, now)?.first).toBe(now + ms);
    expect(
      terminalScheduleRequest.safeParse({ action: 'create', text: 'check', intervalMs: ms }).success
    ).toBe(true);
  });
  it.each(['0m', '1.5h', '366d', '+2h', '2s', ''])('rejects invalid duration %s', (value) => {
    expect(parseDuration(value)).toBeUndefined();
    expect(() => fixedSchedule('@every ' + value, now)).toThrow();
  });
  it('uses the same anchor before, on and after an interval boundary', () => {
    const first = now + 60000;
    const saved = fixedSchedule('@every 1m', now)!;
    for (const after of [now, first, first + 1, first + 90000001]) {
      expect(nextFixedOccurrence(first, 60000, after)).toBe(
        nextAutomationOccurrence({ cron: saved.expression, timeZone: 'UTC' }, after)
      );
    }
    expect(nextFixedOccurrence(first, 60000, first + 90000001)).toBe(first + 90060000);
  });
  it('does not repeat one-time instants or show past launches', () => {
    const next = (after: number) => nextFixedOccurrence(now, 0, after);
    expect(upcomingTimes(now - 1, next)).toEqual([now]);
    expect(upcomingTimes(now, next)).toEqual([]);
  });
  it('previews only eligible occurrences within the window and remaining runs', () => {
    const next = (after: number) => nextFixedOccurrence(now, 60000, after);
    expect(upcomingTimes(now, next, { startAt: now + 60000, endAt: now + 180000 })).toEqual([
      now + 120000,
      now + 180000,
    ]);
    expect(upcomingTimes(now, next, { limit: 1 })).toEqual([now + 60000]);
    expect(upcomingTimes(now, next, { limit: 0 })).toEqual([]);
    expect(upcomingTimes(now, next)).toHaveLength(3);
  });
  it('rejects invalid dates before evaluating a calendar preview', () => {
    const next = () => {
      throw new Error('invalid calendar cutoff');
    };
    expect(upcomingTimes(now, next, { startAt: NaN })).toEqual([]);
    expect(upcomingTimes(now, next, { endAt: NaN })).toEqual([]);
    expect(upcomingTimes(now, () => NaN)).toEqual([]);
  });
  it('keeps workspace shorthand out of terminal calendar input', () => {
    expect(calendarScheduleError({ cron: '  @every 1h', timeZone: 'UTC' })).toMatch(
      /five cron fields/
    );
  });
});
