import type {
  Category,
  FileChange,
  GitBranchQuickStatus,
  ShortcutsConfig,
} from '../../../renderer/types';
import type { IPC } from '../../constants/ipc-channels';
import type {
  Action,
  ActivePresetEntry,
  AgentPreset,
  AgentsMenuBarDrawRequest,
  AgentsMenuBarState,
  AgentsMenuBarTheme,
  AppConfig,
  AskpassRequest,
  DevPreviewNavigationState,
  DevPreviewOpenTabRequest,
  DevPreviewSnapshot,
  DevPreviewTabRef,
  LocalCopySyncStatus,
  LocalWorktreeNotification,
  PairedDeviceRecord,
  Project,
  PromptDraftText,
  PromptDraftWindowContext,
  PromptDraftWindowStatus,
  QuickLookWindowPayload,
  RemoteControlDirectState,
  RemoteControlHostAccessStatus,
  RemoteWorkingTreeChange,
  SettingsApprovalPrompt,
  SshHost,
  SshHostStatus,
  SshIntegrationUpdates,
  TerminalConfig,
  TerminalOpenedEvent,
  TerminalStatus,
  ThemeConfig,
  ToastOverlayContent,
  ToastOverlayEvent,
  Workspace,
  WorkspaceAttentionEvent,
  WorkspaceObservationProjection,
} from '../../types';
import type { AgentChatEvent } from '../../types/agent-chat';
import type { AgentTokenSummary } from '../../types/agent-token';
import type { AgentUsage } from '../../types/agent-usage';
import type { VirtualDesktopStartedEvent } from '../../types/dev-preview';
import type { KomlaEvent } from '../../types/komla-events';
import type { PluginInfo } from '../../types/plugins';
import type { DiskSpaceAlert } from '../../types/resource-usage';
import type { SecretRequest } from '../../types/secret-request';
import type { SidebarPanelState } from '../../types/sidebar-panels';
import type {
  SshWorkspaceLayoutChangedOnOtherDevice,
  SshWorkspaceRemovedOnOtherDevice,
} from '../../types/ssh-workspace-manifest';
import type { StatusCommandResult, WindowStatusItem } from '../../types/status-items';
import type {
  AgentTrashResult,
  NewWorkspaceDraft,
  OpenDevPreviewEvent,
  WorkspaceCreatedOrigin,
  WorkspaceMoveProgress,
} from '../../types/workspace';

/**
 * Every main-to-renderer event: its channel, and what main sends on it. Main sends one with
 * `sendIpcEvent` or the window service, and a preload listens with `subscribe`.
 */
export interface IpcEvents {
  [IPC.TERMINAL_INPUT_PROBE]: [started: number, terminalId?: string];
  [IPC.AUTOMATIONS_CHANGED]: [];
  [IPC.SECRET_REQUESTS_CHANGED]: [requests: SecretRequest[]];
  [IPC.CONFIG_CHANGED]: [config: AppConfig];
  [IPC.SSH_HOSTS_CHANGED]: [hosts: SshHost[]];
  [IPC.SSH_HOST_STATUSES_CHANGED]: [statuses: SshHostStatus[]];
  [IPC.SSH_INTEGRATION_UPDATES_CHANGED]: [updates: Record<string, SshIntegrationUpdates>];
  [IPC.WORKSPACE_OBSERVATION_CHANGED]: [projection: WorkspaceObservationProjection];
  [IPC.NOTES_CHANGED]: [scopeId: string];
  [IPC.AGENT_CHAT_EVENT]: [event: AgentChatEvent];
  [IPC.PTY_DATA]: [terminalId: string, data: string, seq: number];
  [IPC.TERMINAL_STATUS_CHANGE]: [terminalId: string, status: TerminalStatus];
  [IPC.TERMINAL_EXIT]: [terminalId: string, exitCode: number, signal?: number];
  [IPC.TERMINAL_HOST_CHANGED]: [terminalId: string, hostname: string, isLocal: boolean];
  [IPC.TERMINAL_RESET]: [terminalId: string];
  [IPC.TERMINAL_SIZE_AUTHORITY]: [
    terminalId: string,
    remoteOwned: boolean,
    cols: number,
    rows: number,
  ];
  [IPC.TERMINAL_ERROR]: [terminalId: string, error: string];
  [IPC.WORKSPACE_NEEDS_ATTENTION]: [event: WorkspaceAttentionEvent];
  [IPC.WORKSPACE_CREATED]: [workspace: Workspace, origin?: WorkspaceCreatedOrigin];
  [IPC.WORKSPACE_UPDATED]: [workspace: Workspace];
  [IPC.WORKSPACE_LOCAL_COPY_SYNC_STATUS]: [status: LocalCopySyncStatus];
  [IPC.WORKSPACES_CHANGED]: [];
  [IPC.WORKSPACE_REMOVED_ON_OTHER_DEVICE]: [event: SshWorkspaceRemovedOnOtherDevice];
  [IPC.WORKSPACE_LAYOUT_CHANGED_ON_OTHER_DEVICE]: [event: SshWorkspaceLayoutChangedOnOtherDevice];
  [IPC.WORKSPACE_AGENT_TAB_ADDED]: [event: TerminalOpenedEvent];
  [IPC.VIRTUAL_DESKTOP_STARTED]: [event: VirtualDesktopStartedEvent];
  [IPC.WORKSPACE_OPEN_DEV_PREVIEW]: [event: OpenDevPreviewEvent];
  [IPC.NEW_WORKSPACE_DRAFT]: [draft: NewWorkspaceDraft];
  [IPC.SSH_OPEN_ADD_HOST]: [address: string];
  [IPC.WORKSPACE_MOVE_PROGRESS]: [event: WorkspaceMoveProgress];
  [IPC.AGENT_TRASH_RESULT]: [result: AgentTrashResult];
  [IPC.GIT_STATUS_WORKTREE_CHANGED]: [
    sessionId: string,
    changeTypes: readonly string[],
    activityAt?: number,
    pushedFileStatus?: {
      files: FileChange[];
      summary: { additions: number; deletions: number; filesChanged: number };
    },
    pushedGitStatus?: GitBranchQuickStatus,
    remoteChange?: RemoteWorkingTreeChange,
    local?: LocalWorktreeNotification,
  ];
  [IPC.GIT_PROGRESS]: [
    data: {
      operation: 'fetch' | 'push' | 'pull' | 'clone';
      repoPath: string;
      percent: number;
      stage: string;
    },
  ];
  [IPC.CUSTOMIZATION_THEME_CHANGED]: [theme: ThemeConfig];
  [IPC.CUSTOMIZATION_TERMINAL_CHANGED]: [config: TerminalConfig];
  [IPC.SHORTCUTS_CHANGED]: [config: ShortcutsConfig];
  [IPC.ACTIONS_CHANGED]: [actions: Action[]];
  [IPC.HOOK_NOTICE]: [message: string];
  [IPC.SETTINGS_FEEDBACK]: [message: string, tone: 'error' | 'info'];
  [IPC.SETTINGS_APPROVAL_REQUESTED]: [prompt: SettingsApprovalPrompt];
  [IPC.SETTINGS_APPROVAL_DISMISSED]: [id: string];
  [IPC.STATUS_ITEMS_CHANGED]: [items: WindowStatusItem[]];
  [IPC.STATUS_COMMANDS_CHANGED]: [];
  [IPC.STATUS_COMMAND_RESULT]: [result: StatusCommandResult];
  [IPC.SIDEBAR_PANELS_CHANGED]: [];
  [IPC.SIDEBAR_PANEL_STATE_CHANGED]: [state: SidebarPanelState];
  [IPC.KOMLA_EVENT]: [event: KomlaEvent];
  [IPC.PLUGINS_CHANGED]: [plugins: PluginInfo[]];
  [IPC.SETTINGS_HISTORY_CHANGED]: [];
  [IPC.SHORTCUT_PANE_CLOSE]: [page?: DevPreviewTabRef];
  [IPC.SHORTCUT_FORWARDED]: [actionId: string];
  [IPC.MENU_ADD_PROJECT]: [];
  [IPC.MENU_OPEN_FOLDER]: [path?: string];
  [IPC.MENU_NEW_WORKSPACE]: [];
  [IPC.MENU_OPEN_SETTINGS]: [tab: string];
  [IPC.MENU_OPEN_FEEDBACK]: [];
  [IPC.HOLD_TO_QUIT_HINT]: [];
  [IPC.PROJECTS_CHANGED]: [projects: Project[]];
  [IPC.CATEGORIES_CHANGED]: [categories: Category[]];
  [IPC.AGENT_PRESETS_CHANGED]: [
    data: {
      presets: AgentPreset[];
      activePreset: AgentPreset | null;
      activePresets: ActivePresetEntry[];
    },
  ];
  [IPC.ANNOUNCEMENTS_UPDATED]: [
    announcements: {
      id: string;
      type: 'info' | 'tip' | 'whats-new' | 'warning';
      title: string;
      body: string;
      date: string;
      dismissible?: boolean;
      displayMode: 'banner' | 'dialog' | 'both';
      action?: { label: string; url: string };
    }[],
  ];
  [IPC.DISK_SPACE_CHANGED]: [alerts: DiskSpaceAlert[]];
  [IPC.AGENT_USAGE_CHANGED]: [usage: AgentUsage];
  [IPC.DEV_PREVIEW_FOCUSED]: [page: DevPreviewTabRef];
  [IPC.DEV_PREVIEW_NAVIGATION_STATE_CHANGED]: [state: DevPreviewNavigationState];
  [IPC.DEV_PREVIEW_SNAPSHOT_UPDATED]: [snapshot: DevPreviewSnapshot];
  [IPC.DEV_PREVIEW_OPEN_TAB]: [request: DevPreviewOpenTabRequest];
  [IPC.AGENTS_MENU_BAR_DRAW]: [request: AgentsMenuBarDrawRequest];
  [IPC.AGENTS_MENU_BAR_STATE]: [state: AgentsMenuBarState];
  [IPC.PROMPT_DRAFT_STATUS]: [status: PromptDraftWindowStatus];
  [IPC.PROMPT_DRAFT_REFERENCE_REQUEST]: [];
  [IPC.PROMPT_DRAFT_SAVE_AS_NOTE]: [workspaceId: string, text: string];
  [IPC.PROMPT_DRAFT_COPIED]: [];
  [IPC.PROMPT_DRAFT_POPPED_IN]: [draft: PromptDraftText];
  [IPC.PROMPT_DRAFT_WINDOW_DRAFT]: [draft: PromptDraftText];
  [IPC.PROMPT_DRAFT_WINDOW_CONTEXT]: [context: PromptDraftWindowContext | null];
  [IPC.PROMPT_DRAFT_WINDOW_INSERT]: [reference: string];
  [IPC.PROMPT_DRAFT_WINDOW_NOTE_SAVED]: [saved: boolean];
  [IPC.QUICK_LOOK_WINDOW_STATE]: [payload: QuickLookWindowPayload];
  [IPC.QUICK_LOOK_WINDOW_THEME]: [theme: AgentsMenuBarTheme];
  [IPC.TOAST_OVERLAY_EVENT]: [event: ToastOverlayEvent];
  [IPC.TOAST_OVERLAY_CONTENT]: [content: ToastOverlayContent];
  [IPC.APP_UPDATE_AVAILABLE]: [
    info: {
      version: string;
      releaseNotes: string | null;
      releaseName: string | null;
      /** Set where Komla can't update itself, so the new version is a download. */
      downloadUrl?: string;
    },
  ];
  [IPC.APP_UPDATE_NOT_AVAILABLE]: [];
  [IPC.APP_UPDATE_DOWNLOADED]: [version: string];
  [IPC.APP_UPDATE_ERROR]: [message: string];
  [IPC.WINDOW_MAXIMIZED_CHANGE]: [isMaximized: boolean];
  [IPC.WINDOW_FULLSCREEN_CHANGE]: [isFullscreen: boolean];
  [IPC.WORKSPACE_WINDOW_CHANGED]: [workspaceId: string, windowId: string | null];
  [IPC.WORKSPACE_SELECT]: [workspaceId: string, terminalId?: string];
  [IPC.WORKSPACE_MOVED_HERE]: [workspaceId: string, layoutData: unknown];
  [IPC.WINDOW_LIST_UPDATED]: [windows: { id: string; displayNumber: number }[]];
  [IPC.ASKPASS_REQUEST]: [data: AskpassRequest];
  [IPC.ASKPASS_ENDED]: [id: string];
  [IPC.ASKPASS_NOT_REMEMBERED]: [keyPath: string];
  [IPC.VOICE_MODEL_DOWNLOAD_PROGRESS]: [
    progress: {
      percent: number;
      downloadedMB: number;
      totalMB: number;
      status?: string;
    },
  ];
  [IPC.REMOTE_CONTROL_DIRECT_STATE_CHANGED]: [state: RemoteControlDirectState];
  [IPC.REMOTE_CONTROL_HOST_ACCESS_CHANGED]: [statuses: RemoteControlHostAccessStatus[]];
  [IPC.PAIRED_DEVICES_CHANGED]: [devices: PairedDeviceRecord[]];
  [IPC.AGENT_TOKENS_CHANGED]: [tokens: AgentTokenSummary[]];
}

export type IpcEventChannel = keyof IpcEvents;
