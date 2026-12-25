import { randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { isDeepStrictEqual } from 'util';

import { MAX_UTILITY_PROMPT_CHARS } from '../../shared/constants/utility-prompts';
import {
  ACTIVITY_SPINNER_STYLES,
  DEFAULT_ACTIVITY_SPINNER,
} from '../../shared/lib/activity-spinner';
import { normalizeRecentProjectIds } from '../../shared/lib/recent-projects';
import {
  DEFAULT_REMOTE_PASSKEY_WINDOW_MINUTES,
  normalizeRemotePasskeyWindow,
} from '../../shared/lib/remote-passkey-window';
import {
  DEFAULT_MORE_ITEMS,
  DEFAULT_STATUS_BAR_POSITION,
  DEFAULT_STATUS_BAR_SIZE,
  STATUS_BAR_POSITIONS,
  STATUS_BAR_SIZES,
} from '../../shared/lib/status-bar-size';
import {
  DEFAULT_HIDDEN_WORKSPACE_TAGS,
  normalizeWorkspaceTags,
} from '../../shared/lib/workspace-tags';
import { writeFileAtomicSync } from '../lib/atomic-write';
import { migrate } from '../lib/migration';

import { ensureKomlaBasePath, getKomlaBasePath } from './paths';

import type { DesiredWorkspaceEnvironment } from '../../shared/lib/agent-environment';
import type { GitDefaults, StoredConfig, UtilityProviderId } from '../../shared/types';
import type { WebContents } from 'electron';

const CONFIG_VERSION = 2;
const CONFIG_MIGRATIONS: Record<
  number,
  (data: Record<string, unknown>) => Record<string, unknown>
> = {
  // Permanent delete used to start off and now starts on, in the Trash group's switch. A user who
  // had turned that switch off, and never turned delete on, keeps delete off too.
  2: (data) => {
    const disabled = stringList(data.agentDisabledCapabilities) ?? [];
    const enabled = stringList(data.agentEnabledCapabilities) ?? [];
    if (
      !disabled.includes('workspace.trash') ||
      disabled.includes('workspace.delete') ||
      enabled.includes('workspace.delete')
    ) {
      return data;
    }
    return { ...data, agentDisabledCapabilities: [...disabled, 'workspace.delete'] };
  },
};

/** A stored workspace environment, dropping one of a kind Komla doesn't have. */
function workspaceEnvironment(value: unknown): DesiredWorkspaceEnvironment | undefined {
  const kind = (value as { kind?: unknown } | null | undefined)?.kind;
  return kind === 'local' || kind === 'ssh' ? (value as DesiredWorkspaceEnvironment) : undefined;
}

/** The strings in a stored list, or undefined when it isn't a list. */
function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
}

function stringListsByKey(value: unknown): Record<string, string[]> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const lists: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(value)) {
    const strings = stringList(list);
    if (strings?.length) lists[key] = strings;
  }
  return lists;
}

function normalizeUtilityProvider(value: unknown): UtilityProviderId {
  if (value === 'komla-managed' || value === 'custom') return value;
  return DEFAULT_CONFIG.utilityProvider;
}

type AutoNameWorkspacesMode = NonNullable<StoredConfig['autoNameWorkspaces']>;

function normalizeAutoNameWorkspaces(value: unknown): AutoNameWorkspacesMode {
  if (value === 'off' || value === 'first-prompt') return value;
  return DEFAULT_CONFIG.autoNameWorkspaces ?? 'first-prompt';
}

type KeepAwakeMode = NonNullable<StoredConfig['keepAwakeMode']>;
const KEEP_AWAKE_MODES: readonly KeepAwakeMode[] = ['off', 'agents', 'always'];

// A hand-edited config, or one from a newer version, may hold a mode this one doesn't know.
function normalizeKeepAwakeMode(value: unknown): KeepAwakeMode | undefined {
  return KEEP_AWAKE_MODES.find((mode) => mode === value);
}

type RestoreRunningWorkspacesMode = NonNullable<StoredConfig['restoreRunningWorkspaces']>;
const RESTORE_RUNNING_WORKSPACES_MODES: readonly RestoreRunningWorkspacesMode[] = [
  'ask',
  'always',
  'never',
];

function normalizeRestoreRunningWorkspaces(value: unknown): RestoreRunningWorkspacesMode {
  return RESTORE_RUNNING_WORKSPACES_MODES.find((mode) => mode === value) ?? 'ask';
}

const AHEAD_ACTIONS = ['pr', 'merge', 'agent-prompt', 'disabled'] as const;
const BEHIND_ACTIONS = ['auto', 'rebase', 'merge'] as const;

function normalizeGitDefaults(value: unknown): GitDefaults | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const aheadMainAction = AHEAD_ACTIONS.find((action) => action === raw.aheadMainAction);
  const aheadOtherAction = AHEAD_ACTIONS.find((action) => action === raw.aheadOtherAction);
  // A quick command choice keeps the id of the command it runs.
  const actionId = (action: string | undefined, id: unknown) =>
    action === 'agent-prompt' && typeof id === 'string' && id ? id : undefined;
  const aheadMainActionId = actionId(aheadMainAction, raw.aheadMainActionId);
  const aheadOtherActionId = actionId(aheadOtherAction, raw.aheadOtherActionId);
  const behindTargetAction = BEHIND_ACTIONS.find((action) => action === raw.behindTargetAction);
  return {
    ...(typeof raw.branchPrefix === 'string' && raw.branchPrefix
      ? { branchPrefix: raw.branchPrefix }
      : {}),
    // The two ↑N choices are set together, or neither is and projects ask on first click.
    ...(aheadMainAction && aheadOtherAction
      ? {
          aheadMainAction,
          aheadOtherAction,
          ...(aheadMainActionId ? { aheadMainActionId } : {}),
          ...(aheadOtherActionId ? { aheadOtherActionId } : {}),
        }
      : {}),
    ...(typeof raw.autoPushAfterMerge === 'boolean'
      ? { autoPushAfterMerge: raw.autoPushAfterMerge }
      : {}),
    ...(behindTargetAction ? { behindTargetAction } : {}),
  };
}

type StatusBarResourceUsage = NonNullable<StoredConfig['statusBarResourceUsage']>;
const STATUS_BAR_RESOURCE_USAGES: readonly StatusBarResourceUsage[] = [
  'komla',
  'komla-and-workspaces',
  'computer',
  'ssh-host',
  'ssh-host-workspaces',
];

function normalizeStatusBarResourceUsage(value: unknown): StatusBarResourceUsage | undefined {
  return STATUS_BAR_RESOURCE_USAGES.find((usage) => usage === value);
}

type StatusBarUsageLimits = NonNullable<StoredConfig['statusBarUsageLimits']>;
const STATUS_BAR_USAGE_LIMITS: readonly StatusBarUsageLimits[] = [
  'auto',
  'five-hour',
  'weekly',
  'both',
];

type WebLinkOpenTarget = NonNullable<StoredConfig['webLinkOpenTarget']>;
const WEB_LINK_OPEN_TARGETS: readonly WebLinkOpenTarget[] = ['auto', 'komla', 'external'];

function normalizeWebLinkOpenTarget(value: unknown): WebLinkOpenTarget {
  return WEB_LINK_OPEN_TARGETS.find((target) => target === value) ?? 'external';
}

function normalizeOpenRouterModel(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : DEFAULT_CONFIG.openRouterModel;
}

function normalizeOpenRouterBaseUrl(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : DEFAULT_CONFIG.openRouterBaseUrl;
}

/** A saved utility prompt, or '' for Komla's default. */
function normalizeUtilityPrompt(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_UTILITY_PROMPT_CHARS) : '';
}

// Read `key` from raw, falling back to DEFAULT_CONFIG when missing/null. Keeps
// the load() body flat so the cyclomatic complexity rule doesn't trip on each
// `??` site individually.
function pickWithDefault<K extends keyof StoredConfig>(
  raw: Record<string, unknown>,
  key: K
): StoredConfig[K] {
  const value = raw[key as string];
  return (value ?? DEFAULT_CONFIG[key]) as StoredConfig[K];
}

function normalizeVoice(
  raw: Partial<NonNullable<StoredConfig['voice']>> | undefined
): NonNullable<StoredConfig['voice']> {
  const defaults = DEFAULT_CONFIG.voice!;
  return {
    modelId: raw?.modelId ?? defaults.modelId,
    modelPath: raw?.modelPath ?? defaults.modelPath,
    enabled: raw?.enabled ?? defaults.enabled,
    autoRecord: raw?.autoRecord ?? defaults.autoRecord,
    transcribeAction: raw?.transcribeAction ?? defaults.transcribeAction,
    ...(raw?.engine === 'builtin' || raw?.engine === 'hex' ? { engine: raw.engine } : {}),
  };
}

function normalizeNotificationSounds(
  raw: Partial<NonNullable<StoredConfig['notificationSounds']>> | undefined
): NonNullable<StoredConfig['notificationSounds']> {
  const defaults = DEFAULT_CONFIG.notificationSounds!;
  return {
    enabled: raw?.enabled ?? defaults.enabled,
    volume: raw?.volume ?? defaults.volume,
    turnComplete: raw?.turnComplete ?? defaults.turnComplete,
    turnCompleteSound: raw?.turnCompleteSound ?? defaults.turnCompleteSound,
    inputRequired: raw?.inputRequired ?? defaults.inputRequired,
    inputRequiredSound: raw?.inputRequiredSound ?? defaults.inputRequiredSound,
  };
}

export interface UtilityInferenceConfig {
  provider: StoredConfig['utilityProvider'];
  openRouterModel: StoredConfig['openRouterModel'];
  openRouterBaseUrl: StoredConfig['openRouterBaseUrl'];
  workspaceNamingPrompt: string;
  commitMessagePrompt: string;
}

const DEFAULT_CONFIG: StoredConfig = {
  agentSetupComplete: false,
  scrollbackLines: 10000,
  theme: 'system',
  defaultProjectId: null,
  notificationsEnabled: false,
  notificationPort: 53724,
  directRemoteEnabled: false,
  directRemotePort: 52864,
  directRemoteKeepAwake: false,
  directRemoteLocalAccess: true,
  directRemotePasskeyWindowMinutes: DEFAULT_REMOTE_PASSKEY_WINDOW_MINUTES,
  utilityProvider: 'komla-managed',
  openRouterModel: 'anthropic/claude-haiku-5.5',
  openRouterBaseUrl: 'https://openrouter.ai/api/v1',
  defaultFileTreeOpen: false,
  defaultFileTreeMode: 'diff',
  defaultCompareTargetBranch: false,
  agentChatEnabled: false,
  defaultDevServerPreviewAutoReload: true,
  webLinkOpenTarget: 'external',
  workspaceGrouping: 'project',
  recentFolders: [],
  hideStoppedWorkspaces: true,
  hideWorkingWorkspaces: false,
  restoreRunningWorkspaces: 'ask',
  hiddenWorkspaceHostIds: [],
  hiddenWorkspaceTags: [...DEFAULT_HIDDEN_WORKSPACE_TAGS],
  tagsFromPullRequests: false,
  dashboardHiddenWorkspaceHostIds: [],
  dashboardHiddenProjects: [],
  dashboardHiddenWorkspaceTags: [],
  telemetryPingSent: false,
  lastHeartbeatDate: undefined,
  telemetryDistinctId: undefined,
  workspaceSyncDeviceId: undefined,
  workspaceSyncDisabledHostIds: [],
  disconnectedSshHostIds: [],
  anonymousTelemetryEnabled: true,
  usageTelemetryEnabled: false,
  usageTelemetryConsentAnswered: false,
  reportedTelemetryMilestones: [],
  errorReportingEnabled: true,
  dismissedAnnouncementIds: [],
  zoomLevel: 0,
  autoNameWorkspaces: 'first-prompt',
  autoNameBranches: false,
  alwaysShowBranchNameInWorkspaceCards: true,
  inboxMode: false,
  defaultSearchOpenMode: 'current',
  hiddenProjectIds: [],
  showSystemMetrics: false,
  statusBarUsageResetTime: true,
  showAgentSpinner: true,
  showAgentsInMenuBar: true,
  agentsMenuBarInBackgroundOnly: false,
  activitySpinner: DEFAULT_ACTIVITY_SPINNER,
  reduceEffects: false,
  warnOnQuit: true,
  holdToQuit: false,
  selfIntegrationTipCreated: false,
  selfIntegrationTipCompleted: false,
  notificationsNudgePending: false,
  selfSetupNudgePending: false,
  tipsIntroPending: false,
  aiHelpersOffDismissed: false,
  agentDisabledCapabilities: [],
  agentEnabledCapabilities: [],
  disableRecurringReminders: false,
  alwaysAllowTerminalSend: false,
  defaultSshWorkspaceMode: 'remote',
  voice: {
    modelId: 'parakeet-tdt-0.6b-v3-int8',
    modelPath: null,
    enabled: false,
    autoRecord: false,
    transcribeAction: 'fill',
  },
  notificationSounds: {
    enabled: true,
    volume: 0.5,
    turnComplete: true,
    turnCompleteSound: 'marimba',
    inputRequired: true,
    inputRequiredSound: 'bell',
  },
};

/**
 * Every key the config holds, so a key `normalizeConfig` leaves out fails to
 * compile instead of being dropped by each update.
 */
type NormalizedConfig = { [K in keyof Required<Omit<StoredConfig, '_version'>>]: StoredConfig[K] };

/**
 * The config a raw record holds: what load reads from disk and what update
 * keeps, so a value Komla holds in memory is the one a restart reads back.
 */
function normalizeConfig(rawConfig: Record<string, unknown>): NormalizedConfig {
  // Narrow nested records so downstream access is typed. Missing fields
  // fall back to defaults via `??`; wrong-typed values flow through
  // unchanged (no runtime schema validation here).
  const rawVoice = rawConfig.voice as Partial<NonNullable<StoredConfig['voice']>> | undefined;
  const rawSounds = rawConfig.notificationSounds as
    | Partial<NonNullable<StoredConfig['notificationSounds']>>
    | undefined;

  return {
    agentSetupComplete: pickWithDefault(rawConfig, 'agentSetupComplete'),
    scrollbackLines: pickWithDefault(rawConfig, 'scrollbackLines'),
    // `||` (not `??`) so an empty-string theme also falls back.
    theme: (rawConfig.theme as StoredConfig['theme']) || DEFAULT_CONFIG.theme,
    defaultProjectId: pickWithDefault(rawConfig, 'defaultProjectId'),
    recentProjectIds: normalizeRecentProjectIds(rawConfig.recentProjectIds),
    notificationsEnabled: pickWithDefault(rawConfig, 'notificationsEnabled'),
    notificationPort: pickWithDefault(rawConfig, 'notificationPort'),
    directRemoteEnabled: pickWithDefault(rawConfig, 'directRemoteEnabled'),
    directRemotePort: pickWithDefault(rawConfig, 'directRemotePort'),
    directRemotePublicOrigin: pickWithDefault(rawConfig, 'directRemotePublicOrigin'),
    directRemoteManagedTailscaleOrigin: pickWithDefault(
      rawConfig,
      'directRemoteManagedTailscaleOrigin'
    ),
    directRemoteKeepAwake: pickWithDefault(rawConfig, 'directRemoteKeepAwake'),
    directRemoteLocalAccess: pickWithDefault(rawConfig, 'directRemoteLocalAccess'),
    directRemotePasskeyWindowMinutes: normalizeRemotePasskeyWindow(
      rawConfig.directRemotePasskeyWindowMinutes
    ),
    utilityProvider: normalizeUtilityProvider(rawConfig.utilityProvider),
    openRouterModel: normalizeOpenRouterModel(rawConfig.openRouterModel),
    openRouterBaseUrl: normalizeOpenRouterBaseUrl(rawConfig.openRouterBaseUrl),
    workspaceNamingPrompt: normalizeUtilityPrompt(rawConfig.workspaceNamingPrompt),
    commitMessagePrompt: normalizeUtilityPrompt(rawConfig.commitMessagePrompt),
    defaultFileTreeOpen: pickWithDefault(rawConfig, 'defaultFileTreeOpen'),
    defaultFileTreeMode: pickWithDefault(rawConfig, 'defaultFileTreeMode'),
    defaultCompareTargetBranch: pickWithDefault(rawConfig, 'defaultCompareTargetBranch'),
    defaultDevServerPreviewAutoReload: pickWithDefault(
      rawConfig,
      'defaultDevServerPreviewAutoReload'
    ),
    defaultInlinePreviewLayout:
      rawConfig.defaultInlinePreviewLayout === 'side-by-side' ||
      rawConfig.defaultInlinePreviewLayout === 'full'
        ? rawConfig.defaultInlinePreviewLayout
        : undefined,
    webLinkOpenTarget: normalizeWebLinkOpenTarget(rawConfig.webLinkOpenTarget),
    workspaceGrouping: rawConfig.workspaceGrouping === 'none' ? 'none' : 'project',
    recentFolders: Array.isArray(rawConfig.recentFolders)
      ? rawConfig.recentFolders.filter((folder): folder is string => typeof folder === 'string')
      : [],
    hideStoppedWorkspaces: pickWithDefault(rawConfig, 'hideStoppedWorkspaces'),
    hideWorkingWorkspaces: pickWithDefault(rawConfig, 'hideWorkingWorkspaces'),
    hiddenWorkspaceHostIds: pickWithDefault(rawConfig, 'hiddenWorkspaceHostIds'),
    workspaceTags: normalizeWorkspaceTags(rawConfig.workspaceTags),
    hiddenWorkspaceTags: pickWithDefault(rawConfig, 'hiddenWorkspaceTags'),
    tagsFromPullRequests: pickWithDefault(rawConfig, 'tagsFromPullRequests'),
    dashboardHiddenWorkspaceHostIds: pickWithDefault(rawConfig, 'dashboardHiddenWorkspaceHostIds'),
    dashboardHiddenProjects: pickWithDefault(rawConfig, 'dashboardHiddenProjects'),
    dashboardHiddenWorkspaceTags: pickWithDefault(rawConfig, 'dashboardHiddenWorkspaceTags'),
    telemetryPingSent: pickWithDefault(rawConfig, 'telemetryPingSent'),
    lastHeartbeatDate: pickWithDefault(rawConfig, 'lastHeartbeatDate'),
    telemetryDistinctId: pickWithDefault(rawConfig, 'telemetryDistinctId'),
    workspaceSyncDeviceId: pickWithDefault(rawConfig, 'workspaceSyncDeviceId'),
    workspaceSyncDisabledHostIds: pickWithDefault(rawConfig, 'workspaceSyncDisabledHostIds'),
    disconnectedSshHostIds: pickWithDefault(rawConfig, 'disconnectedSshHostIds'),
    anonymousTelemetryEnabled: pickWithDefault(rawConfig, 'anonymousTelemetryEnabled'),
    // Usage analytics is opt-in, and only an answer to the consent question turns it on.
    usageTelemetryEnabled:
      rawConfig.usageTelemetryConsentAnswered === true && rawConfig.usageTelemetryEnabled === true,
    usageTelemetryConsentAnswered: rawConfig.usageTelemetryConsentAnswered === true,
    reportedTelemetryMilestones: pickWithDefault(rawConfig, 'reportedTelemetryMilestones'),
    errorReportingEnabled: pickWithDefault(rawConfig, 'errorReportingEnabled'),
    dismissedAnnouncementIds: pickWithDefault(rawConfig, 'dismissedAnnouncementIds'),
    zoomLevel: pickWithDefault(rawConfig, 'zoomLevel'),
    shellMode: pickWithDefault(rawConfig, 'shellMode'),
    wslDistro: pickWithDefault(rawConfig, 'wslDistro'),
    preferredCloneProtocol: pickWithDefault(rawConfig, 'preferredCloneProtocol'),
    autoNameWorkspaces: normalizeAutoNameWorkspaces(rawConfig.autoNameWorkspaces),
    autoNameBranches: pickWithDefault(rawConfig, 'autoNameBranches'),
    alwaysShowBranchNameInWorkspaceCards:
      typeof rawConfig.alwaysShowBranchNameInWorkspaceCards === 'boolean'
        ? rawConfig.alwaysShowBranchNameInWorkspaceCards
        : DEFAULT_CONFIG.alwaysShowBranchNameInWorkspaceCards,
    inboxMode: pickWithDefault(rawConfig, 'inboxMode'),
    defaultSearchOpenMode: pickWithDefault(rawConfig, 'defaultSearchOpenMode'),
    hiddenProjectIds: pickWithDefault(rawConfig, 'hiddenProjectIds'),
    remoteBranchesExpanded: pickWithDefault(rawConfig, 'remoteBranchesExpanded'),
    diffHideUnchangedRegions: pickWithDefault(rawConfig, 'diffHideUnchangedRegions'),
    defaultEditor: pickWithDefault(rawConfig, 'defaultEditor'),
    showEditorInToolbar: pickWithDefault(rawConfig, 'showEditorInToolbar'),
    showTipsInToolbar: pickWithDefault(rawConfig, 'showTipsInToolbar'),
    showStatusBar: pickWithDefault(rawConfig, 'showStatusBar'),
    statusBarSize:
      STATUS_BAR_SIZES.find((size) => size === rawConfig.statusBarSize) ?? DEFAULT_STATUS_BAR_SIZE,
    statusBarPosition:
      STATUS_BAR_POSITIONS.find((position) => position === rawConfig.statusBarPosition) ??
      DEFAULT_STATUS_BAR_POSITION,
    showAgentsInMenuBar: pickWithDefault(rawConfig, 'showAgentsInMenuBar'),
    agentsMenuBarInBackgroundOnly: pickWithDefault(rawConfig, 'agentsMenuBarInBackgroundOnly'),
    agentsDoneClearedAt: pickWithDefault(rawConfig, 'agentsDoneClearedAt'),
    keepAwakeMode: normalizeKeepAwakeMode(rawConfig.keepAwakeMode),
    restoreRunningWorkspaces: normalizeRestoreRunningWorkspaces(rawConfig.restoreRunningWorkspaces),
    statusBarHiddenItems: stringList(rawConfig.statusBarHiddenItems),
    statusBarShownItems: stringList(rawConfig.statusBarShownItems),
    projectPinnedPanels: stringListsByKey(rawConfig.projectPinnedPanels),
    statusBarMoreItems:
      stringList(rawConfig.statusBarMoreItems) ??
      // Keep the full bar for existing users who already chose a layout.
      (rawConfig.statusBarLeftItems ||
      rawConfig.statusBarRightItems ||
      rawConfig.statusBarShownItems ||
      rawConfig.statusBarHiddenItems
        ? []
        : [...DEFAULT_MORE_ITEMS]),
    statusBarLeftItems: stringList(rawConfig.statusBarLeftItems),
    statusBarRightItems: stringList(rawConfig.statusBarRightItems),
    projectHiddenItems: stringListsByKey(rawConfig.projectHiddenItems),
    projectSidebarTabs: stringListsByKey(rawConfig.projectSidebarTabs),
    // Direct assignment (not pickWithDefault) so a persisted `null`
    // round-trips as `null` instead of being normalized to `undefined`.
    agentLaunchDefaultPresetId: rawConfig.agentLaunchDefaultPresetId as string | null | undefined,
    agentLaunchDefaultLaunchModeId: rawConfig.agentLaunchDefaultLaunchModeId as
      | string
      | null
      | undefined,
    agentLaunchDefaultSshHostId: pickWithDefault(rawConfig, 'agentLaunchDefaultSshHostId'),
    agentDisabledCapabilities: stringList(rawConfig.agentDisabledCapabilities) ?? [],
    agentEnabledCapabilities: stringList(rawConfig.agentEnabledCapabilities) ?? [],
    disableRecurringReminders: pickWithDefault(rawConfig, 'disableRecurringReminders'),
    alwaysAllowTerminalSend: pickWithDefault(rawConfig, 'alwaysAllowTerminalSend'),
    disableMcpServer: pickWithDefault(rawConfig, 'disableMcpServer'),
    disableNotificationEndpoint: pickWithDefault(rawConfig, 'disableNotificationEndpoint'),
    defaultLaunchModeId: rawConfig.defaultLaunchModeId as string | undefined,
    agentChatEnabled: rawConfig.agentChatEnabled === true,
    vimModeEnabled: pickWithDefault(rawConfig, 'vimModeEnabled'),
    windowsUseConptyDll: pickWithDefault(rawConfig, 'windowsUseConptyDll'),
    showSystemMetrics: pickWithDefault(rawConfig, 'showSystemMetrics'),
    statusBarResourceUsage: normalizeStatusBarResourceUsage(rawConfig.statusBarResourceUsage),
    statusBarResourceUsageHostId: pickWithDefault(rawConfig, 'statusBarResourceUsageHostId'),
    statusBarUsageLimits: STATUS_BAR_USAGE_LIMITS.find(
      (limits) => limits === rawConfig.statusBarUsageLimits
    ),
    statusBarUsageResetTime: pickWithDefault(rawConfig, 'statusBarUsageResetTime'),
    showAgentSpinner: pickWithDefault(rawConfig, 'showAgentSpinner'),
    activitySpinner:
      ACTIVITY_SPINNER_STYLES.find((style) => style === rawConfig.activitySpinner) ??
      DEFAULT_ACTIVITY_SPINNER,
    reduceEffects: pickWithDefault(rawConfig, 'reduceEffects'),
    warnOnQuit: pickWithDefault(rawConfig, 'warnOnQuit'),
    holdToQuit: pickWithDefault(rawConfig, 'holdToQuit'),
    onboardingTipsDismissed: pickWithDefault(rawConfig, 'onboardingTipsDismissed'),
    agentLaunchDefaultsShown: pickWithDefault(rawConfig, 'agentLaunchDefaultsShown'),
    onboardingTipsViewed: pickWithDefault(rawConfig, 'onboardingTipsViewed'),
    selfIntegrationTipCreated: pickWithDefault(rawConfig, 'selfIntegrationTipCreated'),
    selfIntegrationTipCompleted: pickWithDefault(rawConfig, 'selfIntegrationTipCompleted'),
    notificationsNudgePending: pickWithDefault(rawConfig, 'notificationsNudgePending'),
    selfSetupNudgePending: pickWithDefault(rawConfig, 'selfSetupNudgePending'),
    tipsIntroPending: pickWithDefault(rawConfig, 'tipsIntroPending'),
    aiHelpersOffDismissed: pickWithDefault(rawConfig, 'aiHelpersOffDismissed'),
    lastWorkspaceEnvironment: workspaceEnvironment(rawConfig.lastWorkspaceEnvironment),
    defaultSshWorkspaceMode:
      rawConfig.defaultSshWorkspaceMode === 'local-copy-actions' ? 'local-copy-actions' : 'remote',
    gitDefaults: normalizeGitDefaults(rawConfig.gitDefaults),
    gitBackgroundFetch:
      typeof rawConfig.gitBackgroundFetch === 'boolean' ? rawConfig.gitBackgroundFetch : undefined,
    pullRequestCiNotifications:
      typeof rawConfig.pullRequestCiNotifications === 'boolean'
        ? rawConfig.pullRequestCiNotifications
        : undefined,
    voice: normalizeVoice(rawVoice),
    notificationSounds: normalizeNotificationSounds(rawSounds),
  };
}

type ConfigListener = (config: StoredConfig, previous: StoredConfig, savedBy?: WebContents) => void;

class ConfigService {
  private configPath: string;
  private config: StoredConfig;
  private changeListeners = new Set<ConfigListener>();
  private saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly SAVE_DEBOUNCE_MS = 500;

  constructor() {
    const komlaPath = ensureKomlaBasePath();
    this.configPath = join(komlaPath, 'config.json');
    this.config = this.load();
  }

  private load(): StoredConfig {
    try {
      if (existsSync(this.configPath)) {
        const data = readFileSync(this.configPath, 'utf-8');
        const rawConfig = migrate(JSON.parse(data), CONFIG_VERSION, CONFIG_MIGRATIONS);
        return normalizeConfig(rawConfig);
      }
    } catch (error) {
      console.error('Failed to load config:', error);
    }

    // Fresh install (or unreadable/corrupt config) — use defaults. Flag stays
    // false so we treat this boot as having no prior known port.
    return normalizeConfig({});
  }

  private save(): void {
    // Debounce saves to prevent cascading freezes during rapid updates
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
    }
    this.saveDebounceTimer = setTimeout(() => this.write(), this.SAVE_DEBOUNCE_MS);
  }

  private write(): void {
    this.saveDebounceTimer = null;
    try {
      writeFileAtomicSync(
        this.configPath,
        JSON.stringify({ ...this.config, _version: CONFIG_VERSION }, null, 2)
      );
    } catch (error) {
      console.error('Failed to save config:', error);
    }
  }

  /** Writes a save still waiting out its debounce, which Komla would otherwise quit without. */
  flush(): void {
    if (!this.saveDebounceTimer) return;
    clearTimeout(this.saveDebounceTimer);
    this.write();
  }

  get(): StoredConfig {
    return { ...this.config };
  }

  getTelemetryDistinctId(): string {
    if (!this.config.telemetryDistinctId) {
      this.config.telemetryDistinctId = `app_${randomUUID()}`;
      this.save();
    }
    return this.config.telemetryDistinctId;
  }

  getWorkspaceSyncDeviceId(): string {
    if (!this.config.workspaceSyncDeviceId) {
      this.config.workspaceSyncDeviceId = randomUUID();
      this.save();
    }
    return this.config.workspaceSyncDeviceId;
  }

  getUtilityInferenceConfig(): UtilityInferenceConfig {
    return {
      provider: this.config.utilityProvider,
      openRouterModel: this.config.openRouterModel,
      openRouterBaseUrl: this.config.openRouterBaseUrl,
      workspaceNamingPrompt: this.config.workspaceNamingPrompt ?? '',
      commitMessagePrompt: this.config.commitMessagePrompt ?? '',
    };
  }

  /**
   * Saves the settings. `startSettingsEffects` tells the windows and applies what changed.
   * `savedBy` is the window that asked for the save, when one did.
   */
  update(updates: Partial<StoredConfig>, savedBy?: WebContents): StoredConfig {
    const previous = this.config;
    const merged = normalizeConfig({ ...previous, ...updates });
    this.config = merged;
    this.save();
    if (!isDeepStrictEqual(merged, previous)) {
      for (const listener of this.changeListeners) {
        listener({ ...merged }, { ...previous }, savedBy);
      }
    }
    return this.get();
  }

  /** Calls `listener` after an update that changed any setting. */
  onChange(listener: ConfigListener): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  getSettingsPath(): string {
    return getKomlaBasePath();
  }
}

export const configService = new ConfigService();
