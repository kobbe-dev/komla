import type { GitDefaults } from './project';
import type { UtilityProviderId } from './utility-inference';
import type { ActivitySpinnerStyle } from '../lib/activity-spinner';
import type { DesiredWorkspaceEnvironment } from '../lib/agent-environment';
import type { RemotePasskeyWindowMinutes } from '../lib/remote-passkey-window';
import type { SshWorkspaceMode } from '../lib/ssh-workspace-mode';
import type { StatusBarPosition, StatusBarSize } from '../lib/status-bar-size';
import type { WorkspaceGrouping } from '../lib/workspace-grouping';
import type { WorkspaceTagDefinition } from '../lib/workspace-tags';

/** The settings a window reads. A new one goes here once, and in `appConfigUpdateSchema`. */
export interface AppConfig {
  agentSetupComplete: boolean;
  // Other settings
  scrollbackLines: number;
  theme: 'dark' | 'system';
  defaultProjectId: string | null;
  /** Projects New workspace last created workspaces in, most recent first */
  recentProjectIds?: string[];
  notificationsEnabled: boolean;
  notificationPort: number;
  directRemoteEnabled?: boolean;
  directRemotePort?: number;
  directRemotePublicOrigin?: string;
  directRemoteManagedTailscaleOrigin?: string;
  directRemoteKeepAwake?: boolean;
  /** Off: paired devices reach only SSH workspaces, never this computer's own terminals. */
  directRemoteLocalAccess?: boolean;
  /** Settings → Remote → "Ask for passkey again after". */
  directRemotePasskeyWindowMinutes?: RemotePasskeyWindowMinutes;
  utilityProvider: UtilityProviderId;
  openRouterModel: string;
  openRouterBaseUrl: string;
  workspaceNamingPrompt?: string; // A custom endpoint's system prompt for naming workspaces and branches, '' for the default
  commitMessagePrompt?: string; // A custom endpoint's system prompt for commit messages, '' for the default
  defaultFileTreeOpen?: boolean;
  defaultFileTreeMode?: 'diff' | 'browse';
  defaultCompareTargetBranch?: boolean; // Auto-compare against target branch in diff mode
  defaultInlinePreviewLayout?: 'full' | 'side-by-side'; // Last user-chosen file preview layout, seeds new workspaces
  defaultDevServerPreviewAutoReload?: boolean; // Initial auto-reload state for browser previews
  webLinkOpenTarget?: 'auto' | 'komla' | 'external'; // Where a click on a terminal link to a web page opens; auto: localhost in Komla, other sites externally
  workspaceGrouping?: WorkspaceGrouping;
  /** Folders opened with Open Folder, newest first, for Open Recent and the empty window. */
  recentFolders?: string[];
  hideStoppedWorkspaces?: boolean;
  hideWorkingWorkspaces?: boolean; // Working workspaces sit on a sidebar shelf until their agents need the user
  hiddenWorkspaceHostIds?: string[];
  workspaceTags?: WorkspaceTagDefinition[]; // Tags offered for workspaces, such as "Waiting for review"
  hiddenWorkspaceTags?: string[]; // Tags (lowercased) whose workspaces sit on the sidebar's Filtered shelf
  tagsFromPullRequests?: boolean; // Tag pushed worktrees from their GitHub pull requests, read with gh
  dashboardHiddenWorkspaceHostIds?: string[];
  dashboardHiddenProjects?: string[]; // Project names whose workspaces the Overview leaves out
  dashboardHiddenWorkspaceTags?: string[]; // Tags (lowercased) whose workspaces the Overview leaves out
  workspaceSyncDisabledHostIds?: string[]; // SSH hosts whose workspaces aren't synced with other devices
  /**
   * SSH hosts the user disconnected from, which Komla leaves alone until they connect again. Set
   * through `setSshHostConnected`, which also closes or opens what Komla keeps on the host.
   */
  disconnectedSshHostIds?: string[];
  anonymousTelemetryEnabled?: boolean; // Send the anonymous install ping and daily heartbeat (on unless turned off)
  usageTelemetryEnabled?: boolean; // Opt-in: send identified usage analytics to help improve Komla
  usageTelemetryConsentAnswered?: boolean; // User has explicitly chosen on/off for usage analytics
  errorReportingEnabled?: boolean; // Send crash reports to help improve Komla
  dismissedAnnouncementIds?: string[];
  zoomLevel?: number; // Electron zoom level in half steps: -3 (58%) to 3 (173%), 0 = default
  shellMode?: 'powershell' | 'wsl'; // Windows only: which shell to use for terminals
  wslDistro?: string; // WSL distro name (e.g. 'Ubuntu'), empty/undefined = default distro
  preferredCloneProtocol?: 'https' | 'ssh'; // Preferred protocol when cloning repos
  autoNameWorkspaces?: 'off' | 'first-prompt'; // When to use AI to generate workspace names from prompts
  autoNameBranches?: boolean; // Use AI to generate descriptive branch names from initial prompts
  alwaysShowBranchNameInWorkspaceCards?: boolean; // Off: a card shows its branch only when its activity row has room
  inboxMode?: boolean; // Workspaces that need the user lead their sidebar group, above a line
  defaultSearchOpenMode?: 'viewer' | 'preview' | 'current'; // Default target when opening search results ('current' = match the active view)
  hiddenProjectIds?: string[]; // Project IDs hidden from the sidebar workspace list
  remoteBranchesExpanded?: boolean; // Branch pickers list remote branches too
  diffHideUnchangedRegions?: boolean; // Collapse unchanged regions in diff viewer
  defaultEditor?: string; // Editor ID to use for "Open in Editor" (e.g. 'vscode', 'cursor')
  showEditorInToolbar?: boolean; // Show Open in editor in the status bar and title bar; ignored while the status bar is off
  showTipsInToolbar?: boolean; // Show the Tips button in the status bar; Tips moves to the settings menu when off
  showStatusBar?: boolean; // Show the status bar along the bottom of the window
  statusBarSize?: StatusBarSize; // How tall the status bar is
  statusBarPosition?: StatusBarPosition; // Which edge of the window the status bar runs along
  showAgentsInMenuBar?: boolean; // macOS: show agent activity in the menu bar
  agentsMenuBarInBackgroundOnly?: boolean; // macOS: hide the menu bar item while a Komla window is in front
  agentsDoneClearedAt?: number; // When the agents overview last cleared its finished agents; those that finish later show again
  statusBarHiddenItems?: string[]; // Status bar items the user hid; unlisted items show, so new ones appear by default
  statusBarShownItems?: string[]; // Status bar items that start hidden and the user turned on
  projectPinnedPanels?: Record<string, string[]>; // Panel ids pinned ahead of other tabs per project
  statusBarMoreItems?: string[]; // Items kept in More even when space allows
  statusBarLeftItems?: string[]; // Status bar items the user placed at the left, in order; unplaced items keep their default spot
  statusBarRightItems?: string[]; // Status bar items the user placed at the right, in order
  projectHiddenItems?: Record<string, string[]>; // By project id, the status bar items and sidebar panels (`panel:<id>`) the user hid in that project
  projectSidebarTabs?: Record<string, string[]>; // By project id, the order of Diff, Files and the sidebar panels (`panel:<id>`) in its sidebars' tab row; those that don't fit are in its menu
  keepAwakeMode?: 'off' | 'agents' | 'always'; // Keep the computer from sleeping: never, while an agent works, or always
  restoreRunningWorkspaces?: 'ask' | 'always' | 'never'; // At launch, restart the local workspaces that were running at the last quit
  agentLaunchDefaultPresetId?: string | null; // Default preset for agent-launched workspaces and tabs
  agentLaunchDefaultLaunchModeId?: string | null; // Default launch mode for agent-launched workspaces and tabs
  agentLaunchDefaultSshHostId?: string; // SSH host for agent-launched workspaces
  agentDisabledCapabilities?: string[]; // Default-on agent capabilities the user disabled
  agentEnabledCapabilities?: string[]; // Default-off agent capabilities the user enabled
  disableRecurringReminders?: boolean;
  alwaysAllowTerminalSend?: boolean; // Allow komla send without asking first (still asks for --force and cross-host sends)
  disableMcpServer?: boolean; // Master kill switch: when true, the HTTP server stops serving /api/v1/mcp and /api/v1/workspace
  disableNotificationEndpoint?: boolean; // When true, the HTTP server stops serving /api/v1/notify
  defaultLaunchModeId?: string; // Default launch mode for new agent tabs (global, last-used)
  agentChatEnabled?: boolean; // Labs opt-in for new chats and preset launches
  vimModeEnabled?: boolean; // Enable vim keybindings in the Monaco file viewer
  windowsUseConptyDll?: boolean; // Windows: spawn terminals with node-pty's bundled conpty.dll instead of the inbox ConPTY; on unless false
  showSystemMetrics?: boolean; // Show live CPU and memory usage in the status bar
  statusBarResourceUsage?:
    | 'komla'
    | 'komla-and-workspaces'
    | 'computer'
    | 'ssh-host'
    | 'ssh-host-workspaces'; // What the status bar's resource usage counts
  statusBarResourceUsageHostId?: string; // The SSH host it counts, for the ssh-host choices
  statusBarUsageLimits?: 'auto' | 'five-hour' | 'weekly' | 'both'; // Which plan limits the agent usage items show
  statusBarUsageResetTime?: boolean; // Show the time until each limit resets in the agent usage items
  showAgentSpinner?: boolean; // Show loading spinner on workspace cards while agent is processing
  activitySpinner?: ActivitySpinnerStyle; // How that spinner looks
  reduceEffects?: boolean; // Hold animations still, drop blur and keep fewer terminals on WebGL
  warnOnQuit?: boolean;
  holdToQuit?: boolean; // macOS and Linux: Cmd+Q / Ctrl+Q quits only after it is held
  onboardingTipsDismissed?: boolean;
  agentLaunchDefaultsShown?: boolean; // True once turning on the Komla skill or MCP showed the Komla CLI launch defaults dialog
  onboardingTipsViewed?: boolean; // True once the user opens the tips popover at least once
  selfIntegrationTipCreated?: boolean; // Show self-integration follow-up tip after unsupported-agent onboarding
  selfIntegrationTipCompleted?: boolean; // True once onboarding launches the self-integration workspace
  notificationsNudgePending?: boolean; // Set by onboarding; cleared once launching a one-click agent without notifications shows the nudge
  selfSetupNudgePending?: boolean; // Set by onboarding; cleared once launching an agent without one-click setup shows the nudge, or a self-integration skill launches
  tipsIntroPending?: boolean; // Set by onboarding; cleared once the pointer at Tips after it is dismissed or Tips first opens
  aiHelpersOffDismissed?: boolean; // User dismissed the notice that a build has no managed AI helpers
  lastWorkspaceEnvironment?: DesiredWorkspaceEnvironment; // Where new workspaces start: last picked or newest added
  defaultSshWorkspaceMode?: SshWorkspaceMode;
  gitDefaults?: GitDefaults; // Git settings projects follow while they have none of their own
  gitBackgroundFetch?: boolean; // Fetch origin for projects with workspaces when Komla comes to the front; unset fetches
  pullRequestCiNotifications?: boolean; // Notify a workspace when its pull request's checks finish, while the status bar shows it; unset notifies
  voice?: {
    modelId: string;
    modelPath: string | null;
    enabled: boolean;
    autoRecord: boolean;
    transcribeAction: 'fill' | 'launch';
    /** Unset uses Hex once it is installed. */
    engine?: 'builtin' | 'hex';
  };
  notificationSounds?: {
    enabled: boolean;
    volume: number; // 0–1
    turnComplete: boolean;
    turnCompleteSound: string;
    inputRequired: boolean;
    inputRequiredSound: string;
  };
}

/** Settings a window reads but main alone writes, each through a call of its own. */
type MainWrittenConfigKey =
  | 'recentFolders'
  | 'disconnectedSshHostIds'
  | 'usageTelemetryConsentAnswered';

/** The settings a window may change. `appConfigUpdateSchema` has to accept each of them. */
export type AppConfigUpdate = Partial<Omit<AppConfig, MainWrittenConfigKey>>;

/** What config.json holds: the settings, and what main keeps there for itself. */
export interface StoredConfig extends AppConfig {
  _version?: number;
  telemetryPingSent?: boolean;
  lastHeartbeatDate?: string; // YYYY-MM-DD date string for daily heartbeat dedup
  telemetryDistinctId?: string; // Anonymous random ID for app telemetry uniqueness
  workspaceSyncDeviceId?: string; // Random ID this installation records in the SSH workspace manifests it writes
  reportedTelemetryMilestones?: string[]; // Integration milestones already reported (once-ever dedup)
}
