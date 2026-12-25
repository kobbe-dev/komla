// Re-export shared types
import type { CommitGraphRef } from '../../shared/types/commit-graph';

export {
  attentionWakesSnooze,
  komlaSshRemoteDataPort,
  canDeleteWorkspaceBranch,
  getWorkspaceCwdIdentity,
  isValidSshHostname,
  sortSshHostLaunchTargets,
  isSshWorkspace,
  isSshWorktreeWorkspace,
  isWorkspaceAttentionActionable,
  isWorkspaceSnoozed,
  isWorkspaceCreateError,
  isLocalTerminalExecutionLocation,
  needsAttention,
  pickWorkspaceAttention,
  resolveSshWorkspaceMode,
  resolveWorkspaceTargetBranch,
  SSH_KOMLA_FOLDER,
  TRASH_RETENTION_DAYS,
  TRASH_RETENTION_MS,
  UTILITY_PROVIDER_IDS,
} from '../../shared/types';

export {
  agentsWorkingHere,
  canStop,
  commandsWorkingHere,
  diesOnAppRestart,
  isHiddenByHideStopped,
  isMonitored,
  isRunningHere,
  paneOffer,
  probesOnSelect,
  reconnectableTerminals,
  runningTerminalCount,
  showsRunning,
  shownStoppedTerminal,
  showsTerminalRunning,
  showsWorking,
  type PaneOffer,
} from '../../shared/lib/terminal-execution-state';

export {
  canPromptForProjectIcon,
  hasWorkspaceFiles,
  isMissingFromHost,
  isProvisioning,
  workspaceProvisionFailure,
  workspaceProvisionState,
  type WorkspaceProvisionFields,
} from '../../shared/lib/workspace-provision-state';

export type {
  CommandShell,
  TerminalStatus,
  TerminalExecutionLocation,
  TerminalLaunchLocation,
  TerminalHostInfo,
  LocalCopySyncStatus,
  SshWorkspaceMode,
  Terminal,
  Workspace,
  UpdatedWorkspace,
  WorkspaceCreateResult,
  WorkspaceCreateBatchResult,
  WorkspaceObservationProjection,
  WorkingTreeSnapshot,
  LocalWorktreeChange,
  LocalWorktreeNotification,
  RemoteWorkingTreeChange,
  RestartTerminalOptions,
  AddAgentTabOptions,
  CreateWorkspaceParams,
  WorkspaceAttention,
  TerminalOpenedEvent,
  WorkspaceAttentionEvent,
  WorkspaceAttentionKind,
  WorkspaceAttentionSource,
  SetupActivityRun,
  SetupActivityState,
  AgentPreset,
  ActivePresetEntry,
  LaunchMode,
  ReasoningLevel,
  ModelOption,
  LevelPicker,
  Action,
  ActionType,
  ActionSshExecutionLocation,
  SettingsApprovalPrompt,
  SettingsApprovalDecision,
  SetupStepPlacement,
  SetupStepKind,
  SetupStepPane,
  SecretFileStatus,
  SecretFilesStatus,
  SetupDestination,
  SetupTrigger,
  AgentPlacement,
  AheadTargetAction,
  BehindTargetAction,
  GitDefaults,
  SimpleAheadAction,
  SetupStep,
  Project,
  FolderProjectMatch,
  ProjectFolders,
  ProjectIconCandidate,
  ProjectIconSource,
  CreateProjectParams,
  CreateProjectFromRemoteParams,
  CreateProjectFromNewParams,
  AppearanceSettings,
  CustomPaletteConfig,
  ThemeConfig,
  TerminalColorConfig,
  TerminalConfig,
  UtilityProviderId,
  UtilityInferenceResult,
  CommitMessageDraft,
  CommitScope,
  CommitScopeResult,
  CommitDraftResult,
  CommitChangesResult,
  UtilityOpenRouterKeyStatus,
  CustomEndpointTestResult,
  SshAgent,
  SshHost,
  SshHostCapabilities,
  SshHostLaunchTarget,
  SshHostSetupResult,
  SshHostStatus,
  SshIntegrationStatus,
  SshIntegrationType,
  SshIntegrationUpdates,
  SshConfigHost,
  SshForwardedPort,
  SshLinkForward,
  LocalPortHolder,
  SshPreviewForward,
  SshPreviewScheme,
  SshPortForward,
  SshPortForwardStatus,
  RemoteSshWorkspace,
  SshWorkspaceBackend,
  SshWorktreeBackend,
  RemoteControlError,
  RemoteControlDirectPairingOffer,
  RemoteControlDirectServerInfo,
  RemoteControlDirectStartOptions,
  RemoteControlDirectState,
  RemoteControlDirectTailscaleStatus,
  RemoteControlDirectTailscaleServeResult,
  RemoteControlHostAccessStatus,
  PairedDeviceRecord,
  AppConfig,
  AppConfigUpdate,
} from '../../shared/types';

export type { DesiredWorkspaceEnvironment } from '../../shared/lib/agent-environment';
export { DEFAULT_LAUNCH_MODE_ID } from '../../shared/lib/agent-environment';

// TabRef is now just a terminal ID string
export type TabRef = string;

export interface Category {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
}

export interface DirectoryInfo {
  isGit: boolean;
  branch: string | null;
}

export interface PtyData {
  terminalId: string;
  data: string;
}

export interface WorkspaceEvent {
  type: 'status-change' | 'output' | 'error';
  workspaceId: string;
  terminalId?: string;
  payload: unknown;
}

export interface FileChange {
  path: string;
  /** Previous path when Git reports a rename or copy. */
  originalPath?: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
  staged: boolean;
  additions: number;
  deletions: number;
  /** Untracked file status is known, but its line count was not collected. */
  lineCountsUnavailable?: boolean;
  /** True when git reports this as a directory entry (e.g. untracked dirs with -unormal) */
  isDirectory?: boolean;
}

export interface WorktreeDiff {
  files: FileChange[];
  summary: { additions: number; deletions: number; filesChanged: number };
}

export interface FileDiffContent {
  path: string;
  oldContent: string | null;
  newContent: string | null;
  status: FileChange['status'];
  isBinary: boolean;
  isImage?: boolean;
  mimeType?: string;
  oldImageData?: string | null;
  newImageData?: string | null;
}

export interface CommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  authorEmail: string;
  timestamp: number;
  parentHashes: string[];
  refs: CommitGraphRef[];
}

export interface CommitDiff {
  commit: CommitInfo;
  files: FileChange[];
  summary: { additions: number; deletions: number; filesChanged: number };
}

export interface BlameHunk {
  commitHash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  timestamp: number;
  summary: string;
  startLine: number; // 1-based
  lineCount: number;
}

export interface GitBranchQuickStatus {
  behindTargetBranch: number;
  aheadTargetBranch: number;
  mainBranch: string;
  defaultBranch: string;
  /** The branch origin/HEAD names, when the repository records one (local workspaces only). */
  remoteDefaultBranch?: string;
  hasRemote: boolean;
  hasOriginRemote: boolean;
  unpushedCommits: number;
  behindRemote: number;
  currentBranch: string;
  targetBranchHasRemote: boolean;
  targetBranchAheadRemote: number;
  targetBranchBehindRemote: number;
  /** Git stopped mid-rebase (usually on conflicts) and is waiting to continue or abort. */
  rebaseInProgress?: boolean;
  /** Files left conflicted by the paused rebase. */
  rebaseConflicts?: number;
}

export interface BranchInfo {
  name: string;
  isRemoteOnly: boolean;
  /** A remote branch's ref with its remote's name, such as `upstream/main`. */
  remoteRef?: string;
}

// Keyboard shortcuts config
export interface ShortcutsConfig {
  shortcuts: Record<string, string>;
  isUSKeyboardLayout?: boolean;
  /** Global shortcut actions whose keys the system refused, such as ones another app holds. */
  unavailableGlobalShortcuts?: string[];
}

export type { McpStatus } from '../../shared/types/mcp-status';
export type { KomlaSkillStatus } from '../../shared/types/komla-skill';

// Feedback types
export type FeedbackType = 'bug' | 'feature' | 'general';

export interface FeedbackPayload {
  type: FeedbackType;
  description: string;
  email?: string;
  screenshotPaths?: string[];
}

export interface FeedbackResult {
  success: boolean;
  error?: string;
}

// Content search types
export interface ContentSearchMatch {
  start: number;
  end: number;
}

export interface ContentSearchResult {
  path: string;
  lineNumber: number;
  lineContent: string;
  matches: ContentSearchMatch[];
}

export interface ContentSearchOptions {
  caseSensitive?: boolean;
  regex?: boolean;
  maxResults?: number;
  maxFileSize?: string;
}

// Re-export layout types
export * from './layout';
