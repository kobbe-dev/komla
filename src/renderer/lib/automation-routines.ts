/**
 * Routines: one task run in several projects, kept as one automation per project that share a
 * `routineId`. The list shows them as one row, and the editor changes them together.
 */
import { automationPlaceParams, runsOutsideProject } from '../../shared/types/automation';

import { cronToDraft, draftToCron, type ScheduleDraft } from './automation-schedule-draft';

import type { Automation, SaveAutomationParams } from '../../shared/types/automation';

/** What saving the editor does: the automations it saves, then the ones it deletes. */
export interface AutomationSavePlan {
  saves: SaveAutomationParams[];
  deletes: Automation[];
}

export type AutomationListItem =
  | { kind: 'single'; automation: Automation }
  | { kind: 'routine'; routineId: string; members: Automation[] };

/** The minutes between one project's run and the next's that the editor offers. */
export const ROUTINE_SPACING_MINUTES = [0, 15, 30, 60] as const;

const pad = (value: number) => String(value).padStart(2, '0');

/** When in the day or hour a schedule runs, in minutes, to order a routine's projects. */
function minuteOfSchedule(automation: Automation): number {
  const draft = cronToDraft(automation.schedule.cron);
  if (draft.frequency === 'hourly') return draft.minute;
  if (draft.frequency === 'custom') return Number.POSITIVE_INFINITY;
  const [hour = 0, minute = 0] = draft.time.split(':').map(Number);
  return hour * 60 + minute;
}

/** Earliest run first, then by name, so a spaced-out routine lists in the order it runs. */
export function sortRoutineMembers(members: Automation[]): Automation[] {
  return [...members].sort(
    (a, b) =>
      minuteOfSchedule(a) - minuteOfSchedule(b) ||
      (a.projectName ?? a.projectId ?? '').localeCompare(b.projectName ?? b.projectId ?? '') ||
      a.createdAt - b.createdAt
  );
}

/**
 * The list's rows in the given order: each routine where its first member is, holding every
 * member. A routine left with one member shows as that automation.
 */
export function groupAutomations(automations: Automation[]): AutomationListItem[] {
  const byRoutine = new Map<string, Automation[]>();
  for (const automation of automations) {
    if (!automation.routineId) continue;
    const members = byRoutine.get(automation.routineId) ?? [];
    members.push(automation);
    byRoutine.set(automation.routineId, members);
  }
  const items: AutomationListItem[] = [];
  const placed = new Set<string>();
  for (const automation of automations) {
    const members = automation.routineId ? byRoutine.get(automation.routineId) : undefined;
    if (!members || members.length < 2) {
      items.push({ kind: 'single', automation });
      continue;
    }
    if (placed.has(automation.routineId!)) continue;
    placed.add(automation.routineId!);
    items.push({
      kind: 'routine',
      routineId: automation.routineId!,
      members: sortRoutineMembers(members),
    });
  }
  return items;
}

/**
 * Automations that look like one task copied into several projects: two or more on the same
 * target with the same name, in no routine yet and with one agent each.
 */
export function routineCandidates(automations: Automation[]): Automation[][] {
  const groups = new Map<string, Automation[]>();
  for (const automation of automations) {
    // Saving it again must not change its agent, so one saved on a device whose agent isn't
    // here is left out, as is one whose project isn't here.
    if (automation.routineId || automation.team || runsOutsideProject(automation)) continue;
    if (savedOnAnotherDevice(automation)) continue;
    const key = automation.name.trim().toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(automation);
    groups.set(key, group);
  }
  return [...groups.values()].filter(
    (group) => new Set(group.map((automation) => automation.projectId)).size >= 2
  );
}

/**
 * The schedule `minutes` later: the same days at a later time, or a later minute each hour.
 * Undefined when that can't be said the same way: a custom expression, an hourly one past the
 * hour, or one past midnight.
 */
export function shiftScheduleDraft(
  draft: ScheduleDraft,
  minutes: number
): ScheduleDraft | undefined {
  if (minutes === 0) return draft;
  switch (draft.frequency) {
    case 'custom':
      return undefined;
    case 'hourly': {
      const minute = draft.minute + minutes;
      return minute < 60 ? { ...draft, minute } : undefined;
    }
    default: {
      const [hour = 0, minute = 0] = draft.time.split(':').map(Number);
      const total = hour * 60 + minute + minutes;
      // Past midnight it would list first, and the routine would read as out of order.
      if (total >= 24 * 60) return undefined;
      return { ...draft, time: `${pad(Math.floor(total / 60))}:${pad(total % 60)}` };
    }
  }
}

/** Each project's schedule, `spacing` minutes after the one before, or undefined if one can't. */
export function spacedSchedules(
  draft: ScheduleDraft,
  spacing: number,
  count: number
): string[] | undefined {
  const crons: string[] = [];
  for (let index = 0; index < count; index++) {
    const shifted = shiftScheduleDraft(draft, spacing * index);
    if (!shifted) return undefined;
    crons.push(draftToCron(shifted));
  }
  return crons;
}

/**
 * The first schedule and the spacing that give every member's, in order, when they share one
 * time zone and the spacing is one the editor offers; else undefined.
 */
export function detectSpacing(
  members: Automation[]
): { draft: ScheduleDraft; spacing: number } | undefined {
  const first = members[0];
  if (!first) return undefined;
  if (members.some((member) => member.schedule.timeZone !== first.schedule.timeZone))
    return undefined;
  const draft = cronToDraft(first.schedule.cron);
  for (const spacing of ROUTINE_SPACING_MINUTES) {
    const crons = spacedSchedules(draft, spacing, members.length);
    if (crons?.every((cron, index) => cron === members[index].schedule.cron.trim()))
      return { draft, spacing };
  }
  return undefined;
}

/** `Every day at 07:00 → 09:00`, or `Every day at 07:00` when the projects run together. */
export function describeRoutineSchedule(
  members: Automation[],
  describe: (cron: string) => string
): string {
  const first = members[0];
  const last = members.at(-1);
  if (!first || !last) return '';
  const firstText = describe(first.schedule.cron);
  if (members.every((member) => member.schedule.cron.trim() === first.schedule.cron.trim()))
    return firstText;
  const firstDraft = cronToDraft(first.schedule.cron);
  const lastDraft = cronToDraft(last.schedule.cron);
  const sameDays =
    firstDraft.frequency === lastDraft.frequency &&
    firstDraft.frequency !== 'custom' &&
    firstDraft.days.join() === lastDraft.days.join();
  if (!sameDays) return 'Each project on its own schedule';
  return firstDraft.frequency === 'hourly'
    ? `${firstText} → :${pad(lastDraft.minute)}`
    : `${firstText} → ${lastDraft.time}`;
}

/**
 * Whether saving the automation from here would lose its project or its agent, because another
 * device saved it with ones that aren't set up here.
 */
export function savedOnAnotherDevice(automation: Automation): boolean {
  return (
    (!runsOutsideProject(automation) && !automation.projectId) ||
    (!automation.presetId && Boolean(automation.agentName))
  );
}

/**
 * Does `work` for each member in turn, going on past one that fails, so one offline host doesn't
 * keep the other projects from running. `work` returns a problem, or throws one.
 */
export async function forEachMember(
  members: Automation[],
  work: (member: Automation) => Promise<string | undefined>,
  errorMessage: (error: unknown) => string
): Promise<{ done: number; problem?: string }> {
  let done = 0;
  let problem: string | undefined;
  for (const member of members) {
    try {
      const memberProblem = await work(member);
      if (memberProblem === undefined) done++;
      else problem ??= memberProblem;
    } catch (error) {
      problem ??= errorMessage(error);
    }
  }
  return { done, ...(problem === undefined ? {} : { problem }) };
}

/** What saving the automation again unchanged sends, so one field can change. */
export function automationSaveParams(automation: Automation): SaveAutomationParams {
  return {
    id: automation.id,
    ...(automation.revision ? { revision: automation.revision } : {}),
    previousTarget: automation.target,
    name: automation.name,
    prompt: automation.prompt,
    ...automationPlaceParams(automation),
    target: automation.target,
    ...(automation.presetId ? { presetId: automation.presetId } : {}),
    ...(automation.presetId && automation.launchModeId
      ? { launchModeId: automation.launchModeId }
      : {}),
    ...(automation.presetId && automation.reasoningLevelId
      ? { reasoningLevelId: automation.reasoningLevelId }
      : {}),
    ...(automation.extraArguments ? { extraArguments: automation.extraArguments } : {}),
    ...(automation.startBranch ? { startBranch: automation.startBranch } : {}),
    schedule: { cron: automation.schedule.cron, timeZone: automation.schedule.timeZone },
    enabled: automation.enabled,
    missedRunGraceMinutes: automation.missedRunGraceMinutes,
  };
}
