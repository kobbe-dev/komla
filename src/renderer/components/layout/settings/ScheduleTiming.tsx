import { useMemo } from 'react';

import { Callout } from '@/components/ui/callout';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { formatRunTimes, localTimeZone } from '@/lib/automation-schedule-draft';

import { nextAutomationOccurrence } from '../../../../shared/lib/automation-schedule';
import {
  MINUTE_MS,
  upcomingTimes,
  type ScheduleWindow,
  type DurationUnit,
} from '../../../../shared/lib/schedule-time';

const modes = [
  { value: 'once', label: 'Once' },
  { value: 'interval', label: 'Interval' },
  { value: 'calendar', label: 'Calendar' },
] as const;
export type ScheduleMode = (typeof modes)[number]['value'];

export function ScheduleModeControl({
  label,
  value,
  onChange,
}: {
  label: string;
  value: ScheduleMode;
  onChange: (choice: ScheduleMode) => void;
}) {
  return (
    <SegmentedControl
      aria-label={label}
      size="md"
      fill
      value={value}
      options={[...modes]}
      onValueChange={onChange}
    />
  );
}

export function localDate(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  return new Date(ms - new Date(ms).getTimezoneOffset() * MINUTE_MS).toISOString().slice(0, 16);
}

function defaultRunTime() {
  return localDate(Math.ceil((Date.now() + 120 * MINUTE_MS) / MINUTE_MS) * MINUTE_MS);
}

export function useCalendarPreview(
  cron: string,
  timeZone: string,
  enabled: boolean,
  { startAt, endAt, limit }: ScheduleWindow = {}
) {
  return useMemo(
    () =>
      enabled
        ? upcomingTimes(
            Date.now(),
            (after) => nextAutomationOccurrence({ cron, timeZone }, after),
            { startAt, endAt, limit }
          )
        : [],
    [enabled, cron, timeZone, startAt, endAt, limit]
  );
}

export function SchedulePreview({
  times,
  timeZone = localTimeZone(),
  error,
}: {
  times: number[];
  timeZone?: string;
  error?: string;
}) {
  if (error)
    return (
      <Callout tone="error" size="sm">
        {error}
      </Callout>
    );
  if (!times.length) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {times.length === 1 ? 'Next run' : 'Next runs'} {formatRunTimes(times, timeZone)} · {timeZone}
    </p>
  );
}

export function FixedScheduleFields({
  launch,
  fieldId,
  repeat,
  at,
  amount,
  unit,
  onAtChange,
  onDurationChange,
}: {
  launch?: boolean;
  fieldId: string;
  repeat: boolean;
  /** Undefined selects a relative delay. An empty string is an unfinished date. */
  at?: string;
  amount: string;
  unit: DurationUnit;
  onAtChange: (value: string | undefined) => void;
  onDurationChange: (amount: string, unit: DurationUnit) => void;
}) {
  return (
    <div className="flex items-center gap-2 text-[13px]">
      {repeat ? (
        <span>Every</span>
      ) : (
        <Select
          className="w-20"
          aria-label={launch ? 'Launch once' : 'Once'}
          value={at === undefined ? 'in' : 'at'}
          onChange={(e) => onAtChange(e.target.value === 'in' ? undefined : defaultRunTime())}
        >
          <option value="in">In</option>
          <option value="at">At</option>
        </Select>
      )}
      {!repeat && at !== undefined ? (
        <Input
          type="datetime-local"
          id={fieldId + '-once'}
          aria-label={launch ? 'Launch at' : 'Run at'}
          value={at}
          onChange={(e) => onAtChange(e.target.value)}
        />
      ) : (
        <>
          <Input
            type="number"
            className="w-24"
            aria-label={launch ? 'Launch duration' : 'Duration'}
            min={1}
            value={amount}
            onChange={(e) => onDurationChange(e.target.value, unit)}
          />
          <Select
            className="w-32"
            aria-label={launch ? 'Launch unit' : 'Unit'}
            value={unit}
            onChange={(e) => onDurationChange(amount, e.target.value as DurationUnit)}
          >
            <option value="m">minutes</option>
            <option value="h">hours</option>
            <option value="d">days</option>
          </Select>
        </>
      )}
    </div>
  );
}
