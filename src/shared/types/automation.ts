import type { SshWorkspaceLaunch } from './ssh-workspace-manifest';

/** When an automation runs: a five-field cron expression or @once / @every with an ISO anchor. */
export interface AutomationSchedule {
  /** `minute hour day-of-month month day-of-week`, e.g. `0 9 * * 1-5`. */
  cron: string;
  timeZone: string;
}

/** Where an automation's runs start: this computer, or an SSH host whose cron starts them. */
export type AutomationTarget = { kind: 'local' } | { kind: 'ssh'; hostId: string };

export interface AutomationAgent {
  id: string;
  name: string;
  prompt: string;
  presetId?: string;
  launchModeId?: string;
  reasoningLevelId?: string;
  extraArguments?: string;
}

// Keep the primary launch fields in their original location so there is only one
// copy of each prompt. The primary's identity travels with it when reordered.
export interface AutomationTeam {
  primary: Pick<AutomationAgent, 'id' | 'name'>;
  additional: AutomationAgent[];
}

export function automationAgents(
  a: Pick<
    AutomationAgent,
    'prompt' | 'presetId' | 'launchModeId' | 'reasoningLevelId' | 'extraArguments'
  > & { team?: AutomationTeam | null }
): AutomationAgent[] {
  const { prompt, presetId, launchModeId, reasoningLevelId, extraArguments } = a;
  return [
    {
      ...(a.team?.primary ?? { id: 'primary', name: 'Agent 1' }),
      prompt,
      presetId,
      launchModeId,
      reasoningLevelId,
      extraArguments,
    },
    ...(a.team?.additional ?? []),
  ];
}

/** Whether the runs start outside any project: in new Scratch workspaces or in a folder. */
export function runsOutsideProject(a: Pick<Automation, 'scratch' | 'folder'>): boolean {
  return !!a.scratch || a.folder !== undefined;
}

/** Where the automation's runs start, as saving it again sends it. */
export function automationPlaceParams(
  a: Pick<Automation, 'scratch' | 'folder' | 'projectId'>
): Pick<SaveAutomationParams, 'scratch' | 'folder' | 'projectId'> {
  if (a.scratch) return { scratch: true };
  if (a.folder !== undefined) return { folder: a.folder };
  return { projectId: a.projectId };
}

export interface AutomationDispatch {
  id: string;
  name: string;
  status: 'pending' | 'launched' | 'failed' | 'unknown' | 'blocked';
  terminalId?: string;
  error?: string;
}

/** An agent task Komla starts in a new workspace on a schedule. */
export interface Automation {
  revision?: number;
  team?: AutomationTeam;
  id: string;
  /**
   * Shared by the automations of one routine: the same task run in several projects, which the
   * list shows and edits as one. Each stays a whole automation, with its own schedule and runs.
   */
  routineId?: string;
  name: string;
  prompt: string;
  /**
   * This installation's project; undefined for one whose runs start in Scratch workspaces or in a
   * folder, and for an SSH automation whose repository no project here uses.
   */
  projectId?: string;
  /** Each run starts in a new Scratch workspace, outside any project, instead of in a project. */
  scratch?: true;
  /**
   * Each run starts in this folder itself, an absolute path on the machine the runs start on,
   * instead of in a project: no branch, and the folder is the user's, so Komla never deletes it.
   */
  folder?: string;
  /** Shown when the project isn't on this installation, e.g. one saved by another device. */
  projectName?: string;
  target: AutomationTarget;
  presetId?: string;
  launchModeId?: string;
  /** One of the preset's reasoning levels; absent, the agent's default. */
  reasoningLevelId?: string;
  /** Arguments runs add after the launch mode's and the reasoning level's, e.g. `--model opus`. */
  extraArguments?: string;
  /** The branch runs start from; absent, the project's target branch when each run starts. */
  startBranch?: string;
  /** The agent's display name, for SSH automations saved by another device. */
  agentName?: string;
  schedule: AutomationSchedule;
  enabled: boolean;
  /** How late a missed scheduled time may still start, e.g. after the computer slept. */
  missedRunGraceMinutes: number;
  createdAt: number;
  updatedAt: number;
}

export type AutomationRunStatus =
  | 'started'
  | 'failed'
  | 'skipped'
  | 'pending'
  | 'partial'
  | 'unknown';

/** One time an automation started, or the reason it didn't. */
export interface AutomationRun {
  agents?: AutomationDispatch[];
  id: string;
  automationId: string;
  trigger: 'schedule' | 'manual';
  /** The scheduled time this run is for; absent for manual runs. */
  scheduledFor?: number;
  startedAt: number;
  status: AutomationRunStatus;
  workspaceId?: string;
  branch?: string;
  /** Why the run failed or was skipped. */
  message?: string;
}

/** Whether the machine that runs a target's automations can start them on schedule. */
export interface AutomationSchedulerStatus {
  available: boolean;
  /** Shown when unavailable, e.g. cron isn't installed on the SSH host. */
  message?: string;
}

/**
 * Which SSH hosts listing automations reads again when stale: every host, or only those with
 * workspaces here, which Komla connects to anyway.
 */
export type AutomationHostReads = 'all' | 'in-use';

/** The automations of one target, with their recent runs, as the list shows them. */
export interface AutomationTargetSnapshot {
  target: AutomationTarget;
  automations: Automation[];
  /** Newest first, per automation id. */
  runs: Record<string, AutomationRun[]>;
  scheduler: AutomationSchedulerStatus;
  /** The host is being read; the automations are the last ones read, if any. */
  loading?: boolean;
  /** Set when the host couldn't be read; the automations are the last ones read, if any. */
  error?: string;
}

export interface SaveAutomationParams {
  revision?: number;
  /** Omit to keep the team, null to return to a single agent. */
  team?: AutomationTeam | null;
  /** Omit to keep the routine, null to take the automation out of it. */
  routineId?: string | null;
  /** Absent to create one. */
  id?: string;
  /** Where an edited automation was, when it moves to another target. */
  previousTarget?: AutomationTarget;
  name: string;
  prompt: string;
  /**
   * Where runs start: a project here, with `scratch` a new Scratch workspace each time, or with
   * `folder` that folder on the machine the runs start on.
   */
  projectId?: string;
  scratch?: true;
  folder?: string;
  target: AutomationTarget;
  presetId?: string;
  launchModeId?: string;
  reasoningLevelId?: string;
  extraArguments?: string;
  startBranch?: string;
  schedule: AutomationSchedule;
  enabled: boolean;
  missedRunGraceMinutes: number;
}

/** What the automation editor shows a run's agent command for. */
export interface AutomationCommandPreviewParams {
  target: AutomationTarget;
  presetId?: string;
  launchModeId?: string;
  reasoningLevelId?: string;
  extraArguments?: string;
}

/** A run's agent command, with `<prompt>` for the prompt, or why the agent can't start there. */
export type AutomationCommandPreview = { command: string } | { problem: string };

export const MAX_AUTOMATION_EXTRA_ARGUMENTS_LENGTH = 1024;

/** Why extra arguments can't be saved: they go into a shell command line, so on one line. */
export function automationExtraArgumentsError(value: string): string | undefined {
  if (value.length > MAX_AUTOMATION_EXTRA_ARGUMENTS_LENGTH)
    return 'The extra arguments are too long.';
  // oxlint-disable-next-line no-control-regex -- a control character could end the command line
  if (/[\x00-\x1f\x7f]/.test(value)) return 'Put the extra arguments on one line.';
  // Komla fills `{{…}}` placeholders in itself, and only in some places a run starts.
  if (value.includes('{{')) return 'Leave {{…}} placeholders out of the extra arguments.';
  return undefined;
}

/**
 * An SSH automation as its host stores it, at `<base>/automations/<id>.json`.
 * The host's `komla automation tick`, run by cron each minute, starts each
 * run with the workspace and launch details compiled here when a device saved
 * it, so the host needs nothing from a desktop. Every device that connects to
 * the host reads the same files. Installation-local ids sit under `desktop`
 * as hints for the device that saved it.
 */
export interface HostAutomation {
  schema: 1 | 2;
  revision?: number;
  team?: AutomationTeam;
  additionalLaunches?: SshWorkspaceLaunch[];
  id: string;
  /** See Automation; only desktops read it, and the host keeps it as an unknown field. */
  routineId?: string;
  name: string;
  prompt: string;
  enabled: boolean;
  schedule: AutomationSchedule;
  missedRunGraceMinutes: number;
  /**
   * The repository and worktree root new run workspaces use, like a workspace manifest's backend.
   * Absent for one whose runs start in Scratch workspaces or in a folder.
   */
  project?: {
    remoteRepoPath: string;
    remoteProjectRoot: string;
    gitUrl: string;
    projectName?: string;
    baseBranch?: string;
    defaultBranch?: string;
    branchPrefix?: string;
  };
  /** Each run starts in a new Scratch workspace in the host's scratch folder, outside any project. */
  scratch?: true;
  /** Each run starts in this folder on the host, an absolute path, outside any project. */
  folder?: string;
  /**
   * The branch runs start from instead of `project.baseBranch`, which stays their target. Absent,
   * runs follow the project's target branch, which each device that changes it saves again.
   */
  startBranch?: string;
  launch: SshWorkspaceLaunch;
  desktop?: {
    projectId?: string;
    presetId?: string;
    launchModeId?: string;
    reasoningLevelId?: string;
    extraArguments?: string;
  };
  createdAt: number;
  updatedAt: number;
  writtenBy?: string;
}

export const AUTOMATION_MISSED_RUN_GRACE_MINUTES = [0, 30, 60, 180, 720, 1440] as const;
export const DEFAULT_AUTOMATION_MISSED_RUN_GRACE_MINUTES = 720;
/** Runs kept per automation, newest first, besides the newest scheduled one. */
export const MAX_AUTOMATION_RUNS = 50;

/**
 * Why `folder` can't be where an automation's runs start. It's a full path; on an SSH host it may
 * start with `~/` for the home folder there, which the host resolves when a run starts.
 */
export function automationFolderError(
  folder: string,
  target: AutomationTarget
): string | undefined {
  if (!folder.trim()) return 'Choose a folder.';
  if (folder.length > 4096) return 'The folder path is too long.';
  // oxlint-disable-next-line no-control-regex -- a path with a control character is no folder
  if (/[\x00-\x1f\x7f]/.test(folder)) return 'Put the folder path on one line.';
  if (target.kind === 'ssh') {
    if (!(folder.startsWith('/') || folder === '~' || folder.startsWith('~/')))
      return 'Enter the folder’s full path, starting with / or ~/.';
    if (folder.split('/').includes('..')) return 'Leave .. out of the folder path.';
    return undefined;
  }
  const absolute =
    folder.startsWith('/') || /^[A-Za-z]:[\\/]/.test(folder) || folder.startsWith('\\\\');
  return absolute ? undefined : 'Enter the folder’s full path.';
}
