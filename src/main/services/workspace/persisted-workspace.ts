import { normalizeRecentLinks } from '../../../shared/lib/recent-links';
import { normalizeSavedLayout } from '../../../shared/lib/saved-layout';
import { normalizeSshTargetBranch } from '../../../shared/lib/ssh-target-branch';
import {
  encodeTerminalExecution,
  isResumable,
  persistedRemoteSessionActive,
} from '../../../shared/lib/terminal-execution-state';
import { normalizeVirtualDesktops } from '../../../shared/lib/virtual-desktops';
import {
  normalizePersistedWorkspaceMarkers,
  savedWorkspaceMarkers,
} from '../../../shared/lib/workspace-markers';
import { persistedWorkspaceProvision } from '../../../shared/lib/workspace-provision-state';
import {
  MAX_WORKSPACE_TAG_TOOLTIP,
  normalizeWorkspaceTagName,
  PULL_REQUEST_TAG_STATES,
  type PullRequestTagState,
} from '../../../shared/lib/workspace-tags';
import { STATUS_ITEM_ID_PATTERN } from '../../../shared/types/status-items';
import { isLocalTerminalExecutionLocation } from '../../../shared/types/terminal';
import {
  isSshWorkspace,
  needsAttention,
  pickWorkspaceAttention,
  SECRET_REQUEST_ATTENTION_SOURCE,
  type WorkspaceBackend,
  type WorkspaceCustomNameSource,
  type WorkspaceGitStatusSnapshot,
} from '../../../shared/types/workspace';
import { migrate } from '../../lib/migration';
import { isAbsolutePath, isRunnableProgram } from '../../lib/program-resume-osc';
import { normalizePersistedTerminalLayout } from '../ssh-workspace-sync/terminal-layout';

import { normalizePromptSubmits } from './prompt-submits';

import type {
  Terminal,
  TerminalExecutionLocation,
  Workspace,
  WorkspaceAttention,
  WorkspaceAttentionSource,
  WorkspaceRecentLink,
  WorkspaceSavedLayout,
  WorkspaceStatus,
  WorkspaceVirtualDesktop,
} from '../../../shared/types';
import type { TerminalAttention } from '../terminal-attention/terminal-attention';

export const WORKSPACE_VERSION = 1;

const WORKSPACE_MIGRATIONS: Record<
  number,
  (data: Record<string, unknown>) => Record<string, unknown>
> = {};

// What we persist (including recoverable SSH terminal identities). A type alias, not an
// interface, so it converts to and from the Record that migrate() works on.
export type PersistedWorkspace = {
  _version?: number;
  id: string;
  name: string;
  customName?: string;
  customDescription?: string;
  customNameSource?: WorkspaceCustomNameSource;
  customNameGeneratedAt?: number;
  promptSubmitsSinceCustomNameGeneration?: number;
  workingDirectory: string;
  backend?: WorkspaceBackend;
  lastKnownGitStatus?: WorkspaceGitStatusSnapshot;
  scratch?: boolean;
  branchName?: string;
  isWorktree: boolean;
  projectId: string | null;
  repoName?: string;
  baseBranch?: string;
  branchedFrom?: string;
  primaryTerminalId?: string;
  lastDynamicTitle?: string;
  terminals?: Array<{
    id: string;
    name: string;
    dynamicTitle?: string;
    createdAt: number;
    layoutHint?: Terminal['layoutHint'];
    setupStepId?: string;
    executionLocation?: TerminalExecutionLocation;
    remoteSessionActive?: boolean;
    attention?: WorkspaceAttention;
    activeAgentSources?: Record<string, number>;
    /** When its agent started working, saved with `activeAgentSources`. */
    agentActiveSince?: number;
    pendingSeen?: Terminal['pendingSeen'];
    lastAcceptedHookDeliveryId?: string;
    lastJournalDeliveryId?: string;
    agentCommand?: string[];
    /** A command `komla run` started quietly, whose end must stay quiet after a relaunch. */
    quietCommand?: boolean;
  }>;
  terminalLayout?: Workspace['terminalLayout'];
  windowId: string | null;
  categoryId: string | null;
  createdAt: number;
  lastActivityAt: number;
  lastStoppedAt?: number;
  /** A local workspace that was running when Komla last quit, so the next launch can restart it. */
  runningAtQuit?: boolean;
  /** Its local agents' commands to resume them (OSC 7577). */
  programResumes?: Workspace['programResumes'];
  order: number;
  unread?: Workspace['unread'];
  pinned?: boolean;
  tag?: string;
  tagSource?: Workspace['tagSource'];
  tagTooltip?: string;
  /** Markers without a spinner: work under way ends with Komla. */
  markers?: Workspace['markers'];
  pullRequestState?: Workspace['pullRequestState'];
  snoozedUntil?: number;
  wakesOnNotification?: boolean;
  needsAttention?: boolean;
  attention?: WorkspaceAttention;
  status?: WorkspaceStatus;
  trashedAt?: number;
  movedToWorkspaceId?: string;
  promptSubmits?: Workspace['promptSubmits'];
  provisioning?: boolean;
  provisionStatus?: string;
  provisioningRepoPath?: string;
  provisioningBranchCreated?: boolean;
  provisioningWorktreeCreated?: boolean;
  presetId?: string | null;
  agentCommand?: string[];
  agentInChat?: boolean;
  launchModeId?: string | null;
  reasoningLevelId?: string | null;
  modelId?: string | null;
  otherAgentSettings?: Workspace['otherAgentSettings'];
  linkedWorkspaceIds?: string[];
  /** Whether the workspace's file panel is open. */
  fileTreeOpen?: boolean;
  fileTreeMode?: Workspace['fileTreeMode'];
  sidebarPanelId?: string;
  savedLayout?: WorkspaceSavedLayout;
  recentLinks?: WorkspaceRecentLink[];
  virtualDesktops?: WorkspaceVirtualDesktop[];
  color?: string | null;
  defaultActionId?: string;
  paneDefaultActionId?: string;
};

function normalizePersistedAttention(value: unknown): WorkspaceAttention | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const attention = value as Partial<WorkspaceAttention>;
  if (
    !['input-required', 'turn-complete', 'error', 'idle', 'generic'].includes(
      attention.kind ?? ''
    ) ||
    typeof attention.source !== 'string' ||
    typeof attention.updatedAt !== 'number' ||
    !Number.isFinite(attention.updatedAt) ||
    // The Secret request it showed ended with the Komla that saved it.
    attention.source === SECRET_REQUEST_ATTENTION_SOURCE
  ) {
    return undefined;
  }
  return {
    kind: attention.kind as WorkspaceAttention['kind'],
    source: attention.source,
    updatedAt: attention.updatedAt,
    ...(typeof attention.title === 'string' ? { title: attention.title } : {}),
    ...(typeof attention.body === 'string' ? { body: attention.body } : {}),
    ...(typeof attention.color === 'string' ? { color: attention.color } : {}),
    ...(typeof attention.badge === 'string' ? { badge: attention.badge } : {}),
    ...(typeof attention.icon === 'string' ? { icon: attention.icon } : {}),
    ...(typeof attention.iconColor === 'string' ? { iconColor: attention.iconColor } : {}),
    ...(typeof attention.message === 'string' ? { message: attention.message } : {}),
    ...(typeof attention.terminalId === 'string' ? { terminalId: attention.terminalId } : {}),
    ...(attention.seen === true ? { seen: true } : {}),
    ...(Number.isSafeInteger(attention.exitCode) ? { exitCode: attention.exitCode } : {}),
    ...(typeof attention.deliveryId === 'string' ? { deliveryId: attention.deliveryId } : {}),
  };
}

export function normalizePersistedSshTerminals(value: PersistedWorkspace['terminals']): Terminal[] {
  if (!Array.isArray(value)) return [];
  const terminals: Terminal[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (
      !item ||
      isLocalTerminalLocation(item.executionLocation) ||
      typeof item.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(item.id) ||
      seen.has(item.id) ||
      typeof item.name !== 'string' ||
      typeof item.createdAt !== 'number'
    ) {
      continue;
    }
    seen.add(item.id);
    terminals.push({
      id: item.id,
      name: item.name,
      status: 'stopped',
      createdAt: item.createdAt,
      dynamicTitle: typeof item.dynamicTitle === 'string' ? item.dynamicTitle : undefined,
      layoutHint:
        item.layoutHint === 'tab' ||
        item.layoutHint === 'split-right' ||
        item.layoutHint === 'split-bottom'
          ? item.layoutHint
          : undefined,
      ...(typeof item.setupStepId === 'string' && item.setupStepId
        ? { setupStepId: item.setupStepId }
        : {}),
      executionLocation: 'workspace',
      ...encodeTerminalExecution({ kind: 'restored', persistedActive: item.remoteSessionActive }),
      attention: normalizePersistedAttention(item.attention),
      ...(typeof item.pendingSeen?.source === 'string' &&
      typeof item.pendingSeen.deliveryId === 'string'
        ? {
            pendingSeen: {
              source: item.pendingSeen.source,
              deliveryId: item.pendingSeen.deliveryId,
            },
          }
        : {}),
      lastAcceptedHookDeliveryId:
        typeof item.lastAcceptedHookDeliveryId === 'string'
          ? item.lastAcceptedHookDeliveryId
          : undefined,
      lastJournalDeliveryId:
        typeof item.lastJournalDeliveryId === 'string' ? item.lastJournalDeliveryId : undefined,
      ...(isCommandWords(item.agentCommand) ? { agentCommand: item.agentCommand } : {}),
      ...(item.quietCommand === true ? { quietCommand: true } : {}),
    });
  }
  return terminals;
}

/** A program and its arguments, as a launch's `agentCommand` saves them. */
function isCommandWords(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((word) => typeof word === 'string') &&
    value[0] !== ''
  );
}

function normalizePersistedActiveAgentSources(
  value: unknown
): Map<WorkspaceAttentionSource, number> {
  const sources = new Map<WorkspaceAttentionSource, number>();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return sources;
  for (const [source, count] of Object.entries(value)) {
    if (
      source.length < 1 ||
      source.length > 64 ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 1
    ) {
      continue;
    }
    sources.set(source, count);
  }
  return sources;
}

/** A saved time an agent started working; a time still to come counts as now when restored. */
function normalizePersistedAgentActiveSince(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

const GIT_FILE_STATUSES = new Set(['added', 'modified', 'deleted', 'renamed', 'untracked']);

function hasFieldsOfType(
  value: unknown,
  keys: readonly string[],
  type: 'boolean' | 'number' | 'string'
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    keys.every((key) => typeof (value as Record<string, unknown>)[key] === type)
  );
}

function normalizeLastKnownGitStatus(value: unknown): WorkspaceGitStatusSnapshot | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const snapshot = value as Record<string, unknown>;
  const branchNumberKeys = [
    'behindTargetBranch',
    'aheadTargetBranch',
    'unpushedCommits',
    'behindRemote',
    'targetBranchAheadRemote',
    'targetBranchBehindRemote',
  ] as const;
  const branch = snapshot['branch'];
  if (
    typeof snapshot['updatedAt'] !== 'number' ||
    (snapshot['lastConfirmedAt'] !== undefined &&
      snapshot['lastConfirmedAt'] !== null &&
      (typeof snapshot['lastConfirmedAt'] !== 'number' ||
        !Number.isFinite(snapshot['lastConfirmedAt']))) ||
    !hasFieldsOfType(branch, branchNumberKeys, 'number') ||
    !hasFieldsOfType(branch, ['mainBranch', 'defaultBranch', 'currentBranch'], 'string') ||
    !hasFieldsOfType(branch, ['hasRemote', 'hasOriginRemote', 'targetBranchHasRemote'], 'boolean')
  ) {
    return undefined;
  }

  const diff = snapshot['diff'] as Record<string, unknown> | undefined;
  const files = diff?.['files'];
  const summary = diff?.['summary'];
  if (
    !Array.isArray(files) ||
    !hasFieldsOfType(summary, ['additions', 'deletions', 'filesChanged'], 'number') ||
    !files.every(
      (file) =>
        hasFieldsOfType(file, ['path', 'status'], 'string') &&
        GIT_FILE_STATUSES.has(file['status'] as string) &&
        hasFieldsOfType(file, ['staged'], 'boolean') &&
        hasFieldsOfType(file, ['additions', 'deletions'], 'number') &&
        (file['originalPath'] === undefined || typeof file['originalPath'] === 'string') &&
        (file['isDirectory'] === undefined || typeof file['isDirectory'] === 'boolean')
    )
  ) {
    return undefined;
  }

  return value as WorkspaceGitStatusSnapshot;
}

export function isValidPersistedWorkspace(obj: unknown): obj is PersistedWorkspace {
  if (typeof obj !== 'object' || obj === null) return false;
  const w = obj as Record<string, unknown>;
  return (
    typeof w['id'] === 'string' &&
    typeof w['name'] === 'string' &&
    typeof w['workingDirectory'] === 'string' &&
    typeof w['isWorktree'] === 'boolean' &&
    (typeof w['projectId'] === 'string' || w['projectId'] === null) &&
    (typeof w['windowId'] === 'string' || w['windowId'] === null) &&
    (typeof w['categoryId'] === 'string' || w['categoryId'] === null) &&
    typeof w['createdAt'] === 'number' &&
    typeof w['lastActivityAt'] === 'number' &&
    typeof w['order'] === 'number'
  );
}

function isRemoteFullPath(path: unknown): boolean {
  return typeof path === 'string' && path.startsWith('/') && !path.split('/').includes('..');
}

function normalizeWorkspaceBackend(value: unknown): WorkspaceBackend | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const backend = value as Record<string, unknown>;
  if (backend.kind === 'local') return { kind: 'local' };
  if (
    backend.kind === 'ssh' &&
    backend.scratch === true &&
    typeof backend.hostId === 'string' &&
    typeof backend.remoteDirectory === 'string'
  ) {
    const folder = backend.folder === true && isRemoteFullPath(backend.basePath);
    return {
      kind: 'ssh',
      hostId: backend.hostId,
      remoteDirectory: backend.remoteDirectory,
      scratch: true,
      ...(folder ? { folder: true, basePath: backend.basePath as string } : {}),
    };
  }
  if (
    backend.kind === 'ssh' &&
    typeof backend.hostId === 'string' &&
    typeof backend.remoteDirectory === 'string' &&
    typeof backend.remoteRepoPath === 'string' &&
    typeof backend.remoteProjectRoot === 'string' &&
    typeof backend.gitUrl === 'string'
  ) {
    const baseBranch =
      typeof backend.baseBranch === 'string'
        ? normalizeSshTargetBranch(backend.baseBranch)
        : undefined;
    return {
      kind: 'ssh',
      hostId: backend.hostId,
      remoteDirectory: backend.remoteDirectory,
      remoteRepoPath: backend.remoteRepoPath,
      remoteProjectRoot: backend.remoteProjectRoot,
      gitUrl: backend.gitUrl,
      ...(typeof backend.resolvedGitUrl === 'string'
        ? { resolvedGitUrl: backend.resolvedGitUrl }
        : {}),
      ...(typeof backend.projectId === 'string' ? { projectId: backend.projectId } : {}),
      ...(typeof backend.projectName === 'string' ? { projectName: backend.projectName } : {}),
      ...(typeof backend.branchName === 'string' ? { branchName: backend.branchName } : {}),
      ...(backend.checkoutExistingBranch === true ? { checkoutExistingBranch: true } : {}),
      ...(baseBranch ? { baseBranch } : {}),
      ...(typeof backend.defaultBranch === 'string'
        ? { defaultBranch: backend.defaultBranch }
        : {}),
      ...(typeof backend.startPoint === 'string' ? { startPoint: backend.startPoint } : {}),
    };
  }
  return undefined;
}

function normalizeCustomNameSource(value: unknown): WorkspaceCustomNameSource | undefined {
  return value === 'generated' || value === 'manual' ? value : undefined;
}

function isLocalTerminalLocation(location: TerminalExecutionLocation | undefined): boolean {
  return isLocalTerminalExecutionLocation(location);
}

/** Resume commands as saved: the primary Terminal's marked, as local Terminals aren't saved. */
function markPrimaryProgramResume(
  resumes: Workspace['programResumes'],
  primaryTerminalId: string | undefined
): Workspace['programResumes'] {
  if (!resumes || !primaryTerminalId || !resumes[primaryTerminalId]) return resumes;
  return Object.fromEntries(
    Object.entries(resumes).map(([terminalId, { primary: _primary, ...resume }]) => [
      terminalId,
      terminalId === primaryTerminalId ? { ...resume, primary: true } : resume,
    ])
  );
}

/** Saved resume commands, without any a hand-edited file broke. */
function normalizeProgramResumes(value: unknown): Workspace['programResumes'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const resumes: NonNullable<Workspace['programResumes']> = {};
  for (const [terminalId, resume] of Object.entries(value as Record<string, unknown>)) {
    if (!resume || typeof resume !== 'object') continue;
    const { argv, cwd, primary } = resume as { argv?: unknown; cwd?: unknown; primary?: unknown };
    if (
      !Array.isArray(argv) ||
      argv.length === 0 ||
      argv.length > 64 ||
      !argv.every((element) => typeof element === 'string') ||
      !isRunnableProgram(argv[0])
    ) {
      continue;
    }
    if (cwd !== undefined && (typeof cwd !== 'string' || !isAbsolutePath(cwd))) continue;
    resumes[terminalId] = {
      argv: [...argv],
      ...(cwd !== undefined && { cwd }),
      ...(primary === true && { primary }),
    };
  }
  return Object.keys(resumes).length > 0 ? resumes : undefined;
}

export function hydrateWorkspace(rawPersisted: PersistedWorkspace): {
  workspace: Workspace;
  /** Saved spinner sources by Terminal id, restored once the workspace is in the store. */
  agentSources: Map<string, Map<WorkspaceAttentionSource, number>>;
  /** When each Terminal's agent started working, saved with its spinner sources. */
  agentStartedAt: Map<string, number>;
  /** Whether it was saved as running when Komla last quit, outside the Trash. */
  runningAtQuit: boolean;
} {
  const { runningAtQuit: persistedRunningAtQuit, ...persisted } = migrate(
    rawPersisted,
    WORKSPACE_VERSION,
    WORKSPACE_MIGRATIONS
  ) as PersistedWorkspace;

  const backend = normalizeWorkspaceBackend(persisted.backend);
  const terminals =
    backend?.kind === 'ssh' ? normalizePersistedSshTerminals(persisted.terminals) : [];
  const persistedPrimaryTerminalId = terminals.some(
    (terminal) => terminal.id === persisted.primaryTerminalId
  )
    ? persisted.primaryTerminalId
    : terminals[0]?.id;
  const persistedAttention = normalizePersistedAttention(persisted.attention);
  // Local terminals are recreated on launch. Their last notification belongs to
  // the workspace until it is opened, without a stale pane id.
  if (persistedAttention && backend?.kind !== 'ssh') delete persistedAttention.terminalId;
  const inTrash = persisted.status === 'trashed';
  const workspace: Workspace = {
    ...persisted,
    agentCommand: isCommandWords(persisted.agentCommand) ? persisted.agentCommand : undefined,
    agentInChat: persisted.agentInChat === true ? true : undefined,
    promptSubmits: normalizePromptSubmits(persisted.promptSubmits),
    programResumes: normalizeProgramResumes(persisted.programResumes),
    tag:
      typeof persisted.tag === 'string'
        ? normalizeWorkspaceTagName(persisted.tag) || undefined
        : undefined,
    tagSource: persisted.tagSource === 'pull-request' ? 'pull-request' : undefined,
    tagTooltip:
      persisted.tag && typeof persisted.tagTooltip === 'string'
        ? persisted.tagTooltip.slice(0, MAX_WORKSPACE_TAG_TOOLTIP) || undefined
        : undefined,
    markers: normalizePersistedWorkspaceMarkers(persisted.markers),
    pullRequestState: PULL_REQUEST_TAG_STATES.includes(
      persisted.pullRequestState as PullRequestTagState
    )
      ? persisted.pullRequestState
      : undefined,
    backend,
    lastKnownGitStatus:
      backend?.kind === 'ssh'
        ? normalizeLastKnownGitStatus(persisted.lastKnownGitStatus)
        : undefined,
    attention: persistedAttention,
    customNameSource: normalizeCustomNameSource(persisted.customNameSource),
    fileTreeOpen: typeof persisted.fileTreeOpen === 'boolean' ? persisted.fileTreeOpen : undefined,
    fileTreeMode:
      persisted.fileTreeMode === 'diff' || persisted.fileTreeMode === 'browse'
        ? persisted.fileTreeMode
        : undefined,
    sidebarPanelId:
      typeof persisted.sidebarPanelId === 'string' &&
      STATUS_ITEM_ID_PATTERN.test(persisted.sidebarPanelId)
        ? persisted.sidebarPanelId
        : undefined,
    // The IPC schema checks panes already; this scrubs a hand-edited file.
    savedLayout: normalizeSavedLayout(persisted.savedLayout),
    recentLinks: normalizeRecentLinks(persisted.recentLinks),
    virtualDesktops: normalizeVirtualDesktops(persisted.virtualDesktops),
    // Only a workspace saved in the Trash is in it, so a hand-edited status never deletes one.
    status: inTrash ? 'trashed' : 'active',
    trashedAt: inTrash ? (persisted.trashedAt ?? Date.now()) : undefined,
    ...(typeof persisted.movedToWorkspaceId === 'string'
      ? { movedToWorkspaceId: persisted.movedToWorkspaceId }
      : {}),
    terminals,
    terminalLayout:
      backend?.kind === 'ssh'
        ? normalizePersistedTerminalLayout(
            persisted.terminalLayout,
            new Set(terminals.map((terminal) => terminal.id))
          )
        : undefined,
    primaryTerminalId: persistedPrimaryTerminalId,
    lastDynamicTitle: persisted.lastDynamicTitle,
    defaultActionId: persisted.defaultActionId,
    paneDefaultActionId: persisted.paneDefaultActionId,
    windowId: null, // Reset on startup - windows get new UUIDs each launch
    agentActive: false,
  };
  return {
    workspace,
    ...persistedAgentActivity(persisted.terminals, terminals),
    runningAtQuit: persistedRunningAtQuit === true && !inTrash,
  };
}

/** The saved spinner sources of the Terminals restored, and when each one's agent started. */
function persistedAgentActivity(
  persistedTerminals: PersistedWorkspace['terminals'],
  terminals: readonly Terminal[]
): {
  agentSources: Map<string, Map<WorkspaceAttentionSource, number>>;
  agentStartedAt: Map<string, number>;
} {
  const terminalIds = new Set(terminals.map((terminal) => terminal.id));
  const agentSources = new Map<string, Map<WorkspaceAttentionSource, number>>();
  const agentStartedAt = new Map<string, number>();
  for (const terminal of persistedTerminals ?? []) {
    if (!terminalIds.has(terminal.id)) continue;
    agentSources.set(
      terminal.id,
      normalizePersistedActiveAgentSources(terminal.activeAgentSources)
    );
    const since = normalizePersistedAgentActiveSince(terminal.agentActiveSince);
    if (since !== undefined) agentStartedAt.set(terminal.id, since);
  }
  return { agentSources, agentStartedAt };
}

export type PersistedTerminalSources = ReturnType<TerminalAttention['persistedSources']>;

/**
 * Local panes disappear on restart. Keep the badge the card showed, which may outrank
 * the latest notification, without tying it to a pane that no longer exists.
 */
export function localRestartAttention(
  workspace: Workspace,
  restart: 'app' | 'workspace'
): WorkspaceAttention | undefined {
  const attention = pickWorkspaceAttention(
    [...workspace.terminals.map((terminal) => terminal.attention), workspace.attention].filter(
      // A pending request lives until this app quits, even if its workspace restarts.
      (item) => restart === 'workspace' || item?.source !== SECRET_REQUEST_ATTENTION_SOURCE
    )
  );
  return attention?.terminalId ? { ...attention, terminalId: undefined } : attention;
}

/**
 * What is saved of a workspace; `persistedSources` gives a Terminal's saved spinner sources, and
 * `runningAtQuit` marks a local workspace to offer to restart at the next launch.
 */
export function serializeWorkspace(
  w: Workspace,
  persistedSources: (workspaceId: string, terminalId: string) => PersistedTerminalSources,
  runningAtQuit = false
): PersistedWorkspace {
  const attention = isSshWorkspace(w) ? w.attention : localRestartAttention(w, 'app');
  const persistedTerminals = isSshWorkspace(w)
    ? w.terminals.filter((terminal) => isResumable(w, terminal))
    : [];
  const persistedTerminalIds = new Set(persistedTerminals.map((terminal) => terminal.id));
  return {
    _version: WORKSPACE_VERSION,
    id: w.id,
    name: w.name,
    customName: w.customName,
    customDescription: w.customDescription,
    customNameSource: w.customNameSource,
    customNameGeneratedAt: w.customNameGeneratedAt,
    promptSubmitsSinceCustomNameGeneration: w.promptSubmitsSinceCustomNameGeneration,
    workingDirectory: w.workingDirectory,
    backend: w.backend,
    lastKnownGitStatus: isSshWorkspace(w) ? w.lastKnownGitStatus : undefined,
    scratch: w.scratch || undefined,
    branchName: w.branchName,
    isWorktree: w.isWorktree,
    projectId: w.projectId,
    repoName: w.repoName,
    baseBranch: w.baseBranch,
    branchedFrom: w.branchedFrom,
    primaryTerminalId: persistedTerminalIds.has(w.primaryTerminalId ?? '')
      ? w.primaryTerminalId
      : persistedTerminals[0]?.id,
    lastDynamicTitle: w.lastDynamicTitle,
    terminals: isSshWorkspace(w)
      ? persistedTerminals.map((terminal) => {
          const activeAgentSources = persistedSources(w.id, terminal.id);
          return {
            id: terminal.id,
            name: terminal.name,
            dynamicTitle: terminal.dynamicTitle,
            createdAt: terminal.createdAt,
            layoutHint: terminal.layoutHint,
            setupStepId: terminal.setupStepId,
            executionLocation: 'workspace',
            remoteSessionActive: persistedRemoteSessionActive(terminal),
            attention: terminal.attention,
            pendingSeen: terminal.pendingSeen,
            lastAcceptedHookDeliveryId: terminal.lastAcceptedHookDeliveryId,
            lastJournalDeliveryId: terminal.lastJournalDeliveryId,
            agentCommand: terminal.agentCommand,
            ...(terminal.quietCommand ? { quietCommand: true } : {}),
            activeAgentSources,
            agentActiveSince: activeAgentSources ? terminal.agentActiveSince : undefined,
          };
        })
      : undefined,
    terminalLayout: isSshWorkspace(w)
      ? normalizePersistedTerminalLayout(w.terminalLayout, persistedTerminalIds)
      : undefined,
    windowId: w.windowId,
    categoryId: w.categoryId,
    createdAt: w.createdAt,
    lastActivityAt: w.lastActivityAt,
    lastStoppedAt: w.lastStoppedAt,
    runningAtQuit: runningAtQuit || undefined,
    programResumes: markPrimaryProgramResume(w.programResumes, w.primaryTerminalId),
    order: w.order,
    unread: w.unread,
    pinned: w.pinned,
    tag: w.tag,
    tagSource: w.tag ? w.tagSource : undefined,
    tagTooltip: w.tag ? w.tagTooltip : undefined,
    markers: savedWorkspaceMarkers(w.markers),
    pullRequestState: w.pullRequestState,
    snoozedUntil: w.snoozedUntil,
    wakesOnNotification: w.wakesOnNotification,
    needsAttention: (isSshWorkspace(w) ? w.needsAttention : needsAttention(attention)) || undefined,
    attention,
    status: w.status,
    trashedAt: w.trashedAt,
    movedToWorkspaceId: w.movedToWorkspaceId,
    promptSubmits: w.promptSubmits && w.promptSubmits.length > 0 ? w.promptSubmits : undefined,
    ...persistedWorkspaceProvision(w),
    provisioningRepoPath: w.provisioningRepoPath,
    provisioningBranchCreated: w.provisioningBranchCreated,
    provisioningWorktreeCreated: w.provisioningWorktreeCreated,
    presetId: w.presetId,
    agentCommand: w.agentCommand,
    agentInChat: w.agentInChat || undefined,
    launchModeId: w.launchModeId,
    reasoningLevelId: w.reasoningLevelId || undefined,
    modelId: w.modelId || undefined,
    otherAgentSettings: w.otherAgentSettings,
    linkedWorkspaceIds:
      w.linkedWorkspaceIds && w.linkedWorkspaceIds.length > 0 ? w.linkedWorkspaceIds : undefined,
    fileTreeOpen: w.fileTreeOpen,
    fileTreeMode: w.fileTreeMode,
    sidebarPanelId: w.sidebarPanelId || undefined,
    savedLayout: w.savedLayout,
    recentLinks: w.recentLinks && w.recentLinks.length > 0 ? w.recentLinks : undefined,
    virtualDesktops:
      w.virtualDesktops && w.virtualDesktops.length > 0 ? w.virtualDesktops : undefined,
    color: w.color,
    defaultActionId: w.defaultActionId,
    paneDefaultActionId: w.paneDefaultActionId,
  };
}
