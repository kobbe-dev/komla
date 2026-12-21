import { useEffect, useState } from 'react';

import { AutomationScheduleSection } from '@/components/layout/settings/AutomationScheduleFields';
import {
  FixedScheduleFields,
  localDate,
  ScheduleModeControl,
  SchedulePreview,
  useCalendarPreview,
  type ScheduleMode,
} from '@/components/layout/settings/ScheduleTiming';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  cronToDraft,
  DEFAULT_SCHEDULE_DRAFT,
  draftToCron,
  localTimeZone,
} from '@/lib/automation-schedule-draft';
import { useSshHostsStore } from '@/stores/ssh-hosts.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';

import { calendarScheduleError } from '../../../shared/lib/automation-schedule';
import {
  durationUnits,
  nextFixedOccurrence,
  parseDuration,
  upcomingTimes,
  type DurationUnit,
} from '../../../shared/lib/schedule-time';

import type { TerminalReminder, TerminalScheduleRequest } from '../../../shared/terminal-schedule';

function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export function TerminalScheduleDialog({
  terminalId,
  close,
}: {
  terminalId: string;
  close: () => void;
}) {
  const workspace = useWorkspacesStore((s) =>
    s.workspaces.find((w) => w.terminals.some((t) => t.id === terminalId))
  );
  const pane = workspace?.terminals.find((t) => t.id === terminalId);
  const remote = workspace?.backend?.kind === 'ssh' && pane?.executionLocation !== 'local-copy';
  const [completed, setCompleted] = useState<{ id: string; at: number; status: string }[]>([]);
  const hostId = workspace?.backend?.kind === 'ssh' ? workspace.backend.hostId : undefined;
  const host = useSshHostsStore((s) => s.hosts.find((h) => h.id === hostId)?.name);
  const [rows, setRows] = useState<TerminalReminder[]>([]);
  const [editor, setEditor] = useState<TerminalReminder | null>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    window.api
      .terminalSchedule(terminalId, { action: 'list' })
      .then(({ reminders, completed }) => {
        if (live) {
          setRows(reminders);
          setCompleted(completed ?? []);
          window.dispatchEvent(
            new CustomEvent('komla-schedule-count', {
              detail: { terminalId, count: reminders.length },
            })
          );
          if (!reminders.length && !completed?.length) setEditor(null);
        }
      })
      .catch((e: unknown) => {
        if (live) setError(errorText(e));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [terminalId]);
  // A detached owner may run or change a schedule while this list is open.
  useEffect(() => {
    if (editor !== undefined || busy) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const { reminders, completed } = await window.api.terminalSchedule(terminalId, {
          action: 'list',
        });
        if (!live) return;
        setRows(reminders);
        setCompleted(completed ?? []);
        window.dispatchEvent(
          new CustomEvent('komla-schedule-count', {
            detail: { terminalId, count: reminders.length },
          })
        );
      } catch (e) {
        if (live) setError(errorText(e));
      }
      if (live) timer = setTimeout(() => void refresh(), remote ? 15000 : 5000);
    };
    timer = setTimeout(() => void refresh(), remote ? 15000 : 5000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [terminalId, busy, editor, remote]);
  async function act(request: TerminalScheduleRequest, shell = false) {
    setBusy(true);
    setError('');
    try {
      await window.api.terminalSchedule(terminalId, request, shell);
      setEditor(undefined);
      const result = await window.api.terminalSchedule(terminalId, { action: 'list' });
      setRows(result.reminders);
      setCompleted(result.completed ?? []);
      window.dispatchEvent(
        new CustomEvent('komla-schedule-count', {
          detail: { terminalId, count: result.reminders.length },
        })
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Terminal input automation</DialogTitle>
          <DialogDescription>
            {remote ? (host ? host + ' (SSH)' : 'SSH') : 'Local'} ·{' '}
            {workspace?.customName || workspace?.name || workspace?.branchName} ›{' '}
            {pane?.name || 'Terminal'}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {editor !== undefined ? (
          <Editor
            initial={editor}
            remote={remote}
            busy={busy}
            save={act}
            cancel={() => {
              setError('');
              if (rows.length) setEditor(undefined);
              else close();
            }}
          />
        ) : (
          <>
            <DialogBody className="space-y-4">
              {busy && !rows.length
                ? 'Reading schedules…'
                : !rows.length
                  ? 'No pending schedules.'
                  : null}
              {completed.length > 0 && (
                <details className="text-xs text-muted-foreground">
                  <summary>Completed schedules</summary>
                  {completed.map((item) => (
                    <p key={item.id}>
                      {new Date(item.at).toLocaleString()} · {item.status} · {item.id.slice(0, 8)}
                    </p>
                  ))}
                </details>
              )}
              {rows.map((row) => (
                <div key={row.id} className="space-y-2 rounded-lg border p-3 text-sm">
                  <p className="line-clamp-3 break-words whitespace-pre-wrap">{row.text}</p>
                  <p className="text-xs text-muted-foreground">
                    {row.paused
                      ? 'Paused'
                      : row.intervalMs
                        ? 'Every ' + row.intervalMs / 60000 + ' min'
                        : (row.calendar?.cron ?? 'Once')}{' '}
                    · {new Date(row.dueAt).toLocaleString()}
                  </p>
                  {row.history.length > 0 && (
                    <details className="text-xs">
                      <summary>Recent runs</summary>
                      {row.history.map((h) => (
                        <p key={h.at}>
                          {new Date(h.at).toLocaleString()} · {h.status}
                        </p>
                      ))}
                    </details>
                  )}
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setEditor(row)}
                    >
                      Edit
                    </Button>
                    {(['run', row.paused ? 'resume' : 'pause', 'delete'] as const).map((action) => (
                      <Button
                        key={action}
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void act({ action, id: row.id, revision: row.revision })}
                      >
                        {
                          { run: 'Run now', pause: 'Pause', resume: 'Resume', delete: 'Delete' }[
                            action
                          ]
                        }
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" onClick={close}>
                Close
              </Button>
              <Button disabled={busy} onClick={() => setEditor(null)}>
                New schedule
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Editor({
  initial,
  remote,
  busy,
  save,
  cancel,
}: {
  initial: TerminalReminder | null;
  remote: boolean;
  busy: boolean;
  save: (r: TerminalScheduleRequest, shell: boolean) => Promise<void>;
  cancel: () => void;
}) {
  const [text, setText] = useState(initial?.text ?? '');
  const [mode, setMode] = useState<ScheduleMode>(
    initial?.calendar ? 'calendar' : initial?.intervalMs ? 'interval' : 'once'
  );
  const ms = initial?.delayMs ?? initial?.intervalMs ?? 7200000;
  const [unit, setUnit] = useState<DurationUnit>(
    ms % durationUnits.d === 0 ? 'd' : ms % durationUnits.h === 0 ? 'h' : 'm'
  );
  const [amount, setAmount] = useState(String(ms / durationUnits[unit]));
  const [at, setAt] = useState(initial?.at ? localDate(initial.at) : undefined);
  const [draft, setDraft] = useState(
    initial?.calendar ? cronToDraft(initial.calendar.cron) : DEFAULT_SCHEDULE_DRAFT
  );
  const [zone, setZone] = useState(initial?.calendar?.timeZone ?? localTimeZone());
  const [enter, setEnter] = useState(initial?.pressEnter !== false);
  const [skip, setSkip] = useState(initial?.skipBusy !== false);
  const [shell, setShell] = useState(!!initial?.shell);
  const [limit, setLimit] = useState(String(initial?.limit ?? ''));
  const [grace, setGrace] = useState(String((initial?.graceMs ?? 3600000) / 60000));
  const [start, setStart] = useState(localDate(initial?.startAt));
  const [end, setEnd] = useState(localDate(initial?.endAt));
  const [now] = useState(Date.now);
  const duration = parseDuration(amount + unit) ?? 0;
  const cron = draftToCron(draft);
  const calendar = { cron, timeZone: zone };
  const calendarError = mode === 'calendar' ? calendarScheduleError(calendar) : undefined;
  const fixed = mode === 'once' && at !== undefined;
  const repeat = mode !== 'once';
  const bounds = repeat
    ? {
        startAt: start ? Date.parse(start) : undefined,
        endAt: end ? Date.parse(end) : undefined,
        limit: limit ? Number(limit) - (initial?.runs ?? 0) : undefined,
      }
    : {};
  const calendarTimes = useCalendarPreview(
    cron,
    zone,
    mode === 'calendar' && !calendarError,
    bounds
  );
  const first = fixed ? Date.parse(at) : Math.max(now, bounds.startAt ?? now) + duration;
  const times =
    mode === 'calendar'
      ? calendarTimes
      : (!fixed && !duration) || !Number.isFinite(first)
        ? []
        : upcomingTimes(
            now,
            (after) => nextFixedOccurrence(first, repeat ? duration : 0, after),
            bounds
          );
  const scheduleError =
    calendarError ??
    (times.length
      ? undefined
      : mode !== 'calendar' && !fixed && !duration
        ? 'Choose whole minutes, hours or days from 1 minute to 365 days.'
        : 'Choose a future run within the schedule dates and run limit.');
  function submit() {
    const timing =
      mode === 'calendar'
        ? { calendar }
        : repeat
          ? { intervalMs: duration }
          : fixed
            ? { at: first }
            : { delayMs: duration };
    const action = initial
      ? { action: 'edit' as const, id: initial.id, revision: initial.revision }
      : { action: 'create' as const };
    void save(
      {
        ...action,
        ...timing,
        text,
        pressEnter: enter,
        skipBusy: skip,
        graceMs: Number(grace) * 60000,
        ...(repeat && limit ? { limit: Number(limit) } : {}),
        ...(repeat && start ? { startAt: Date.parse(start) } : {}),
        ...(repeat && end ? { endAt: Date.parse(end) } : {}),
      },
      shell
    );
  }
  return (
    <>
      <DialogBody className="space-y-4 text-[13px]">
        <label className="grid gap-1.5 font-medium">
          Input
          <Textarea
            rows={3}
            className="min-h-20 font-normal"
            placeholder="Check CI and summarize any failures."
            value={text}
            maxLength={32000}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <ScheduleModeControl label="Schedule" value={mode} onChange={setMode} />
        {mode === 'calendar' ? (
          <AutomationScheduleSection
            fieldId="pane-schedule"
            upcoming={times}
            draft={draft}
            cron={cron}
            timeZone={zone}
            scheduleError={scheduleError}
            onDraftChange={(changes) => setDraft((v) => ({ ...v, ...changes }))}
            onTimeZoneChange={setZone}
          />
        ) : (
          <div className="space-y-2">
            <FixedScheduleFields
              fieldId="pane-schedule"
              repeat={repeat}
              at={at}
              amount={amount}
              unit={unit}
              onAtChange={setAt}
              onDurationChange={(amount, unit) => {
                setAmount(amount);
                setUnit(unit);
              }}
            />
            <SchedulePreview times={times} error={scheduleError} />
          </div>
        )}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={enter} onChange={(e) => setEnter(e.target.checked)} />
          Press Enter after inserting text
        </label>
        {repeat && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
            Skip if busy
          </label>
        )}
        <details className="space-y-3">
          <summary className="cursor-pointer text-muted-foreground">Advanced options</summary>
          {(!repeat || !skip) && (
            <label className="flex items-center gap-2">
              Wait for idle up to{' '}
              <Input
                className="w-24"
                type="number"
                min={1}
                value={grace}
                onChange={(e) => setGrace(e.target.value)}
              />{' '}
              minutes
            </label>
          )}
          {repeat && (
            <>
              <label className="flex items-center gap-2">
                Run limit
                <Input
                  className="w-32"
                  type="number"
                  min={1}
                  placeholder="Unlimited"
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                />
              </label>
              <label className="flex items-center gap-2">
                Start
                <Input
                  type="datetime-local"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label className="flex items-center gap-2">
                End
                <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
              </label>
            </>
          )}
          <label className="flex gap-2">
            <input type="checkbox" checked={shell} onChange={(e) => setShell(e.target.checked)} />
            Target a shell and allow commands to run unattended
          </label>
        </details>
        <p className="rounded-md bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">
          {remote
            ? 'Runs on the SSH host even while disconnected.'
            : 'Keep Komla open for local schedules.'}{' '}
          Closing this terminal cancels its schedules.
        </p>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={cancel}>
          Cancel
        </Button>
        <Button
          disabled={busy || !text.trim() || !!scheduleError || Number(grace) < 1}
          onClick={submit}
        >
          {initial ? 'Save changes' : repeat ? 'Save schedule' : 'Schedule once'}
        </Button>
      </DialogFooter>
    </>
  );
}
