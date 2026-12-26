/**
 * Shared types used by both main and renderer processes.
 * This eliminates type duplication across the codebase.
 */

// Terminal types
export type {
  TerminalStatus,
  TerminalExecutionLocation,
  TerminalLaunchLocation,
  TerminalHostInfo,
  Terminal,
  CommandShell,
} from './terminal';
export { isLocalTerminalExecutionLocation } from './terminal';
export type { LocalCopySyncStatus } from './local-copy';
export type { SshWorkspaceMode } from '../lib/ssh-workspace-mode';
export { resolveSshWorkspaceMode } from '../lib/ssh-workspace-mode';

export type { AppConfig, AppConfigUpdate, StoredConfig } from './app-config';

// Workspace types
export type {
  Workspace,
  CreateWorkspaceParams,
  WorkspaceAttention,
  TerminalOpenedEvent,
  WorkspaceAttentionEvent,
  WorkspaceAttentionKind,
  WorkspaceAttentionSource,
  WorkspacePromptSubmit,
  WorkspaceStatus,
  WorkspaceBrowserTab,
  WorkspaceRecentLink,
  WorkspaceLayoutNode,
  WorkspaceLayoutPane,
  WorkspaceSavedLayout,
  WorkspaceSetupPane,
  WorkspaceVirtualDesktop,
  ProgramResume,
  RestartTerminalOptions,
  AddAgentTabOptions,
  SetupActivityRun,
  SshWorkspaceBackend,
  SshWorktreeBackend,
  SshScratchBackend,
} from './workspace';
export {
  COMMAND_ATTENTION_SOURCE,
  SECRET_REQUEST_ATTENTION_SOURCE,
  attentionOutranks,
  getWorkspaceCwdIdentity,
  canDeleteWorkspaceBranch,
  isSshWorkspace,
  isSshWorktreeWorkspace,
  isWorkspaceAttentionActionable,
  isWorkspaceSnoozed,
  isWorkspaceCreateError,
  needsAttention,
  pickWorkspaceAttention,
  resolveWorkspaceTargetBranch,
  TRASH_RETENTION_DAYS,
  TRASH_RETENTION_MS,
} from './workspace';

export type {
  BranchStatus,
  LocalFileEvent,
  LocalWorktreeChange,
  LocalWorktreeNotification,
  RemoteWorkingTreeChange,
  WorkingTreeSnapshot,
  WorkspaceObservationAcceptance,
  WorkspaceObservationCursor,
  WorkspaceObservationProjection,
} from './workspace-observation';

// Project types
export type {
  SetupStepPlacement,
  SetupStepKind,
  SetupStepPane,
  SetupDestination,
  SetupTrigger,
  AgentPlacement,
  SimpleAheadAction,
  BehindTargetAction,
  GitDefaults,
  SetupStep,
  Project,
  FolderTrustAgent,
  FolderProjectMatch,
  ProjectFolders,
  ProjectIconCandidate,
  ProjectIconSource,
  LeftoverBranch,
  LeftoverBranches,
  BranchDeletionResult,
  WorkspaceCleanupStatus,
  SecretFileStatus,
  SecretFilesStatus,
  CreateProjectParams,
  CreateProjectFromRemoteParams,
  CreateProjectFromNewParams,
} from './project';
export {
  SETUP_DESTINATIONS,
  SETUP_STEP_KINDS,
  SETUP_STEP_PLACEMENTS,
  SETUP_TRIGGERS,
} from './project';

// Agent preset types
export type {
  AgentPreset,
  LaunchMode,
  ReasoningLevel,
  ModelOption,
  LevelPicker,
  ActivePresetEntry,
} from './agent-preset';

// Action types
export type { Action, ActionType, ActionSshExecutionLocation } from './action';
export { ACTION_SSH_EXECUTION_LOCATIONS } from './action';

// Confirmed settings approval types
export type {
  SettingsApprovalDetail,
  SettingsApprovalChange,
  SettingsApprovalPrompt,
  SettingsApprovalDecision,
  SettingsFileResource,
} from './settings-approval';
export { SETTINGS_FILE_RESOURCES } from './settings-approval';

// SSH remote workspace types
export type {
  AskpassRequest,
  SshAgent,
  SshHost,
  SshHostCapabilities,
  SshHostLaunchTarget,
  SshHostSetupResult,
  SshHostStatus,
  SshIntegrationStatus,
  SshIntegrationType,
  SshIntegrationUpdates,
  SshForwardedPort,
  SshLinkForward,
  LocalPortHolder,
  SshPreviewForward,
  SshPreviewScheme,
  SshConfigHost,
  SshPortForward,
  SshPortForwardStatus,
} from './ssh';
export {
  komlaSshRemoteDataPort,
  SSH_KOMLA_FOLDER,
  isSshHostLaunchTarget,
  isSshKomlaFolder,
  isValidSshHostname,
  sortSshHostLaunchTargets,
} from './ssh';
export type { RemoteSshWorkspace } from './ssh-workspace-manifest';

// Customization types
export type {
  AppearanceSettings,
  CustomPaletteConfig,
  ThemeConfig,
  TerminalColorConfig,
  TerminalConfig,
} from './customization';

// Utility inference types
export type {
  CustomEndpointTestResult,
  UtilityProviderId,
  UtilityInferenceResult,
  CommitMessageDraft,
  CommitScope,
  CommitScopeResult,
  CommitDraftResult,
  CommitChangesResult,
  UtilityOpenRouterKeyStatus,
} from './utility-inference';

// Remote control types
export type {
  RemoteControlDirectPairingOffer,
  RemoteControlDirectState,
  RemoteControlDirectTailscaleStatus,
  RemoteControlHostAccessStatus,
} from './remote-control';

// Paired device types
export type { PairedDeviceRecord } from './paired-device';

// Native dev-server preview types
export type {
  DevPreviewBounds,
  DevPreviewNavigationDirection,
  DevPreviewNavigationState,
  DevPreviewOpenTabRequest,
  DevPreviewOtherServer,
  DevPreviewService,
  DevPreviewServiceDetection,
  DevPreviewSnapshot,
  DevPreviewTabRef,
  LinkPreview,
  LinkPreviewRequest,
} from './dev-preview';
export { VIRTUAL_DESKTOP_VIEWERS } from './dev-preview';

// The macOS menu bar's agents item
export { AGENTS_MENU_BAR_CARD, AGENTS_MENU_BAR_IMAGE_MAX_DATA_URL_LENGTH } from './agents-menu-bar';
export type {
  AgentsMenuBarCounts,
  AgentsMenuBarDrawRequest,
  AgentsMenuBarImage,
  AgentsMenuBarProject,
  AgentsMenuBarState,
  AgentsMenuBarTheme,
} from './agents-menu-bar';

// The prompt draft, popped out into a window of its own
export { PROMPT_DRAFT_MAX_LENGTH, PROMPT_DRAFT_MIN_SIZE } from './prompt-draft-window';
export type {
  PromptDraftRect,
  PromptDraftText,
  PromptDraftWindowContext,
  PromptDraftWindowStatus,
} from './prompt-draft-window';

// Quick Look file viewer, popped out into a window of its own
export type {
  QuickLookViewMode,
  QuickLookWindowItem,
  QuickLookWindowPayload,
} from './quick-look-window';

// Toast layer drawn above native browser previews
export { TOAST_OVERLAY_MESSAGE_MAX_LENGTH } from './toast-overlay';
export type { ToastOverlayContent, ToastOverlayEvent, ToastOverlayState } from './toast-overlay';
