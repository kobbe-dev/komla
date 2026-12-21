import { memo, useMemo } from 'react';

import { Callout } from '@/components/ui/callout';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import {
  DEFAULT_SCHEDULE_DRAFT,
  localTimeZone,
  formatRunTimes,
  timeZoneOptions,
  WEEKDAY_ORDER,
  WEEKDAY_SHORT_NAMES,
  type ScheduleDraft,
  type ScheduleFrequency,
} from '@/lib/automation-schedule-draft';
import { cn } from '@/lib/utils';

import {
  fixedSchedule,
  nextAutomationOccurrence,
} from '../../../../shared/lib/automation-schedule';

const FREQUENCIES: { value: ScheduleFrequency; label: string }[] = [
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'custom', label: 'Custom' },
];

interface AutomationScheduleSectionProps {
  fieldId: string;
  draft: ScheduleDraft;
  /** The draft as a cron expression. */
  cron: string;
  timeZone: string;
  scheduleError: string | undefined;
  onDraftChange: (changes: Partial<ScheduleDraft>) => void;
  onTimeZoneChange: (timeZone: string) => void;
}

/**
 * Repeat, the fields the frequency needs, the time zone, and the next three runs. Memoized, so
 * typing a name or prompt doesn't render every time zone again.
 */
export const AutomationScheduleSection = memo(function AutomationScheduleSection({
  fieldId,
  draft,
  cron,
  timeZone,
  scheduleError,
  onDraftChange,
  onTimeZoneChange,
}: AutomationScheduleSectionProps) {
  const timeZones = useMemo(() => timeZoneOptions(timeZone), [timeZone]);
  const upcoming = useMemo(() => {
    if (scheduleError) return [];
    const times: number[] = [];
    let after = Date.now();
    for (let index = 0; index < 3; index += 1) {
      const next = nextAutomationOccurrence({ cron, timeZone }, after);
      if (next === undefined) break;
      times.push(next);
      after = next;
    }
    return times;
  }, [cron, timeZone, scheduleError]);

  return (
    <div className="space-y-3">
      <div className="grid gap-1.5">
        <span id={`${fieldId}-frequency`} className="text-[13px] font-medium">
          Repeat
        </span>
        <SegmentedControl
          aria-labelledby={`${fieldId}-frequency`}
          size="md"
          fill
          value={draft.frequency}
          onValueChange={(frequency) =>
            onDraftChange(frequency === 'custom' ? { frequency, cron } : { frequency })
          }
          options={FREQUENCIES}
        />
      </div>

      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <ScheduleDraftFields fieldId={fieldId} draft={draft} onChange={onDraftChange} />
        <div className="grid min-w-56 flex-1 gap-1.5">
          <label htmlFor={`${fieldId}-time-zone`} className="text-[13px] font-medium">
            Time zone
          </label>
          <Select
            id={`${fieldId}-time-zone`}
            value={timeZone}
            className="h-9"
            onChange={(event) => onTimeZoneChange(event.target.value)}
          >
            {timeZones.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {scheduleError ? (
        <Callout tone="error" size="sm">
          {scheduleError}
        </Callout>
      ) : (
        upcoming.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Next runs {formatRunTimes(upcoming, timeZone)}
          </p>
        )
      )}
    </div>
  );
});

interface ScheduleDraftFieldsProps {
  fieldId: string;
  draft: ScheduleDraft;
  onChange: (changes: Partial<ScheduleDraft>) => void;
}

/** The fields the chosen frequency needs: a minute, a time, days, or a cron expression. */
function ScheduleDraftFields({ fieldId, draft, onChange: updateDraft }: ScheduleDraftFieldsProps) {
  return (
    <>
      {draft.frequency === 'hourly' && (
        <div className="grid gap-1.5">
          <label htmlFor={`${fieldId}-minute`} className="text-[13px] font-medium">
            Minutes past the hour
          </label>
          <Input
            id={`${fieldId}-minute`}
            type="number"
            min={0}
            max={59}
            value={draft.minute}
            onChange={(event) =>
              updateDraft({
                minute: Math.min(59, Math.max(0, Math.trunc(Number(event.target.value) || 0))),
              })
            }
            className="h-9 w-24"
          />
        </div>
      )}

      {draft.frequency === 'monthly' && (
        <label className="grid gap-1.5 text-[13px]">
          Day of month
          <Select
            className="h-9"
            value={draft.dayOfMonth ?? 1}
            onChange={(event) => updateDraft({ dayOfMonth: Number(event.target.value) })}
          >
            {Array.from({ length: 31 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </Select>
        </label>
      )}
      {draft.frequency === 'weekly' && (
        <div className="grid basis-full gap-1.5">
          <span id={`${fieldId}-days`} className="text-[13px] font-medium">
            Days
          </span>
          <div role="group" aria-labelledby={`${fieldId}-days`} className="flex flex-wrap gap-1">
            {WEEKDAY_ORDER.map((day) => {
              const selected = draft.days.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={selected}
                  onClick={() =>
                    updateDraft({
                      days: selected
                        ? draft.days.filter((candidate) => candidate !== day)
                        : [...draft.days, day],
                    })
                  }
                  className={cn(
                    'h-7 min-w-11 rounded-md border px-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden',
                    selected
                      ? 'border-primary/50 bg-primary/15 text-foreground'
                      : 'border-border text-muted-foreground hover:bg-muted/60'
                  )}
                >
                  {WEEKDAY_SHORT_NAMES[day]}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {(draft.frequency === 'daily' ||
        draft.frequency === 'monthly' ||
        draft.frequency === 'weekdays' ||
        draft.frequency === 'weekly') && (
        <div className="grid gap-1.5">
          <label htmlFor={`${fieldId}-time`} className="text-[13px] font-medium">
            Time
          </label>
          <Input
            id={`${fieldId}-time`}
            type="time"
            step={60}
            value={draft.time}
            onChange={(event) => event.target.value && updateDraft({ time: event.target.value })}
            className="h-9 w-32"
          />
        </div>
      )}

      {draft.frequency === 'custom' && (
        <div className="grid basis-full gap-1.5">
          <label htmlFor={`${fieldId}-cron`} className="text-[13px] font-medium">
            Cron expression
          </label>
          <Input
            id={`${fieldId}-cron`}
            value={draft.cron}
            onChange={(event) => updateDraft({ cron: event.target.value })}
            placeholder="0 9 * * 1-5"
            className="h-9 font-mono"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            Minute hour day month weekday, e.g. <code>{'30 7 * * 1-5'}</code>
          </p>
        </div>
      )}
    </>
  );
}

/** Workspace launches can also use elapsed time or a single absolute instant. */
export function WorkspaceScheduleSection(props: AutomationScheduleSectionProps) {
  const { cron, fieldId, onDraftChange, scheduleError } = props;
  const [kind, value = '', anchor] = cron.split(' ');
  const mode =
    kind === '@every' ? 'interval' : kind === '@once' || kind === '@in' ? 'once' : 'calendar';
  const absolute = kind === '@once';
  const amount = value.slice(0, -1);
  const unit = value.slice(-1) || 'h';
  const set = (expression: string) => onDraftChange({ frequency: 'custom', cron: expression });
  const instant = absolute ? Date.parse(value) : NaN;
  const date = Number.isFinite(instant)
    ? new Date(instant - new Date(instant).getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    : '';
  const preview = useMemo(() => {
    if (mode === 'calendar' || scheduleError) return '';
    const now = Date.now();
    const fixed = fixedSchedule(cron, now);
    if (!fixed) return '';
    const { first, interval } = fixed;
    const next =
      interval && first <= now
        ? first + (Math.floor((now - first) / interval) + 1) * interval
        : first;
    return formatRunTimes(
      interval ? [next, next + interval, next + 2 * interval] : [next],
      localTimeZone(),
      now
    );
  }, [cron, mode, scheduleError]);
  return (
    <>
      <SegmentedControl
        aria-label="Launch schedule"
        size="md"
        fill
        value={mode}
        options={[
          { value: 'once', label: 'Once' },
          { value: 'interval', label: 'Interval' },
          { value: 'calendar', label: 'Calendar' },
        ]}
        onValueChange={(choice) => {
          if (choice === mode) return;
          if (choice === 'calendar') onDraftChange(DEFAULT_SCHEDULE_DRAFT);
          else set(choice === 'once' ? '@in 2h' : '@every 24h');
        }}
      />
      {mode === 'calendar' ? (
        <AutomationScheduleSection {...props} />
      ) : (
        <div className="grid gap-2">
          <div className="flex items-center gap-2 text-[13px]">
            {mode === 'once' ? (
              <Select
                className="w-20"
                aria-label="Launch once"
                value={absolute ? 'at' : 'in'}
                onChange={(e) =>
                  set(
                    e.target.value === 'in'
                      ? '@in 2h'
                      : '@once ' +
                          new Date(Math.ceil((Date.now() + 7200000) / 60000) * 60000).toISOString()
                  )
                }
              >
                <option value="in">In</option>
                <option value="at">At</option>
              </Select>
            ) : (
              <span>Every</span>
            )}
            {absolute ? (
              <Input
                type="datetime-local"
                id={fieldId + '-once'}
                aria-label="Launch at"
                value={date}
                onChange={(e) => {
                  const ms = Date.parse(e.target.value);
                  set('@once ' + (Number.isFinite(ms) ? new Date(ms).toISOString() : ''));
                }}
              />
            ) : (
              <>
                <Input
                  type="number"
                  className="w-24"
                  aria-label="Launch duration"
                  min={1}
                  value={amount}
                  onChange={(e) => set(kind + ' ' + e.target.value + unit)}
                />
                <Select
                  className="w-32"
                  aria-label="Launch unit"
                  value={unit}
                  onChange={(e) => set(kind + ' ' + amount + e.target.value)}
                >
                  <option value="m">minutes</option>
                  <option value="h">hours</option>
                  <option value="d">days</option>
                </Select>
              </>
            )}
          </div>
          {scheduleError ? (
            <Callout tone="error" size="sm">
              {scheduleError}
            </Callout>
          ) : (
            <p className="text-xs text-muted-foreground">
              {preview} · {localTimeZone()}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {mode === 'once'
              ? 'Starts one workspace, then turns off and keeps its run history.'
              : anchor
                ? 'Changing the interval starts a new countdown.'
                : 'The first launch is one interval after saving.'}
          </p>
        </div>
      )}
    </>
  );
}
