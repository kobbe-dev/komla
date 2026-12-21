export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
export const MAX_DURATION_MS = 365 * DAY_MS;
export const durationUnits = { m: MINUTE_MS, h: 60 * MINUTE_MS, d: DAY_MS };
export type DurationUnit = keyof typeof durationUnits;

export function parseDuration(value: string): number | undefined {
  const match = /^(\d+)([mhd])$/.exec(value);
  if (!match) return undefined;
  const ms = Number(match[1]) * durationUnits[match[2] as DurationUnit];
  return ms >= MINUTE_MS && ms <= MAX_DURATION_MS ? ms : undefined;
}

/** Skip elapsed occurrences without moving the schedule's anchor. Zero means once. */
export function nextFixedOccurrence(first: number, interval: number, after: number) {
  if (first > after) return first;
  return interval ? first + (Math.floor((after - first) / interval) + 1) * interval : undefined;
}

export interface ScheduleWindow {
  startAt?: number;
  endAt?: number;
  limit?: number;
}

/** Preview up to three eligible occurrences, respecting the remaining run budget. */
export function upcomingTimes(
  now: number,
  next: (after: number) => number | undefined,
  window: ScheduleWindow = {}
) {
  const times: number[] = [];
  let after = Math.max(now, window.startAt ?? now);
  if (!Number.isFinite(after) || (window.endAt !== undefined && !Number.isFinite(window.endAt)))
    return times;
  while (times.length < Math.min(3, window.limit ?? 3)) {
    const time = next(after);
    if (
      time === undefined ||
      !Number.isFinite(time) ||
      time <= after ||
      time > (window.endAt ?? Infinity)
    )
      break;
    times.push(time);
    after = time;
  }
  return times;
}
