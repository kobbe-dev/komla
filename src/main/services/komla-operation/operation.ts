import { isAbsolute, resolve } from 'path';

import {
  isAgentCapabilityEnabled,
  turnedOffCapabilityMessage,
  type AgentCapabilityId,
} from '../../../shared/constants/agent-capabilities';
import { IPC } from '../../../shared/constants/ipc-channels';
import {
  agentLaunchWorkspacePlacement,
  requestedWorkspaceEnvironment,
  unreadyPinnedHostMessage,
  type DesiredWorkspaceEnvironment,
} from '../../../shared/lib/agent-environment';
import { canStartWithPrompt } from '../../../shared/lib/agent-preset-prompt';
import { presetForCommand } from '../../../shared/lib/agent-skills';
import { isBrowserUrl } from '../../../shared/lib/browser-tabs';
import {
  agentsMayLaunch,
  isIsolatedEnvironment,
  pinnedAgentLaunch,
  pinnedAgentLaunchPolicy,
  skipsPermissionPrompts,
} from '../../../shared/lib/launch-mode-permissions';
import { levelPickerOf, shownReasoningLevels } from '../../../shared/lib/level-picker';
import { secretNameProblem } from '../../../shared/lib/secret-request';
import { shellQuotePosix } from '../../../shared/lib/shell-quote';
import {
  findWorkspaceMarker,
  markerShows,
  MAX_WORKSPACE_MARKERS,
  normalizeWorkspaceMarkerLabel,
  PROGRESS_MARKER_KEY,
  showsWorkspaceProgress,
  withoutWorkspaceMarker,
  withWorkspaceMarker,
  workspaceProgress,
  type WorkspaceMarker,
} from '../../../shared/lib/workspace-markers';
import { isProvisioning } from '../../../shared/lib/workspace-provision-state';
import {
  findWorkspaceTag,
  MAX_WORKSPACE_TAGS,
  normalizeWorkspaceTagName,
  withWorkspaceTag,
  workspaceTagKey,
  type WorkspaceTagDefinition,
  type WorkspaceTagTone,
} from '../../../shared/lib/workspace-tags';
import {
  hostLaunchTargetKey,
  isHostLaunchTargetAllowed,
  type SshHost,
  type SshHostLaunchTarget,
} from '../../../shared/types/ssh';
import { isStatusIconSegment, MAX_STATUS_ITEM_ICONS } from '../../../shared/types/status-items';
import {
  isWorkspaceAttentionActionable,
  isWorkspaceSnoozed,
} from '../../../shared/types/workspace';
import { statusIconDataUrl } from '../../lib/status-icon';
import {
  statusItemSegmentsText,
  statusItemText,
  withLeadingIcon,
} from '../../lib/status-item-text';
import {
  SecretAskError,
  type SecretAsk,
  type SecretAskOutcome,
} from '../secret-requests/secret-request-service';
import { TerminalReminders } from '../terminal-reminders';
import { parseSnoozeUntil, wokenMarks } from '../workspace-snooze';

import {
  ASK_TIMED_OUT,
  askForApproval,
  askUntil,
  type ApprovalDecision,
  type ApprovalRequest,
} from './approval';
import { komlaOperationCapabilities } from './capabilities';
import {
  terminalAgentState,
  waitForTerminal,
  type TerminalAgentState,
  type TerminalWaitAttention,
  type TerminalWaitOptions,
  type TerminalWaitReason,
  type TerminalWaitResult,
  type TerminalWaitSnapshot,
} from './terminal-wait';

import type { AgentTurnEnd } from './agent-turn-end';
import type { KomlaOperationResults } from './result-schema';
import type { TerminalScheduleRequest } from '../../../shared/terminal-schedule';
import type {
  AgentPreset,
  ActivePresetEntry,
  ReasoningLevel,
} from '../../../shared/types/agent-preset';
import type {
  VirtualDesktopStartedEvent,
  VirtualDesktopViewer,
} from '../../../shared/types/dev-preview';
import type {
  StatusItemContent,
  StatusItemStyle,
  StatusItemTone,
  StatusItemSegment,
} from '../../../shared/types/status-items';
import type { CommandRun, TerminalStatus } from '../../../shared/types/terminal';
import type {
  AddAgentTabOptions,
  CreateWorkspaceParams,
  NewWorkspaceDraft,
  SshWorktreeBackend,
  Workspace,
  WorkspaceVirtualDesktop,
  WorkspaceAttention,
  NOTIFY_KINDS,
} from '../../../shared/types/workspace';
import type { TerminalText } from '../../lib/terminal-text';

const MAX_SNOOZE_MS = 365 * 24 * 60 * 60 * 1000;
type ProgressResult = KomlaOperationResults['workspace.progress']['progress'];
type MarkerResult = NonNullable<KomlaOperationResults['workspace.mark']['marker']>;

/** Lets move commands reply before stopping their terminal. */
const COMMAND_REPLY_DELAY_MS = 1000;
/** A turn that runs longer, as with a spinner no Stop turns off, keeps its workspace. */
export const MOVE_TURN_LIMIT_MS = 30 * 60 * 1000;
/** How long `komla wait` and `send --wait` wait by default before checking in. */
export const TERMINAL_WAIT_DEFAULT_MS = 180_000;
/** How long a sent message's turn may take to start before `send --wait` says it hasn't. */
export const TERMINAL_SEND_START_MS = 10_000;
/** How long `komla send` waits for the user to allow a message before it gives up. */
export const TERMINAL_SEND_APPROVAL_MS = 120_000;
/** How long an agent on an SSH host waits for the user to allow a workspace elsewhere. */
export const HOST_LAUNCH_APPROVAL_MS = 120_000;
/** A terminal this new may still be starting its agent, whose first turn `komla wait` waits for. */
export const TERMINAL_STARTUP_MS = 60_000;
/** History lines `komla read` shows above the screen by default. */
export const TERMINAL_READ_DEFAULT_HISTORY = 50;

type OperationTerminal = NonNullable<KomlaOperationWorkspace['terminals']>[number];

/** Whether moving to another machine would interrupt work or lose a pending question. */
function moveTurnBlocker(
  workspace: KomlaOperationWorkspace,
  callerTerminalId: string | undefined,
  turnEnded: boolean
): string | undefined {
  const terminals = workspace.terminals ?? [];
  const caller = terminals.find((t) => t.id === callerTerminalId);
  if (turnEnded && isWorkspaceAttentionActionable(caller?.attention)) {
    return 'Its turn ended with an error or a question for you.';
  }
  const others = terminals.filter((t) => t !== caller);
  if (others.some((terminal) => terminal.agentActive)) {
    if (!caller) {
      return "Komla couldn't identify the calling tab. A tab is still working, so the workspace will stay here.";
    }
    return `Another tab in this workspace is still working, and the move would stop it.`;
  }
  if (others.some((terminal) => isWorkspaceAttentionActionable(terminal.attention))) {
    return 'An agent in another tab of this workspace is waiting for input or failed.';
  }
  if (workspace.agentActive && !terminals.some((terminal) => terminal.agentActive)) {
    return `An agent in this workspace is still working, and the move would stop it.`;
  }
  return undefined;
}

/**
 * The text as `komla send` types it: lines and tabs only. Escape sequences or control keys in it
 * could end a paste early and reach the agent as keys, as one answering a prompt.
 */
function typedText(text: string): string {
  // oxlint-disable-next-line no-control-regex
  return (
    text
      .replace(/\r\n?/g, '\n')
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
      // `send` presses Enter itself, so a final newline from a file isn't a second one.
      .replace(/\n+$/, '')
  );
}

/** What a done, error or question says: the agent's text, else the notice's. */
function attentionText(
  attention: Pick<WorkspaceAttention, 'message' | 'body' | 'title'> | undefined
): string | undefined {
  // `komla notify --` sends an empty message, and its body says how the command ended.
  return attention?.message || attention?.body || attention?.title;
}

/**
 * A quiet command's end, as the done or error a wait ends on; none while it runs, or once it
 * stopped with Ctrl-C, which says nothing of how it went.
 */
function commandRunAttention(run: CommandRun): TerminalWaitAttention | undefined {
  if (run.running || run.exitCode === undefined) return undefined;
  return {
    kind: run.exitCode === 0 ? 'turn-complete' : 'error',
    updatedAt: run.endedAt ?? run.startedAt,
    exitCode: run.exitCode,
    ...(run.message ? { message: run.message } : {}),
  };
}

function callerTerminal(context: KomlaOperationContext): string | undefined {
  return context.callerTerminalId ?? context.terminalId;
}

/** A command's words as the user reads them, each one that a space or symbol could split quoted. */
function shownCommand(words: readonly string[]): string {
  return words
    .map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : shellQuotePosix(word)))
    .join(' ');
}

/** The longest name a command's tab gets from the command itself. */
const COMMAND_TAB_NAME_LENGTH = 40;

/** A command's tab's name when the caller gave none: the command, as far as it fits. */
function commandTabName(command: readonly string[]): string {
  // By what shows as one character, so an emoji at the cut isn't split in half.
  const typed = Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
      command.join(' ').replace(/\s+/g, ' ').trim()
    ),
    ({ segment }) => segment
  );
  return typed.length > COMMAND_TAB_NAME_LENGTH
    ? `${typed.slice(0, COMMAND_TAB_NAME_LENGTH - 1).join('')}…`
    : typed.join('');
}

/** How a message names a terminal: by its tab's name, else its id. */
function terminalLabel(terminal: { id: string; name?: string }): string {
  return terminal.name ? `Terminal ${terminal.name} (${terminal.id})` : `Terminal ${terminal.id}`;
}

/** Why `komla secret ask` wrote nothing, as the agent hears it. */
function unsavedSecretError(
  outcome: Exclude<SecretAskOutcome['outcome'], 'saved'>,
  file: string,
  timedOut: boolean
): KomlaOperationError {
  switch (outcome) {
    case 'dismissed':
      return new KomlaOperationError(
        'SECRET_DISMISSED',
        `The user dismissed the request, so nothing was written to ${file}. Go on without it, or ask why in the chat, but never ask them to paste the value there.`,
        409
      );
    case 'declined-not-ignored':
      return new KomlaOperationError(
        'SECRET_TARGET_NOT_IGNORED',
        `Git would commit ${file}, so the user didn't have the value written there. Add the file to .gitignore, or name one Git ignores, and ask again.`,
        409
      );
    case 'ended':
      return new KomlaOperationError(
        'SECRET_TIMEOUT',
        timedOut
          ? `The user didn't answer in time, so nothing was written to ${file}.`
          : `The request ended before the user answered, so nothing was written to ${file}.`,
        408
      );
  }
}

/** What a status item's click opens: a web page, and one popover at most. */
function checkStatusItemClick(
  link: string | undefined,
  popover: string | undefined,
  popoverMarkdown: string | undefined
): void {
  if (popover !== undefined && popoverMarkdown !== undefined) {
    throw new KomlaOperationError(
      'INVALID_STATUS_POPOVER',
      'A status item takes an HTML popover or a Markdown one, not both.',
      400
    );
  }
  if (link !== undefined && !isBrowserUrl(link)) {
    throw new KomlaOperationError(
      'INVALID_STATUS_LINK',
      'Status item links must be HTTP or HTTPS URLs.',
      400
    );
  }
}

/** What a marker shows besides its label: only with a label, and a link only to a web page. */
function checkMarkerLook(
  label: string | undefined,
  { tone, tooltip, link, spinner }: Extract<KomlaOperation, { type: 'workspace.mark' }>
): void {
  // Without a label it takes the marker off, which a look meant for it would hide.
  if (!label && (spinner || [tone, tooltip, link].some((value) => value !== undefined))) {
    throw new KomlaOperationError(
      'INVALID_MARKER',
      'Name the marker the tone, tooltip, link or spinner is for.',
      400
    );
  }
  if (link !== undefined && !isBrowserUrl(link)) {
    throw new KomlaOperationError(
      'INVALID_MARKER',
      'Marker links must be HTTP or HTTPS URLs.',
      400
    );
  }
}

/** Where the user lets agents start a launch mode, for an agent to pass on. */
function letAgentsStartHint(preset: Pick<AgentPreset, 'name'>): string {
  return `To let agents start it, they can edit ${preset.name} in Settings → Agents, pick where agents may start it from the robot button beside the mode and save.`;
}

function isolatedOnlyEffortRefusal(
  preset: Pick<AgentPreset, 'id' | 'name'>,
  effort: Pick<ReasoningLevel, 'id' | 'name'>,
  environment: DesiredWorkspaceEnvironment
): KomlaOperationError {
  const where =
    environment.kind === 'ssh'
      ? 'on an SSH host that isn’t. To allow it, they can mark the host isolated in Settings → SSH Hosts'
      : 'on this computer';
  return new KomlaOperationError(
    'AGENT_EFFORT_REQUIRES_ISOLATION',
    `${preset.name}'s effort level "${effort.name}" skips permission prompts, so agents may start it only on an SSH host marked isolated, and this agent would start ${where}. Launch without --effort to use the agent's default.`,
    403,
    { presetId: preset.id, effortId: effort.id, environment }
  );
}

export interface KomlaOperationContext {
  codexThreadId?: string;
  terminalId?: string;
  workspaceId?: string;
  cwd?: string;
  sshHostId?: string;
  /** `workspaceId` is one `--workspace` named, not where the command runs. */
  targeted?: boolean;
  /** When an agent ran a command an SSH host queued while Komla was away, in epoch ms. */
  requestedAt?: number;
  /** Aborted once the caller stops waiting for the answer, which ends a wait early. */
  signal?: AbortSignal;
  /** The terminal the command runs in, also when `--workspace` names where it acts. */
  callerTerminalId?: string;
  /**
   * The user has just agreed to this very operation, as to a sidebar panel's confirmation, so
   * `send` doesn't ask again. Only code in this process sets it, never a request.
   */
  userConfirmed?: boolean;
  /**
   * The only projects the caller may list, see the workspaces of and launch in, as an Agent
   * Token's scope names them. Only code in this process sets it, never a request.
   */
  allowedProjectIds?: readonly string[];
  /**
   * The caller may neither see nor start work on this computer, as remote control's devices may
   * not while "Allow access to this computer" is off. Only code in this process sets it.
   */
  sshOnly?: boolean;
}

/**
 * The context a typed command runs in. `--workspace` names the workspace to act on in place of the
 * calling terminal's, so nothing else about the caller selects it.
 */
export function komlaCommandContext({
  targetWorkspaceId,
  ...caller
}: KomlaOperationContext & { targetWorkspaceId?: string }): KomlaOperationContext {
  return targetWorkspaceId
    ? {
        workspaceId: targetWorkspaceId,
        sshHostId: caller.sshHostId,
        targeted: true,
        codexThreadId: caller.codexThreadId,
        requestedAt: caller.requestedAt,
        signal: caller.signal,
        // The calling terminal stays the caller's own, which `send` and `wait` refuse.
        callerTerminalId: caller.callerTerminalId ?? caller.terminalId,
      }
    : caller;
}

export interface KomlaOperationWorkspace {
  id: string;
  projectId?: string | null;
  scratch?: boolean;
  workingDirectory?: string;
  presetId?: string | null;
  agentCommand?: string[];
  launchModeId?: string | null;
  reasoningLevelId?: string | null;
  backend?: { kind: 'local' } | { kind: 'ssh'; hostId: string; gitUrl?: string; scratch?: true };
  windowId?: string | null;
  name?: string;
  customName?: string;
  branchName?: string;
  tag?: string;
  markers?: WorkspaceMarker[];
  provisioning?: boolean;
  snoozedUntil?: number;
  wakesOnNotification?: boolean;
  attention?: WorkspaceAttention;
  status?: Workspace['status'];
  agentActive?: boolean;
  terminals?: Array<{
    id: string;
    name?: string;
    createdAt?: number;
    status?: TerminalStatus;
    agentActive?: boolean;
    attention?: WorkspaceAttention;
    /** How a command `komla run` started quietly is going, which shows on its tab only. */
    commandRun?: CommandRun;
    /** Where an SSH workspace's terminal runs; `local-copy` is on this computer. */
    executionLocation?: string;
  }>;
  virtualDesktops?: WorkspaceVirtualDesktop[];
  linkedWorkspaceIds?: string[];
}

export interface KomlaOperationProject {
  id: string;
  name: string;
  kind?: string;
  baseBranch?: string;
  /** Where agents on this computer start the project's workspaces, over the pin. */
  agentLaunchEnvironment?: DesiredWorkspaceEnvironment;
}

/** What the user is asked to allow before an agent starts a mode that skips permission prompts. */
export interface LaunchModeApprovalRequest {
  destination: 'workspace' | 'tab';
  preset: { id: string; name: string };
  mode: { id: string; name: string; arguments: string };
  /** Where the agent would run: "this computer" or an SSH host's name. */
  target: string;
  /** The SSH host the request came from, when an agent on an SSH host made it. */
  fromHost?: { id: string; name: string };
  /** Whether the dialog may offer an Always allow button for this mode. */
  allowAlways: boolean;
  /** For a tab launch, the workspace the new tab opens in. */
  targetWorkspaceId?: string;
  callerWorkspaceId?: string;
  callerTerminalId?: string;
  project?: string;
  scratch?: boolean;
  /** The new workspace or tab's name, if the launch gives one. */
  name?: string;
  branch?: string;
  prompt?: string;
}

/** What the user is asked to allow before an agent on an SSH host starts or moves a workspace elsewhere. */
export interface HostLaunchApprovalRequest {
  /** Whether the agent wants to start a new workspace or move its current one. */
  action?: 'launch' | 'move';
  /** The SSH host the request came from. */
  fromHost: { id: string; name: string };
  /** Where the workspace would start: "this computer" or an SSH host's name. */
  target: string;
  callerWorkspaceId?: string;
  callerTerminalId?: string;
  project?: string;
  scratch?: boolean;
  /** The new workspace's name, if the launch gives one. */
  name?: string;
  branch?: string;
  /** The agent it starts, by its preset's name. */
  agent?: string;
  prompt?: string;
  /** The command it starts the agent from, as one line. */
  command?: string;
}

/** What the user is asked to allow before `komla send` types into a terminal. */
export interface TerminalSendApprovalRequest {
  /** The workspace the message goes to. */
  workspaceId: string;
  /** The terminal the command ran in; absent for a caller outside any managed terminal. */
  callerTerminalId?: string;
  /** The workspace that terminal belongs to, which `--workspace` can make another one. */
  callerWorkspaceId?: string;
  terminal: { id: string; name?: string; state: TerminalAgentState; message?: string };
  text: string;
  schedule?: string;
  /** The message answers a question the agent is waiting on. */
  forced: boolean;
  /** Whether the prompt may offer Always allow (not for `--force` or cross-host sends). */
  allowAlways?: boolean;
}

export interface KomlaOperationDependencies {
  getConfig(): {
    agentLaunchDefaultPresetId?: string | null;
    agentLaunchDefaultLaunchModeId?: string | null;
    agentLaunchDefaultSshHostId?: string;
    agentDisabledCapabilities?: readonly string[];
    agentEnabledCapabilities?: readonly string[];
    /** Allow `komla send` without asking first (still asks for `--force` and cross-host sends). */
    alwaysAllowTerminalSend?: boolean;
    disableRecurringReminders?: boolean;
    /** Tag keys whose workspaces the sidebar moves to its Filtered shelf. */
    hiddenWorkspaceTags?: readonly string[];
    /** The user turned the hooks endpoint off, and `komla notify` with it. */
    disableNotificationEndpoint?: boolean;
  };
  listPresets(): AgentPreset[];
  getActivePresets(): ActivePresetEntry[];
  listProjects(): KomlaOperationProject[];
  getWorkspace(id: string): KomlaOperationWorkspace | undefined;
  listWorkspaces(): KomlaOperationWorkspace[];
  workspaceTags(): readonly WorkspaceTagDefinition[];
  saveWorkspaceTags(tags: readonly WorkspaceTagDefinition[]): void;
  findWorkspaceByTerminalId(id: string): KomlaOperationWorkspace | undefined;
  getProject(id: string): KomlaOperationProject | undefined;
  getProjectRemoteUrl(id: string): Promise<string | null>;
  resolveWorkspaceByCwd(
    cwd: string,
    sshHostId?: string,
    forTrash?: boolean
  ): {
    workspace?: KomlaOperationWorkspace;
    error?: string;
  };
  /**
   * The project of the workspaces a cwd matches, and the one of them a launch from it sits
   * beside. `error` says why matching workspaces name no single project.
   */
  resolveProjectByCwd(
    cwd: string,
    sshHostId?: string
  ): {
    project?: KomlaOperationProject;
    sourceWorkspace?: KomlaOperationWorkspace;
    error?: string;
  };
  isSshHostReady(hostId: string): boolean;
  listSshHosts(): ReadonlyArray<
    Pick<
      SshHost,
      | 'id'
      | 'name'
      | 'isolated'
      | 'hostname'
      | 'user'
      | 'port'
      | 'launchesElsewhere'
      | 'launchTargets'
    >
  >;
  /** The branch checked out in a workspace; undefined or "HEAD" when its HEAD is detached. */
  getCheckedOutBranch(workspace: KomlaOperationWorkspace): Promise<string | undefined>;
  /** Whether origin has the branch with every local commit on it. */
  isBranchOnOrigin(projectId: string, branch: string): Promise<boolean>;
  createWorkspace(params: CreateWorkspaceParams): Promise<KomlaOperationWorkspace>;
  addAgentTab(
    workspaceId: string,
    prompt?: string,
    launchModeId?: string,
    presetId?: string,
    options?: AddAgentTabOptions
  ): { id: string } | Promise<{ id: string }>;
  /** Adds an agent tab named `name` that starts from `command`, a program and its arguments, as typed. */
  addAgentCommandTab(
    workspaceId: string,
    command: readonly string[],
    name: string
  ): { id: string } | Promise<{ id: string }>;
  /**
   * Adds a terminal named `name` to the workspace that runs `command`, a program and its
   * arguments, through `komla notify --`, and keeps a shell open after it. `split` is where the
   * layout puts it before a window places it.
   */
  addCommandTerminal(
    workspaceId: string,
    command: readonly string[],
    name: string,
    split?: 'right' | 'below',
    options?: { notify?: boolean }
  ): { id: string } | Promise<{ id: string }>;
  updateWorkspace(
    id: string,
    updates: Record<string, unknown>
  ): KomlaOperationWorkspace | undefined;
  /** Links the workspaces both ways, with a symlink to each in the other's linked-workspaces folder. */
  linkWorkspaces(originId: string, targetIds: string[]): Promise<void>;
  unlinkWorkspace(originId: string, targetId: string): Promise<void>;
  /**
   * Shows a notification on the workspace, and on the terminal when one is named, as a hook over
   * HTTP does, and saves it at once on an SSH workspace. `hasInvalidTerminalId`: the call named a
   * terminal that isn't the workspace's, so it must not stop any current spinner.
   */
  notify(
    workspace: KomlaOperationWorkspace,
    target: { terminalId?: string; hasInvalidTerminalId: boolean },
    notification: WorkspaceNotification
  ): Promise<void>;
  /** Sets a workspace's status bar item; false when the workspace has as many as it may. */
  setStatusItem(workspaceId: string, id: string, content: StatusItemContent): boolean;
  /** Clears one status bar item, or all of a workspace's; returns how many it cleared. */
  clearStatusItems(workspaceId: string, id?: string): number;
  /**
   * Runs a status-items.json item again; undefined when the workspace has no such item, and
   * 'unavailable' when it can't run commands now.
   */
  refreshStatusCommand(
    workspaceId: string,
    id: string
  ): Promise<{ content: StatusItemContent | null; error?: string } | 'unavailable' | undefined>;
  publish(channel: string, payload: unknown): void;
  getMainWindowId(): string | null;
  /** The app this computer opens vnc:// links with, such as Screen Sharing; '' when none. */
  getVncAppName(): string;
  /** Whether a window on screen shows the workspace, rather than another or the overview. */
  isWorkspaceShown(workspaceId: string): boolean;
  /** Whether an agent is mid-turn in the terminal, as when the agent itself runs a command. */
  isAgentTurnActive(terminalId: string): boolean;
  hasCodexTurn?(workspaceId: string, terminalId: string, threadId: string): boolean;
  /**
   * Calls `ended` once the agent's turn in the terminal ends, as `done` when it finished. Returns
   * a function that stops watching.
   */
  watchAgentTurnEnd(
    workspaceId: string,
    terminalId: string,
    ended: (end: AgentTurnEnd) => void
  ): () => void;
  /** What a terminal shows as plain text, with that many history lines; undefined without a PTY. */
  readTerminalText(terminalId: string, history: number): Promise<TerminalText | undefined>;
  /** Types text into a terminal, bracketed as a paste when `bracketed`, then presses Enter. */
  bindPane?(id: string, shell: boolean): (() => 'busy' | 'ended' | 'ready') | undefined;
  bindReminder?(
    id: string,
    thread: string
  ):
    | {
        state(): 'ready' | 'busy' | 'ended';
        send(
          text: string,
          bracketed: boolean,
          check: () => boolean,
          pressEnter?: boolean
        ): Promise<'sent' | 'blocked' | 'unknown'>;
      }
    | undefined;
  submitToTerminal(terminalId: string, text: string, bracketed: boolean): Promise<void>;
  /**
   * Asks the user in a Komla window to allow a message into a terminal: `always` allows future
   * same-host, non-forced messages without asking. `unanswered` when the prompt ended without their
   * choice, as when `signal` aborts or no window could show it.
   */
  approveTerminalSend(
    request: TerminalSendApprovalRequest,
    signal: AbortSignal
  ): Promise<ApprovalDecision>;
  /** Lets agents send non-forced same-host terminal messages without asking, as the user chose. */
  allowTerminalSendAlways(): void;
  /**
   * Asks the user in a Komla window to let an agent on an SSH host start a workspace on another
   * machine: `always` allows that host to act on that target from now on. `unanswered` when the
   * prompt ended without their choice, as when `signal` aborts or no window could show it.
   */
  approveHostLaunch(
    request: HostLaunchApprovalRequest,
    signal: AbortSignal
  ): Promise<ApprovalDecision>;
  /** Lets agents on the SSH host start or move workspaces on `target` without asking. */
  allowHostLaunchTarget(hostId: string, target: SshHostLaunchTarget): void;
  /**
   * Asks the user in a Komla window to let an agent start a launch mode that skips permission
   * prompts outside an isolated SSH host: `always` allows that mode anywhere from now on.
   * `unanswered` when the prompt ended without their choice, or no window could show it.
   */
  approveLaunchMode(
    request: LaunchModeApprovalRequest,
    signal: AbortSignal
  ): Promise<ApprovalDecision>;
  /** Lets agents start this launch mode anywhere without asking, as the user chose. */
  allowLaunchModeAnywhere(presetId: string, modeId: string): void;
  /** Opens Add SSH Host with `address`, such as user@host:2222, filled in. */
  openAddSshHost(address: string): void;
  /**
   * Shows a Secret request in the workspace and resolves with what the user did, or `ended` once
   * `signal` aborts. Rejects with a `SecretAskError` for a file outside the workspace.
   */
  askForSecret(ask: SecretAsk, signal: AbortSignal): Promise<SecretAskOutcome>;
  /** Whether the terminal's program still runs. */
  isTerminalRunning(terminalId: string): boolean;
  /** Returns a function that unsubscribes. */
  onWorkspaceUpdated(listener: (workspaceId: string) => void): () => void;
  /** Each prompt submitted in a terminal. Returns a function that unsubscribes. */
  onPromptSubmitted(listener: (terminalId: string) => void): () => void;
  /** Each attention a terminal raises. Returns a function that unsubscribes. */
  onAttentionRaised(listener: (attention: WorkspaceAttention) => void): () => void;
  /** Returns a function that unsubscribes. */
  onTerminalOutput(listener: (terminalId: string, data: string) => void): () => void;
  /** Returns a function that unsubscribes. */
  onTerminalExit(listener: (terminalId: string) => void): () => void;
  /**
   * Each time a program starts under a terminal's id, as when a restart replaces the one before
   * it, which doesn't exit first. Returns a function that unsubscribes.
   */
  onTerminalReset(listener: (terminalId: string) => void): () => void;
  requestTrash(workspaceId: string): Promise<void>;
  /**
   * Deletes a workspace in the Trash for good, keeping its branch when it has commits found
   * nowhere else. Resolves to whether it deleted the branch, or undefined when the workspace
   * left the Trash meanwhile.
   */
  deleteTrashedWorkspace(workspaceId: string): Promise<{ branchDeleted: boolean } | undefined>;
  /** Why the workspace can't move to `target`, in words for the user, or undefined. */
  moveBlocker(workspaceId: string, target: DesiredWorkspaceEnvironment): string | undefined;
  /** Whether the workspace is moving to another machine now. */
  isMovingWorkspace(workspaceId: string): boolean;
  /**
   * Moves the workspace to `target` with its branch, changes and agent's conversation, as its
   * agent asked; `cutShort` when the agent asked mid-turn, so it's told to carry on. Its windows
   * hear how it goes, so a failure needs no answer here.
   */
  moveWorkspace(
    workspaceId: string,
    target: DesiredWorkspaceEnvironment,
    cutShort: boolean,
    refusal?: string
  ): Promise<void>;
  /** Opens the folder in the window, or another, as Open Folder does. False when it's no folder. */
  requestOpenFolder(path: string, windowId: string | null | undefined): boolean;
  /**
   * Opens the VNC server on `vncPort` where the workspace runs in the app for vnc:// links, which
   * takes `vncPassword` from the link instead of asking for it. `runningVncPorts`, those of every
   * desktop running there, lets forwards to stopped desktops close.
   */
  openInVncApp(
    workspace: KomlaOperationWorkspace,
    vncPort: number,
    vncPassword?: string,
    runningVncPorts?: number[]
  ): Promise<void>;
}

/** A notification as `komla notify <title>` sends it, without an agent hook's event. */
export interface WorkspaceNotification {
  cwd?: string;
  kind: (typeof NOTIFY_KINDS)[number];
  source: string;
  title: string;
  body?: string;
  color?: string;
  badge?: string;
  /** A base64 image data URL. */
  icon?: string;
  iconColor?: string;
}

export type KomlaOperation =
  | { type: 'context.get' }
  | { type: 'agent.presets'; includeInactive?: boolean; project?: string }
  | {
      type: 'agent.launch';
      destination: 'tab' | 'workspace';
      project?: string;
      /** Starts a Scratch workspace in a new empty folder outside any project. */
      scratch?: true;
      preset?: string;
      mode?: string;
      /** One of the agent's reasoning levels, by id or name, as `agent.presets` lists them. */
      effort?: string;
      prompt?: string;
      name?: string;
      description?: string;
      branch?: string;
      fromCurrentBranch?: boolean;
      /** Opens New Workspace with the launch filled in, for the user to start, in place of it. */
      draft?: true;
      /** A program and its arguments the agent starts from, as typed, in place of a preset. */
      command?: string[];
      /** The machine a new workspace starts on: `local`, or an SSH host by name, id or user@hostname. */
      host?: string;
    }
  | { type: 'workspace.list'; includeTrashed?: boolean; project?: string }
  /** The projects a workspace launch can name. */
  | { type: 'project.list' }
  /** The user's tags, which `workspace.tag` gives a workspace with the look the user gave it. */
  | { type: 'tag.list' }
  | { type: 'workspace.title'; title: string; description?: string }
  /**
   * `until` is as `parseSnoozeUntil` reads it, in the desktop's time zone. `untilNotified` also
   * ends the snooze at the workspace's next notification; it needs no `until`.
   */
  | { type: 'workspace.snooze'; until?: string; untilNotified?: true }
  | { type: 'workspace.wake' }
  /**
   * Without a tag, takes the workspace's tag off. A tag missing from the list joins it with `tone`
   * and `icon` (a base64 image data URL); one in the list keeps the user's look. With `ifTag`,
   * changes only a workspace that has that tag. `spinner` shows the tag as `workspace.progress`
   * does, and `ifTag` names progress too, as scripts asked before progress had its own operation.
   */
  | {
      type: 'workspace.tag';
      tag?: string;
      tooltip?: string;
      tone?: WorkspaceTagTone;
      icon?: string;
      spinner?: boolean;
      ifTag?: string;
    }
  /**
   * Shows the `progress` marker with a spinner, or takes it off without a label. With `ifLabel`,
   * changes only progress of that label.
   */
  | {
      type: 'workspace.progress';
      label?: string;
      tooltip?: string;
      tone?: WorkspaceTagTone;
      ifLabel?: string;
    }
  /**
   * Shows the marker under `key`, or takes it off without a label. With `ifLabel`, changes only a
   * marker that shows that label. `all`, in place of `key`, takes every marker off.
   */
  | {
      type: 'workspace.mark';
      key?: string;
      all?: true;
      label?: string;
      tooltip?: string;
      tone?: WorkspaceTagTone;
      /** An HTTP or HTTPS page clicking the marker opens. */
      link?: string;
      spinner?: boolean;
      ifLabel?: string;
    }
  | { type: 'workspace.trash' }
  /** Deletes the `--workspace` it names, which must be in the Trash, for good. */
  | { type: 'workspace.delete' }
  /** `host` is `local` or an SSH host by name, id or user@hostname. */
  | { type: 'workspace.move'; host: string }
  /** `icon` is a base64 image data URL. */
  | ({ type: 'workspace.notify' } & Omit<WorkspaceNotification, 'cwd' | 'kind' | 'source'> &
      Partial<Pick<WorkspaceNotification, 'kind' | 'source'>>)
  /** Links or unlinks the workspace and each of `workspaceIds`, as Link Workspaces does. */
  | { type: 'workspace.link' | 'workspace.unlink'; workspaceIds: string[] }
  /** `path` is absolute, on this computer. */
  | { type: 'folder.open'; path: string }
  | {
      type: 'status.set';
      id: string;
      /** May carry terminal colors; segments name their colors instead. One of the two is set. */
      text?: string;
      /** Icons are SVG markup or image data URLs. */
      segments?: StatusItemSegment[];
      /** An icon before the text, as icons in segments are. */
      icon?: string;
      iconColor?: string;
      tone?: StatusItemTone;
      style?: StatusItemStyle;
      color?: string;
      tooltip?: string;
      link?: string;
      /** A sandboxed HTML page for the popover. */
      popover?: string;
      /** Plain Markdown for the popover, in place of a page. */
      popoverMarkdown?: string;
    }
  | { type: 'status.clear'; id?: string }
  /** Runs a status-items.json item again now. */
  | { type: 'status.refresh'; id: string }
  | { type: 'preview.open'; url?: string; open?: boolean }
  | {
      type: 'terminal.schedule';
      thread?: string;
      terminal?: string;
      shell?: boolean;
      request: TerminalScheduleRequest;
    }
  /** The calling workspace's terminals, with what each one's agent is doing. */
  | { type: 'terminal.list' }
  /** `terminal` is a terminal's id or its tab's name; `history` lines above the screen. */
  | { type: 'terminal.read'; terminal: string; history?: number }
  /**
   * Types `text` into the terminal and submits it. Refused while its agent waits for the user,
   * unless `force`. With `wait`, then waits as `terminal.wait` does for the turn it started.
   */
  | {
      type: 'terminal.send';
      terminal: string;
      text: string;
      force?: boolean;
      wait?: boolean;
      timeoutMs?: number;
    }
  /** Waits for the terminal's agent to end its turn or need the user, or for `output`. */
  | {
      type: 'terminal.wait';
      terminal: string;
      output?: string;
      timeoutMs?: number;
    }
  /**
   * Opens a terminal running `command`, a program and its arguments, through `komla notify --`,
   * so its tab shows working until the command ends. In a new tab, or with `split` in a pane
   * beside the caller's. With `wait`, then waits for it to end as `terminal.wait` does.
   */
  | {
      type: 'terminal.run';
      command: string[];
      name?: string;
      split?: 'right' | 'below';
      wait?: boolean;
      timeoutMs?: number;
      notify?: boolean;
    }
  /**
   * Asks the user for a value in the workspace, and writes it to `file` there: as `name`'s value in
   * that dotenv file, or as the whole file without `name`.
   */
  | {
      type: 'secret.ask';
      name?: string;
      file: string;
      reason?: string;
      timeoutMs?: number;
    }
  | {
      type: 'desktop.open';
      vncPort: number;
      url?: string;
      viewer?: VirtualDesktopViewer;
      vncPassword?: string;
      vncPorts?: number[];
      /** What the desktop is named after: the app's command, shortened. */
      app?: string;
    };

type AgentLaunchOperation = Extract<KomlaOperation, { type: 'agent.launch' }>;

function isScratchWorkspace(workspace: KomlaOperationWorkspace | undefined): boolean {
  return Boolean(
    workspace?.scratch || (workspace?.backend?.kind === 'ssh' && workspace.backend.scratch)
  );
}

function isScratchSelector(selector: string): boolean {
  return selector.trim().toLowerCase() === 'scratch';
}

function refuseScratchBranchOptions(operation: AgentLaunchOperation): void {
  if (operation.branch !== undefined || operation.fromCurrentBranch === true) {
    throw new KomlaOperationError(
      'INVALID_AGENT_DESTINATION_OPTIONS',
      'A Scratch workspace has no Git repository, so it takes no branch options.',
      400
    );
  }
}

/**
 * An SSH host only starts new branches, and finds a name it already has only after the launch
 * answered, where the agent never sees the failure, so a taken name gets a number on its end.
 */
function withTakenSshBranchNumbered(params: CreateWorkspaceParams): CreateWorkspaceParams {
  const onSshHost = params.environment?.kind === 'ssh' || params.location?.kind === 'ssh';
  return params.branchName && onSshHost ? { ...params, autoResolveBranchConflicts: true } : params;
}

/**
 * The new workspace's branch and folder, once settled: a branch that may yet get a number, and
 * the folder named for it, are left for the workspace to report.
 */
function settledBranch(
  created: KomlaOperationWorkspace,
  params: CreateWorkspaceParams
): { branch?: string; path?: string } {
  if (isProvisioning(created) && params.autoResolveBranchConflicts) return {};
  return {
    ...(created.workingDirectory ? { path: created.workingDirectory } : {}),
    ...(created.branchName ? { branch: created.branchName } : {}),
  };
}

function currentBranchUnavailable(): KomlaOperationError {
  return new KomlaOperationError(
    'CURRENT_BRANCH_UNAVAILABLE',
    'Starting from the current branch needs a call from a workspace in the same Git project.',
    400
  );
}

/** A draft fills in New Workspace, which starts workspaces and has no field for the rest. */
function refuseUndraftableOptions(operation: AgentLaunchOperation): void {
  if (operation.destination !== 'workspace') {
    throw new KomlaOperationError(
      'INVALID_DRAFT_OPTIONS',
      'Only a workspace launch can be a draft; a tab starts at once.',
      400
    );
  }
  const unsupported = (['name', 'description', 'branch', 'effort'] as const).filter(
    (field) => operation[field] !== undefined
  );
  if (unsupported.length) {
    throw new KomlaOperationError(
      'INVALID_DRAFT_OPTIONS',
      `A draft fills in the prompt, project, agent, mode and starting branch; New Workspace has no ${unsupported.join(', ')} to fill in.`,
      400,
      { fields: unsupported }
    );
  }
}

export type AgentLaunchResult = KomlaOperationResults['agent.launch'];

type AgentLaunchSelection = NonNullable<AgentLaunchResult['agent']>;

export type KomlaOperationResult<T extends KomlaOperation['type']> = KomlaOperationResults[T];

type AgentSelection = {
  preset?: AgentPreset;
  mode?: AgentPreset['launchModes'][number];
  effort?: ReasoningLevel;
  /** True when the mode is allowed without asking only on an isolated SSH host and must ask here. */
  modeRequiresApproval?: boolean;
};

export class KomlaOperationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
    readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'KomlaOperationError';
  }
}

/** Why an SSH-only caller can't start a workspace here, pointing at whichever setting keeps it. */
function sshHostsOnlyMessage(project: KomlaOperationProject | undefined): string {
  const where =
    project?.agentLaunchEnvironment?.kind === 'local'
      ? `${project.name}'s settings`
      : 'Settings → Agents';
  return `Agents start new workspaces on this computer, and this caller may start workspaces only on SSH hosts. Pick an SSH host under Where agents here start workspaces in ${where}.`;
}

/**
 * A launch from a command names its own agent and carries its prompt, so it takes none of the
 * options that pick or start an agent preset.
 */
function refuseCommandLaunchOptions(operation: AgentLaunchOperation): void {
  if (!operation.command) return;
  const named = (['preset', 'mode', 'effort', 'prompt', 'draft'] as const).filter(
    (option) => operation[option] !== undefined
  );
  if (named.length === 0) return;
  throw new KomlaOperationError(
    'INVALID_AGENT_COMMAND_OPTIONS',
    `A launch from a command starts the agent it names with the arguments it gives, so it takes no ${named.join(', ')}. Put the agent's options and prompt in the command.`,
    400
  );
}

/** Whether two launches start the same agent in the same mode at the same effort. */
function sameSelection(a: AgentSelection, b: AgentSelection): boolean {
  return (
    a.preset?.id === b.preset?.id && a.mode?.id === b.mode?.id && a.effort?.id === b.effort?.id
  );
}

/** The calling workspace a new one shares a repository with: none on another machine than `host`. */
function sharedSource(
  caller: KomlaOperationWorkspace | undefined,
  host: DesiredWorkspaceEnvironment | undefined
): KomlaOperationWorkspace | undefined {
  if (!caller || !host) return caller;
  return sameMachine(host, machineOf(caller)) ? caller : undefined;
}

/** The machine a workspace runs on. */
function machineOf(workspace: KomlaOperationWorkspace): DesiredWorkspaceEnvironment {
  return workspace.backend?.kind === 'ssh'
    ? { kind: 'ssh', hostId: workspace.backend.hostId }
    : { kind: 'local' };
}

/** The machine a terminal runs on; a `local-copy` terminal in an SSH workspace runs locally. */
function terminalMachine(
  workspace: KomlaOperationWorkspace,
  terminal: { executionLocation?: string }
): DesiredWorkspaceEnvironment {
  return terminal.executionLocation === 'local-copy' ? { kind: 'local' } : machineOf(workspace);
}

function sameMachine(a: DesiredWorkspaceEnvironment, b: DesiredWorkspaceEnvironment): boolean {
  return a.kind === 'local' ? b.kind === 'local' : b.kind === 'ssh' && a.hostId === b.hostId;
}

interface HostAddress {
  user?: string;
  hostname: string;
  port?: number;
}

/** user@hostname[:port], or ssh://user@hostname[:port], as `--host` may name an SSH host. */
export function parseHostAddress(text: string): HostAddress | undefined {
  const match =
    /^(?:ssh:\/\/)?(?:([^@\s/:]+)@)?(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?\/?$/.exec(
      text.trim()
    );
  if (!match) return undefined;
  const [, user, host, port] = match;
  const hostname = host.replace(/^\[|\]$/g, '');
  // A bare word is a name; only a dotted name, an address or a user@ form is an address.
  if (!user && !port && !/[.:]/.test(hostname)) return undefined;
  const portNumber = port ? Number(port) : undefined;
  if (portNumber !== undefined && (portNumber < 1 || portNumber > 65535)) return undefined;
  return {
    ...(user ? { user } : {}),
    hostname,
    ...(portNumber ? { port: portNumber } : {}),
  };
}

function matchesHostAddress(
  host: Pick<SshHost, 'hostname' | 'user' | 'port'>,
  address: HostAddress
): boolean {
  return (
    host.hostname.toLowerCase() === address.hostname.toLowerCase() &&
    // A saved host with no user logs in as ~/.ssh/config or the local account says, so any user.
    (address.user === undefined || host.user === undefined || host.user === address.user) &&
    (address.port === undefined || (host.port ?? 22) === address.port)
  );
}

export class KomlaOperationService {
  private readonly pendingTrashes = new Map<string, Promise<void>>();
  /** The machine each workspace waits to move to, as the caller's answer named it. */
  private readonly pendingMoves = new Map<string, string>();
  /**
   * The progress each workspace shows from `komla tag --spinner`, by its id: a later tag or bare
   * untag replaces it, as it replaced the spinning tag before progress had its own operation.
   */
  private readonly spinnerProgress = new Map<string, string>();

  /**
   * The senders ('' for one outside any terminal) the user allowed to message each terminal, as
   * `komla send` first does, by the terminal's id. Forgotten when either terminal exits or starts
   * another program, since a pane's id outlives its program.
   */
  private readonly allowedTerminalSenders = new Map<string, Set<string>>();
  /** How many times each terminal has exited or started another program, once watched. */
  private readonly terminalEpochs = new Map<string, number>();
  /** Set at the first prompt, since nothing needs to watch terminals before. */
  private watchingTerminals = false;

  constructor(private readonly dependencies: KomlaOperationDependencies) {}

  async execute<T extends KomlaOperation>(
    context: KomlaOperationContext,
    operation: T
  ): Promise<KomlaOperationResult<T['type']>> {
    return this.dispatch(context, operation) as Promise<KomlaOperationResult<T['type']>>;
  }

  private async dispatch(
    context: KomlaOperationContext,
    operation: KomlaOperation
  ): Promise<KomlaOperationResults[KomlaOperation['type']]> {
    for (const capability of komlaOperationCapabilities(operation)) {
      this.requireCapability(capability);
    }
    switch (operation.type) {
      case 'context.get':
        return this.getContext(context);
      case 'agent.presets':
        return this.getAgentPresets(context, operation.includeInactive === true, operation.project);
      case 'agent.launch':
        return this.launchAgent(context, operation);
      case 'workspace.list':
        return this.listWorkspaces(context, operation.includeTrashed === true, operation.project);
      case 'tag.list':
        return this.listTags();
      case 'project.list':
        return this.listProjects(context);
      case 'workspace.title':
        return this.setWorkspaceTitle(context, operation);
      case 'workspace.snooze':
        return this.snoozeWorkspace(context, operation);
      case 'workspace.wake':
        return this.wakeWorkspace(context);
      case 'workspace.tag':
        return this.tagWorkspace(context, operation);
      case 'workspace.progress':
        return this.showProgress(context, operation);
      case 'workspace.mark':
        return this.markWorkspace(context, operation);
      case 'workspace.trash':
        return this.trashWorkspace(context);
      case 'workspace.delete':
        return this.deleteWorkspace(context);
      case 'workspace.move':
        return this.moveWorkspace(context, operation.host);
      case 'workspace.notify':
        return this.notifyWorkspace(context, operation);
      case 'workspace.link':
        return this.linkWorkspaces(context, operation.workspaceIds);
      case 'workspace.unlink':
        return this.unlinkWorkspaces(context, operation.workspaceIds);
      case 'folder.open':
        return this.openFolder(context, operation.path);
      case 'status.set':
        return this.setStatusItem(context, operation);
      case 'status.clear':
        return this.clearStatusItems(context, operation.id);
      case 'status.refresh':
        return this.refreshStatusCommand(context, operation.id);
      case 'preview.open':
        return operation.open
          ? this.openPreview(context, operation.url)
          : this.offerPreview(context, operation.url);
      case 'desktop.open':
        return this.openDesktop(context, operation);
      case 'terminal.schedule':
        return this.scheduleReminder(context, operation);
      case 'terminal.list':
        return this.listTerminals(context);
      case 'terminal.read':
        return this.readTerminal(context, operation);
      case 'terminal.send':
        return this.sendToTerminal(context, operation);
      case 'terminal.wait':
        return this.waitForTerminal(context, operation);
      case 'terminal.run':
        return this.runInTerminal(context, operation);
      case 'secret.ask':
        return this.askForSecret(context, operation);
    }
  }

  /**
   * Lists a virtual desktop from `komla desktop run` under the workspace's globe button, and
   * opens it right away where `viewer` asks: in the app this computer opens vnc:// links with
   * (`--app`), or through noVNC at `url` in Komla's browser (`--browser`). Without a VNC app,
   * `--app` falls back to Komla's browser. While no window shows the workspace, `--app` waits
   * for one to, so another workspace's agent doesn't open a window over the user's work. Without
   * `viewer`, the workspace asks the user where to open it once a window shows it.
   */
  private async openDesktop(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'desktop.open' }>
  ): Promise<KomlaOperationResults['desktop.open']> {
    const workspace = this.requireWorkspace(context);
    const vncApp = this.dependencies.getVncAppName() || undefined;
    const viewer =
      operation.viewer === 'vnc-app' && !vncApp && operation.url !== undefined
        ? 'preview'
        : operation.viewer;
    if (!vncApp && (viewer === 'vnc-app' || (!viewer && operation.url === undefined))) {
      throw new KomlaOperationError(
        'DESKTOP_VIEWER_UNAVAILABLE',
        viewer === 'vnc-app'
          ? 'This computer has no app that opens vnc:// links, such as Screen Sharing on macOS.'
          : 'This computer has no app that opens vnc:// links, such as Screen Sharing on macOS. Install novnc and websockify on the host to show the desktop in Komla’s browser preview.',
        400
      );
    }
    if (viewer === 'preview' && operation.url === undefined) {
      throw new KomlaOperationError(
        'DESKTOP_VIEWER_UNAVAILABLE',
        vncApp
          ? `Install novnc and websockify on the host to show the desktop in Komla’s browser preview, or use --app to show it in ${vncApp}.`
          : 'Install novnc and websockify on the host to show the desktop in Komla’s browser preview.',
        400
      );
    }
    // Saved before it opens, so the globe button can show it again should opening fail.
    const desktop = this.rememberDesktop(workspace, operation, vncApp);
    const shown = { workspaceId: workspace.id, ...(vncApp ? { vncApp } : {}) };
    if (viewer === 'vnc-app') {
      return { desktop: { ...shown, ...(await this.showInVncApp(workspace, operation, desktop)) } };
    }
    if (viewer === 'preview') {
      this.openPreview(context, operation.url);
      return { desktop: { ...shown, viewer: 'preview' } };
    }
    this.dependencies.publish(IPC.VIRTUAL_DESKTOP_STARTED, {
      workspaceId: workspace.id,
      desktop,
    } satisfies VirtualDesktopStartedEvent);
    return { desktop: shown };
  }

  /**
   * Opens the desktop in the VNC app for `--app`, or, while no window shows the workspace, has the
   * workspace open it there once one does.
   */
  private async showInVncApp(
    workspace: KomlaOperationWorkspace,
    operation: Extract<KomlaOperation, { type: 'desktop.open' }>,
    desktop: WorkspaceVirtualDesktop
  ): Promise<{ viewer: 'vnc-app'; opensWhenShown?: true }> {
    if (!this.dependencies.isWorkspaceShown(workspace.id)) {
      this.dependencies.publish(IPC.VIRTUAL_DESKTOP_STARTED, {
        workspaceId: workspace.id,
        desktop,
        opensIn: 'vnc-app',
      } satisfies VirtualDesktopStartedEvent);
      return { viewer: 'vnc-app', opensWhenShown: true };
    }
    try {
      await this.dependencies.openInVncApp(
        workspace,
        operation.vncPort,
        operation.vncPassword,
        operation.vncPorts
      );
    } catch (error) {
      throw new KomlaOperationError(
        'DESKTOP_VIEWER_FAILED',
        `Couldn’t open the desktop in ${desktop.vncApp}: ${error instanceof Error ? error.message : String(error)}`,
        502
      );
    }
    return { viewer: 'vnc-app' };
  }

  /**
   * Lists the desktop first among the workspace's, with this computer's `vncApp` if it has one,
   * so the globe button can open it; and forgets the desktops `vncPorts` says stopped on that
   * machine, in every workspace there: a stopped desktop's display may already serve another.
   * Returns the desktop as saved.
   */
  private rememberDesktop(
    workspace: KomlaOperationWorkspace,
    operation: Extract<KomlaOperation, { type: 'desktop.open' }>,
    vncApp: string | undefined
  ): WorkspaceVirtualDesktop {
    const { vncPort, vncPassword, url, app, vncPorts } = operation;
    const replaced = (desktop: WorkspaceVirtualDesktop): boolean =>
      desktop.vncPort === vncPort || vncPorts?.includes(desktop.vncPort) === false;
    const onSameMachine = (other: KomlaOperationWorkspace): boolean =>
      other.backend?.kind === 'ssh'
        ? workspace.backend?.kind === 'ssh' && other.backend.hostId === workspace.backend.hostId
        : workspace.backend?.kind !== 'ssh';
    const save = (id: string, desktops: WorkspaceVirtualDesktop[]): void =>
      this.updateAndPublish(id, { virtualDesktops: desktops.length > 0 ? desktops : undefined });
    for (const other of this.dependencies.listWorkspaces()) {
      const desktops = other.virtualDesktops ?? [];
      if (other.id === workspace.id || !onSameMachine(other) || !desktops.some(replaced)) continue;
      save(
        other.id,
        desktops.filter((desktop) => !replaced(desktop))
      );
    }
    const desktop: WorkspaceVirtualDesktop = {
      vncPort,
      shownAt: Date.now(),
      ...(vncPassword !== undefined ? { vncPassword } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(app !== undefined ? { app } : {}),
      ...(vncApp ? { vncApp } : {}),
    };
    save(workspace.id, [
      desktop,
      ...(workspace.virtualDesktops ?? []).filter((saved) => !replaced(saved)),
    ]);
    return desktop;
  }

  /**
   * Opens a page in the workspace's browser, in the window that shows the workspace: in a new tab
   * of a browser pane it has, else in a browser in a tab of its own. Without a URL, the browser
   * shows as it is, or opens on a blank tab that finds the workspace's server.
   */
  private openPreview(
    context: KomlaOperationContext,
    url?: string
  ): KomlaOperationResults['preview.open'] {
    const workspace = this.requirePreviewWorkspace(context, url);
    this.dependencies.publish(IPC.WORKSPACE_OPEN_DEV_PREVIEW, {
      workspaceId: workspace.id,
      ...(url !== undefined ? { url, urlExecutionLocation: 'workspace' } : {}),
    });
    return {
      preview: {
        workspaceId: workspace.id,
        ...(url !== undefined ? { url } : {}),
        opened: true,
      },
    };
  }

  /**
   * Offers a page in the window that shows the workspace, without opening it: a toast opens it in
   * the default browser or Komla's, and a dot on the globe button marks it until the user looks.
   */
  private offerPreview(
    context: KomlaOperationContext,
    url?: string
  ): KomlaOperationResults['preview.open'] {
    const workspace = this.requirePreviewWorkspace(context, url);
    if (url === undefined) {
      throw new KomlaOperationError(
        'PREVIEW_URL_REQUIRED',
        "A preview needs the page's URL, unless it opens Komla's browser (komla preview --open, or open in the MCP tool).",
        400
      );
    }
    this.dependencies.publish(IPC.WORKSPACE_OPEN_DEV_PREVIEW, {
      workspaceId: workspace.id,
      url,
      urlExecutionLocation: 'workspace',
      offer: true,
    });
    return { preview: { workspaceId: workspace.id, url, opened: false } };
  }

  private requirePreviewWorkspace(
    context: KomlaOperationContext,
    url?: string
  ): KomlaOperationWorkspace {
    this.requireCapability('preview.open');
    const workspace = this.requireWorkspace(context);
    if (url !== undefined && !isBrowserUrl(url)) {
      throw new KomlaOperationError(
        'INVALID_PREVIEW_URL',
        'Preview URLs must be HTTP or HTTPS URLs.',
        400
      );
    }
    return workspace;
  }

  private setWorkspaceTitle(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'workspace.title' }>
  ): KomlaOperationResults['workspace.title'] {
    const workspace = this.requireWorkspace(context);
    const updated = this.dependencies.updateWorkspace(workspace.id, {
      customName: operation.title,
      ...(operation.description !== undefined ? { customDescription: operation.description } : {}),
    });
    if (!updated) {
      throw new KomlaOperationError(
        'WORKSPACE_NOT_FOUND',
        'The current Komla workspace no longer exists.',
        404
      );
    }
    this.dependencies.publish(IPC.WORKSPACE_UPDATED, updated);
    return {
      workspace: {
        id: workspace.id,
        title: operation.title,
        ...(operation.description !== undefined ? { description: operation.description } : {}),
      },
    };
  }

  private snoozeWorkspace(
    context: KomlaOperationContext,
    { until: input, untilNotified }: { until?: string; untilNotified?: boolean }
  ): KomlaOperationResults['workspace.snooze'] {
    const workspace = this.requireWorkspace(context);
    // It would wake again at once, as an agent asking for the user wakes a snoozed workspace.
    if (isWorkspaceAttentionActionable(workspace.attention)) {
      throw new KomlaOperationError(
        'WORKSPACE_NEEDS_ATTENTION',
        'An agent in this workspace is waiting for input or failed, so it stays in sight.',
        409
      );
    }
    const now = new Date();
    // A relative snooze queued on an SSH host counts from when the agent asked.
    const asked = new Date(Math.min(context.requestedAt ?? now.getTime(), now.getTime()));
    if (input === undefined) {
      if (!untilNotified) {
        throw new KomlaOperationError('INVALID_SNOOZE_TIME', 'Say when the snooze ends.', 400);
      }
      this.updateAndPublish(workspace.id, {
        snoozedUntil: undefined,
        wakesOnNotification: true,
        unread: undefined,
      });
      return { snooze: { workspaceId: workspace.id, untilNotified: true } };
    }
    const until = parseSnoozeUntil(input, asked);
    if (until === undefined) {
      throw new KomlaOperationError(
        'INVALID_SNOOZE_TIME',
        `Can't read "${input}". Snooze for a duration such as 30m, 2h or 1d, until a time such as 17:30, or until a date and time such as 2026-10-21 09:00.`,
        400
      );
    }
    if (until <= now.getTime()) {
      throw new KomlaOperationError('INVALID_SNOOZE_TIME', `${input} has already passed.`, 400);
    }
    if (until - now.getTime() > MAX_SNOOZE_MS) {
      throw new KomlaOperationError('INVALID_SNOOZE_TIME', 'Snooze for at most a year.', 400);
    }
    this.updateAndPublish(workspace.id, {
      snoozedUntil: until,
      wakesOnNotification: untilNotified ? true : undefined,
      unread: undefined,
    });
    const untilText = new Date(until).toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    return {
      snooze: {
        workspaceId: workspace.id,
        until,
        untilText,
        ...(untilNotified ? { untilNotified: true } : {}),
      },
    };
  }

  /** Ends a snooze now, marking the workspace Woke as a snooze that runs out does. */
  private wakeWorkspace(context: KomlaOperationContext): KomlaOperationResults['workspace.wake'] {
    const workspace = this.requireWorkspace(context);
    if (!isWorkspaceSnoozed(workspace)) {
      return { snooze: { workspaceId: workspace.id, woke: false } };
    }
    this.updateAndPublish(workspace.id, wokenMarks(Date.now()));
    return { snooze: { workspaceId: workspace.id, woke: true } };
  }

  /**
   * Tags the current workspace, as its Tag menu does. A tag the user hasn't made shows as a new
   * tag would; agents don't change the user's list of tags.
   */
  private tagWorkspace(
    context: KomlaOperationContext,
    {
      tag: input,
      tooltip,
      tone,
      icon,
      spinner,
      ifTag,
    }: Extract<KomlaOperation, { type: 'workspace.tag' }>
  ): KomlaOperationResults['workspace.tag'] {
    const workspace = this.requireWorkspace(context);
    const name = input === undefined ? undefined : normalizeWorkspaceTagName(input);
    if (input !== undefined && !name) {
      throw new KomlaOperationError('INVALID_TAG', 'Name the tag.', 400);
    }
    const unchangedTag = { workspaceId: workspace.id, tag: workspace.tag ?? null, changed: false };
    // `ifTag` names the tag or the progress, as the card shows either in one place: a script from
    // before progress had its own operation showed it as a spinning tag.
    const progressNamed = ifTag !== undefined && showsWorkspaceProgress(workspace, ifTag);
    const tagNamed =
      ifTag !== undefined &&
      workspace.tag !== undefined &&
      workspaceTagKey(workspace.tag) === workspaceTagKey(ifTag);
    // A spinner is progress, which leaves the tag and the user's list be.
    if (name && spinner) {
      if (ifTag !== undefined && !progressNamed && !tagNamed) {
        return { tag: unchangedTag, progress: this.unchangedProgress(workspace) };
      }
      const progress = this.applyProgress(workspace, { label: name, tone, tooltip });
      this.spinnerProgress.set(workspace.id, workspaceTagKey(name));
      return { tag: unchangedTag, progress };
    }
    const replacesProgress =
      progressNamed || (ifTag === undefined && this.showsSpinnerProgress(workspace));
    const clearedProgress = { workspaceId: workspace.id, label: null, changed: true };
    // `untag` takes off progress a spinner showed, and a tag of that name with it.
    if (!name && replacesProgress) {
      this.updateAndPublish(workspace.id, {
        markers: withoutWorkspaceMarker(workspace.markers, PROGRESS_MARKER_KEY),
        ...(tagNamed && { tag: undefined, tagSource: undefined }),
      });
      this.spinnerProgress.delete(workspace.id);
      return {
        tag: tagNamed ? { workspaceId: workspace.id, tag: null, changed: true } : unchangedTag,
        progress: clearedProgress,
      };
    }
    // A script that finished late leaves alone a tag put on since.
    if (ifTag !== undefined && !tagNamed && !progressNamed) return { tag: unchangedTag };
    if (!name) {
      this.updateAndPublish(workspace.id, { tag: undefined, tagSource: undefined });
      return { tag: { workspaceId: workspace.id, tag: null, changed: true } };
    }
    const tags = this.dependencies.workspaceTags();
    const existing = findWorkspaceTag(tags, name);
    if (!existing) {
      if (tags.length >= MAX_WORKSPACE_TAGS) {
        throw new KomlaOperationError(
          'TAG_LIST_FULL',
          `Komla has ${MAX_WORKSPACE_TAGS} tags already, so it can't add ${name}. Use a tag it has, or ask the user to delete one in Settings.`,
          409
        );
      }
      this.dependencies.saveWorkspaceTags(
        withWorkspaceTag(tags, name, {
          tone: tone ?? 'neutral',
          ...(icon !== undefined && { icon }),
        })
      );
    }
    const tag = existing?.name ?? name;
    // A tag replaces a spinner's progress, as it replaced a spinning tag.
    this.updateAndPublish(workspace.id, {
      tag,
      tagSource: undefined,
      tagTooltip: tooltip,
      ...(replacesProgress && {
        markers: withoutWorkspaceMarker(workspace.markers, PROGRESS_MARKER_KEY),
      }),
    });
    if (replacesProgress) this.spinnerProgress.delete(workspace.id);
    return {
      tag: { workspaceId: workspace.id, tag, changed: true, added: !existing },
      ...(replacesProgress && { progress: clearedProgress }),
    };
  }

  private showProgress(
    context: KomlaOperationContext,
    {
      label: input,
      tooltip,
      tone,
      ifLabel,
    }: Extract<KomlaOperation, { type: 'workspace.progress' }>
  ): KomlaOperationResults['workspace.progress'] {
    const workspace = this.requireWorkspace(context);
    const label = input === undefined ? undefined : normalizeWorkspaceMarkerLabel(input);
    if (input !== undefined && !label) {
      throw new KomlaOperationError('INVALID_PROGRESS', 'Name the progress.', 400);
    }
    // Without a label it clears the progress, which a tone or tooltip meant for it would hide.
    if (!label && (tone !== undefined || tooltip !== undefined)) {
      throw new KomlaOperationError(
        'INVALID_PROGRESS',
        'Name the progress the tone or tooltip is for.',
        400
      );
    }
    // A script that finished late leaves alone progress another one shows since.
    if (ifLabel !== undefined && !showsWorkspaceProgress(workspace, ifLabel)) {
      return { progress: this.unchangedProgress(workspace) };
    }
    const progress = this.applyProgress(workspace, { label, tone, tooltip });
    this.spinnerProgress.delete(workspace.id);
    return { progress };
  }

  /** Shows this progress on the workspace, or takes its progress off without a label. */
  private applyProgress(
    workspace: KomlaOperationWorkspace,
    { label, tone, tooltip }: { label?: string; tone?: WorkspaceTagTone; tooltip?: string }
  ): ProgressResult {
    const { label: shown } = this.applyMarker(
      workspace,
      PROGRESS_MARKER_KEY,
      label ? { label, tone, tooltip, spinner: true } : undefined
    );
    // Cleared even when none showed, as `komla progress --clear` always said: false means `ifLabel`.
    return { workspaceId: workspace.id, label: shown, changed: true };
  }

  private markWorkspace(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'workspace.mark' }>
  ): KomlaOperationResults['workspace.mark'] {
    const workspace = this.requireWorkspace(context);
    // A key left out never means every marker: a script asks for that by name.
    if (operation.all) return this.clearMarkers(workspace, operation);
    const { key, label: input, tooltip, tone, link, spinner, ifLabel } = operation;
    if (key === undefined) {
      throw new KomlaOperationError(
        'INVALID_MARKER',
        "Name the marker's key, or take every marker off with `all`.",
        400
      );
    }
    const label = input === undefined ? undefined : normalizeWorkspaceMarkerLabel(input);
    if (input !== undefined && !label) {
      throw new KomlaOperationError('INVALID_MARKER', 'Name the marker.', 400);
    }
    checkMarkerLook(label, operation);
    // Progress is work under way, which ends with Komla: a marker that stays takes another key.
    if (key === PROGRESS_MARKER_KEY && label && !spinner) {
      throw new KomlaOperationError(
        'INVALID_MARKER',
        'The progress marker shows work under way: add `spinner`, as `komla progress` does, or use another key.',
        400
      );
    }
    const current = findWorkspaceMarker(workspace, key);
    // A script that finished late leaves alone a marker another run put on since.
    if (ifLabel !== undefined && !markerShows(current, ifLabel)) {
      return {
        marker: { workspaceId: workspace.id, key, label: current?.label ?? null, changed: false },
      };
    }
    // As `komla progress` does, so a later tag leaves alone progress `komla tag --spinner` didn't show.
    if (key === PROGRESS_MARKER_KEY) this.spinnerProgress.delete(workspace.id);
    return {
      marker: this.applyMarker(
        workspace,
        key,
        label ? { label, tone, tooltip, link, spinner } : undefined
      ),
    };
  }

  /** Takes every marker off, as `komla unmark --all` asks. */
  private clearMarkers(
    workspace: KomlaOperationWorkspace,
    {
      key,
      label,
      tooltip,
      tone,
      link,
      spinner,
      ifLabel,
    }: Extract<KomlaOperation, { type: 'workspace.mark' }>
  ): KomlaOperationResults['workspace.mark'] {
    // `spinner: false`, as a client that sends its defaults does, asks for no look.
    const others = [key, label, tooltip, tone, link, ifLabel].some((value) => value !== undefined);
    if (others || spinner) {
      throw new KomlaOperationError(
        'INVALID_MARKER',
        '`all` takes every marker off, so it takes no key, label or look.',
        400
      );
    }
    const keys = (workspace.markers ?? []).map((marker) => marker.key);
    if (keys.length > 0) this.updateAndPublish(workspace.id, { markers: undefined });
    this.spinnerProgress.delete(workspace.id);
    return { cleared: { workspaceId: workspace.id, keys } };
  }

  /** Shows the marker under this key, or takes it off without a label. */
  private applyMarker(
    workspace: KomlaOperationWorkspace,
    key: string,
    shown:
      | {
          label: string;
          tone?: WorkspaceTagTone;
          tooltip?: string;
          link?: string;
          spinner?: boolean;
        }
      | undefined
  ): MarkerResult {
    if (!shown) {
      const shownBefore = findWorkspaceMarker(workspace, key) !== undefined;
      if (shownBefore) {
        this.updateAndPublish(workspace.id, {
          markers: withoutWorkspaceMarker(workspace.markers, key),
        });
      }
      return { workspaceId: workspace.id, key, label: null, changed: shownBefore };
    }
    const { label, tone, tooltip, link, spinner } = shown;
    // Progress has its own place, so `komla progress` shows whatever other scripts marked.
    const others = (workspace.markers ?? []).filter((marker) => marker.key !== PROGRESS_MARKER_KEY);
    if (
      key !== PROGRESS_MARKER_KEY &&
      !findWorkspaceMarker(workspace, key) &&
      others.length >= MAX_WORKSPACE_MARKERS
    ) {
      throw new KomlaOperationError(
        'MARKERS_FULL',
        `The workspace shows ${MAX_WORKSPACE_MARKERS} markers already, so it can't add ${key}. Take one off with \`komla unmark\`, or replace one under its key.`,
        409
      );
    }
    const marker: WorkspaceMarker = {
      key,
      label,
      tone: tone ?? 'neutral',
      ...(tooltip && { tooltip }),
      ...(link && { link }),
      ...(spinner && { spinner: true as const }),
    };
    this.updateAndPublish(workspace.id, {
      markers: withWorkspaceMarker(workspace.markers, marker),
    });
    return { workspaceId: workspace.id, key, label, changed: true };
  }

  /** Whether the workspace still shows the progress `komla tag --spinner` put on it. */
  private showsSpinnerProgress(workspace: KomlaOperationWorkspace): boolean {
    const label = this.spinnerProgress.get(workspace.id);
    return label !== undefined && showsWorkspaceProgress(workspace, label);
  }

  private unchangedProgress(workspace: KomlaOperationWorkspace): ProgressResult {
    return {
      workspaceId: workspace.id,
      label: workspaceProgress(workspace)?.label ?? null,
      changed: false,
    };
  }

  /** A shared Codex server can lose the terminal environment. Only a unique live
   * prompt in the already resolved workspace identifies its caller. */
  private workspaceCaller(
    context: KomlaOperationContext,
    workspace: KomlaOperationWorkspace
  ): string | undefined {
    const caller = context.targeted ? callerTerminal(context) : context.terminalId;
    const { codexThreadId } = context;
    if (caller || !codexThreadId) return caller;
    const matches = workspace.terminals?.filter(
      (terminal) =>
        terminal.agentActive &&
        this.dependencies.hasCodexTurn?.(workspace.id, terminal.id, codexThreadId)
    );
    return matches?.length === 1 ? matches[0].id : undefined;
  }

  private async trashWorkspace(
    context: KomlaOperationContext
  ): Promise<KomlaOperationResults['workspace.trash']> {
    const workspace = this.requireWorkspace(context, { forTrash: true });
    if (context.targeted) this.requireInScope(context, workspace);
    const workspaceId = workspace.id;
    if (workspace.status !== 'trashed') {
      let pending = this.pendingTrashes.get(workspaceId);
      if (!pending) {
        pending = this.dependencies.requestTrash(workspaceId).finally(() => {
          this.pendingTrashes.delete(workspaceId);
        });
        this.pendingTrashes.set(workspaceId, pending);
      }
      // The SSH outbox has a five-second delivery deadline. Main owns the move and
      // reports failures to the window even after the companion disconnects.
      if (context.requestedAt !== undefined) {
        void pending.catch(() => {});
        return { trash: { workspaceId, afterTurn: false } };
      }
      await pending;
    }
    return { trash: { workspaceId, afterTurn: false, trashed: true } };
  }

  /** A caller limited to some projects, or to SSH workspaces, can't name one outside them. */
  private requireInScope(context: KomlaOperationContext, workspace: KomlaOperationWorkspace): void {
    const outOfScope =
      (context.allowedProjectIds &&
        !(workspace.projectId && context.allowedProjectIds.includes(workspace.projectId))) ||
      (context.sshOnly && workspace.backend?.kind !== 'ssh');
    if (outOfScope) {
      throw new KomlaOperationError(
        'WORKSPACE_NOT_FOUND',
        `No workspace has the id ${workspace.id}; \`komla workspace list --json\` lists them.`,
        404
      );
    }
  }

  /**
   * Deletes a workspace in the Trash for good. It must be named with `--workspace` and be in the
   * Trash already, so no single command takes a running workspace, or the caller's own, away.
   */
  private async deleteWorkspace(
    context: KomlaOperationContext
  ): Promise<KomlaOperationResults['workspace.delete']> {
    if (!context.targeted) {
      throw new KomlaOperationError(
        'WORKSPACE_TARGET_REQUIRED',
        '`komla trash --permanently` deletes only a workspace already in the Trash, named with --workspace <id>; `komla workspace list --all --json` lists them.',
        400
      );
    }
    const workspace = this.requireWorkspace(context);
    this.requireInScope(context, workspace);
    if (workspace.status !== 'trashed') {
      throw new KomlaOperationError(
        'WORKSPACE_NOT_TRASHED',
        'Only a workspace already in the Trash can be deleted permanently; `komla trash` moves one there first.',
        409
      );
    }
    const deleted = await this.dependencies.deleteTrashedWorkspace(workspace.id);
    if (!deleted) {
      throw new KomlaOperationError(
        'WORKSPACE_NOT_TRASHED',
        'The workspace left the Trash before it could be deleted.',
        409
      );
    }
    return { deleted: { workspaceId: workspace.id, branchDeleted: deleted.branchDeleted } };
  }

  /**
   * Moves the calling workspace to another machine once the calling agent's turn ends, so the
   * conversation it carries ends with the agent's reply. The agent resumes there, told to carry on.
   * An agent on an SSH host asks the user before moving it elsewhere, unless the user already let
   * that host's agents act elsewhere, as for a launch.
   */
  private async moveWorkspace(
    context: KomlaOperationContext,
    host: string
  ): Promise<KomlaOperationResults['workspace.move']> {
    if (context.targeted) {
      throw new KomlaOperationError(
        'WORKSPACE_TARGET_NOT_ALLOWED',
        'Only a workspace itself can move to another machine, so `komla workspace move` takes no --workspace.',
        403
      );
    }
    const workspace = this.requireWorkspace(context);
    const terminalId = this.workspaceCaller(context, workspace);
    const fromHostId = context.sshHostId;
    const target = this.resolveLaunchHost(host, context)!;
    if (context.sshOnly && target.kind !== 'ssh') {
      const project = workspace.projectId
        ? this.dependencies.getProject(workspace.projectId)
        : undefined;
      throw new KomlaOperationError('SSH_HOSTS_ONLY', sshHostsOnlyMessage(project), 403);
    }
    if (target.kind === 'ssh' && !this.dependencies.isSshHostReady(target.hostId)) {
      // A caller on an SSH host learns neither the names of the user's other hosts nor which
      // ones there are, as for a launch.
      if (fromHostId) {
        throw new KomlaOperationError(
          'SSH_HOST_NOT_FOUND',
          'Komla has no SSH host ready by that name. Name one in Settings → SSH Hosts, or local for this computer.',
          404
        );
      }
      throw new KomlaOperationError(
        'SSH_HOST_NOT_READY',
        `${this.sshHostName(target.hostId) ?? target.hostId} isn't set up yet. Finish setting it up in Settings → SSH Hosts, then move again.`,
        409
      );
    }
    this.requireMoveLaunchAllowed(workspace, target);
    const checkMovable = (current: KomlaOperationWorkspace) => {
      const waiting = this.pendingMoves.get(current.id);
      if (waiting !== undefined || this.dependencies.isMovingWorkspace(current.id)) {
        throw new KomlaOperationError(
          'WORKSPACE_MOVE_IN_PROGRESS',
          waiting !== undefined
            ? `This workspace already moves to ${waiting} when this turn ends.`
            : 'This workspace is already moving.',
          409
        );
      }
      const blocker = this.dependencies.moveBlocker(current.id, target);
      if (blocker) throw new KomlaOperationError('WORKSPACE_NOT_MOVABLE', blocker, 409);
      // The move stops every tab and resumes only the caller's conversation.
      const busy = moveTurnBlocker(current, terminalId, false);
      if (busy) throw new KomlaOperationError('WORKSPACE_BUSY', busy, 409);
    };
    checkMovable(workspace);

    const approvedOnce = await this.requireHostMoveApproval(context, workspace, target, () => {
      const current = this.requireWorkspace(context);
      this.requireMoveLaunchAllowed(current, target);
      checkMovable(current);
    });

    const afterTurn = terminalId !== undefined && this.dependencies.isAgentTurnActive(terminalId);
    // A caller on an SSH host gets back the name it gave, never one Komla knows the host by.
    const shown =
      target.kind === 'local'
        ? 'local'
        : fromHostId
          ? host.trim()
          : (this.sshHostName(target.hostId) ?? host.trim());
    this.pendingMoves.set(workspace.id, shown);
    // A turn the user stopped, or that failed or ran on too long, keeps the workspace where it is,
    // as it does from the Trash.
    const start = (turnStopped?: string) => {
      this.pendingMoves.delete(workspace.id);
      if (this.dependencies.isMovingWorkspace(workspace.id)) return;
      const now = this.dependencies.getWorkspace(workspace.id);
      if (!now || (now.status !== undefined && now.status !== 'active')) return;
      if (!turnStopped) {
        if (!isAgentCapabilityEnabled('workspace.move', this.dependencies.getConfig())) {
          turnStopped = 'Moving workspaces from an agent was turned off in Settings.';
        } else if (fromHostId && !approvedOnce) {
          const fromHost = this.dependencies.listSshHosts().find(({ id }) => id === fromHostId);
          if (!isHostLaunchTargetAllowed(fromHost, target)) {
            const targetName =
              target.kind === 'local'
                ? 'this computer'
                : (this.sshHostName(target.hostId) ?? shown);
            turnStopped = `Agents on ${fromHost?.name ?? 'this SSH host'} are no longer allowed to move workspaces to ${targetName}.`;
          }
        }
      }
      if (!turnStopped) {
        try {
          this.requireMoveLaunchAllowed(now, target);
        } catch (error) {
          turnStopped = error instanceof Error ? error.message : String(error);
        }
      }
      // Another tab may have started working while this one finished its turn.
      turnStopped ??= moveTurnBlocker(now, terminalId, afterTurn);
      // The workspace's windows show why a move failed or didn't start.
      void this.dependencies
        .moveWorkspace(workspace.id, target, afterTurn, turnStopped)
        .catch(() => {});
    };
    if (afterTurn && terminalId !== undefined) {
      const limit = setTimeout(() => {
        stopWatching();
        start('Its turn ran longer than 30 minutes.');
      }, MOVE_TURN_LIMIT_MS);
      const stopWatching = this.dependencies.watchAgentTurnEnd(workspace.id, terminalId, (end) => {
        clearTimeout(limit);
        start(end === 'done' ? undefined : 'Its turn was interrupted before it finished.');
      });
    } else {
      setTimeout(start, COMMAND_REPLY_DELAY_MS);
    }
    return { move: { workspaceId: workspace.id, host: shown, afterTurn } };
  }

  /**
   * Asks the user before an agent on an SSH host moves its workspace to another machine, unless
   * they already let that host act on `target`. Returns true when this specific move was approved in
   * the prompt (so a deferred turn-end move still proceeds when the target isn't always allowed).
   */
  private async requireHostMoveApproval(
    context: KomlaOperationContext,
    workspace: KomlaOperationWorkspace,
    target: DesiredWorkspaceEnvironment,
    recheck: () => void
  ): Promise<boolean> {
    const hostId = context.sshHostId;
    if (!hostId || sameMachine(target, { kind: 'ssh', hostId })) return false;
    const fromHost = this.dependencies.listSshHosts().find(({ id }) => id === hostId);
    if (isHostLaunchTargetAllowed(fromHost, target)) return false;
    const targetName =
      target.kind === 'local'
        ? 'this computer'
        : (this.sshHostName(target.hostId) ?? target.hostId);
    const project = workspace.projectId
      ? this.dependencies.getProject(workspace.projectId)
      : undefined;
    const preset = workspace.presetId
      ? this.dependencies.listPresets().find((entry) => entry.id === workspace.presetId)
      : undefined;
    const details = {
      project: project?.name,
      name: workspace.customName ?? workspace.name,
      branch: workspace.branchName,
      agent: preset?.name,
    };
    await this.askForApproval({
      capabilities: komlaOperationCapabilities({ type: 'workspace.move', host: targetName }),
      signal: context.signal,
      timeoutMs: HOST_LAUNCH_APPROVAL_MS,
      ask: (signal) =>
        this.dependencies.approveHostLaunch(
          {
            action: 'move',
            fromHost: { id: hostId, name: fromHost?.name ?? hostId },
            target: targetName,
            callerWorkspaceId: workspace.id,
            ...(callerTerminal(context) ? { callerTerminalId: callerTerminal(context) } : {}),
            ...Object.fromEntries(
              Object.entries(details).filter(([, value]) => value !== undefined)
            ),
          },
          signal
        ),
      refused: (decision) =>
        decision === 'cancel'
          ? new KomlaOperationError(
              'HOST_MOVE_DECLINED',
              `The user declined to let an agent on ${fromHost?.name ?? 'this SSH host'} move its workspace to ${targetName}. Ask them before trying again.`,
              403
            )
          : new KomlaOperationError(
              'HOST_MOVE_UNAPPROVED',
              `The user didn't answer Komla's request to move this workspace to ${targetName}, or no Komla window could show it. Nothing moved.`,
              403
            ),
      recheck,
      allowAlways: () =>
        this.dependencies.allowHostLaunchTarget(hostId, hostLaunchTargetKey(target)),
    });
    return true;
  }

  /**
   * Enforces the same launch-mode, effort-level and custom-command limits as `komla launch` when
   * an agent moves its workspace to `target`, so an agent in a permission-skipping mode on an
   * isolated host cannot carry that mode onto this computer or an unisolated host.
   */
  private requireMoveLaunchAllowed(
    workspace: KomlaOperationWorkspace,
    target: DesiredWorkspaceEnvironment
  ): void {
    if (workspace.agentCommand?.length && !workspace.presetId) {
      throw new KomlaOperationError(
        'AGENT_MODE_REQUIRES_USER',
        'A workspace running a custom agent command can only be moved by the user with Continue on Another Machine.',
        403
      );
    }
    if (!workspace.presetId) return;
    const preset = this.dependencies.listPresets().find((entry) => entry.id === workspace.presetId);
    if (!preset) return;
    const isolated = () =>
      isIsolatedEnvironment(target, { sshHosts: this.dependencies.listSshHosts() });
    if (workspace.launchModeId) {
      const mode = preset.launchModes.find((entry) => entry.id === workspace.launchModeId);
      if (mode) {
        const policy = pinnedAgentLaunchPolicy(
          pinnedAgentLaunch(this.dependencies.getConfig()),
          preset.id,
          mode
        );
        if (!agentsMayLaunch(policy, isolated())) {
          const isolatedOnly = policy === 'isolated';
          throw new KomlaOperationError(
            isolatedOnly ? 'AGENT_MODE_REQUIRES_ISOLATION' : 'AGENT_MODE_REQUIRES_USER',
            isolatedOnly
              ? target.kind === 'ssh'
                ? `Agents may move launch mode "${mode.name}" only onto an SSH host that allows skipping permission prompts. Ask the user to move it with Continue on Another Machine.`
                : `Agents may not move launch mode "${mode.name}" onto this computer. Ask the user to move it with Continue on Another Machine.`
              : `Launch mode "${mode.name}" can only be started by the user. ${letAgentsStartHint(preset)}`,
            403,
            {
              presetId: preset.id,
              modeId: mode.id,
              ...(isolatedOnly ? { environment: target } : {}),
            }
          );
        }
      }
    }
    if (workspace.reasoningLevelId) {
      const effort = preset.reasoningLevels?.find(
        (entry) => entry.id === workspace.reasoningLevelId
      );
      if (effort && skipsPermissionPrompts(effort) && !isolated()) {
        throw isolatedOnlyEffortRefusal(preset, effort, target);
      }
    }
  }

  /**
   * Shows a notification on the workspace as `komla notify <title>` does, on the calling terminal
   * unless the call names another workspace.
   */
  private async notifyWorkspace(
    context: KomlaOperationContext,
    {
      type: _type,
      kind,
      source,
      ...presentation
    }: Extract<KomlaOperation, { type: 'workspace.notify' }>
  ): Promise<KomlaOperationResults['workspace.notify']> {
    if (this.dependencies.getConfig().disableNotificationEndpoint) {
      throw new KomlaOperationError(
        'NOTIFICATIONS_DISABLED',
        'Notifications are turned off in Komla. Ask the user to turn on Hooks endpoint in Settings → Notifications.',
        403
      );
    }
    const workspace = this.requireWorkspace(context);
    const named = context.targeted ? undefined : context.terminalId;
    // A terminal that closed, or is another workspace's, keeps its pane out of it.
    const terminalId =
      named !== undefined && this.dependencies.findWorkspaceByTerminalId(named)?.id === workspace.id
        ? named
        : undefined;
    const cwd = context.targeted
      ? workspace.workingDirectory
      : (context.cwd ?? workspace.workingDirectory);
    await this.dependencies.notify(
      workspace,
      {
        ...(terminalId !== undefined && { terminalId }),
        hasInvalidTerminalId: named !== undefined && terminalId === undefined,
      },
      {
        ...(cwd !== undefined && { cwd }),
        kind: kind ?? 'generic',
        source: source ?? 'agent',
        ...presentation,
      }
    );
    return { notification: { workspaceId: workspace.id, ...(terminalId && { terminalId }) } };
  }

  /**
   * Links the workspace to each of the others as Link Workspaces does: each gets a symlink to the
   * other in its linked-workspaces folder. Komla links local workspaces to local ones and SSH
   * workspaces to others on the same host, once they're ready and out of the Trash.
   */
  private async linkWorkspaces(
    context: KomlaOperationContext,
    workspaceIds: string[]
  ): Promise<KomlaOperationResults['workspace.link']> {
    const workspace = this.requireWorkspace(context);
    const targets = [...new Set(workspaceIds)].map((id) =>
      this.requireLinkTarget(context, workspace, id)
    );
    for (const linked of [workspace, ...targets]) {
      if (
        (linked.status !== undefined && linked.status !== 'active') ||
        isProvisioning(linked) ||
        !linked.workingDirectory
      ) {
        throw new KomlaOperationError(
          'WORKSPACE_NOT_ACTIVE',
          `${linked.id} is in the Trash or still being created, so Komla can’t link it.`,
          409
        );
      }
    }
    const origin = this.workspaceEnvironment(workspace);
    for (const target of targets) {
      const environment = this.workspaceEnvironment(target);
      if (
        environment.kind !== origin.kind ||
        (environment.kind === 'ssh' &&
          origin.kind === 'ssh' &&
          environment.hostId !== origin.hostId)
      ) {
        throw new KomlaOperationError(
          'WORKSPACE_LINK_UNSUPPORTED',
          `${target.id} runs elsewhere: Komla links local workspaces to local ones, and SSH workspaces to others on the same host.`,
          400
        );
      }
    }
    await this.changeLinks(workspace.id, () =>
      this.dependencies.linkWorkspaces(
        workspace.id,
        targets.map((target) => target.id)
      )
    );
    return { links: this.links(workspace.id) };
  }

  /**
   * Unlinks the workspace from each of the others, both ways, even where only one side still
   * records the link. An SSH workspace linked on neither side is left alone, as unlinking it
   * reaches the host; a local one is unlinked anyway, which removes any symlinks left behind.
   */
  private async unlinkWorkspaces(
    context: KomlaOperationContext,
    workspaceIds: string[]
  ): Promise<KomlaOperationResults['workspace.unlink']> {
    const workspace = this.requireWorkspace(context);
    const linked = new Set(workspace.linkedWorkspaceIds);
    const ids = [...new Set(workspaceIds)];
    // A linked workspace may be gone already; any other id has to name a workspace.
    const targets = new Map(
      ids
        .filter((id) => !linked.has(id) || id === workspace.id)
        .map((id) => [id, this.requireLinkTarget(context, workspace, id)])
    );
    const unlinked = ids.filter((id) => {
      const target = targets.get(id);
      return (
        !target ||
        target.backend?.kind !== 'ssh' ||
        target.linkedWorkspaceIds?.includes(workspace.id) === true
      );
    });
    await this.changeLinks(workspace.id, async () => {
      for (const id of unlinked) await this.dependencies.unlinkWorkspace(workspace.id, id);
    });
    return { links: this.links(workspace.id) };
  }

  private requireLinkTarget(
    context: KomlaOperationContext,
    workspace: KomlaOperationWorkspace,
    id: string
  ): KomlaOperationWorkspace {
    if (id === workspace.id) {
      throw new KomlaOperationError('INVALID_LINK', 'A workspace can’t be linked to itself.', 400);
    }
    const target = this.dependencies.getWorkspace(id);
    if (
      !target ||
      (context.sshHostId &&
        (target.backend?.kind !== 'ssh' || target.backend.hostId !== context.sshHostId))
    ) {
      throw new KomlaOperationError(
        'WORKSPACE_NOT_FOUND',
        `No workspace has the id ${id}; \`komla workspace list\` lists them.`,
        404
      );
    }
    return target;
  }

  /**
   * Changes links, then has windows show it, as they do after Link Workspaces. Links change one
   * workspace at a time, so a failure says what the workspace is linked to by then.
   */
  private async changeLinks(workspaceId: string, change: () => Promise<void>): Promise<void> {
    try {
      await change();
    } catch (error) {
      const links = this.links(workspaceId);
      const reason = (error instanceof Error ? error.message : String(error)).trimEnd();
      const linkedTo = links.linkedWorkspaceIds.length
        ? `The workspace is linked to ${links.linkedWorkspaceIds.join(', ')}.`
        : 'The workspace is linked to no others.';
      throw new KomlaOperationError(
        'WORKSPACE_LINK_FAILED',
        !reason ? linkedTo : `${reason}${/[.!?]$/.test(reason) ? '' : '.'} ${linkedTo}`,
        500,
        links
      );
    } finally {
      this.dependencies.publish(IPC.WORKSPACES_CHANGED, undefined);
    }
  }

  private links(workspaceId: string) {
    const linkedWorkspaceIds =
      this.dependencies.getWorkspace(workspaceId)?.linkedWorkspaceIds ?? [];
    return { workspaceId, linkedWorkspaceIds };
  }

  /** Opens a folder on this computer as Open Folder does, in the caller's window when it has one. */
  private openFolder(
    context: KomlaOperationContext,
    path: string
  ): KomlaOperationResults['folder.open'] {
    if (context.sshHostId) {
      throw new KomlaOperationError(
        'UNSUPPORTED_LOCATION',
        'komla open opens folders on this computer; use komla launch --scratch to start a Scratch workspace on this SSH host.',
        400
      );
    }
    if (!isAbsolute(path)) {
      throw new KomlaOperationError('INVALID_PATH', `${path} is not an absolute path.`, 400);
    }
    const workspace = this.resolveWorkspace(context);
    const folder = resolve(path);
    if (!this.dependencies.requestOpenFolder(folder, workspace?.windowId)) {
      throw new KomlaOperationError('FOLDER_NOT_FOUND', `${folder} is not a folder.`, 404);
    }
    return { folder: { path: folder } };
  }

  private updateAndPublish(workspaceId: string, updates: Record<string, unknown>): void {
    const updated = this.dependencies.updateWorkspace(workspaceId, updates);
    if (!updated) {
      throw new KomlaOperationError(
        'WORKSPACE_NOT_FOUND',
        'The current Komla workspace no longer exists.',
        404
      );
    }
    this.dependencies.publish(IPC.WORKSPACE_UPDATED, updated);
  }

  private setStatusItem(
    context: KomlaOperationContext,
    {
      id,
      text: textInput,
      segments: segmentsInput,
      icon: iconInput,
      iconColor,
      tone,
      style,
      color,
      tooltip,
      link,
      popover,
      popoverMarkdown,
    }: Extract<KomlaOperation, { type: 'status.set' }>
  ): KomlaOperationResults['status.set'] {
    const workspace = this.requireWorkspace(context);
    if (textInput === undefined && segmentsInput === undefined) {
      throw new KomlaOperationError(
        'INVALID_STATUS_TEXT',
        'A status item needs text or segments.',
        400
      );
    }
    checkStatusItemClick(link, popover, popoverMarkdown);
    const iconUrl = (icon: string) => {
      const url = statusIconDataUrl(icon);
      if (url) return url;
      throw new KomlaOperationError(
        'INVALID_STATUS_ICON',
        'Status item icons are SVG markup or an image data URL (SVG, PNG, WebP, GIF or JPEG) of at most 32 KB.',
        400
      );
    };
    const icons =
      (segmentsInput?.filter(isStatusIconSegment).length ?? 0) + (iconInput === undefined ? 0 : 1);
    if (icons > MAX_STATUS_ITEM_ICONS) {
      throw new KomlaOperationError(
        'INVALID_STATUS_ICON',
        `A status item shows at most ${MAX_STATUS_ITEM_ICONS} icons, icon included.`,
        400
      );
    }
    const fitted = segmentsInput
      ? statusItemSegmentsText(
          segmentsInput.map((segment) =>
            isStatusIconSegment(segment) ? { ...segment, icon: iconUrl(segment.icon) } : segment
          )
        )
      : statusItemText(textInput ?? '');
    const { text } = fitted;
    if (!text) {
      throw new KomlaOperationError('INVALID_STATUS_TEXT', 'A status item needs text.', 400);
    }
    const segments = iconInput
      ? withLeadingIcon(fitted, iconUrl(iconInput), iconColor)
      : fitted.segments;
    const content = {
      text,
      ...(segments && { segments }),
      ...(tone !== undefined && { tone }),
      ...(style !== undefined && { style }),
      ...(color !== undefined && { color }),
      ...(tooltip !== undefined && { tooltip }),
      ...(link !== undefined && { link }),
      ...(popover !== undefined && { popover }),
      ...(popoverMarkdown !== undefined && { popoverMarkdown }),
    };
    if (!this.dependencies.setStatusItem(workspace.id, id, content)) {
      throw new KomlaOperationError(
        'STATUS_ITEM_LIMIT',
        'This workspace already has as many status items as it can show. Clear one with `komla status clear <id>` first.',
        409
      );
    }
    // The item as set, without the popover's HTML, which the caller sent and has.
    const { popover: _sent, ...shown } = content;
    return { status: { workspaceId: workspace.id, id, ...shown } };
  }

  private clearStatusItems(
    context: KomlaOperationContext,
    id?: string
  ): KomlaOperationResults['status.clear'] {
    const workspace = this.requireWorkspace(context);
    const cleared = this.dependencies.clearStatusItems(workspace.id, id);
    return { status: { workspaceId: workspace.id, ...(id !== undefined && { id }), cleared } };
  }

  private async refreshStatusCommand(
    context: KomlaOperationContext,
    id: string
  ): Promise<KomlaOperationResults['status.refresh']> {
    const workspace = this.requireWorkspace(context);
    const result = await this.dependencies.refreshStatusCommand(workspace.id, id);
    if (!result) {
      throw new KomlaOperationError(
        'STATUS_ITEM_NOT_FOUND',
        `status-items.json has no item ${id} that runs in this workspace. Status items set with \`komla status set\` don't run a command, so set them again instead.`,
        404
      );
    }
    if (result === 'unavailable') {
      throw new KomlaOperationError(
        'WORKSPACE_UNAVAILABLE',
        "This workspace can't run commands right now, as while its SSH host reconnects. Try again once it's connected.",
        409
      );
    }
    return {
      status: {
        workspaceId: workspace.id,
        id,
        refreshed: true,
        ...(result.content && { text: result.content.text }),
        ...(result.error !== undefined && { error: result.error }),
      },
    };
  }

  private async launchAgent(
    context: KomlaOperationContext,
    operation: AgentLaunchOperation
  ): Promise<AgentLaunchResult> {
    if (
      operation.destination === 'tab' &&
      (operation.description !== undefined ||
        operation.branch !== undefined ||
        operation.fromCurrentBranch === true ||
        operation.scratch === true)
    ) {
      throw new KomlaOperationError(
        'INVALID_AGENT_DESTINATION_OPTIONS',
        'Workspace description, branch, and scratch options are only valid for workspace launches.',
        400
      );
    }
    if (operation.scratch && operation.project !== undefined) {
      throw new KomlaOperationError(
        'INVALID_AGENT_DESTINATION_OPTIONS',
        'A Scratch workspace has no project, so leave out --project.',
        400
      );
    }
    if (operation.scratch) refuseScratchBranchOptions(operation);
    refuseCommandLaunchOptions(operation);
    if (operation.host !== undefined && (operation.destination === 'tab' || operation.draft)) {
      throw new KomlaOperationError(
        'INVALID_AGENT_DESTINATION_OPTIONS',
        'A host names where a new workspace starts, so it works only for a workspace launch that starts now, not a tab or a draft.',
        400
      );
    }
    const workspace = this.resolveWorkspace(context);
    if (operation.draft) return this.draftWorkspaceLaunch(context, workspace, operation);
    if (operation.destination === 'tab' && !workspace) {
      this.requireWorkspace(context);
    }
    if (operation.destination === 'workspace') {
      return this.launchAgentInWorkspace(context, workspace, operation);
    }
    if (operation.command) {
      return this.launchCommandTab(workspace!, operation.command, operation.name);
    }
    const tabEnvironment = this.workspaceEnvironment(workspace!);
    const selection = this.resolveAgentSelection(
      workspace,
      operation,
      tabEnvironment,
      operation.prompt
    );
    await this.requireLaunchModeApproval(context, tabEnvironment, {
      destination: 'tab',
      operation,
      targetWorkspaceId: workspace!.id,
      selection,
    });
    const terminal = await this.dependencies.addAgentTab(
      workspace!.id,
      operation.prompt,
      selection.mode?.id,
      selection.preset?.id,
      // The workspace's agent, its mode and the most recent agent stay the user's picks.
      {
        keepWorkspaceAgent: true,
        ...(selection.effort ? { reasoningLevelId: selection.effort.id } : {}),
        ...(operation.name ? { name: operation.name } : {}),
      }
    );
    this.dependencies.publish(IPC.WORKSPACE_AGENT_TAB_ADDED, {
      workspaceId: workspace!.id,
      terminalId: terminal.id,
    });
    return {
      state: 'started',
      destination: { kind: 'tab', workspaceId: workspace!.id, terminalId: terminal.id },
      ...(selection.preset ? { agent: this.agentResult(selection) } : {}),
    };
  }

  private async launchAgentInWorkspace(
    context: KomlaOperationContext,
    workspace: KomlaOperationWorkspace | undefined,
    operation: AgentLaunchOperation
  ): Promise<AgentLaunchResult> {
    const target = this.resolveWorkspaceLaunchTarget(
      context,
      workspace,
      operation.project,
      operation.scratch
    );
    if (target.scratch) refuseScratchBranchOptions(operation);
    if (
      context.allowedProjectIds &&
      (!target.project || !context.allowedProjectIds.includes(target.project.id))
    ) {
      throw new KomlaOperationError(
        'PROJECT_NOT_ALLOWED',
        'This caller may not start workspaces in that project.',
        403,
        { availableProjects: this.visibleProjects(context) }
      );
    }
    const placement = this.workspaceLaunchParams(
      target.project,
      target.workspace,
      operation,
      context.sshHostId,
      this.resolveLaunchHost(operation.host, context),
      target.scratch
    );
    // An agent launch always names where it starts, never New Workspace's last pick.
    const plannedEnvironment = requestedWorkspaceEnvironment(placement) ?? { kind: 'local' };
    if (context.sshOnly && plannedEnvironment.kind !== 'ssh') {
      throw new KomlaOperationError('SSH_HOSTS_ONLY', sshHostsOnlyMessage(target.project), 403);
    }
    const selection = this.launchSelection(target.workspace, operation, plannedEnvironment);
    const params: CreateWorkspaceParams = {
      ...placement,
      presetId: selection.preset?.id,
      launchModeId: selection.mode?.id,
      ...(selection.effort ? { reasoningLevelId: selection.effort.id } : {}),
      ...(operation.command ? { agentCommand: [...operation.command] } : {}),
    };
    // Before Komla checks anything about the project on another machine for the caller.
    const hostApproval = await this.requireHostLaunchApproval(context, plannedEnvironment, {
      operation,
      project: target.project,
      scratch: target.scratch,
      selection,
      // The user's limits on agents may have changed while they decided.
      recheck: () =>
        this.recheckSelection(target.workspace, operation, plannedEnvironment, selection),
    });
    await this.requireLaunchModeApproval(context, plannedEnvironment, {
      destination: 'workspace',
      operation,
      project: target.project,
      scratch: target.scratch,
      selection: hostApproval?.current ?? selection,
    });
    // Persist "Always allow from <host> to <target>" only after both approval gates succeed.
    if (hostApproval?.always && context.sshHostId) {
      this.dependencies.allowHostLaunchTarget(
        context.sshHostId,
        hostLaunchTargetKey(plannedEnvironment)
      );
    }
    if (operation.fromCurrentBranch) {
      params.baseBranch = await this.currentBranchStartPoint(
        target.project,
        this.launchSourceWorkspace(target.project, target.workspace),
        params
      );
    }
    if (context.sshHostId || operation.host) {
      await this.requireRemoteForHost(target.project, params.environment);
    }
    const created = await this.dependencies.createWorkspace(params);
    this.dependencies.publish(IPC.WORKSPACE_CREATED, created);
    return {
      state: isProvisioning(created) ? 'provisioning' : 'started',
      destination: {
        kind: 'workspace',
        workspaceId: created.id,
        ...settledBranch(created, params),
        ...(params.baseBranch ? { branchedFrom: params.baseBranch } : {}),
        ...this.workspaceHost(created),
      },
      ...(selection.preset ? { agent: this.agentResult(selection) } : {}),
    };
  }

  /**
   * Opens New Workspace with the launch filled in, in the calling workspace's window, and starts
   * nothing: the user changes it and starts it, so it needs no confirmation, and agents' limits on
   * which modes they may start don't apply. A draft from outside every workspace opens on no
   * project, for the user to pick one.
   */
  private async draftWorkspaceLaunch(
    context: KomlaOperationContext,
    workspace: KomlaOperationWorkspace | undefined,
    operation: AgentLaunchOperation
  ): Promise<AgentLaunchResult> {
    refuseUndraftableOptions(operation);
    const resolution =
      !workspace && context.cwd
        ? this.dependencies.resolveProjectByCwd(context.cwd, context.sshHostId)
        : undefined;
    const caller = workspace ?? resolution?.sourceWorkspace;
    const target: { project?: KomlaOperationProject; scratch?: true } = operation.scratch
      ? { scratch: true }
      : operation.project
        ? this.resolveProjectOrScratch(operation.project, context)
        : isScratchWorkspace(caller)
          ? { scratch: true }
          : {
              project: caller?.projectId
                ? this.dependencies.getProject(caller.projectId)
                : resolution?.project,
            };
    if (target.scratch) refuseScratchBranchOptions(operation);
    if (
      context.allowedProjectIds &&
      (target.scratch || (target.project && !context.allowedProjectIds.includes(target.project.id)))
    ) {
      throw new KomlaOperationError(
        'PROJECT_NOT_ALLOWED',
        'This caller may not start workspaces in that project.',
        403,
        { availableProjects: this.visibleProjects(context) }
      );
    }
    const project = target.scratch ? undefined : target.project;
    const selection = this.draftAgentSelection(operation);
    const startPoint = operation.fromCurrentBranch
      ? await this.draftStartPoint(project, this.launchSourceWorkspace(project, caller))
      : {};
    const draftSshHostId =
      startPoint.sshHostId ??
      (target.scratch
        ? (context.sshHostId ??
          (isScratchWorkspace(caller) && caller?.backend?.kind === 'ssh'
            ? caller.backend.hostId
            : undefined))
        : undefined);
    this.dependencies.publish(IPC.NEW_WORKSPACE_DRAFT, {
      ...(caller ? { workspaceId: caller.id } : {}),
      ...(operation.prompt ? { prompt: operation.prompt } : {}),
      ...(target.scratch ? { scratch: true as const } : project ? { projectId: project.id } : {}),
      ...startPoint,
      ...(draftSshHostId ? { sshHostId: draftSshHostId } : {}),
      ...(selection.preset ? { presetId: selection.preset.id } : {}),
      ...(selection.mode ? { launchModeId: selection.mode.id } : {}),
    } satisfies NewWorkspaceDraft);
    return {
      state: 'drafted',
      destination: {
        kind: 'draft',
        ...(target.scratch ? { scratch: true as const } : project ? { projectId: project.id } : {}),
        ...(startPoint.baseBranch ? { branchedFrom: startPoint.baseBranch } : {}),
      },
      ...(selection.preset ? { agent: this.agentResult(selection) } : {}),
    };
  }

  /** The agent and mode a draft names, by id or name, any the user left on. */
  private draftAgentSelection({
    preset: presetSelector,
    mode: modeSelector,
  }: AgentLaunchOperation): AgentSelection {
    if (!presetSelector) {
      if (!modeSelector) return {};
      const owner = this.presetOwningIds(this.activePresets(), undefined, modeSelector);
      if (owner) return { preset: owner, mode: this.resolveModeSelector(owner, modeSelector) };
      throw new KomlaOperationError(
        'AGENT_PRESET_REQUIRED',
        'A draft names a launch mode by name only with its agent, or by id alone.',
        400
      );
    }
    const preset = this.resolvePresetSelector(this.activePresets(), presetSelector);
    return modeSelector
      ? { preset, mode: this.resolveModeSelector(preset, modeSelector) }
      : { preset };
  }

  /** Where a draft from the current branch starts: the calling workspace's branch and machine. */
  private async draftStartPoint(
    project: KomlaOperationProject | undefined,
    source: KomlaOperationWorkspace | undefined
  ): Promise<Pick<NewWorkspaceDraft, 'baseBranch' | 'sourceWorkspaceId' | 'sshHostId'>> {
    if (!source || !project || project.kind === 'directory') {
      throw currentBranchUnavailable();
    }
    return {
      baseBranch: await this.checkedOutBranch(source),
      sourceWorkspaceId: source.id,
      ...(source.backend?.kind === 'ssh' ? { sshHostId: source.backend.hostId } : {}),
    };
  }

  /** The branch checked out in the workspace, which a new one can start from. */
  private async checkedOutBranch(source: KomlaOperationWorkspace): Promise<string> {
    const branch = await this.dependencies.getCheckedOutBranch(source);
    // SSH status snapshots name a detached HEAD "HEAD".
    if (!branch || branch === 'HEAD') {
      throw new KomlaOperationError(
        'CURRENT_BRANCH_UNAVAILABLE',
        'The calling workspace has no branch checked out to start from.',
        400
      );
    }
    return branch;
  }

  /** The agents the user left on. */
  private activePresets(): AgentPreset[] {
    const activeIds = new Set(this.dependencies.getActivePresets().map((entry) => entry.presetId));
    return this.dependencies.listPresets().filter((preset) => activeIds.has(preset.id));
  }

  private resolveWorkspaceLaunchTarget(
    context: KomlaOperationContext,
    workspace: KomlaOperationWorkspace | undefined,
    projectSelector?: string,
    scratch?: true
  ): {
    project?: KomlaOperationProject;
    workspace?: KomlaOperationWorkspace;
    scratch?: true;
  } {
    if (scratch) return { scratch: true, workspace };
    const contextResolution =
      !workspace && context.cwd
        ? this.dependencies.resolveProjectByCwd(context.cwd, context.sshHostId)
        : undefined;
    workspace ??= contextResolution?.sourceWorkspace;
    // The cwd may match several synced copies, in which case only the project resolves.
    if (!projectSelector && !workspace && !contextResolution?.project) {
      throw this.projectRequiredError(context, contextResolution?.error);
    }
    if (projectSelector) {
      const resolved = this.resolveProjectOrScratch(projectSelector, context);
      return resolved.scratch
        ? { scratch: true, workspace }
        : { project: resolved.project, workspace };
    }
    if (isScratchWorkspace(workspace)) {
      return { scratch: true, workspace };
    }
    const project = workspace?.projectId
      ? this.dependencies.getProject(workspace.projectId)
      : contextResolution?.project;
    const canReuseUrlOnlySshWorkspace =
      workspace?.projectId == null &&
      workspace?.backend?.kind === 'ssh' &&
      !!workspace.backend.gitUrl;
    if (!project && !canReuseUrlOnlySshWorkspace) {
      throw new KomlaOperationError(
        'PROJECT_NOT_FOUND',
        'The current Komla project could not be resolved.',
        404
      );
    }
    return { project, workspace };
  }

  /**
   * Resolves a project selector, or falls back to Scratch when no registered project is named
   * "Scratch" and the caller isn't restricted to specific projects.
   */
  private resolveProjectOrScratch(
    selector: string,
    context: KomlaOperationContext = {}
  ):
    | { project: KomlaOperationProject; scratch?: undefined }
    | { project?: undefined; scratch: true } {
    try {
      return { project: this.resolveProjectSelector(selector, context) };
    } catch (error) {
      if (
        error instanceof KomlaOperationError &&
        error.code === 'PROJECT_NOT_FOUND' &&
        isScratchSelector(selector) &&
        !context.allowedProjectIds
      ) {
        return { scratch: true };
      }
      throw error;
    }
  }

  /**
   * A launch from outside every workspace, or from where workspaces of several projects meet
   * (`ambiguity` says how), names its project; this lists the ones it may.
   */
  private projectRequiredError(
    context: KomlaOperationContext,
    ambiguity?: string
  ): KomlaOperationError {
    const { sshHostId } = context;
    const projects = this.visibleProjects(context);
    if (ambiguity) {
      return new KomlaOperationError(
        'PROJECT_AMBIGUOUS',
        `${ambiguity} Name the project with --project.`,
        409,
        { availableProjects: projects.map(({ id, name }) => ({ id, name })) }
      );
    }
    return new KomlaOperationError(
      'PROJECT_REQUIRED',
      projects.length
        ? `This is not a Komla workspace, so name the project with --project, or use --scratch for a Scratch workspace. Projects: ${projects.map(({ name }) => name).join(', ')}.`
        : `This is not a Komla workspace, and Komla has no ${sshHostId ? 'Git ' : ''}projects to start one in. Use --scratch for a Scratch workspace, or add a project in Komla first.`,
      400,
      { availableProjects: projects.map(({ id, name }) => ({ id, name })) }
    );
  }

  /**
   * Where a launch from this computer puts its workspace: where the project's settings say, else
   * the pinned SSH host, else the caller's.
   */
  private localLaunchPlacement(
    config: ReturnType<KomlaOperationDependencies['getConfig']>,
    project: KomlaOperationProject | undefined,
    sourceWorkspace: KomlaOperationWorkspace | undefined,
    scratch?: boolean
  ): Pick<CreateWorkspaceParams, 'environment'> {
    const placement = agentLaunchWorkspacePlacement(
      config,
      {
        mode: scratch || project?.kind === 'directory' ? 'directory' : 'worktree',
        scratch,
        sourceIsSsh: sourceWorkspace?.backend?.kind === 'ssh',
        projectEnvironment: project?.agentLaunchEnvironment,
      },
      (hostId) => this.dependencies.isSshHostReady(hostId)
    );
    if (!('unreadyHostId' in placement)) return placement;
    const { unreadyHostId } = placement;
    throw new KomlaOperationError(
      'SSH_HOST_NOT_READY',
      unreadyPinnedHostMessage(
        this.dependencies.listSshHosts().find(({ id }) => id === unreadyHostId),
        placement.project ? project : undefined
      ),
      409
    );
  }

  /**
   * `host` is the machine the launch named, over every default: a source workspace there shares
   * its repository, one elsewhere only names the project.
   */
  private workspaceLaunchParams(
    project: KomlaOperationProject | undefined,
    workspace: KomlaOperationWorkspace | undefined,
    operation: AgentLaunchOperation,
    sshHostId?: string,
    host?: DesiredWorkspaceEnvironment,
    scratch?: boolean
  ): CreateWorkspaceParams {
    const config = this.dependencies.getConfig();
    const caller = scratch ? undefined : this.launchSourceWorkspace(project, workspace);
    const sourceWorkspace = sharedSource(caller, host);
    const mode = scratch || project?.kind === 'directory' ? 'directory' : 'worktree';
    // Under a tunnel every resolved workspace is on that host. Without one to
    // copy, the new workspace still goes on the host, never wherever the launch
    // defaults point.
    const tunnelHostId =
      sourceWorkspace || host
        ? undefined
        : (sshHostId ??
          (scratch && isScratchWorkspace(workspace) && workspace?.backend?.kind === 'ssh'
            ? workspace.backend.hostId
            : undefined));
    if (tunnelHostId && mode === 'directory' && !scratch) {
      throw new KomlaOperationError(
        'SSH_HOST_PROJECT_UNSUPPORTED',
        "Folder projects can't run on an SSH host.",
        400
      );
    }
    return withTakenSshBranchNumbered({
      mode,
      ...(scratch ? { scratch: true as const } : {}),
      ...(project ? { projectId: project.id } : {}),
      customName: operation.name,
      customDescription: operation.description,
      initialPrompt: operation.prompt,
      branchName: scratch || project?.kind === 'directory' ? undefined : operation.branch,
      windowId: workspace?.windowId ?? this.dependencies.getMainWindowId() ?? undefined,
      ...(host
        ? this.hostPlacement(
            host,
            project,
            caller,
            sourceWorkspace,
            sshHostId !== undefined,
            scratch
          )
        : tunnelHostId
          ? { environment: { kind: 'ssh' as const, hostId: tunnelHostId } }
          : this.localLaunchPlacement(config, project, sourceWorkspace, scratch)),
      deferBranchNaming: true,
      skipRecordUsage: true,
      ...(!scratch && sourceWorkspace?.backend?.kind === 'ssh' && !sourceWorkspace.backend.scratch
        ? {
            location: {
              kind: 'ssh' as const,
              hostId: sourceWorkspace.backend.hostId,
              gitUrl: sourceWorkspace.backend.gitUrl,
              sourceBackend: sourceWorkspace.backend as SshWorktreeBackend,
            },
            sourceWorkspaceId: sourceWorkspace.id,
          }
        : {}),
    });
  }

  /**
   * Where a launch that names its machine puts the workspace: beside a source workspace there,
   * which shares its clone, else from the project, or a host workspace's Git URL without one.
   */
  private hostPlacement(
    host: DesiredWorkspaceEnvironment,
    project: KomlaOperationProject | undefined,
    caller: KomlaOperationWorkspace | undefined,
    sourceWorkspace: KomlaOperationWorkspace | undefined,
    fromSshHost: boolean,
    scratch?: boolean
  ): Pick<CreateWorkspaceParams, 'environment' | 'location'> {
    this.requireLaunchableHost(host, project, caller, fromSshHost, scratch);
    if (scratch) return { environment: host };
    if (sourceWorkspace?.backend?.kind === 'ssh') return {};
    if (host.kind === 'ssh' && !project && caller?.backend?.kind === 'ssh') {
      const { gitUrl } = caller.backend;
      return { environment: host, location: { kind: 'ssh', hostId: host.hostId, gitUrl } };
    }
    return { environment: host };
  }

  /**
   * The machine `komla launch --host` names: `local`, or an SSH host by id, name or
   * user@hostname[:port]. One Komla doesn't know fails; for a caller on this computer, Komla
   * opens Add SSH Host with it filled in, and never connects to it unasked.
   */
  private resolveLaunchHost(
    selector: string | undefined,
    context: KomlaOperationContext
  ): DesiredWorkspaceEnvironment | undefined {
    if (selector === undefined) return undefined;
    const wanted = selector.trim();
    if (wanted.toLowerCase() === 'local') return { kind: 'local' };
    const hosts = this.dependencies.listSshHosts();
    const byName = hosts.filter(({ name }) => name.toLowerCase() === wanted.toLowerCase());
    const address = parseHostAddress(wanted);
    const byAddress = address ? hosts.filter((host) => matchesHostAddress(host, address)) : [];
    const matches = hosts.some(({ id }) => id === wanted)
      ? hosts.filter(({ id }) => id === wanted)
      : byName.length > 0
        ? byName
        : byAddress;
    const onThisComputer = !context.sshHostId && !context.sshOnly && !context.allowedProjectIds;
    // A caller on an SSH host doesn't learn the names of the user's other hosts.
    const known = onThisComputer
      ? ` SSH hosts: ${hosts.map(({ name }) => name).join(', ') || 'none'}.`
      : '';
    if (matches.length > 1) {
      throw new KomlaOperationError(
        'SSH_HOST_AMBIGUOUS',
        `More than one SSH host goes by ${wanted}. Name it by its name in Settings → SSH Hosts.${known}`,
        409
      );
    }
    const [host] = matches;
    if (host) return { kind: 'ssh', hostId: host.id };
    if (onThisComputer && address) {
      this.dependencies.openAddSshHost(wanted);
      throw new KomlaOperationError(
        'SSH_HOST_NOT_FOUND',
        `Komla has no SSH host ${wanted}, so it opened Add SSH Host with it filled in. Once the user adds it, launch again.${known}`,
        404
      );
    }
    throw new KomlaOperationError(
      'SSH_HOST_NOT_FOUND',
      onThisComputer
        ? `Komla has no SSH host ${wanted}. Name one in Settings → SSH Hosts, or local for this computer.${known}`
        : // As for a host not set up, so the answer tells which hosts the user has no more than that.
          'Komla has no SSH host ready by that name. Name one in Settings → SSH Hosts, or local for this computer.',
      404
    );
  }

  /** Refuses a machine the launch names that can't hold this workspace. */
  private requireLaunchableHost(
    host: DesiredWorkspaceEnvironment,
    project: KomlaOperationProject | undefined,
    caller: KomlaOperationWorkspace | undefined,
    fromSshHost: boolean,
    scratch?: boolean
  ): void {
    if (host.kind === 'local') {
      if (!project && !scratch) {
        throw new KomlaOperationError(
          'PROJECT_NOT_ON_THIS_COMPUTER',
          `This workspace's repository is only on ${this.sshHostName(caller?.backend?.kind === 'ssh' ? caller.backend.hostId : '') ?? 'its SSH host'}, with no project on this computer to start it from. Add the project in Komla, then launch with --project.`,
          400
        );
      }
      // A folder project runs in the user's own folder, not a worktree, which the host's tunnel
      // never reaches either.
      if (fromSshHost && project?.kind === 'directory') {
        throw new KomlaOperationError(
          'SSH_HOST_PROJECT_UNSUPPORTED',
          "An agent on an SSH host can't start a folder project, which runs in its folder on this computer.",
          400
        );
      }
      return;
    }
    if (project?.kind === 'directory') {
      throw new KomlaOperationError(
        'SSH_HOST_PROJECT_UNSUPPORTED',
        "Folder projects can't run on an SSH host.",
        400
      );
    }
    if (!this.dependencies.isSshHostReady(host.hostId)) {
      // A caller on an SSH host learns neither the names of the user's other hosts nor which
      // ones there are, so a host not set up answers as one Komla doesn't have.
      if (fromSshHost) {
        throw new KomlaOperationError(
          'SSH_HOST_NOT_FOUND',
          'Komla has no SSH host ready by that name. Name one in Settings → SSH Hosts, or local for this computer.',
          404
        );
      }
      throw new KomlaOperationError(
        'SSH_HOST_NOT_READY',
        `${this.sshHostName(host.hostId) ?? host.hostId} isn't set up yet. Finish setting it up in Settings → SSH Hosts, then launch again.`,
        409
      );
    }
  }

  /** The SSH host a new workspace runs on, by name, as a launch's result says it. */
  private workspaceHost(workspace: KomlaOperationWorkspace): { host?: string } {
    const name =
      workspace.backend?.kind === 'ssh' ? this.sshHostName(workspace.backend.hostId) : undefined;
    return name ? { host: name } : {};
  }

  private sshHostName(hostId: string): string | undefined {
    return this.dependencies.listSshHosts().find(({ id }) => id === hostId)?.name;
  }

  /** Workspace creation would also refuse, but with an error the CLI and MCP can't show. */
  private async requireRemoteForHost(
    project: KomlaOperationProject | undefined,
    environment: CreateWorkspaceParams['environment']
  ): Promise<void> {
    if (environment?.kind !== 'ssh' || !project) return;
    if (await this.dependencies.getProjectRemoteUrl(project.id)) return;
    throw new KomlaOperationError(
      'SSH_HOST_PROJECT_NEEDS_REMOTE',
      `Add a Git remote to ${project.name} to start it on an SSH host.`,
      400
    );
  }

  /** A tab in `workspace` that starts the agent from `command`, as typed. */
  private async launchCommandTab(
    workspace: KomlaOperationWorkspace,
    command: string[],
    name: string | undefined
  ): Promise<AgentLaunchResult> {
    // Unless named, as the agent the command runs, else as the command, as `komla run` names its tab.
    const preset = this.presetForCommand(command, workspace);
    const terminal = await this.dependencies.addAgentCommandTab(
      workspace.id,
      command,
      name ?? preset?.name ?? commandTabName(command)
    );
    this.dependencies.publish(IPC.WORKSPACE_AGENT_TAB_ADDED, {
      workspaceId: workspace.id,
      terminalId: terminal.id,
    });
    return {
      state: 'started',
      destination: { kind: 'tab', workspaceId: workspace.id, terminalId: terminal.id },
      ...(preset ? { agent: this.agentResult({ preset }) } : {}),
    };
  }

  /**
   * A command names its own agent, which runs as the preset that starts the same program;
   * otherwise the agent, mode and effort the launch names, as agents may start them there.
   */
  private launchSelection(
    workspace: KomlaOperationWorkspace | undefined,
    operation: AgentLaunchOperation,
    environment: DesiredWorkspaceEnvironment
  ): AgentSelection {
    if (!operation.command) {
      return this.resolveAgentSelection(workspace, operation, environment, operation.prompt);
    }
    const preset = this.presetForCommand(operation.command, workspace);
    return preset ? { preset } : {};
  }

  /**
   * The agent the user approved, by the limits on agents as they are now. Which agent a launch
   * starts when it names none can change while they decide, so the approved one stands in for it.
   */
  private recheckSelection(
    workspace: KomlaOperationWorkspace | undefined,
    operation: AgentLaunchOperation,
    environment: DesiredWorkspaceEnvironment,
    approved: AgentSelection
  ): AgentSelection {
    // A command runs as given, whichever agent it's taken for.
    if (operation.command) return approved;
    const current = this.resolveAgentSelection(
      workspace,
      operation,
      environment,
      operation.prompt,
      approved.preset?.id
    );
    if (!sameSelection(current, approved)) {
      throw new KomlaOperationError(
        'AGENT_SELECTION_CHANGED',
        'The agent this launch starts changed while waiting for approval. Try launching again.',
        409
      );
    }
    return current;
  }

  /**
   * An agent on an SSH host acts only there, so this asks the user to let it start a workspace on
   * `target` when that's another machine, unless they let that host do it without asking. Returns
   * the agent as `recheck` finds it once they allow it, and whether they chose "Always allow",
   * which the caller saves after any remaining launch approvals succeed.
   */
  private async requireHostLaunchApproval(
    context: KomlaOperationContext,
    target: DesiredWorkspaceEnvironment,
    {
      operation,
      project,
      scratch,
      selection,
      recheck,
    }: {
      operation: AgentLaunchOperation;
      project: KomlaOperationProject | undefined;
      scratch?: boolean;
      selection: AgentSelection;
      recheck: () => AgentSelection;
    }
  ): Promise<{ always: boolean; current: AgentSelection } | undefined> {
    const hostId = context.sshHostId;
    if (!hostId || sameMachine(target, { kind: 'ssh', hostId })) return undefined;
    const fromHost = this.dependencies.listSshHosts().find(({ id }) => id === hostId);
    // A command runs whatever it names, past the launch-mode limits, so it always asks.
    if (isHostLaunchTargetAllowed(fromHost, target) && !operation.command) return undefined;
    const targetName =
      target.kind === 'local'
        ? 'this computer'
        : (this.sshHostName(target.hostId) ?? target.hostId);
    const agent = selection.preset
      ? selection.mode
        ? `${selection.preset.name} (${selection.mode.name})`
        : selection.preset.name
      : undefined;
    const launch = {
      project: scratch ? undefined : project?.name,
      scratch: scratch ? true : undefined,
      name: operation.name,
      branch: operation.branch,
      agent,
      prompt: operation.prompt,
      command: operation.command && shownCommand(operation.command),
    };
    const callerId = callerTerminal(context);
    const callerWorkspaceId =
      (context.workspaceId && !context.targeted ? context.workspaceId : undefined) ??
      (callerId ? this.dependencies.findWorkspaceByTerminalId(callerId)?.id : undefined);
    return this.askForApproval({
      capabilities: komlaOperationCapabilities(operation),
      signal: context.signal,
      timeoutMs: HOST_LAUNCH_APPROVAL_MS,
      ask: (signal) =>
        this.dependencies.approveHostLaunch(
          {
            fromHost: { id: hostId, name: fromHost?.name ?? hostId },
            target: targetName,
            ...(callerWorkspaceId ? { callerWorkspaceId } : {}),
            ...(callerId ? { callerTerminalId: callerId } : {}),
            ...Object.fromEntries(
              Object.entries(launch).filter(([, value]) => value !== undefined)
            ),
          },
          signal
        ),
      refused: (decision) =>
        decision === 'cancel'
          ? new KomlaOperationError(
              'HOST_LAUNCH_DECLINED',
              `The user declined to let an agent on ${fromHost?.name ?? 'this SSH host'} start a workspace on ${targetName}. Ask them before trying again.`,
              403
            )
          : new KomlaOperationError(
              'HOST_LAUNCH_UNAPPROVED',
              `The user didn't answer Komla's request to start a workspace on ${targetName}, or no Komla window could show it. Nothing started.`,
              403
            ),
      recheck,
    });
  }

  /**
   * Asks the user to allow a launch mode that skips permission prompts when the agent would run
   * outside an isolated SSH host. Choosing "Always allow" saves `agentLaunch: 'always'` on the
   * mode so future launches start without asking.
   */
  private async requireLaunchModeApproval(
    context: KomlaOperationContext,
    environment: DesiredWorkspaceEnvironment,
    {
      destination,
      operation,
      project,
      scratch,
      targetWorkspaceId,
      selection,
    }: {
      destination: 'workspace' | 'tab';
      operation: AgentLaunchOperation;
      project?: KomlaOperationProject;
      scratch?: boolean;
      targetWorkspaceId?: string;
      selection: AgentSelection;
    }
  ): Promise<void> {
    if (!selection.modeRequiresApproval || !selection.preset || !selection.mode) return;
    const { preset, mode } = selection;
    const targetName =
      environment.kind === 'local'
        ? 'this computer'
        : (this.sshHostName(environment.hostId) ?? environment.hostId);
    const fromHostId = context.sshHostId;
    const fromHost = fromHostId
      ? {
          id: fromHostId,
          name: this.sshHostName(fromHostId) ?? fromHostId,
        }
      : undefined;
    const crossHost = Boolean(
      fromHostId && !sameMachine(environment, { kind: 'ssh', hostId: fromHostId })
    );
    const callerId = callerTerminal(context);
    const callerWorkspaceId =
      (context.workspaceId && !context.targeted ? context.workspaceId : undefined) ??
      (callerId ? this.dependencies.findWorkspaceByTerminalId(callerId)?.id : undefined);
    const launch = {
      project: scratch ? undefined : project?.name,
      scratch: scratch ? true : undefined,
      name: operation.name,
      branch: operation.branch,
      prompt: operation.prompt,
    };
    await this.askForApproval({
      capabilities: komlaOperationCapabilities(operation),
      signal: context.signal,
      timeoutMs: HOST_LAUNCH_APPROVAL_MS,
      ask: (signal) =>
        this.dependencies.approveLaunchMode(
          {
            destination,
            preset: { id: preset.id, name: preset.name },
            mode: { id: mode.id, name: mode.name, arguments: mode.arguments ?? '' },
            target: targetName,
            allowAlways: !crossHost,
            ...(fromHost ? { fromHost } : {}),
            ...(targetWorkspaceId ? { targetWorkspaceId } : {}),
            ...(callerWorkspaceId ? { callerWorkspaceId } : {}),
            ...(callerId ? { callerTerminalId: callerId } : {}),
            ...Object.fromEntries(
              Object.entries(launch).filter(([, value]) => value !== undefined)
            ),
          },
          signal
        ),
      refused: (decision) =>
        decision === 'cancel'
          ? new KomlaOperationError(
              'AGENT_MODE_DECLINED',
              `The user declined to start ${preset.name} in "${mode.name}" mode on ${targetName}. Ask them before trying again.`,
              403,
              { presetId: preset.id, modeId: mode.id, environment }
            )
          : new KomlaOperationError(
              'AGENT_MODE_UNAPPROVED',
              `The user didn't answer Komla's request to start ${preset.name} in "${mode.name}" mode on ${targetName}, or no Komla window could show it. Nothing started.`,
              403,
              { presetId: preset.id, modeId: mode.id, environment }
            ),
      recheck: () => {
        const currentPreset = this.dependencies
          .listPresets()
          .find((entry) => entry.id === preset.id);
        const currentMode = currentPreset?.launchModes.find((entry) => entry.id === mode.id);
        if (!currentPreset || !currentMode) {
          throw new KomlaOperationError(
            'AGENT_MODE_CHANGED',
            `Launch mode "${mode.name}" is no longer available on ${preset.name}. Nothing started.`,
            409,
            { presetId: preset.id, modeId: mode.id }
          );
        }
        if (currentMode.agentLaunch === 'never') {
          throw new KomlaOperationError(
            'AGENT_MODE_REQUIRES_USER',
            `Launch mode "${currentMode.name}" can only be started by the user. ${letAgentsStartHint(currentPreset)}`,
            403,
            { presetId: currentPreset.id, modeId: currentMode.id }
          );
        }
        if ((currentMode.arguments ?? '') !== (mode.arguments ?? '')) {
          throw new KomlaOperationError(
            'AGENT_MODE_CHANGED',
            `Launch mode "${currentMode.name}" changed while waiting for approval. Try launching again.`,
            409,
            { presetId: currentPreset.id, modeId: currentMode.id }
          );
        }
      },
      ...(crossHost
        ? {}
        : { allowAlways: () => this.dependencies.allowLaunchModeAnywhere(preset.id, mode.id) }),
    });
  }

  /** The active agent preset that starts the same program as `command`, if any. */
  private presetForCommand(
    command: readonly string[],
    workspace: KomlaOperationWorkspace | undefined
  ): AgentPreset | undefined {
    return presetForCommand(this.activePresets(), command, [
      pinnedAgentLaunch(this.dependencies.getConfig()).presetId,
      workspace?.presetId,
    ]);
  }

  /** The calling workspace a new workspace shares a repository with, if any. */
  private launchSourceWorkspace(
    project: KomlaOperationProject | undefined,
    workspace: KomlaOperationWorkspace | undefined
  ): KomlaOperationWorkspace | undefined {
    return project
      ? workspace?.projectId === project.id
        ? workspace
        : undefined
      : // A scratch folder on a host has no repository to share.
        workspace?.projectId == null &&
          workspace?.backend?.kind === 'ssh' &&
          !workspace.backend.scratch
        ? workspace
        : undefined;
  }

  private async currentBranchStartPoint(
    project: KomlaOperationProject | undefined,
    source: KomlaOperationWorkspace | undefined,
    params: CreateWorkspaceParams
  ): Promise<string> {
    if (!source || params.mode !== 'worktree') throw currentBranchUnavailable();
    const branch = await this.checkedOutBranch(source);
    // A source on an SSH host shares its clone (`location`), but any other machine only
    // sees commits on origin.
    const target = requestedWorkspaceEnvironment(params) ?? { kind: 'local' };
    if (sameMachine(target, machineOf(source))) return branch;
    // Komla checks a branch against origin in the project's repository on this computer, which
    // says nothing about the commits a workspace on an SSH host has.
    if (source.backend?.kind === 'ssh') {
      throw new KomlaOperationError(
        'CURRENT_BRANCH_ON_ANOTHER_MACHINE',
        `--from-current-branch starts only on the SSH host the calling workspace is on, where its commits are. Leave out --host to start there, or push ${branch} and start from it in a workspace on the other machine.`,
        400
      );
    }
    if (project && !(await this.dependencies.isBranchOnOrigin(project.id, branch))) {
      throw new KomlaOperationError(
        'CURRENT_BRANCH_NOT_PUSHED',
        `Komla couldn't confirm that origin has every commit on ${branch}, and the new workspace starts on an SSH host, which only sees commits on origin. Push the branch, or check that origin is reachable.`,
        400
      );
    }
    return branch;
  }

  /** `environment` is where the new agent would run. */
  private resolveAgentSelection(
    workspace: KomlaOperationWorkspace | undefined,
    {
      preset: presetSelector,
      mode: modeSelector,
      effort: effortSelector,
    }: Pick<AgentLaunchOperation, 'preset' | 'mode' | 'effort'>,
    environment: DesiredWorkspaceEnvironment,
    prompt: string | undefined,
    approvedPresetId?: string
  ): AgentSelection {
    const presets = this.dependencies.listPresets();
    const activeEntries = this.dependencies.getActivePresets();
    const activeIds = new Set(activeEntries.map((entry) => entry.presetId));
    const config = this.dependencies.getConfig();
    const pin = pinnedAgentLaunch(config);
    const defaultPresetId =
      approvedPresetId ?? pin.presetId ?? workspace?.presetId ?? activeEntries.at(0)?.presetId;
    const preset =
      (presetSelector
        ? undefined
        : this.presetOwningIds(
            presets.filter((entry) => activeIds.has(entry.id)),
            presets.find((entry) => entry.id === defaultPresetId),
            modeSelector,
            effortSelector
          )) ?? this.selectPresetForLaunch(presets, activeIds, defaultPresetId, presetSelector);
    if (!preset) {
      return this.selectionWithoutPreset(pin, workspace?.presetId, modeSelector, effortSelector);
    }
    this.requireLaunchablePreset(preset);
    // Otherwise the agent opens without the task, and the launcher thinks it handed it over.
    if (prompt?.trim() && !canStartWithPrompt(preset)) {
      throw new KomlaOperationError(
        'AGENT_PRESET_PROMPT_UNSUPPORTED',
        `${preset.name} can't start with a prompt. Launch it without one, or pick another agent.`,
        409,
        { presetId: preset.id }
      );
    }
    // Without a named mode the agent starts in Default, or the pinned agent in its pinned mode.
    const mode = modeSelector
      ? this.resolveModeSelector(preset, modeSelector)
      : preset.id === pin.presetId
        ? preset.launchModes.find((entry) => entry.id === pin.modeId)
        : undefined;
    // An agent may only start the modes the user lets agents start where the
    // new agent runs, or the one pinned for agent launches. Otherwise any agent
    // could launch one that acts without asking, with its own prompt, and an
    // isolated one could start it on this computer. A mode no one named is the pinned one.
    const policy = mode ? pinnedAgentLaunchPolicy(pin, preset.id, mode) : 'always';
    const isolated = () =>
      isIsolatedEnvironment(environment, { sshHosts: this.dependencies.listSshHosts() });
    let modeRequiresApproval = false;
    if (mode && !agentsMayLaunch(policy, isolated())) {
      if (policy === 'never') {
        throw new KomlaOperationError(
          'AGENT_MODE_REQUIRES_USER',
          `Launch mode "${mode.name}" can only be started by the user. ${letAgentsStartHint(preset)}`,
          403,
          { presetId: preset.id, modeId: mode.id }
        );
      }
      modeRequiresApproval = true;
    }
    const effort = effortSelector ? this.resolveEffortSelector(preset, effortSelector) : undefined;
    // A level's arguments are the user's own, so one can skip permission prompts as a mode can.
    // Levels have no robot button, so agents may start such a level only on an isolated host.
    if (effort && skipsPermissionPrompts(effort) && !isolated()) {
      throw isolatedOnlyEffortRefusal(preset, effort, environment);
    }
    return {
      preset,
      ...(mode ? { mode } : {}),
      ...(effort ? { effort } : {}),
      ...(modeRequiresApproval ? { modeRequiresApproval: true } : {}),
    };
  }

  /**
   * Without --preset, the agent a mode or level named by id belongs to. Komla gives each its own
   * id, so naming the agent too is redundant; presets made before it did can share one. Whatever
   * the default agent resolves, by id or name, stays on it.
   */
  private presetOwningIds(
    presets: AgentPreset[],
    defaultPreset: AgentPreset | undefined,
    modeSelector?: string,
    effortSelector?: string
  ): AgentPreset | undefined {
    const owner = (
      selector: string | undefined,
      kind: 'Launch mode' | 'Effort level',
      items: (preset: AgentPreset) => { id: string; name: string }[]
    ) => {
      if (!selector) return;
      const resolvesOnDefault = defaultPreset
        ? items(defaultPreset).some(
            (item) =>
              item.id === selector ||
              item.name.localeCompare(selector, undefined, { sensitivity: 'accent' }) === 0
          )
        : false;
      if (resolvesOnDefault) return;
      const owners = presets.filter((preset) => items(preset).some((item) => item.id === selector));
      if (owners.length > 1) {
        throw new KomlaOperationError(
          kind === 'Launch mode' ? 'AGENT_MODE_AMBIGUOUS' : 'AGENT_EFFORT_AMBIGUOUS',
          `${kind} id "${selector}" belongs to ${owners.map(({ name }) => name).join(', ')}. Name the agent with --preset.`,
          409,
          { matches: owners.map(({ id, name }) => ({ id, name })) }
        );
      }
      return owners[0];
    };
    // A named mode decides the agent, and the level must be one of its own.
    return modeSelector
      ? owner(modeSelector, 'Launch mode', (preset) => preset.launchModes)
      : owner(effortSelector, 'Effort level', shownReasoningLevels);
  }

  private selectPresetForLaunch(
    presets: AgentPreset[],
    activeIds: Set<string>,
    defaultPresetId: string | null | undefined,
    selector?: string
  ): AgentPreset | undefined {
    if (selector) {
      return this.resolvePresetSelector(
        presets.filter((entry) => activeIds.has(entry.id)),
        selector
      );
    }
    return presets.find((entry) => entry.id === defaultPresetId);
  }

  private selectionWithoutPreset(
    {
      presetId: configuredPresetId,
      modeId: configuredModeId,
    }: { presetId?: string; modeId?: string },
    workspacePresetId: string | null | undefined,
    modeSelector?: string,
    effortSelector?: string
  ): AgentSelection {
    // The agent the launch would start is gone, so it has no levels: it would start at its default.
    const missingAgent = configuredPresetId
      ? `the pinned agent "${configuredPresetId}"`
      : workspacePresetId && `this workspace's agent "${workspacePresetId}"`;
    if ((modeSelector || effortSelector) && missingAgent) {
      throw new KomlaOperationError(
        'AGENT_PRESET_NOT_FOUND',
        `${modeSelector ? 'A launch mode' : 'An effort level'} cannot be selected because ${missingAgent} no longer exists. Name one with --preset.`,
        404
      );
    }
    if (configuredPresetId) {
      return {
        preset: {
          id: configuredPresetId,
          name: configuredPresetId,
          openCommand: '',
          continueCommand: '',
          promptCommand: '',
          launchModes: [],
          isBuiltin: false,
        },
        ...(configuredModeId ? { mode: { id: configuredModeId, name: configuredModeId } } : {}),
      };
    }
    if (modeSelector || effortSelector) {
      throw new KomlaOperationError(
        'AGENT_PRESET_NOT_FOUND',
        `${modeSelector ? 'A launch mode' : 'An effort level'} cannot be selected because no active agent preset is available.`,
        404
      );
    }
    return {};
  }

  private requireLaunchablePreset(preset: AgentPreset): void {
    if (this.isLaunchablePreset(preset)) return;
    throw new KomlaOperationError(
      'AGENT_PRESET_UNAVAILABLE',
      `Agent preset "${preset.name}" does not define an agent command.`,
      409,
      { presetId: preset.id }
    );
  }

  private agentResult({ preset, mode, effort }: AgentSelection): AgentLaunchSelection {
    return {
      preset: { id: preset!.id, name: preset!.name },
      ...(mode ? { mode: { id: mode.id, name: mode.name } } : {}),
      ...(effort ? { effort: { id: effort.id, name: effort.name } } : {}),
    };
  }

  /**
   * The project a selector names, among those the caller may name: a project outside a limited
   * caller's projects is not found, and its errors list only the caller's own.
   */
  private resolveProjectSelector(
    selector: string,
    context: KomlaOperationContext = {}
  ): KomlaOperationProject {
    const projects =
      context.allowedProjectIds || context.sshOnly
        ? this.scopedProjects(context)
        : this.dependencies.listProjects();
    const exact = projects.find((project) => project.id === selector);
    if (exact) return exact;
    const matches = projects.filter(
      (project) => project.name.localeCompare(selector, undefined, { sensitivity: 'accent' }) === 0
    );
    if (matches.length === 1) return matches[0];
    throw new KomlaOperationError(
      matches.length > 1 ? 'PROJECT_AMBIGUOUS' : 'PROJECT_NOT_FOUND',
      matches.length > 1
        ? `Project name "${selector}" is ambiguous.`
        : `Project "${selector}" was not found.`,
      matches.length > 1 ? 409 : 404,
      { availableProjects: projects.map(({ id, name }) => ({ id, name })) }
    );
  }

  private resolvePresetSelector(presets: AgentPreset[], selector: string): AgentPreset {
    const exact = presets.find((preset) => preset.id === selector);
    if (exact) return exact;
    const matches = presets.filter(
      (preset) => preset.name.localeCompare(selector, undefined, { sensitivity: 'accent' }) === 0
    );
    if (matches.length === 1) return matches[0];
    throw new KomlaOperationError(
      matches.length > 1 ? 'AGENT_PRESET_AMBIGUOUS' : 'AGENT_PRESET_NOT_FOUND',
      matches.length > 1
        ? `Agent preset name "${selector}" is ambiguous.`
        : `No active agent preset matches "${selector}".`,
      matches.length > 1 ? 409 : 404,
      matches.length > 1 ? { matches: matches.map(({ id, name }) => ({ id, name })) } : undefined
    );
  }

  private resolveModeSelector(
    preset: AgentPreset,
    selector: string
  ): AgentPreset['launchModes'][number] {
    const exact = preset.launchModes.find((mode) => mode.id === selector);
    if (exact) return exact;
    const matches = preset.launchModes.filter(
      (mode) => mode.name.localeCompare(selector, undefined, { sensitivity: 'accent' }) === 0
    );
    if (matches.length === 1) return matches[0];
    throw new KomlaOperationError(
      matches.length > 1 ? 'AGENT_MODE_AMBIGUOUS' : 'AGENT_MODE_NOT_FOUND',
      matches.length > 1
        ? `Launch mode name "${selector}" is ambiguous for ${preset.name}.`
        : `No launch mode on ${preset.name} matches "${selector}".`,
      matches.length > 1 ? 409 : 404,
      matches.length > 1 ? { matches: matches.map(({ id, name }) => ({ id, name })) } : undefined
    );
  }

  /** One of the levels the agent's picker shows; a hidden picker launches at the agent default. */
  private resolveEffortSelector(preset: AgentPreset, selector: string): ReasoningLevel {
    const levels = shownReasoningLevels(preset);
    const exact = levels.find((level) => level.id === selector);
    if (exact) return exact;
    const matches = levels.filter(
      (level) => level.name.localeCompare(selector, undefined, { sensitivity: 'accent' }) === 0
    );
    if (matches.length === 1) return matches[0];
    const available = levels.map(({ id, name }) => ({ id, name }));
    throw new KomlaOperationError(
      matches.length > 1 ? 'AGENT_EFFORT_AMBIGUOUS' : 'AGENT_EFFORT_NOT_FOUND',
      matches.length > 1
        ? `Effort level name "${selector}" is ambiguous for ${preset.name}.`
        : levels.length === 0
          ? `${preset.name} has no effort levels to choose from.`
          : `No effort level on ${preset.name} matches "${selector}". Levels: ${levels.map(({ name }) => name).join(', ')}.`,
      matches.length > 1 ? 409 : 404,
      { presetId: preset.id, availableLevels: available }
    );
  }

  private getAgentPresets(
    context: KomlaOperationContext,
    includeInactive: boolean,
    projectSelector?: string
  ): KomlaOperationResults['agent.presets'] {
    const presets = this.dependencies.listPresets();
    const activeEntries = this.dependencies.getActivePresets();
    const activeIds = new Set(activeEntries.map((entry) => entry.presetId));
    const pin = pinnedAgentLaunch(this.dependencies.getConfig());
    const defaultPresetId = pin.presetId ?? activeEntries.at(0)?.presetId;
    // Only the pinned agent starts in a mode it wasn't asked for, which agents may always start.
    const defaultModeId = pin.presetId
      ? presets
          .find((preset) => preset.id === pin.presetId)
          ?.launchModes.find((mode) => mode.id === pin.modeId)?.id
      : undefined;
    const environment = this.namedEnvironment(
      this.workspaceLaunchEnvironment(context, projectSelector)
    );
    return {
      ...(defaultPresetId
        ? {
            default: {
              presetId: defaultPresetId,
              ...(defaultModeId ? { modeId: defaultModeId } : {}),
            },
          }
        : {}),
      presets: presets
        .filter((preset) => includeInactive || activeIds.has(preset.id))
        .map((preset) => ({
          id: preset.id,
          name: preset.name,
          active: activeIds.has(preset.id),
          launchable: this.isLaunchablePreset(preset),
          ...(!this.isLaunchablePreset(preset)
            ? { unavailableReason: 'This preset does not define an agent command.' }
            : {}),
          environment,
          ...this.presetEffort(preset),
          // Modes only the user can start are listed too, so an agent asked for
          // one can tell the user how to allow it instead of picking another.
          modes: preset.launchModes.map((mode) => {
            const policy = pinnedAgentLaunchPolicy(pin, preset.id, mode);
            return {
              id: mode.id,
              name: mode.name,
              environment,
              launchable: policy !== 'never',
              // Agents start it without asking only on an SSH host marked isolated; asks elsewhere.
              ...(policy === 'isolated' ? { isolatedOnly: true } : {}),
              ...(policy === 'never'
                ? {
                    unavailableReason: `Only the user can start this mode. ${letAgentsStartHint(preset)}`,
                  }
                : {}),
            };
          }),
        })),
    };
  }

  /**
   * The levels `--effort` picks from, under the picker's title, which an agent can give another
   * meaning, such as Model. None while the picker is hidden.
   */
  private presetEffort(preset: AgentPreset): {
    effort?: { title: string; levels: Array<{ id: string; name: string; isolatedOnly?: true }> };
  } {
    const levels = shownReasoningLevels(preset);
    if (levels.length === 0) return {};
    return {
      effort: {
        title: levelPickerOf(preset).title,
        // Agents may start a level that skips permission prompts only isolated, as such a mode.
        levels: levels.map((level) => ({
          id: level.id,
          name: level.name,
          ...(skipsPermissionPrompts(level) ? { isolatedOnly: true as const } : {}),
        })),
      },
    };
  }

  private getContext(context: KomlaOperationContext): KomlaOperationResults['context.get'] {
    const workspace = this.resolveWorkspace(context);
    const project = workspace?.projectId
      ? this.dependencies.getProject(workspace.projectId)
      : undefined;
    return {
      context: {
        connected: true,
        ...(project ? { project: { id: project.id, name: project.name } } : {}),
        ...(workspace
          ? {
              workspace: {
                id: workspace.id,
                ...(workspace.workingDirectory ? { path: workspace.workingDirectory } : {}),
                environment: this.namedEnvironment(this.workspaceEnvironment(workspace)),
              },
            }
          : {}),
        ...(context.terminalId ? { terminalId: context.terminalId } : {}),
        ...(workspace?.presetId
          ? {
              agent: {
                presetId: workspace.presetId,
                ...(workspace.launchModeId ? { modeId: workspace.launchModeId } : {}),
              },
            }
          : {}),
      },
    };
  }

  /**
   * The workspaces scripts can name with `--workspace`; through an SSH host's tunnel, only that
   * host's.
   */
  private listWorkspaces(
    context: KomlaOperationContext,
    includeTrashed: boolean,
    projectSelector?: string
  ): KomlaOperationResults['workspace.list'] {
    const filterProject = projectSelector
      ? this.resolveProjectSelector(projectSelector, {
          ...context,
          sshOnly: context.sshOnly || Boolean(context.sshHostId),
        })
      : undefined;
    const workspaces = this.dependencies
      .listWorkspaces()
      .filter((workspace) => includeTrashed || workspace.status !== 'trashed')
      .filter((workspace) => !filterProject || workspace.projectId === filterProject.id)
      .filter(
        (workspace) =>
          !context.sshHostId ||
          (workspace.backend?.kind === 'ssh' && workspace.backend.hostId === context.sshHostId)
      )
      .filter(
        (workspace) =>
          (!context.allowedProjectIds ||
            (!!workspace.projectId && context.allowedProjectIds.includes(workspace.projectId))) &&
          (!context.sshOnly || workspace.backend?.kind === 'ssh')
      )
      .map((workspace) => {
        const project = workspace.projectId
          ? this.dependencies.getProject(workspace.projectId)
          : undefined;
        const progress = workspaceProgress(workspace);
        return {
          id: workspace.id,
          name: workspace.customName || workspace.name || '',
          ...(project && { project: { id: project.id, name: project.name } }),
          ...(workspace.branchName && { branch: workspace.branchName }),
          ...(workspace.workingDirectory && { path: workspace.workingDirectory }),
          environment: this.namedEnvironment(this.workspaceEnvironment(workspace)),
          ...(workspace.status === 'trashed' && { trashed: true as const }),
          agentActive: workspace.agentActive === true,
          ...(workspace.attention &&
            this.mayShowAttention(context, workspace, workspace.attention) && {
              attention: workspace.attention.kind,
            }),
          ...(workspace.tag && { tag: workspace.tag }),
          ...(workspace.markers?.length && {
            markers: workspace.markers.map(({ key, label, tone, spinner }) => ({
              key,
              label,
              tone,
              ...(spinner && { spinner }),
            })),
          }),
          ...(progress && { progress: progress.label }),
          ...(workspace.linkedWorkspaceIds?.length && {
            linkedWorkspaceIds: workspace.linkedWorkspaceIds,
          }),
        };
      });
    return { workspaces };
  }

  /** A caller kept off this computer doesn't hear from a terminal on it, as devices don't. */
  private mayShowAttention(
    context: KomlaOperationContext,
    workspace: KomlaOperationWorkspace,
    attention: WorkspaceAttention
  ): boolean {
    if (!context.sshOnly) return true;
    const terminal = attention.terminalId
      ? workspace.terminals?.find((candidate) => candidate.id === attention.terminalId)
      : undefined;
    return terminal?.executionLocation !== 'local-copy';
  }

  private listProjects(context: KomlaOperationContext): KomlaOperationResults['project.list'] {
    return { projects: this.visibleProjects(context) };
  }

  /**
   * The projects the caller may name. Folder projects only ever run on this computer, so a caller
   * that may not use it, or one reaching Komla through an SSH host's tunnel, doesn't get them.
   */
  private visibleProjects(context: KomlaOperationContext): Array<{ id: string; name: string }> {
    return this.scopedProjects(context).map(({ id, name }) => ({ id, name }));
  }

  private scopedProjects(context: KomlaOperationContext): KomlaOperationProject[] {
    return this.dependencies
      .listProjects()
      .filter(
        (project) =>
          (!context.allowedProjectIds || context.allowedProjectIds.includes(project.id)) &&
          (!(context.sshOnly || context.sshHostId) || project.kind !== 'directory')
      );
  }

  /**
   * An icon shows as `hasIcon`: its image is the user's, and too big to list for each tag. `hidden`
   * marks a tag whose workspaces leave the sidebar's list, so an agent doesn't hide one by tagging.
   */
  private listTags(): KomlaOperationResults['tag.list'] {
    const hidden = new Set(this.dependencies.getConfig().hiddenWorkspaceTags);
    const tags = this.dependencies.workspaceTags().map((tag) => ({
      name: tag.name,
      tone: tag.tone,
      ...(tag.pullRequestState && { pullRequestState: tag.pullRequestState }),
      ...(tag.icon && { hasIcon: true as const }),
      ...(hidden.has(workspaceTagKey(tag.name)) && { hidden: true as const }),
    }));
    return { tags };
  }

  private resolveWorkspace(
    context: KomlaOperationContext,
    forTrash = false
  ): KomlaOperationWorkspace | undefined {
    if (context.terminalId) {
      const workspace = this.dependencies.findWorkspaceByTerminalId(context.terminalId);
      if (workspace) return this.requireTrustedSshHost(workspace, context.sshHostId);
    }
    if (context.workspaceId) {
      const workspace = this.dependencies.getWorkspace(context.workspaceId);
      if (workspace) return this.requireTrustedSshHost(workspace, context.sshHostId);
    }
    return context.cwd
      ? this.dependencies.resolveWorkspaceByCwd(context.cwd, context.sshHostId, forTrash).workspace
      : undefined;
  }

  private requireTrustedSshHost(
    workspace: KomlaOperationWorkspace,
    sshHostId?: string
  ): KomlaOperationWorkspace {
    if (
      sshHostId &&
      (workspace.backend?.kind !== 'ssh' || workspace.backend.hostId !== sshHostId)
    ) {
      throw new KomlaOperationError(
        'WORKSPACE_CONTEXT_CONFLICT',
        'The requested workspace is outside the trusted SSH host context.',
        403
      );
    }
    return workspace;
  }

  private readonly reminders = new TerminalReminders();

  async schedulePane(
    terminalId: string,
    request: TerminalScheduleRequest,
    thread = '',
    shell = false,
    approval?: KomlaOperationContext
  ) {
    const workspace = this.dependencies.findWorkspaceByTerminalId(terminalId);
    const terminal = workspace?.terminals?.find((t) => t.id === terminalId);
    if (!workspace || !terminal || terminalMachine(workspace, terminal).kind !== 'local')
      throw new KomlaOperationError('REMINDER_CONTEXT', 'Select a local terminal.', 409);
    const repeating = 'text' in request && !!(request.intervalMs || request.calendar);
    const requireRecurringAllowed = (): void => {
      if (
        (thread || approval) &&
        repeating &&
        this.dependencies.getConfig().disableRecurringReminders
      )
        throw new KomlaOperationError(
          'REMINDER_DISABLED',
          'Recurring agent reminders are disabled in Agent access.',
          403
        );
    };
    requireRecurringAllowed();
    const binding = this.dependencies.bindReminder?.(terminalId, thread);
    const state = thread ? binding?.state : this.dependencies.bindPane?.(terminalId, shell);
    if (thread && !state)
      throw new KomlaOperationError(
        'REMINDER_CONTEXT',
        'Could not verify the active local Codex conversation.',
        409
      );
    if (approval) {
      const { action, ...details } = request;
      const description = JSON.stringify({ ...details, text: undefined });
      await this.requireTerminalSendApproval(
        approval,
        {
          workspaceId: workspace.id,
          callerTerminalId: approval.terminalId,
          terminal: this.describeTerminal(terminal),
          text: 'text' in request ? request.text : description,
          forced: false,
          allowAlways: false,
          schedule: `${action} ${shell ? 'shell' : 'terminal'} input automation · ${description}`,
        },
        requireRecurringAllowed
      );
    }
    if (request.action === 'create' || request.action === 'edit') {
      if (!state || !binding)
        throw new KomlaOperationError(
          'REMINDER_CONTEXT',
          'No supported agent detected. For a shell, enable shell commands explicitly.',
          409
        );
      const text = typedText(request.text).replaceAll('\t', '    ');
      if (!text.trim()) throw new KomlaOperationError('EMPTY_MESSAGE', 'Enter a prompt.', 400);
      return this.reminders.apply(
        terminalId,
        thread,
        { ...request, text },
        {
          state: () => {
            if (
              (thread || approval) &&
              (!isAgentCapabilityEnabled('terminal.send', this.dependencies.getConfig()) ||
                (repeating && this.dependencies.getConfig().disableRecurringReminders))
            )
              return 'ended';
            const current = this.dependencies.getWorkspace(workspace.id);
            if (!current || current.status === 'trashed') return 'ended';
            const status = terminalAgentState(this.terminalSnapshot(workspace.id, terminalId));
            if (status === 'exited') return 'ended';
            const identity = state();
            if (identity === 'ended') return identity;
            return status === 'idle' || status === 'done' ? identity : 'busy';
          },
          listen: (cancel) => {
            const changed = (id: string) => {
              if (id === terminalId) cancel();
            };
            const exit = this.dependencies.onTerminalExit(changed);
            const reset = this.dependencies.onTerminalReset(changed);
            return () => {
              exit();
              reset();
            };
          },
          send: async (text, enter, check) => {
            const screen = await this.dependencies.readTerminalText(terminalId, 0);
            return screen && check()
              ? binding.send(text, screen.bracketedPaste, check, enter)
              : 'blocked';
          },
        },
        shell
      );
    }
    return this.reminders.apply(terminalId, thread, request);
  }

  private async scheduleReminder(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'terminal.schedule' }>
  ) {
    if (context.sshHostId || context.sshOnly || context.allowedProjectIds)
      throw new KomlaOperationError(
        'REMINDER_CONTEXT',
        'Use the schedule service on the owning host.',
        403
      );
    const id = operation.terminal ?? context.terminalId;
    if (!id)
      throw new KomlaOperationError(
        'REMINDER_CONTEXT',
        'Run this from a managed terminal or supply --terminal.',
        403
      );
    const { terminal } = this.resolveTerminal(context, id);
    const self =
      !context.targeted &&
      context.terminalId === terminal.id &&
      !operation.shell &&
      operation.thread;
    try {
      return await this.schedulePane(
        terminal.id,
        operation.request,
        self || '',
        operation.shell,
        self ? undefined : context
      );
    } catch (error) {
      if (error instanceof KomlaOperationError) throw error;
      throw new KomlaOperationError(
        'REMINDER_INVALID',
        error instanceof Error ? error.message : 'Invalid schedule.',
        400
      );
    }
  }

  private listTerminals(context: KomlaOperationContext): KomlaOperationResults['terminal.list'] {
    const workspace = this.requireWorkspace(context);
    const caller = this.workspaceCaller(context, workspace);
    return {
      terminals: (workspace.terminals ?? []).map((terminal) => ({
        ...this.describeTerminal(terminal),
        ...(terminal.id === caller ? { current: true } : {}),
      })),
    };
  }

  private async readTerminal(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'terminal.read' }>
  ): Promise<KomlaOperationResults['terminal.read']> {
    const { terminal } = this.resolveTerminal(context, operation.terminal);
    const screen = await this.dependencies.readTerminalText(
      terminal.id,
      operation.history ?? TERMINAL_READ_DEFAULT_HISTORY
    );
    if (!screen) throw this.terminalNotRunning(terminal);
    return { terminal: this.describeTerminal(terminal), text: screen.text };
  }

  private async sendToTerminal(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'terminal.send' }>
  ): Promise<KomlaOperationResults['terminal.send']> {
    const { workspace, terminal } = this.resolveTerminal(context, operation.terminal);
    if (terminal.id === callerTerminal(context)) {
      throw new KomlaOperationError(
        'TERMINAL_IS_CALLER',
        'That is the terminal this command runs in; send to another one.',
        400
      );
    }
    const text = typedText(operation.text);
    if (!text.trim()) {
      throw new KomlaOperationError(
        'EMPTY_MESSAGE',
        'The message has no text to type once its control characters are left out.',
        400
      );
    }
    let described = this.describeSendTarget(terminal, operation.force === true);
    const sender = callerTerminal(context) ?? '';
    const callerWorkspace = sender
      ? this.dependencies.findWorkspaceByTerminalId(sender)
      : undefined;
    // Only the trusted SSH tunnel header (`context.sshHostId`) identifies a remote caller;
    // never infer an SSH caller machine from `callerWorkspace`, which can be spoofed or local-copy.
    const callerMachine: DesiredWorkspaceEnvironment = context.sshHostId
      ? { kind: 'ssh', hostId: context.sshHostId }
      : { kind: 'local' };
    const crossHost =
      Boolean(context.sshOnly || context.allowedProjectIds) ||
      !sameMachine(callerMachine, terminalMachine(workspace, terminal));
    // `--force` only matters to an agent waiting for the user, whose question the message answers.
    const forced = operation.force === true && described.state === 'blocked';
    const allowAlways = !forced && !crossHost;
    const alwaysAllowed =
      allowAlways && this.dependencies.getConfig().alwaysAllowTerminalSend === true;
    if (
      !context.userConfirmed &&
      !alwaysAllowed &&
      (forced || !this.allowedTerminalSenders.get(terminal.id)?.has(sender))
    ) {
      described = await this.confirmTerminalSend(context, {
        workspaceId: workspace.id,
        terminal,
        described,
        sender,
        callerWorkspaceId: callerWorkspace?.id,
        text,
        forced,
        allowAlways,
      });
    }
    // Agents enable bracketed paste, so a message of several lines arrives as one.
    const screen = await this.dependencies.readTerminalText(terminal.id, 0);
    if (!screen) throw this.terminalNotRunning(terminal);
    // Watching starts before the message goes, so a quick turn can't end unseen.
    const waiting = operation.wait
      ? this.watchTerminal(workspace.id, terminal.id, {
          timeoutMs: operation.timeoutMs ?? TERMINAL_WAIT_DEFAULT_MS,
          startTimeoutMs: TERMINAL_SEND_START_MS,
          nextTurn: true,
          answering: described.state === 'blocked',
          signal: context.signal,
        })
      : undefined;
    await this.dependencies.submitToTerminal(terminal.id, text, screen.bracketedPaste);
    if (!waiting) return { sent: true, terminal: this.describeTerminal(terminal) };
    return { sent: true, ...this.waitResult(workspace.id, terminal, await waiting) };
  }

  /**
   * Has the user allow the message, then checks the terminal is still the one they were asked
   * about. Returns the terminal as it is then; throws unless it can take the message.
   */
  private async confirmTerminalSend(
    context: KomlaOperationContext,
    {
      workspaceId,
      terminal,
      described,
      sender,
      callerWorkspaceId,
      text,
      forced,
      allowAlways,
    }: {
      workspaceId: string;
      terminal: OperationTerminal;
      described: ReturnType<KomlaOperationService['describeTerminal']>;
      sender: string;
      callerWorkspaceId?: string;
      text: string;
      forced: boolean;
      allowAlways: boolean;
    }
  ): Promise<ReturnType<KomlaOperationService['describeTerminal']>> {
    this.watchTerminalChanges();
    const targetEpoch = this.terminalEpoch(terminal.id);
    const senderEpoch = this.terminalEpoch(sender);
    return this.requireTerminalSendApproval(
      context,
      {
        workspaceId,
        ...(sender ? { callerTerminalId: sender } : {}),
        ...(callerWorkspaceId ? { callerWorkspaceId } : {}),
        terminal: described,
        text,
        forced,
        allowAlways,
      },
      () => {
        // The user took their time: what they allowed may not be what is there now.
        const current = this.dependencies
          .getWorkspace(workspaceId)
          ?.terminals?.find((candidate) => candidate.id === terminal.id);
        if (
          !current ||
          targetEpoch !== this.terminalEpoch(terminal.id) ||
          senderEpoch !== this.terminalEpoch(sender)
        ) {
          throw this.terminalChanged(terminal);
        }
        const now = this.describeSendTarget(current, forced);
        // A forced message was allowed as the answer to the question the user saw.
        if (forced && (now.state !== 'blocked' || now.message !== described.message)) {
          throw this.terminalChanged(terminal);
        }
        if (!forced) this.allowTerminalSender(terminal.id, sender);
        return now;
      }
    );
  }

  private allowTerminalSender(terminalId: string, sender: string): void {
    const senders = this.allowedTerminalSenders.get(terminalId) ?? new Set<string>();
    senders.add(sender);
    this.allowedTerminalSenders.set(terminalId, senders);
  }

  /** Starts forgetting allowed senders as terminals exit or start another program. */
  private watchTerminalChanges(): void {
    if (this.watchingTerminals) return;
    this.watchingTerminals = true;
    const changed = (terminalId: string): void => {
      this.terminalEpochs.set(terminalId, this.terminalEpoch(terminalId) + 1);
      this.allowedTerminalSenders.delete(terminalId);
      for (const allowed of this.allowedTerminalSenders.values()) allowed.delete(terminalId);
    };
    this.dependencies.onTerminalExit(changed);
    this.dependencies.onTerminalReset(changed);
  }

  /** How many times a terminal has exited or started another program since Komla watched. */
  private terminalEpoch(terminalId: string): number {
    return this.terminalEpochs.get(terminalId) ?? 0;
  }

  private terminalChanged(terminal: OperationTerminal): KomlaOperationError {
    return new KomlaOperationError(
      'TERMINAL_CHANGED',
      `${terminalLabel(terminal)} changed while the user decided, so nothing was typed. Read it with \`komla read ${terminal.id}\` and send again if it still fits.`,
      409
    );
  }

  /** The terminal as it is, unless `komla send` can't type into it now. */
  private describeSendTarget(
    terminal: OperationTerminal,
    forced: boolean
  ): ReturnType<KomlaOperationService['describeTerminal']> {
    const described = this.describeTerminal(terminal);
    if (described.state === 'exited') throw this.terminalNotRunning(terminal);
    if (described.state === 'blocked' && !forced) {
      throw new KomlaOperationError(
        'TERMINAL_BLOCKED',
        `${terminalLabel(terminal)} is waiting for the user${described.message ? `: ${described.message}` : ''}. Read it with \`komla read ${terminal.id}\` and ask the user; don't answer for them. --force sends anyway.`,
        409,
        { terminal: described }
      );
    }
    return described;
  }

  /** Has the user allow the message, then returns what `recheck` finds; throws unless they do. */
  private async requireTerminalSendApproval<T>(
    context: KomlaOperationContext,
    request: TerminalSendApprovalRequest,
    recheck: () => T
  ): Promise<T> {
    const label = terminalLabel(request.terminal);
    const { current } = await this.askForApproval({
      capabilities: ['terminal.send'],
      signal: context.signal,
      timeoutMs: TERMINAL_SEND_APPROVAL_MS,
      ask: (signal) => this.dependencies.approveTerminalSend(request, signal),
      refused: (decision) =>
        decision === 'cancel'
          ? new KomlaOperationError(
              'TERMINAL_SEND_DECLINED',
              `The user declined to let this message into ${label}. Ask them before sending it again.`,
              403
            )
          : new KomlaOperationError(
              'TERMINAL_SEND_UNAPPROVED',
              `The user didn't answer Komla's request to allow this message into ${label}, or no Komla window could show it. Nothing was typed.`,
              403
            ),
      recheck,
      ...(request.allowAlways
        ? { allowAlways: () => this.dependencies.allowTerminalSendAlways() }
        : {}),
    });
    return current;
  }

  /**
   * Asks the user for a value in the workspace's callout and has Komla write it, then says only
   * whether it was written: the value never reaches the caller.
   */
  private async askForSecret(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'secret.ask' }>
  ): Promise<KomlaOperationResults['secret.ask']> {
    const workspace = this.requireWorkspace(context);
    const nameProblem =
      operation.name === undefined ? undefined : secretNameProblem(operation.name);
    if (nameProblem) throw new KomlaOperationError('INVALID_SECRET_NAME', nameProblem, 400);
    const callerId = callerTerminal(context);
    const asker = workspace.terminals?.find((terminal) => terminal.id === callerId)?.name;
    let timedOut = false;
    const ended = await askUntil(context.signal, operation.timeoutMs, async (signal) => {
      try {
        return await this.dependencies.askForSecret(
          {
            workspaceId: workspace.id,
            file: operation.file,
            ...(operation.name !== undefined ? { name: operation.name } : {}),
            ...(operation.reason !== undefined ? { reason: operation.reason } : {}),
            ...(asker ? { asker } : {}),
            ...(callerId ? { terminalId: callerId } : {}),
          },
          signal
        );
      } catch (error) {
        if (error instanceof SecretAskError) {
          throw new KomlaOperationError(error.code, error.message, 400);
        }
        throw error;
      } finally {
        timedOut = signal.reason === ASK_TIMED_OUT;
      }
    });
    if (ended.outcome !== 'saved')
      throw unsavedSecretError(ended.outcome, operation.file, timedOut);
    return {
      secret: {
        workspaceId: workspace.id,
        file: operation.file,
        ...(operation.name !== undefined ? { name: operation.name } : {}),
        kept: ended.kept,
      },
    };
  }

  private async waitForTerminal(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'terminal.wait' }>
  ): Promise<KomlaOperationResults['terminal.wait']> {
    const { workspace, terminal } = this.resolveTerminal(context, operation.terminal);
    if (terminal.id === callerTerminal(context)) {
      throw new KomlaOperationError(
        'TERMINAL_IS_CALLER',
        'That is the terminal this command runs in, which can’t end its turn while it waits.',
        400
      );
    }
    // A new terminal's agent may not have started its first turn yet.
    const starting =
      operation.output === undefined &&
      terminal.attention === undefined &&
      terminal.createdAt !== undefined &&
      Date.now() - terminal.createdAt < TERMINAL_STARTUP_MS;
    const result = await this.watchTerminal(workspace.id, terminal.id, {
      timeoutMs: operation.timeoutMs ?? TERMINAL_WAIT_DEFAULT_MS,
      ...(operation.output !== undefined ? { output: operation.output } : {}),
      ...(starting ? { startTimeoutMs: TERMINAL_STARTUP_MS } : {}),
      signal: context.signal,
    });
    return this.waitResult(workspace.id, terminal, result);
  }

  private async runInTerminal(
    context: KomlaOperationContext,
    operation: Extract<KomlaOperation, { type: 'terminal.run' }>
  ): Promise<KomlaOperationResults['terminal.run']> {
    const workspace = this.requireWorkspace(context);
    const name = operation.name ?? commandTabName(operation.command);
    const caller = callerTerminal(context);
    // Everything the new terminal raises is its command's, however soon it comes.
    const since = Date.now();
    const beside =
      operation.split && workspace.terminals?.some((terminal) => terminal.id === caller)
        ? caller
        : undefined;
    const { id } = await this.dependencies.addCommandTerminal(
      workspace.id,
      operation.command,
      name,
      operation.split,
      ...(operation.notify ? [{ notify: true }] : [])
    );
    this.dependencies.publish(IPC.WORKSPACE_AGENT_TAB_ADDED, {
      workspaceId: workspace.id,
      terminalId: id,
      ...(operation.split ? { split: operation.split } : {}),
      ...(beside ? { besideTerminalId: beside } : {}),
    });
    const terminal: OperationTerminal = this.dependencies
      .getWorkspace(workspace.id)
      ?.terminals?.find((candidate) => candidate.id === id) ?? { id, name };
    if (!operation.wait) {
      return { workspaceId: workspace.id, terminal: this.describeTerminal(terminal) };
    }
    const result = await this.watchTerminal(workspace.id, id, {
      timeoutMs: operation.timeoutMs ?? TERMINAL_WAIT_DEFAULT_MS,
      // The command's start waits on the terminal's shell.
      startTimeoutMs: TERMINAL_STARTUP_MS,
      since,
      signal: context.signal,
    });
    return { workspaceId: workspace.id, ...this.waitResult(workspace.id, terminal, result) };
  }

  /**
   * Why the wait returned, with the done's, error's or question's text, which the terminal may no
   * longer show once the user saw it.
   */
  private waitResult(
    workspaceId: string,
    terminal: OperationTerminal,
    { reason, attention }: TerminalWaitResult
  ): {
    reason: TerminalWaitReason;
    message?: string;
    exitCode?: number;
    terminal: ReturnType<KomlaOperationService['describeTerminal']>;
  } {
    const current =
      this.dependencies
        .getWorkspace(workspaceId)
        ?.terminals?.find((candidate) => candidate.id === terminal.id) ?? terminal;
    const message = attentionText(attention);
    return {
      reason,
      ...(message ? { message } : {}),
      ...(attention?.exitCode !== undefined ? { exitCode: attention.exitCode } : {}),
      terminal: this.describeTerminal(current),
    };
  }

  private watchTerminal(
    workspaceId: string,
    terminalId: string,
    options: TerminalWaitOptions
  ): Promise<TerminalWaitResult> {
    return waitForTerminal(
      {
        snapshot: () => this.terminalSnapshot(workspaceId, terminalId),
        onChange: (listener) =>
          this.dependencies.onWorkspaceUpdated((id) => {
            if (id === workspaceId) listener();
          }),
        onAttention: (listener) =>
          this.dependencies.onAttentionRaised((attention) => {
            if (attention.terminalId === terminalId) listener(attention);
          }),
        onPromptSubmitted: (listener) =>
          this.dependencies.onPromptSubmitted((id) => {
            if (id === terminalId) listener();
          }),
        onOutput: (listener) =>
          this.dependencies.onTerminalOutput((id, data) => {
            if (id === terminalId) listener(data);
          }),
        onExit: (listener) =>
          this.dependencies.onTerminalExit((id) => {
            if (id === terminalId) listener();
          }),
      },
      options
    );
  }

  private terminalSnapshot(workspaceId: string, terminalId: string): TerminalWaitSnapshot {
    const terminal = this.dependencies
      .getWorkspace(workspaceId)
      ?.terminals?.find((candidate) => candidate.id === terminalId);
    return this.snapshotOf(terminal);
  }

  private snapshotOf(terminal: OperationTerminal | undefined): TerminalWaitSnapshot {
    const run = terminal?.commandRun;
    // A command `komla run` started quietly raises no attention, but waits end on it as on one.
    const attention = run ? commandRunAttention(run) : terminal?.attention;
    return {
      running: terminal !== undefined && this.isTerminalRunning(terminal),
      working: terminal?.agentActive === true || run?.running === true,
      ...(attention ? { attention } : {}),
    };
  }

  /** A tab `launch --here` just opened may not have its program yet, which isn't an exit. */
  private isTerminalRunning(terminal: OperationTerminal): boolean {
    if (this.dependencies.isTerminalRunning(terminal.id)) return true;
    return (
      terminal.status !== 'stopped' &&
      terminal.createdAt !== undefined &&
      Date.now() - terminal.createdAt < TERMINAL_STARTUP_MS
    );
  }

  private describeTerminal(terminal: OperationTerminal): {
    id: string;
    name?: string;
    state: ReturnType<typeof terminalAgentState>;
    message?: string;
  } {
    const state = terminalAgentState(this.snapshotOf(terminal));
    const attention = terminal.attention;
    const message =
      state === 'blocked' || state === 'done' || state === 'error'
        ? attentionText(attention)
        : undefined;
    return {
      id: terminal.id,
      ...(terminal.name ? { name: terminal.name } : {}),
      state,
      ...(message ? { message } : {}),
    };
  }

  /**
   * The terminal `selector` names in the calling workspace: its id, or its tab's name. A name
   * several tabs share names none of them, and the refusal lists their ids to pick from.
   */
  private resolveTerminal(
    context: KomlaOperationContext,
    selector: string
  ): { workspace: KomlaOperationWorkspace; terminal: OperationTerminal } {
    const workspace = this.requireWorkspace(context);
    const terminals = workspace.terminals ?? [];
    const byId = terminals.find((terminal) => terminal.id === selector);
    if (byId) return { workspace, terminal: byId };
    const wanted = selector.trim().toLowerCase();
    const named = terminals.filter((terminal) => terminal.name?.trim().toLowerCase() === wanted);
    if (named.length === 1) return { workspace, terminal: named[0] };
    if (named.length > 1) {
      const candidates = named.map((terminal) => terminal.id);
      throw new KomlaOperationError(
        'TERMINAL_AMBIGUOUS',
        `Several terminals here are named ${selector} (${candidates.join(', ')}); name one by its id.`,
        409,
        { candidates }
      );
    }
    throw new KomlaOperationError(
      'TERMINAL_NOT_FOUND',
      `This workspace has no terminal ${selector}; \`komla terminals\` lists them.`,
      404
    );
  }

  private terminalNotRunning(terminal: OperationTerminal): KomlaOperationError {
    return new KomlaOperationError(
      'TERMINAL_NOT_RUNNING',
      `${terminalLabel(terminal)} has no program running on this computer, yet or any more.`,
      409
    );
  }

  private requireWorkspace(
    context: KomlaOperationContext,
    { forTrash = false } = {}
  ): KomlaOperationWorkspace {
    const workspace = this.resolveWorkspace(context, forTrash);
    if (!workspace) {
      const fallback = context.cwd
        ? this.dependencies.resolveWorkspaceByCwd(context.cwd, context.sshHostId, forTrash)
        : undefined;
      if (context.targeted) {
        throw new KomlaOperationError(
          'WORKSPACE_NOT_FOUND',
          `No workspace has the id ${context.workspaceId}; \`komla workspace list --json\` lists them.`,
          404
        );
      }
      throw new KomlaOperationError(
        'WORKSPACE_NOT_FOUND',
        fallback?.error ??
          (context.cwd
            ? `No matching workspace found for cwd: ${context.cwd}`
            : 'The current Komla workspace could not be resolved.'),
        404
      );
    }
    return workspace;
  }

  private askForApproval<T>(request: ApprovalRequest<T>): Promise<{ always: boolean; current: T }> {
    return askForApproval((capability) => this.requireCapability(capability), request);
  }

  private requireCapability(capability: AgentCapabilityId | undefined): void {
    if (!capability || isAgentCapabilityEnabled(capability, this.dependencies.getConfig())) return;
    throw new KomlaOperationError(
      'CAPABILITY_DISABLED',
      turnedOffCapabilityMessage(capability),
      403,
      { capability }
    );
  }

  private isLaunchablePreset(preset: AgentPreset): boolean {
    return Boolean(preset.openCommand.trim() || preset.promptCommand.trim());
  }

  /**
   * Where `komla launch` from this caller starts a workspace in the caller's project, by the
   * rules `workspaceLaunchParams` places it with. A pinned host that isn't ready is still named:
   * the launch is refused rather than started elsewhere.
   */
  private workspaceLaunchEnvironment(
    context: KomlaOperationContext,
    projectSelector?: string
  ): DesiredWorkspaceEnvironment {
    // As `resolveWorkspaceLaunchTarget` finds it, so a caller in a project's folder outside
    // every workspace hears where that project starts.
    const resolvedWorkspace = this.resolveWorkspace(context);
    const contextResolution =
      !projectSelector && !resolvedWorkspace && context.cwd
        ? this.dependencies.resolveProjectByCwd(context.cwd, context.sshHostId)
        : undefined;
    const workspace = resolvedWorkspace ?? contextResolution?.sourceWorkspace;
    const target: { project?: KomlaOperationProject; scratch?: true } = projectSelector
      ? this.resolveProjectOrScratch(projectSelector, {
          ...context,
          sshOnly: context.sshOnly || Boolean(context.sshHostId),
        })
      : isScratchWorkspace(workspace)
        ? { scratch: true }
        : {
            project: workspace?.projectId
              ? this.dependencies.getProject(workspace.projectId)
              : contextResolution?.project,
          };
    const project = target.scratch ? undefined : target.project;
    if (target.scratch && isScratchWorkspace(workspace) && workspace?.backend?.kind === 'ssh') {
      return this.workspaceEnvironment(workspace);
    }
    const source = target.scratch ? undefined : this.launchSourceWorkspace(project, workspace);
    if (source?.backend?.kind === 'ssh') return this.workspaceEnvironment(source);
    if (context.sshHostId) return { kind: 'ssh', hostId: context.sshHostId };
    const placement = agentLaunchWorkspacePlacement(
      this.dependencies.getConfig(),
      {
        mode: target.scratch || project?.kind === 'directory' ? 'directory' : 'worktree',
        scratch: target.scratch,
        sourceIsSsh: false,
        projectEnvironment: project?.agentLaunchEnvironment,
      },
      (hostId) => this.dependencies.isSshHostReady(hostId)
    );
    if ('unreadyHostId' in placement) return { kind: 'ssh', hostId: placement.unreadyHostId };
    return placement.environment ?? { kind: 'local' };
  }

  /** An environment as results show it, with the SSH host's name beside its id. */
  private namedEnvironment(
    environment: DesiredWorkspaceEnvironment
  ): DesiredWorkspaceEnvironment | { kind: 'ssh'; hostId: string; hostName: string } {
    if (environment.kind !== 'ssh') return environment;
    const host = this.dependencies.listSshHosts().find(({ id }) => id === environment.hostId);
    return host ? { ...environment, hostName: host.name } : environment;
  }

  private workspaceEnvironment(workspace: KomlaOperationWorkspace): DesiredWorkspaceEnvironment {
    if (workspace.backend?.kind === 'ssh') {
      return { kind: 'ssh', hostId: workspace.backend.hostId };
    }
    return { kind: 'local' };
  }
}
