import {
  CalendarDots,
  CaretDown,
  CaretRight,
  Gear,
  Play,
  WarningCircle,
} from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

import { AutomationPlace } from '@/components/layout/settings/AutomationPlace';
import { IconButton } from '@/components/ui/icon-button';
import { menuItemClass } from '@/components/ui/menu-styles';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import {
  describeRoutineSchedule,
  forEachMember,
  sortRoutineMembers,
} from '@/lib/automation-routines';
import { describeSchedule, formatRunTime, localTimeZone } from '@/lib/automation-schedule-draft';
import { formatRelativeTime } from '@/lib/format-time';
import { ipcErrorMessage } from '@/lib/ipc-error-message';
import { openWorkspace } from '@/lib/open-workspace';
import { cn } from '@/lib/utils';
import { useAutomationsStore } from '@/stores/automations.store';
import { useProjectsStore } from '@/stores/projects.store';
import { useSettingsDialogStore } from '@/stores/settings-dialog.store';
import { useSshHostsStore } from '@/stores/ssh-hosts.store';
import { useToastStore } from '@/stores/toast.store';
import { useWindowStore } from '@/stores/window.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';

import { AGENT_STATES_BY_URGENCY, workspaceAgents } from '../../../../shared/lib/agent-state';
import { nextAutomationOccurrence } from '../../../../shared/lib/automation-schedule';

import { useStatusBarPopoverSide } from './status-bar-position';
import { StatusBarButton } from './StatusBarButton';

import type { Automation, AutomationRun } from '../../../../shared/types/automation';
import type { Workspace } from '../../../../shared/types/workspace';

interface Entry {
  /** Unique across targets: an automation moved between them can briefly be listed by both. */
  key: string;
  automation: Automation;
  /** When it runs, with its time zone when that isn't this computer's. */
  schedule: string;
  lastRun?: AutomationRun;
  /** When it runs next; undefined while it's off. */
  next?: number;
}

function nextRun(automation: Automation, now: number): number | undefined {
  if (!automation.enabled) return undefined;
  try {
    return nextAutomationOccurrence(automation.schedule, now);
  } catch {
    return undefined;
  }
}

/** `09:00` today, else `Tomorrow 09:00` or `Tue, Oct 20, 09:00`, in this computer's time zone. */
function shortRunTime(instant: number, now?: number): string {
  return formatRunTime(instant, localTimeZone(), now).replace(/^Today /, '');
}

/** `Every day at 09:00`, with the city of a time zone whose clock differs from this computer's. */
function describeWhen({ schedule }: Automation, now: number): string {
  const description = describeSchedule(schedule.cron);
  if (schedule.cron.startsWith('@')) return description;
  try {
    if (formatRunTime(now, schedule.timeZone, now) === formatRunTime(now, localTimeZone(), now)) {
      return description;
    }
  } catch {
    return description;
  }
  return `${description} ${schedule.timeZone.split('/').pop()!.replace(/_/g, ' ')} time`;
}

/** How long until `instant`, for the bar: `in 25m`, `in 4h` or `in 3d`. */
export function runCountdown(instant: number, now: number): string {
  const minutes = Math.max(1, Math.round((instant - now) / 60_000));
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

const FAILED_STATUSES: readonly string[] = ['failed', 'partial', 'unknown'];

/** Why a run waits on the user: it failed, or its agent needs input, errored or finished unseen. */
type NeedKind = 'failed' | 'input' | 'error' | 'done';

const NEED_TEXT: Record<NeedKind, string> = {
  failed: 'Failed',
  input: 'Needs input',
  error: 'Agent error',
  done: 'Finished, not opened yet',
};

/** What a run's workspace asks of the user, most urgent first, like its sidebar card. */
function workspaceNeed(workspace: Workspace): NeedKind | undefined {
  const states = new Set(workspaceAgents(workspace).map((agent) => agent.state));
  const state = AGENT_STATES_BY_URGENCY.find((candidate) => states.has(candidate));
  if (state && state !== 'working') return state;
  return workspace.unread?.reason === 'marked' ? 'done' : undefined;
}

/** A group of the list: an automation, or a routine's, each the same task in another project. */
type Group =
  | { kind: 'single'; key: string; entry: Entry; next?: number }
  | { kind: 'routine'; key: string; entries: Entry[]; next?: number };

function groupEntries(entries: Entry[]): Group[] {
  const routines = new Map<string, Entry[]>();
  for (const entry of entries) {
    const id = entry.automation.routineId;
    if (id) routines.set(id, [...(routines.get(id) ?? []), entry]);
  }
  const groups: Group[] = [];
  const placed = new Set<string>();
  // Entries come soonest first, so each group sits where its soonest run does.
  for (const entry of entries) {
    const id = entry.automation.routineId;
    const members = id ? routines.get(id) : undefined;
    if (!id || !members || members.length < 2) {
      groups.push({ kind: 'single', key: entry.key, entry, next: entry.next });
      continue;
    }
    if (placed.has(id)) continue;
    placed.add(id);
    const order = sortRoutineMembers(members.map((member) => member.automation));
    groups.push({
      kind: 'routine',
      key: `routine:${id}`,
      entries: order.map((automation) => members.find((m) => m.automation === automation)!),
      next: entry.next,
    });
  }
  return groups;
}

/** The time, again each half minute, so the next run moves on once it has passed. */
function useMinuteClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function AutomationRow({
  entry,
  hostName,
  onOpen,
}: {
  entry: Entry;
  hostName?: string;
  onOpen: () => void;
}) {
  const { automation, lastRun, next } = entry;
  const setAutomationEnabled = useAutomationsStore((s) => s.setAutomationEnabled);
  const runAutomationNow = useAutomationsStore((s) => s.runAutomationNow);
  const projects = useProjectsStore((s) => s.projects);
  const addToast = useToastStore((s) => s.addToast);
  const currentWindowId = useWindowStore((s) => s.windowId);
  const runWorkspace = useWorkspacesStore((s) =>
    lastRun?.workspaceId ? s.workspaces.find((w) => w.id === lastRun.workspaceId) : undefined
  );
  const [busy, setBusy] = useState(false);

  const withBusy = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      addToast(ipcErrorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  };
  const runNow = () =>
    withBusy(async () => {
      const run = await runAutomationNow(automation.target, automation.id);
      if (run.status === 'started')
        addToast(run.message ?? `${automation.name} started`, 'success');
      else addToast(run.message ?? `${automation.name} didn’t start`, 'error');
    });

  const ago = lastRun && formatRelativeTime(lastRun.startedAt);
  const when = ago === 'now' ? 'just now' : `${ago} ago`;
  const failed = lastRun && ['failed', 'partial', 'unknown'].includes(lastRun.status);

  return (
    <li className="flex items-start gap-2.5 rounded-md px-2 py-1.5">
      <Switch
        className="mt-0.5 h-4 w-7 [&>span]:size-3 [&>span]:data-[state=checked]:translate-x-3"
        checked={automation.enabled}
        disabled={busy}
        onCheckedChange={(enabled) =>
          void withBusy(() => setAutomationEnabled(automation.target, automation.id, enabled))
        }
        aria-label={`${automation.enabled ? 'Turn off' : 'Turn on'} ${automation.name}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <p className={cn('truncate font-medium', !automation.enabled && 'text-muted-foreground')}>
            {automation.name}
            {automation.team && ` · ${automation.team.additional.length + 1} agents in 1 workspace`}
          </p>
          <AutomationPlace automation={automation} projects={projects} />
        </div>
        <p className="truncate text-ui text-muted-foreground">
          {[entry.schedule, hostName, next !== undefined ? `Next ${shortRunTime(next)}` : 'Off']
            .filter(Boolean)
            .join(' · ')}
        </p>
        {lastRun && (
          <p className="flex min-w-0 items-center gap-1.5 text-ui text-muted-foreground">
            <span
              className={cn('min-w-0 truncate', failed && 'text-error')}
              title={lastRun.message ?? lastRun.branch ?? undefined}
            >
              {lastRun.agents
                ? lastRun.status === 'pending'
                  ? 'Launching…'
                  : lastRun.status
                : failed
                  ? `Failed ${when}`
                  : lastRun.status === 'skipped'
                    ? `Skipped ${when}`
                    : `Ran ${when}`}
              {(lastRun.agents || lastRun.status !== 'started') && lastRun.message
                ? `: ${lastRun.message}`
                : ''}
            </span>
            {runWorkspace && (
              <button
                type="button"
                className="shrink-0 text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-hidden"
                onClick={() => {
                  void openWorkspace(runWorkspace, currentWindowId);
                  onOpen();
                }}
              >
                Open
              </button>
            )}
          </p>
        )}
      </div>
      <IconButton
        size="xs"
        label={`Run ${automation.name} now`}
        tooltipSide="top"
        onClick={() => void runNow()}
        disabled={busy}
      >
        {busy ? <Spinner className="size-3.5" /> : <Play className="size-3.5" />}
      </IconButton>
    </li>
  );
}

function NeedRow({
  entry,
  need,
  workspace,
  onOpen,
}: {
  entry: Entry;
  need: NeedKind;
  workspace?: Workspace;
  onOpen: () => void;
}) {
  const { automation, lastRun } = entry;
  const runAutomationNow = useAutomationsStore((s) => s.runAutomationNow);
  const projects = useProjectsStore((s) => s.projects);
  const addToast = useToastStore((s) => s.addToast);
  const currentWindowId = useWindowStore((s) => s.windowId);
  const [busy, setBusy] = useState(false);
  const ago = lastRun && formatRelativeTime(lastRun.startedAt);
  const when = !ago ? '' : ago === 'now' ? 'just now' : `${ago} ago`;
  const urgent = need !== 'done';
  const retry = async () => {
    setBusy(true);
    try {
      const run = await runAutomationNow(automation.target, automation.id);
      if (run.status === 'started')
        addToast(run.message ?? `${automation.name} started`, 'success');
      else addToast(run.message ?? `${automation.name} didn’t start`, 'error');
    } catch (error) {
      addToast(ipcErrorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex items-start gap-2.5 rounded-md px-2 py-1.5">
      <span
        aria-hidden="true"
        className={cn('mt-1.5 size-2 shrink-0 rounded-full', urgent ? 'bg-error' : 'bg-primary')}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate font-medium">{automation.name}</p>
          <AutomationPlace automation={automation} projects={projects} />
        </div>
        <p
          className={cn('truncate text-ui text-muted-foreground', urgent && 'text-error')}
          title={lastRun?.message ?? undefined}
        >
          {NEED_TEXT[need]}
          {need === 'failed' && when && ` ${when}`}
          {need === 'failed' && lastRun?.message && `: ${lastRun.message}`}
          {need !== 'failed' && when && ` · ran ${when}`}
        </p>
      </div>
      {workspace && need !== 'failed' ? (
        <button
          type="button"
          className="shrink-0 py-0.5 text-ui text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-hidden"
          onClick={() => {
            void openWorkspace(workspace, currentWindowId);
            onOpen();
          }}
        >
          Open
        </button>
      ) : (
        <button
          type="button"
          disabled={busy}
          className="shrink-0 py-0.5 text-ui text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-hidden disabled:opacity-50"
          onClick={() => void retry()}
        >
          {busy ? 'Starting…' : 'Retry'}
        </button>
      )}
    </li>
  );
}

function RoutineRow({
  entries,
  now,
  hostName,
  onOpen,
}: {
  entries: Entry[];
  now: number;
  hostName?: string;
  onOpen: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const setAutomationEnabled = useAutomationsStore((s) => s.setAutomationEnabled);
  const runAutomationNow = useAutomationsStore((s) => s.runAutomationNow);
  const addToast = useToastStore((s) => s.addToast);
  const [busy, setBusy] = useState(false);
  const members = entries.map((entry) => entry.automation);
  const name = members[0].name;
  const on = members.filter((member) => member.enabled).length;
  const next = entries
    .map((entry) => entry.next)
    .filter((instant): instant is number => instant !== undefined)
    .sort((a, b) => a - b)[0];

  const withBusy = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      addToast(ipcErrorMessage(error), 'error');
    } finally {
      setBusy(false);
    }
  };
  const runAll = () =>
    withBusy(async () => {
      const { done: started, problem } = await forEachMember(
        members,
        async (member) => {
          const run = await runAutomationNow(member.target, member.id);
          return run.status === 'started' ? undefined : (run.message ?? 'A run didn’t start');
        },
        ipcErrorMessage
      );
      addToast(
        problem
          ? `${name} started in ${started} of ${members.length} projects: ${problem}`
          : `${name} started in ${started} projects`,
        problem ? 'error' : 'success'
      );
    });

  return (
    <li className="rounded-md">
      <div className="flex items-start gap-2.5 px-2 py-1.5">
        <Switch
          className="mt-0.5 h-4 w-7 [&>span]:size-3 [&>span]:data-[state=checked]:translate-x-3"
          checked={on > 0}
          disabled={busy}
          onCheckedChange={(enabled) =>
            void withBusy(async () => {
              const changing = members.filter((member) => member.enabled !== enabled);
              const { done, problem } = await forEachMember(
                changing,
                async (member) => {
                  await setAutomationEnabled(member.target, member.id, enabled);
                  return undefined;
                },
                ipcErrorMessage
              );
              if (problem)
                addToast(
                  `Turned ${enabled ? 'on' : 'off'} ${done} of ${changing.length}: ${problem}`,
                  'error'
                );
            })
          }
          aria-label={`${on > 0 ? 'Turn off' : 'Turn on'} ${name} in every project`}
        />
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="min-w-0 flex-1 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {expanded ? (
              <CaretDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            ) : (
              <CaretRight aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            )}
            <span className={cn('truncate font-medium', on === 0 && 'text-muted-foreground')}>
              {name}
            </span>
            <span className="shrink-0 rounded bg-foreground/8 px-1.5 text-[11px] leading-4 text-muted-foreground">
              {members.length} projects
            </span>
          </span>
          <span className="block truncate text-ui text-muted-foreground">
            {[
              describeRoutineSchedule(members, describeSchedule),
              hostName,
              on > 0 && on < members.length && `${on} of ${members.length} on`,
              next !== undefined ? `Next ${shortRunTime(next, now)}` : 'Off',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </button>
        <IconButton
          size="xs"
          label={`Run ${name} in every project now`}
          tooltipSide="top"
          onClick={() => void runAll()}
          disabled={busy}
        >
          {busy ? <Spinner className="size-3.5" /> : <Play className="size-3.5" />}
        </IconButton>
      </div>
      {expanded && (
        <ul aria-label={`${name} projects`} className="ml-4 border-l border-foreground/10 pl-1">
          {entries.map((entry) => (
            <AutomationRow key={entry.key} entry={entry} hostName={hostName} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * The automations of this computer and every SSH host: when the next one runs, or how many failed
 * their last run. Opens a list to turn them on or off, run one now, or open its last run. Shows
 * once there is an automation.
 */
export function AutomationsStatusSegment() {
  const popoverSide = useStatusBarPopoverSide();
  const [open, setOpen] = useState(false);
  const snapshots = useAutomationsStore((s) => s.snapshots);
  const loadAutomations = useAutomationsStore((s) => s.loadAutomations);
  const hosts = useSshHostsStore((s) => s.hosts);
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const now = useMinuteClock();

  const entries: Entry[] = snapshots
    .flatMap((snapshot) =>
      snapshot.automations.map((automation) => ({
        key: `${automation.target.kind === 'ssh' ? automation.target.hostId : 'local'}:${automation.id}`,
        automation,
        schedule: describeWhen(automation, now),
        lastRun: snapshot.runs[automation.id]?.[0],
        next: nextRun(automation, now),
      }))
    )
    .sort(
      (a, b) =>
        (a.next ?? Number.POSITIVE_INFINITY) - (b.next ?? Number.POSITIVE_INFINITY) ||
        a.automation.name.localeCompare(b.automation.name)
    );
  if (entries.length === 0) return null;

  // A turned-off automation won't run again, so its failure would never clear.
  const failed = entries.filter(
    (entry) =>
      entry.automation.enabled &&
      entry.lastRun &&
      ['failed', 'partial', 'unknown'].includes(entry.lastRun.status)
  ).length;
  const on = entries.filter((entry) => entry.automation.enabled).length;
  // Runs waiting on the user: failed ones they may retry, then workspaces whose agent needs them.
  const needs = entries
    .flatMap((entry): { entry: Entry; need: NeedKind; workspace?: Workspace }[] => {
      const { automation, lastRun } = entry;
      if (!lastRun) return [];
      if (automation.enabled && FAILED_STATUSES.includes(lastRun.status))
        return [{ entry, need: 'failed' }];
      const workspace = lastRun.workspaceId
        ? workspaces.find((candidate) => candidate.id === lastRun.workspaceId)
        : undefined;
      const need = workspace?.status === 'active' ? workspaceNeed(workspace) : undefined;
      return need ? [{ entry, need, workspace }] : [];
    })
    .sort(
      (a, b) =>
        Number(a.need === 'done') - Number(b.need === 'done') ||
        b.entry.lastRun!.startedAt - a.entry.lastRun!.startedAt
    );
  const groups = groupEntries(entries);
  const soonest = entries[0].next !== undefined ? entries[0] : undefined;
  const soonestAt = soonest && shortRunTime(soonest.next!, now);
  const summary = [
    failed > 0 && `${failed} failed`,
    soonest ? `${soonest.automation.name} runs next, ${soonestAt}` : 'All automations are off',
  ]
    .filter(Boolean)
    .join(' · ');
  const hostName = ({ target }: Automation) =>
    target.kind === 'ssh'
      ? (hosts.find((host) => host.id === target.hostId)?.name ?? 'Removed SSH host')
      : undefined;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // SSH hosts start runs on their own, so read them again for the latest results.
        if (next) void loadAutomations();
      }}
    >
      <PopoverTrigger asChild>
        <StatusBarButton
          aria-label={`Automations: ${summary}`}
          tooltip={summary}
          className={cn(
            'tabular-nums',
            !soonest && 'text-muted-foreground-60',
            failed > 0 && 'text-error hover:text-error data-[state=open]:text-error'
          )}
        >
          {failed > 0 ? (
            <WarningCircle aria-hidden="true" weight="fill" className="size-3.5" />
          ) : (
            <CalendarDots aria-hidden="true" className="size-3.5" />
          )}
          {failed > 0 ? (
            <span>
              {failed}
              <span className="@max-3xl:hidden"> failed</span>
            </span>
          ) : (
            soonest && <span className="@max-3xl:hidden">{runCountdown(soonest.next!, now)}</span>
          )}
        </StatusBarButton>
      </PopoverTrigger>
      <PopoverContent side={popoverSide} align="end" className="w-96 p-0 text-xs">
        <div className="flex items-center justify-between gap-3 border-b border-foreground/10 px-3 py-2">
          <h2 className="text-[13px] font-semibold">Automations</h2>
          <span className="flex items-center gap-2.5 text-ui text-muted-foreground tabular-nums">
            {failed > 0 && <span className="text-error">{failed} failed</span>}
            <span>
              {on} of {entries.length} on
            </span>
          </span>
        </div>
        <div className="max-h-[60vh] overflow-y-auto">
          {needs.length > 0 && (
            <section
              aria-labelledby="automations-needs-you"
              className="border-b border-foreground/10"
            >
              <h3
                id="automations-needs-you"
                className="px-3.5 pt-2.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
              >
                Needs you · {needs.length}
              </h3>
              <ul className="p-1.5">
                {needs.map(({ entry, need, workspace }) => (
                  <NeedRow
                    key={entry.key}
                    entry={entry}
                    need={need}
                    workspace={workspace}
                    onOpen={() => setOpen(false)}
                  />
                ))}
              </ul>
            </section>
          )}
          <ul aria-label="Automations" className="p-1.5">
            {groups.map((group) =>
              group.kind === 'single' ? (
                <AutomationRow
                  key={group.key}
                  entry={group.entry}
                  hostName={hostName(group.entry.automation)}
                  onOpen={() => setOpen(false)}
                />
              ) : (
                <RoutineRow
                  key={group.key}
                  entries={group.entries}
                  now={now}
                  hostName={hostName(group.entries[0].automation)}
                  onOpen={() => setOpen(false)}
                />
              )
            )}
          </ul>
        </div>
        <div className="border-t border-foreground/10 p-1">
          <button
            type="button"
            className={cn(menuItemClass, 'w-full hover:bg-foreground/8')}
            onClick={() => {
              setOpen(false);
              useSettingsDialogStore.getState().openSettings({ tab: 'automations' });
            }}
          >
            <Gear />
            Manage automations
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
