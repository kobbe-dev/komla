import { contextBridge, ipcRenderer as electronIpcRenderer, webUtils } from 'electron';

import { IPC } from '../shared/constants/ipc-channels';

import { invoker, sender, subscribe } from './subscribe';

import type {
  Workspace,
  Terminal,
  WorktreeDiff,
  FileDiffContent,
  Action,
  BranchInfo,
  RemoteControlHostAccessStatus,
  PairedDeviceRecord,
  SshHost,
  SshHostSetupResult,
  SshLinkForward,
  SshPreviewForward,
} from '../renderer/types';
import type { TypedIpcRenderer } from '../shared/ipc/contract';
import type { TerminalScheduleRequest, TerminalScheduleResult } from '../shared/terminal-schedule';
import type { DevPreviewServiceDetection } from '../shared/types';
import type { AutomationHostReads, AutomationTargetSnapshot } from '../shared/types/automation';

declare const __KOMLA_ENV__: string;
const komlaEnv = typeof __KOMLA_ENV__ !== 'undefined' ? __KOMLA_ENV__ : 'staging';
declare const __KOMLA_DISTRIBUTION__: string | undefined;
declare const __KOMLA_HAS_UTILITY_TOKEN__: boolean | undefined;

// The same object, retyped: every call below is checked against the contract, at no runtime cost.
const ipcRenderer: TypedIpcRenderer = electronIpcRenderer;

// Only keep the last stage timestamps. A probe asks for booleans after suspected trouble,
// never for keys, text, counts or timestamps. No extra IPC on the normal typing path.
let lastRendererKey = 0;
let lastTerminalTarget = 0;
let lastXtermData = 0;
let lastInputSent = 0;
let inputTerminal: string | undefined;
let clickedTerminal = false;
window.addEventListener(
  'pointerdown',
  (event) => {
    clickedTerminal = event.target instanceof Element && !!event.target.closest('.xterm');
  },
  true
);
window.addEventListener(
  'keydown',
  (event) => {
    lastRendererKey = Date.now();
    if (
      event.target instanceof Element &&
      (event.target.closest('.xterm') || (clickedTerminal && event.target === document.body))
    )
      lastTerminalTarget = lastRendererKey;
  },
  true
);
subscribe(IPC.TERMINAL_INPUT_PROBE)((started, id) => {
  ipcRenderer.send(IPC.TERMINAL_INPUT_REPORT, started, {
    terminalTarget: lastTerminalTarget >= started,
    rendererKey: lastRendererKey >= started,
    xtermData: inputTerminal === id && lastXtermData >= started,
    inputSent: inputTerminal === id && lastInputSent >= started,
  });
});

// Every reply covers the full list, including removals and the empty list.
let latestWorkspaceRevision = 0;

const api = {
  platform: process.platform,
  // On Windows, major.minor.build. Terminals use the build to work with ConPTY.
  systemVersion: process.getSystemVersion(),
  // For paths terminals print in the home folder, as ~/.
  homeDir: process.env.HOME ?? null,
  websiteUrl: komlaEnv === 'production' ? 'https://komla.dev' : 'https://test.komla.dev',
  // Built from source rather than by the release pipeline, so it doesn't update itself.
  buildFromSource:
    typeof __KOMLA_DISTRIBUTION__ === 'undefined' || __KOMLA_DISTRIBUTION__ !== 'official',
  // Without the utility token, as in most builds from source, the managed AI helpers can't run.
  managedAiHelpers:
    typeof __KOMLA_HAS_UTILITY_TOKEN__ !== 'undefined' && __KOMLA_HAS_UTILITY_TOKEN__,
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  // Workspace operations
  createWorkspace: invoker(IPC.WORKSPACE_CREATE),
  createWorkspaces: invoker(IPC.WORKSPACE_CREATE_BATCH),

  addTerminal: invoker(IPC.WORKSPACE_ADD_TERMINAL),

  addAgentTab: invoker(IPC.WORKSPACE_ADD_AGENT_TAB),

  removeTerminal: invoker(IPC.WORKSPACE_REMOVE_TERMINAL),

  stopWorkspace: invoker(IPC.WORKSPACE_STOP),

  /** Continue on another machine: resolves with the new workspace once the move is done. */
  moveWorkspace: invoker(IPC.WORKSPACE_MOVE),

  /** The workspaces this window shows a browser or note pane of, which keeps them running. */
  setPaneSurfaceWorkspaces: sender(IPC.WORKSPACE_SET_PANE_SURFACE_WORKSPACES),

  stopTerminal: invoker(IPC.WORKSPACE_STOP_TERMINAL),
  restartTerminal: invoker(IPC.WORKSPACE_RESTART_TERMINAL),
  reconnectSshTerminal: (
    terminalId: string,
    cols?: number,
    rows?: number,
    refresh = false
  ): Promise<Terminal> =>
    ipcRenderer.invoke(IPC.WORKSPACE_RECONNECT_SSH_TERMINAL, terminalId, cols, rows, refresh),
  findInSshTerminal: invoker(IPC.WORKSPACE_FIND_IN_SSH_TERMINAL),
  recoverSshSessions: invoker(IPC.WORKSPACE_RECOVER_SSH_SESSIONS),
  listRemoteSshWorkspaces: invoker(IPC.WORKSPACE_LIST_REMOTE_SSH),
  adoptRemoteSshWorkspace: invoker(IPC.WORKSPACE_ADOPT_REMOTE_SSH),
  linkSshWorkspaceToProject: invoker(IPC.WORKSPACE_LINK_SSH_PROJECT),
  syncSshHostWorkspaces: invoker(IPC.WORKSPACE_SYNC_SSH_HOST),
  removeMissingSshWorkspace: invoker(IPC.WORKSPACE_REMOVE_MISSING_SSH),

  retrySetupStep: invoker(IPC.WORKSPACE_RETRY_SETUP_STEP),

  runBackgroundAction: invoker(IPC.WORKSPACE_RUN_BACKGROUND_ACTION),

  stopBackgroundActionRun: invoker(IPC.WORKSPACE_STOP_BACKGROUND_ACTION_RUN),

  retryLocalCopySync: invoker(IPC.WORKSPACE_RETRY_LOCAL_COPY_SYNC),

  dismissSetupActivity: invoker(IPC.WORKSPACE_DISMISS_SETUP_ACTIVITY),

  deleteWorkspace: (workspaceId: string, force = false, deleteBranch = false): Promise<void> =>
    ipcRenderer.invoke(IPC.WORKSPACE_DELETE, workspaceId, force, deleteBranch),

  /** Asks for files to attach to a new workspace's prompt; none when cancelled. */
  selectPromptAttachments: invoker(IPC.WORKSPACE_SELECT_PROMPT_ATTACHMENTS),
  /** Copies files dropped on the new-workspace prompt aside and returns the copies' paths. */
  stagePromptAttachments: invoker(IPC.WORKSPACE_STAGE_PROMPT_ATTACHMENTS),

  regenerateWorkspaceName: invoker(IPC.WORKSPACE_REGENERATE_NAME),

  getWorkspaces: async (): Promise<Workspace[]> => {
    // A caller whose reply was overtaken still needs a current list to finish its operation.
    let snapshot = await ipcRenderer.invoke(IPC.WORKSPACE_LIST);
    while (snapshot.revision < latestWorkspaceRevision) {
      snapshot = await ipcRenderer.invoke(IPC.WORKSPACE_LIST);
    }
    latestWorkspaceRevision = snapshot.revision;
    return snapshot.workspaces;
  },

  getWorkspace: invoker(IPC.WORKSPACE_GET),

  updateWorkspace: invoker(IPC.WORKSPACE_UPDATE),

  /** Takes a marker off as the user does from the card's menu. */
  removeWorkspaceMarker: invoker(IPC.WORKSPACE_REMOVE_MARKER),

  /** Keeps a Scratch workspace's folder: it stops being deleted with it and joins a project. */
  keepScratchWorkspace: invoker(IPC.WORKSPACE_KEEP_SCRATCH),

  notifyWorkspacesChanged: invoker(IPC.WORKSPACE_NOTIFY_CHANGED),

  updateTerminal: invoker(IPC.WORKSPACE_UPDATE_TERMINAL),

  restartWorkspace: invoker(IPC.WORKSPACE_RESTART),

  /** Local workspaces that were running when Komla last quit and are stopped now. */
  listWorkspacesRunningAtLastQuit: invoker(IPC.WORKSPACE_LIST_RUNNING_AT_LAST_QUIT),

  /** Declines restarting these workspaces from the last quit. */
  forgetWorkspacesRunningAtLastQuit: invoker(IPC.WORKSPACE_FORGET_RUNNING_AT_LAST_QUIT),

  reorderWorkspace: invoker(IPC.WORKSPACE_REORDER),

  linkWorkspaces: invoker(IPC.WORKSPACE_LINK),

  unlinkWorkspace: invoker(IPC.WORKSPACE_UNLINK),

  /** Each linked workspace's symlink path, relative to this workspace. */
  getWorkspaceLinkPaths: invoker(IPC.WORKSPACE_LINK_PATHS),

  setManualSpinner: invoker(IPC.WORKSPACE_SET_MANUAL_SPINNER),

  startSshPreviewForward: (
    workspaceId: string,
    tabId: string,
    remotePort: number,
    scheme: 'http' | 'https' = 'http'
  ): Promise<SshPreviewForward> =>
    ipcRenderer.invoke(
      IPC.WORKSPACE_START_SSH_PREVIEW_FORWARD,
      workspaceId,
      tabId,
      remotePort,
      scheme
    ),

  stopSshPreviewForward: invoker(IPC.WORKSPACE_STOP_SSH_PREVIEW_FORWARD),

  /** Forwards a port of the SSH host for a link opened in the default browser. */
  startSshLinkForward: (
    workspaceId: string,
    remotePort: number,
    scheme: 'http' | 'https' = 'http'
  ): Promise<SshLinkForward> =>
    ipcRenderer.invoke(IPC.WORKSPACE_START_SSH_LINK_FORWARD, workspaceId, remotePort, scheme),

  stopSshLinkForward: invoker(IPC.WORKSPACE_STOP_SSH_LINK_FORWARD),

  clearTerminalAttention: invoker(IPC.WORKSPACE_CLEAR_TERMINAL_ATTENTION),

  markTerminalAttentionSeen: invoker(IPC.WORKSPACE_TERMINAL_ATTENTION_SEEN),

  // PTY operations (work for all terminals via terminalId)
  sendInput: (
    terminalId: string,
    data: string | { mouseReport: string },
    fromXterm = false
  ): void => {
    if (terminalId !== inputTerminal) {
      inputTerminal = terminalId;
      lastXtermData = lastInputSent = 0;
    }
    if (fromXterm) lastXtermData = Date.now();
    ipcRenderer.send(IPC.PTY_INPUT, terminalId, data);
    lastInputSent = Date.now();
  },

  setTerminalFocus: sender(IPC.TERMINAL_SET_FOCUS),

  resizePty: sender(IPC.PTY_RESIZE),

  /** Takes the terminal's size back from a phone; the desktop user typed or clicked in it. */
  claimTerminalSize: sender(IPC.TERMINAL_CLAIM_SIZE),

  ackPtyOutput: sender(IPC.PTY_ACK),

  getPtyBuffer: invoker(IPC.PTY_GET_BUFFER),

  // Automation operations
  terminalSchedule: (
    id: string,
    request: TerminalScheduleRequest,
    shell = false
  ): Promise<TerminalScheduleResult> =>
    ipcRenderer.invoke(IPC.TERMINAL_SCHEDULE, id, request, shell),
  listAutomations: (
    options: { readHosts?: AutomationHostReads } = {}
  ): Promise<AutomationTargetSnapshot[]> => ipcRenderer.invoke(IPC.AUTOMATION_LIST, options),

  saveAutomation: invoker(IPC.AUTOMATION_SAVE),

  setAutomationEnabled: invoker(IPC.AUTOMATION_SET_ENABLED),

  deleteAutomation: invoker(IPC.AUTOMATION_DELETE),

  runAutomationNow: invoker(IPC.AUTOMATION_RUN_NOW),

  previewAutomationCommand: invoker(IPC.AUTOMATION_PREVIEW_COMMAND),

  onAutomationsChange: subscribe(IPC.AUTOMATIONS_CHANGED),

  // Project operations
  createProject: invoker(IPC.PROJECT_CREATE),

  getProjects: invoker(IPC.PROJECT_LIST),

  updateProject: invoker(IPC.PROJECT_UPDATE),

  setProjectSshWorkspaceModeIfUnset: invoker(IPC.PROJECT_SET_SSH_WORKSPACE_MODE_IF_UNSET),

  deleteProject: invoker(IPC.PROJECT_DELETE),

  /** What Settings may know of each saved Secret file step's contents: the names they set. */
  getSecretFilesStatus: invoker(IPC.PROJECT_SECRET_FILES_STATUS),

  /** Replaces a saved Secret file step's contents; '' removes them. */
  setSecretFile: invoker(IPC.PROJECT_SET_SECRET_FILE),

  /** The Secret requests waiting for the user, from `komla secret ask`. */
  getSecretRequests: invoker(IPC.SECRET_REQUESTS_LIST),

  /** Answers a Secret request; a saved value goes to the main process, which writes it. */
  answerSecretRequest: invoker(IPC.SECRET_REQUEST_ANSWER),

  /** The Secret requests waiting for the user, whenever they change. */
  onSecretRequestsChanged: subscribe(IPC.SECRET_REQUESTS_CHANGED),

  findProjectForFolder: invoker(IPC.PROJECT_FIND_FOR_FOLDER),

  /** Puts a folder opened with Open Folder first among the recent folders. */
  recordOpenedFolder: invoker(IPC.PROJECT_FOLDER_OPENED),

  /** The recent folders that are still there, newest first. */
  getRecentFolders: invoker(IPC.PROJECT_RECENT_FOLDERS),

  hasProjects: invoker(IPC.PROJECT_HAS_PROJECTS),

  createProjectFromRemote: invoker(IPC.PROJECT_CREATE_FROM_REMOTE),

  createProjectFromNew: invoker(IPC.PROJECT_CREATE_FROM_NEW),

  /** Projects other installations published on an SSH host that this one could copy. */
  listSshHostProjects: invoker(IPC.PROJECT_LIST_ON_SSH_HOST),

  /** Copies projects' settings from an SSH host, adding the projects this installation lacks. */
  importSshHostProjects: invoker(IPC.PROJECT_IMPORT_FROM_SSH_HOST),

  getProjectFolders: invoker(IPC.PROJECT_GET_FOLDERS),

  findProjectIcons: invoker(IPC.PROJECT_FIND_ICONS),

  takeProjectIconPrompt: invoker(IPC.PROJECT_TAKE_ICON_PROMPT),

  /**
   * Fetches the project's origin, and its clone on `hostId` when given, unless they were fetched
   * in the last few minutes. With `everyBranch`, this computer's repository fetches every branch
   * rather than just the ones Komla uses. Never prompts; settles once done or skipped, with
   * whether this computer's repository fetched.
   */
  fetchProjectInBackground: (
    projectId: string,
    hostId: string | null,
    everyBranch = false
  ): Promise<boolean> =>
    ipcRenderer.invoke(IPC.PROJECT_FETCH_IN_BACKGROUND, projectId, hostId, everyBranch),

  /** Null when cancelled; rejects when the file can't be an icon. */
  chooseProjectIconFile: invoker(IPC.PROJECT_CHOOSE_ICON_FILE),

  /** `hostId` names the SSH host whose clone to check; null checks this computer's. */
  listLeftoverBranches: invoker(IPC.PROJECT_LIST_LEFTOVER_BRANCHES),

  deleteLeftoverBranches: invoker(IPC.PROJECT_DELETE_LEFTOVER_BRANCHES),

  /**
   * How each of the project's workspaces on a branch, on this computer or on the SSH host,
   * stands against its target branch, for workspace cleanup, each in its own worktree.
   */
  checkWorkspacesForCleanup: invoker(IPC.PROJECT_CHECK_WORKSPACES_FOR_CLEANUP),

  /** Local branches in the SSH host's clone of the project, most recent first. */
  listProjectHostBranches: invoker(IPC.PROJECT_LIST_HOST_BRANCHES),

  /**
   * The skills an agent can invoke where it will run: in a new workspace, the project's, then
   * the user's on the SSH host or this computer; in a workspace, its own folder's and the user's.
   */
  listAgentSkills: invoker(IPC.PROJECT_LIST_AGENT_SKILLS),

  /** The instructions of a skill listAgentSkills lists, or null once it's gone. */
  readAgentSkill: invoker(IPC.PROJECT_READ_AGENT_SKILL),

  // Config operations
  getConfig: invoker(IPC.CONFIG_GET),

  updateConfig: invoker(IPC.CONFIG_UPDATE),

  /** Another window saved the config. */
  onConfigChanged: subscribe(IPC.CONFIG_CHANGED),

  saveOpenRouterApiKey: invoker(IPC.CONFIG_SAVE_OPENROUTER_API_KEY),

  clearOpenRouterApiKey: invoker(IPC.CONFIG_CLEAR_OPENROUTER_API_KEY),

  getOpenRouterKeyStatus: invoker(IPC.CONFIG_GET_OPENROUTER_KEY_STATUS),

  testCustomEndpoint: invoker(IPC.CONFIG_TEST_CUSTOM_ENDPOINT),

  verifySshHost: (host: SshHost, options?: { prepare?: boolean }): Promise<SshHostSetupResult> =>
    options
      ? ipcRenderer.invoke(IPC.CONFIG_VERIFY_SSH_HOST, host, options)
      : ipcRenderer.invoke(IPC.CONFIG_VERIFY_SSH_HOST, host),

  listSshHosts: invoker(IPC.SSH_LIST_HOSTS),

  /** The Host entries in ~/.ssh/config, for filling in a new SSH host. */
  listSshConfigHosts: invoker(IPC.SSH_LIST_CONFIG_HOSTS),

  saveSshHost: invoker(IPC.SSH_SAVE_HOST),

  onSshHostsChange: subscribe(IPC.SSH_HOSTS_CHANGED),

  getSshHostStatuses: invoker(IPC.SSH_HOST_STATUSES_GET),
  /** Runs a quick command on the host to learn whether it answers. */
  checkSshHost: invoker(IPC.SSH_HOST_CHECK),
  /**
   * Disconnects from the host, so Komla leaves it alone, or connects to it again. Disconnecting
   * detaches its terminals and leaves their tmux sessions running.
   */
  setSshHostConnected: invoker(IPC.SSH_HOST_SET_CONNECTED),
  onSshHostStatusesChange: subscribe(IPC.SSH_HOST_STATUSES_CHANGED),

  deleteSshHost: invoker(IPC.SSH_DELETE_HOST),

  getSshIntegrationStatus: invoker(IPC.SSH_GET_INTEGRATION_STATUS),

  /** Agents needing a notification update per SSH host, as of each host's last check. */
  getCachedSshIntegrationUpdates: invoker(IPC.SSH_GET_CACHED_INTEGRATION_UPDATES),

  onSshIntegrationUpdatesChange: subscribe(IPC.SSH_INTEGRATION_UPDATES_CHANGED),

  getSshPortForwardStatus: invoker(IPC.SSH_GET_PORT_FORWARD_STATUS),

  listSshForwardedPorts: invoker(IPC.SSH_LIST_FORWARDED_PORTS),

  /** What holds a port of this computer where localhost reaches it, if Komla can tell. */
  findLocalPortHolder: invoker(IPC.SSH_FIND_LOCAL_PORT_HOLDER),

  /** Stops the forward of one of the host's virtual desktops. */
  stopSshDesktopForward: invoker(IPC.SSH_STOP_DESKTOP_FORWARD),

  enableSshIntegration: invoker(IPC.SSH_ENABLE_INTEGRATION),

  disableSshIntegration: invoker(IPC.SSH_DISABLE_INTEGRATION),

  setSshKomlaSkill: invoker(IPC.SSH_SET_KOMLA_SKILL),

  selectDirectory: invoker(IPC.CONFIG_SELECT_DIRECTORY),

  selectAnyDirectory: invoker(IPC.CONFIG_SELECT_ANY_DIRECTORY),

  // Agent preset operations
  getPresetTemplates: invoker(IPC.PRESET_LIST_TEMPLATES),

  getPresets: invoker(IPC.PRESET_LIST),

  getPreset: invoker(IPC.PRESET_GET),

  getActivePreset: invoker(IPC.PRESET_GET_ACTIVE),

  setActivePreset: (id: string, launchModeId?: string | null): Promise<void> =>
    launchModeId === undefined
      ? ipcRenderer.invoke(IPC.PRESET_SET_ACTIVE, id)
      : ipcRenderer.invoke(IPC.PRESET_SET_ACTIVE, id, launchModeId),

  createPreset: invoker(IPC.PRESET_CREATE),

  // Creates the presets and activates them in order, the first as the most recently used.
  createActivePresets: invoker(IPC.PRESET_CREATE_ACTIVE),

  // Names of the agent templates whose CLI is installed on this computer.
  detectInstalledAgents: invoker(IPC.PRESET_DETECT_INSTALLED),

  updatePreset: invoker(IPC.PRESET_UPDATE),

  deletePreset: invoker(IPC.PRESET_DELETE),

  reorderPreset: invoker(IPC.PRESET_REORDER),

  buildPromptCommand: invoker(IPC.PRESET_BUILD_PROMPT_COMMAND),

  getActivePresets: invoker(IPC.PRESET_GET_ACTIVE_PRESETS),

  addActivePreset: invoker(IPC.PRESET_ADD_ACTIVE),

  removeActivePreset: invoker(IPC.PRESET_REMOVE_ACTIVE),

  // Git operations

  getWorktreeBranches: invoker(IPC.GIT_GET_WORKTREE_BRANCHES),

  getChangedFilesWithSummary: invoker(IPC.GIT_GET_CHANGED_FILES_WITH_SUMMARY),

  getDiff: invoker(IPC.GIT_GET_DIFF),

  getDiffAgainstBranch: (
    worktreePath: string,
    branch: string,
    useMergeBase = false
  ): Promise<WorktreeDiff> =>
    ipcRenderer.invoke(IPC.GIT_GET_DIFF_AGAINST_BRANCH, worktreePath, branch, useMergeBase),

  getFileDiffContent: invoker(IPC.GIT_GET_FILE_DIFF_CONTENT),

  getFileDiffContentAgainstBranch: (
    worktreePath: string,
    filePath: string,
    branch: string,
    useMergeBase = false
  ): Promise<FileDiffContent> =>
    ipcRenderer.invoke(
      IPC.GIT_GET_FILE_DIFF_CONTENT_AGAINST_BRANCH,
      worktreePath,
      filePath,
      branch,
      useMergeBase
    ),

  getWorkspaceDiff: invoker(IPC.WORKSPACE_GET_DIFF),

  getWorkspaceDiffAgainstBranch: (
    workspaceId: string,
    branch: string,
    useMergeBase = false
  ): Promise<WorktreeDiff> =>
    ipcRenderer.invoke(IPC.WORKSPACE_GET_DIFF_AGAINST_BRANCH, workspaceId, branch, useMergeBase),

  getWorkspaceFileDiffContent: invoker(IPC.WORKSPACE_GET_FILE_DIFF_CONTENT),

  getWorkspaceFileDiffContentAgainstBranch: (
    workspaceId: string,
    filePath: string,
    branch: string,
    useMergeBase = false
  ): Promise<FileDiffContent> =>
    ipcRenderer.invoke(
      IPC.WORKSPACE_GET_FILE_DIFF_CONTENT_AGAINST_BRANCH,
      workspaceId,
      filePath,
      branch,
      useMergeBase
    ),

  listWorkspaceFiles: invoker(IPC.WORKSPACE_LIST_FILES),

  readWorkspaceFile: invoker(IPC.WORKSPACE_READ_FILE),

  /** Whether git ignores a workspace file it doesn't track; false when it can't say. */
  isWorkspaceFileGitIgnored: invoker(IPC.WORKSPACE_IS_GIT_IGNORED),

  searchWorkspaceContent: invoker(IPC.WORKSPACE_SEARCH_CONTENT),

  readWorkspaceImageFile: invoker(IPC.WORKSPACE_READ_IMAGE_FILE),

  writeWorkspaceFile: invoker(IPC.WORKSPACE_WRITE_FILE),

  deleteWorkspacePath: invoker(IPC.WORKSPACE_DELETE_PATH),

  importWorkspaceExternalFile: invoker(IPC.WORKSPACE_IMPORT_EXTERNAL_FILE),

  readViewerFile: invoker(IPC.WORKSPACE_READ_VIEWER_FILE),

  /** Asks where to save a file on an SSH host, saves it there and returns the path, or null if cancelled. */
  downloadViewerFile: invoker(IPC.WORKSPACE_DOWNLOAD_VIEWER_FILE),

  getViewerPreviewUrl: invoker(IPC.WORKSPACE_GET_VIEWER_PREVIEW_URL),

  listViewerFolder: invoker(IPC.WORKSPACE_LIST_VIEWER_FOLDER),

  /** Whether each path a terminal printed is there, where the terminal runs, or null if unknown. */
  terminalFilesExist: invoker(IPC.WORKSPACE_TERMINAL_FILES_EXIST),

  getDirectoryInfo: invoker(IPC.GIT_GET_DIRECTORY_INFO),

  getWorkspaceGitBranchStatus: invoker(IPC.WORKSPACE_GET_BRANCH_STATUS),

  listWorkspaceBranches: (workspaceId: string, includeRemote = false): Promise<BranchInfo[]> =>
    ipcRenderer.invoke(IPC.WORKSPACE_LIST_BRANCHES, workspaceId, includeRemote),

  getWorkspaceCommitGraph: invoker(IPC.WORKSPACE_GET_COMMIT_GRAPH),

  getWorkspacePullRequestStatus: invoker(IPC.WORKSPACE_GET_PULL_REQUEST_STATUS),

  getWorkspaceCommitDiff: invoker(IPC.WORKSPACE_GET_COMMIT_DIFF),

  getWorkspaceCommitFileDiff: invoker(IPC.WORKSPACE_GET_COMMIT_FILE_DIFF),

  fetchWorkspaceRemote: invoker(IPC.WORKSPACE_FETCH_REMOTE),

  mergeWorkspaceFrom: invoker(IPC.WORKSPACE_MERGE_FROM),

  rebaseWorkspaceOnBranch: invoker(IPC.WORKSPACE_REBASE_ON_BRANCH),

  pushWorkspace: invoker(IPC.WORKSPACE_PUSH),

  pullWorkspace: invoker(IPC.WORKSPACE_PULL),

  pushWorkspaceTargetBranch: invoker(IPC.WORKSPACE_PUSH_TARGET_BRANCH),

  pullWorkspaceTargetBranch: invoker(IPC.WORKSPACE_PULL_TARGET_BRANCH),

  mergeWorkspaceTargetBranchFromRemote: invoker(IPC.WORKSPACE_MERGE_TARGET_BRANCH_FROM_REMOTE),

  mergeWorkspaceToTargetBranch: invoker(IPC.WORKSPACE_MERGE_TO_TARGET_BRANCH),

  restoreWorkspaceFile: invoker(IPC.WORKSPACE_RESTORE_FILE),

  discardWorkspaceChanges: invoker(IPC.WORKSPACE_DISCARD_ALL_CHANGES),

  mergeFrom: invoker(IPC.GIT_MERGE_FROM),

  listBranches: (repoPath: string, includeRemote = false): Promise<BranchInfo[]> =>
    ipcRenderer.invoke(IPC.GIT_LIST_BRANCHES, repoPath, includeRemote),

  hasOriginRemote: invoker(IPC.GIT_HAS_ORIGIN_REMOTE),

  getMainBranch: invoker(IPC.GIT_GET_MAIN_BRANCH),

  fetchFromRemote: invoker(IPC.GIT_FETCH),

  push: invoker(IPC.GIT_PUSH),

  pull: invoker(IPC.GIT_PULL),

  pullRebase: invoker(IPC.GIT_PULL_REBASE),

  pushTargetBranch: invoker(IPC.GIT_PUSH_TARGET_BRANCH),

  pullTargetBranch: invoker(IPC.GIT_PULL_TARGET_BRANCH),

  mergeTargetBranchFromRemote: invoker(IPC.GIT_MERGE_TARGET_BRANCH_FROM_REMOTE),

  rebaseOnTargetBranch: invoker(IPC.GIT_REBASE_ON_TARGET_BRANCH),

  rebaseOnBranch: invoker(IPC.GIT_REBASE_ON_BRANCH),

  abortRebase: invoker(IPC.GIT_ABORT_REBASE),

  resumeRebase: invoker(IPC.GIT_RESUME_REBASE),

  mergeToTargetBranch: invoker(IPC.GIT_MERGE_TO_TARGET_BRANCH),

  switchBranch: invoker(IPC.GIT_SWITCH_BRANCH),

  deleteBranch: (
    worktreePath: string,
    branchName: string,
    force?: boolean
  ): Promise<{ success: boolean; message: string; errorCode?: 'not-fully-merged' }> =>
    ipcRenderer.invoke(IPC.GIT_DELETE_BRANCH, worktreePath, branchName, force ?? false),

  deleteRemoteBranch: invoker(IPC.GIT_DELETE_REMOTE_BRANCH),

  getBranchUrl: invoker(IPC.GIT_GET_BRANCH_URL),

  getCreatePrUrl: invoker(IPC.GIT_GET_CREATE_PR_URL),

  /** The web page of a repository's origin remote, when Komla can tell it. */
  getRepoWebInfo: invoker(IPC.GIT_GET_REPO_WEB_INFO),

  addOriginRemote: invoker(IPC.GIT_ADD_ORIGIN_REMOTE),

  createGithubRepo: invoker(IPC.GIT_CREATE_GITHUB_REPO),

  /** Pushes the given local branches to origin where origin doesn't have them yet. */
  pushProjectBranches: invoker(IPC.GIT_PUSH_PROJECT_BRANCHES),

  checkGhAuth: invoker(IPC.GIT_CHECK_GH_AUTH),

  getGitIdentity: invoker(IPC.GIT_GET_IDENTITY),

  setGitIdentity: invoker(IPC.GIT_SET_IDENTITY),

  fileExists: invoker(IPC.GIT_FILE_EXISTS),

  getFileMetadata: invoker(IPC.GIT_GET_FILE_METADATA),

  copyFile: invoker(IPC.GIT_COPY_FILE),

  copyDirectory: invoker(IPC.GIT_COPY_DIRECTORY),

  importExternalFile: invoker(IPC.GIT_IMPORT_EXTERNAL_FILE),

  deleteFile: invoker(IPC.GIT_DELETE_FILE),

  renameFile: invoker(IPC.GIT_RENAME_FILE),

  createDirectory: invoker(IPC.GIT_CREATE_DIRECTORY),

  writeFile: invoker(IPC.GIT_WRITE_FILE),

  listFiles: invoker(IPC.GIT_LIST_FILES),

  readFile: invoker(IPC.GIT_READ_FILE),

  getHtmlPreviewUrl: invoker(IPC.GIT_GET_HTML_PREVIEW_URL),

  readImageFile: invoker(IPC.GIT_READ_IMAGE_FILE),

  getMediaFileMetadata: invoker(IPC.GIT_GET_MEDIA_FILE_METADATA),

  restoreFile: invoker(IPC.GIT_RESTORE_FILE),

  discardAllChanges: invoker(IPC.GIT_DISCARD_ALL_CHANGES),

  inspectCommitScope: invoker(IPC.GIT_INSPECT_COMMIT_SCOPE),

  generateCommitDraft: invoker(IPC.GIT_GENERATE_COMMIT_DRAFT),

  commitChanges: invoker(IPC.GIT_COMMIT_CHANGES),

  inspectWorkspaceCommitScope: invoker(IPC.WORKSPACE_INSPECT_COMMIT_SCOPE),

  generateWorkspaceCommitDraft: invoker(IPC.WORKSPACE_GENERATE_COMMIT_DRAFT),

  commitWorkspaceChanges: invoker(IPC.WORKSPACE_COMMIT_CHANGES),

  createWorkspaceBranch: invoker(IPC.WORKSPACE_CREATE_BRANCH),

  switchWorkspaceBranch: invoker(IPC.WORKSPACE_SWITCH_BRANCH),

  getBlame: invoker(IPC.GIT_GET_BLAME),

  refreshGitStatus: invoker(IPC.GIT_REFRESH_STATUS),

  getWorkspaceObservations: invoker(IPC.WORKSPACE_OBSERVATIONS_GET),

  onWorkspaceObservation: subscribe(IPC.WORKSPACE_OBSERVATION_CHANGED),

  // Shell operations
  openExternal: invoker(IPC.SHELL_OPEN_EXTERNAL),

  // Telemetry
  trackAgentSelected: invoker(IPC.TELEMETRY_TRACK_AGENT_SELECTED),
  trackSshHostAdded: invoker(IPC.TELEMETRY_TRACK_SSH_HOST_ADDED),

  showItemInFolder: (fullPath: string): void => {
    void ipcRenderer.invoke(IPC.SHELL_SHOW_ITEM_IN_FOLDER, fullPath);
  },

  openPath: invoker(IPC.SHELL_OPEN_PATH),

  getAvailableEditors: invoker(IPC.SHELL_GET_AVAILABLE_EDITORS),

  openInEditor: invoker(IPC.SHELL_OPEN_IN_EDITOR),

  getWslDistros: invoker(IPC.SHELL_GET_WSL_DISTROS),

  /** The shell Terminal Commands and Setup steps run in on this computer. */
  getCommandShell: invoker(IPC.SHELL_GET_COMMAND_SHELL),

  // Notes
  listNotes: invoker(IPC.NOTES_LIST),
  createNote: invoker(IPC.NOTES_CREATE),
  readNote: invoker(IPC.NOTES_READ),
  writeNote: invoker(IPC.NOTES_WRITE),
  trashNote: invoker(IPC.NOTES_TRASH),
  /** Deletes a note for good; with onlyIfBlank, only a note with no text. Returns whether it did. */
  deleteNote: invoker(IPC.NOTES_DELETE),
  onNotesChanged: subscribe(IPC.NOTES_CHANGED),

  // Agent chats
  startAgentChat: invoker(IPC.AGENT_CHAT_START),
  restartAgentChat: invoker(IPC.AGENT_CHAT_RESTART),
  promptAgentChat: invoker(IPC.AGENT_CHAT_PROMPT),
  cancelAgentChat: invoker(IPC.AGENT_CHAT_CANCEL),
  sendQueuedAgentChatMessageNow: invoker(IPC.AGENT_CHAT_SEND_QUEUED_NOW),
  unqueueAgentChatMessage: invoker(IPC.AGENT_CHAT_UNQUEUE),
  respondToAgentChatPermission: invoker(IPC.AGENT_CHAT_RESPOND_PERMISSION),
  answerAgentChatQuestion: invoker(IPC.AGENT_CHAT_ANSWER_QUESTION),
  setAgentChatConfigOption: invoker(IPC.AGENT_CHAT_SET_CONFIG_OPTION),
  handOffAgentChatToTerminal: invoker(IPC.AGENT_CHAT_HAND_OFF_TO_TERMINAL),
  closeAgentChat: invoker(IPC.AGENT_CHAT_CLOSE),
  agentChatLaunchOpened: invoker(IPC.AGENT_CHAT_LAUNCH_OPENED),
  agentChatAvailability: invoker(IPC.AGENT_CHAT_AVAILABILITY),
  onAgentChatEvent: subscribe(IPC.AGENT_CHAT_EVENT),

  // Sounds
  listCustomSounds: invoker(IPC.SOUNDS_LIST_CUSTOM),
  getSoundDataUrl: invoker(IPC.SOUNDS_GET_DATA_URL),
  openSoundsDirectory: invoker(IPC.SOUNDS_OPEN_DIRECTORY),

  // Event subscriptions
  onPtyData: subscribe(IPC.PTY_DATA),

  onTerminalStatusChange: subscribe(IPC.TERMINAL_STATUS_CHANGE),

  onTerminalExit: subscribe(IPC.TERMINAL_EXIT),

  onTerminalHostChanged: subscribe(IPC.TERMINAL_HOST_CHANGED),

  onTerminalReset: subscribe(IPC.TERMINAL_RESET),

  onTerminalSizeAuthorityChanged: subscribe(IPC.TERMINAL_SIZE_AUTHORITY),

  // Notification operations
  enableNotifications: invoker(IPC.NOTIFICATIONS_ENABLE),

  disableNotifications: invoker(IPC.NOTIFICATIONS_DISABLE),

  clearWorkspaceAttention: invoker(IPC.NOTIFICATIONS_CLEAR_ATTENTION),

  // Hook details (for displaying in UI)
  getNotificationHookDetails: invoker(IPC.NOTIFICATIONS_GET_HOOK_DETAILS),

  enableCodexNotifications: invoker(IPC.CODEX_NOTIFICATIONS_ENABLE),

  disableCodexNotifications: invoker(IPC.CODEX_NOTIFICATIONS_DISABLE),

  getCodexNotificationHookDetails: invoker(IPC.CODEX_NOTIFICATIONS_GET_HOOK_DETAILS),

  enableCodexNotificationsForce: invoker(IPC.CODEX_NOTIFICATIONS_ENABLE_FORCE),

  enableAntigravityNotifications: invoker(IPC.ANTIGRAVITY_NOTIFICATIONS_ENABLE),

  disableAntigravityNotifications: invoker(IPC.ANTIGRAVITY_NOTIFICATIONS_DISABLE),

  getAntigravityNotificationHookDetails: invoker(IPC.ANTIGRAVITY_NOTIFICATIONS_GET_HOOK_DETAILS),

  // The Komla skill in the user-level skills folders agents read
  getKomlaSkillStatus: invoker(IPC.KOMLA_SKILL_GET_STATUS),

  enableKomlaSkill: invoker(IPC.KOMLA_SKILL_ENABLE),

  disableKomlaSkill: invoker(IPC.KOMLA_SKILL_DISABLE),

  // MCP operations
  getMcpStatus: invoker(IPC.MCP_GET_STATUS),

  runMcpCli: invoker(IPC.MCP_RUN_CLI),

  runMcpRemoveCli: invoker(IPC.MCP_RUN_REMOVE_CLI),

  runCodexMcpCli: invoker(IPC.MCP_RUN_CODEX_CLI),

  runCodexMcpRemoveCli: invoker(IPC.MCP_RUN_CODEX_REMOVE_CLI),

  runAntigravityMcpCli: invoker(IPC.MCP_RUN_ANTIGRAVITY_CLI),

  runAntigravityMcpRemoveCli: invoker(IPC.MCP_RUN_ANTIGRAVITY_REMOVE_CLI),

  enableOpenCodeNotifications: invoker(IPC.OPENCODE_NOTIFICATIONS_ENABLE),

  disableOpenCodeNotifications: invoker(IPC.OPENCODE_NOTIFICATIONS_DISABLE),

  getOpenCodeNotificationHookDetails: invoker(IPC.OPENCODE_NOTIFICATIONS_GET_HOOK_DETAILS),

  onWorkspaceNeedsAttention: subscribe(IPC.WORKSPACE_NEEDS_ATTENTION),

  onWorkspaceCreated: subscribe(IPC.WORKSPACE_CREATED),

  onWorkspaceUpdated: subscribe(IPC.WORKSPACE_UPDATED),

  onLocalCopySyncStatus: subscribe(IPC.WORKSPACE_LOCAL_COPY_SYNC_STATUS),

  onWorkspacesChanged: subscribe(IPC.WORKSPACES_CHANGED),

  onWorkspaceRemovedOnOtherDevice: subscribe(IPC.WORKSPACE_REMOVED_ON_OTHER_DEVICE),

  onWorkspaceLayoutChangedOnOtherDevice: subscribe(IPC.WORKSPACE_LAYOUT_CHANGED_ON_OTHER_DEVICE),

  onAgentTabAdded: subscribe(IPC.WORKSPACE_AGENT_TAB_ADDED),

  /** `komla desktop run` started a virtual desktop for the workspace without opening it yet. */
  onVirtualDesktopStarted: subscribe(IPC.VIRTUAL_DESKTOP_STARTED),

  /** An agent or `komla preview` offered a page, or opened it or the workspace's browser in Komla. */
  onOpenDevPreview: subscribe(IPC.WORKSPACE_OPEN_DEV_PREVIEW),

  /** `komla launch --draft`, or a panel's draft launch, asks this window to open New Workspace. */
  onNewWorkspaceDraft: subscribe(IPC.NEW_WORKSPACE_DRAFT),

  /** `komla launch --host` named an SSH host Komla doesn't know, as user@host[:port]. */
  onOpenAddSshHost: subscribe(IPC.SSH_OPEN_ADD_HOST),

  /** A workspace started moving to another machine, moved, or couldn't. */
  onWorkspaceMoveProgress: subscribe(IPC.WORKSPACE_MOVE_PROGRESS),

  /** An agent ran `komla trash`. */
  onAgentTrashResult: subscribe(IPC.AGENT_TRASH_RESULT),

  onWorktreeChanged: subscribe(IPC.GIT_STATUS_WORKTREE_CHANGED),

  onGitProgress: subscribe(IPC.GIT_PROGRESS),

  // Customization operations
  getTheme: invoker(IPC.CUSTOMIZATION_GET_THEME),

  getTerminalConfig: invoker(IPC.CUSTOMIZATION_GET_TERMINAL),

  updateTheme: invoker(IPC.CUSTOMIZATION_UPDATE_THEME),

  updateTerminalConfig: invoker(IPC.CUSTOMIZATION_UPDATE_TERMINAL),

  resetTheme: invoker(IPC.CUSTOMIZATION_RESET_THEME),

  onThemeChange: subscribe(IPC.CUSTOMIZATION_THEME_CHANGED),

  onTerminalConfigChange: subscribe(IPC.CUSTOMIZATION_TERMINAL_CHANGED),

  // Shortcuts operations
  getShortcuts: invoker(IPC.SHORTCUTS_GET),

  updateShortcuts: invoker(IPC.SHORTCUTS_UPDATE),

  resetShortcuts: invoker(IPC.SHORTCUTS_RESET),

  onShortcutsChange: subscribe(IPC.SHORTCUTS_CHANGED),

  // Action operations
  listActions: invoker(IPC.ACTION_LIST),

  createAction: invoker(IPC.ACTION_CREATE),

  updateAction: invoker(IPC.ACTION_UPDATE),

  deleteAction: invoker(IPC.ACTION_DELETE),

  recordActionUsage: (id: string, userInput?: string, pasted?: boolean): Promise<Action> =>
    ipcRenderer.invoke(IPC.ACTION_RECORD_USAGE, { id, userInput, pasted }),

  onActionsChange: subscribe(IPC.ACTIONS_CHANGED),

  onHookNotice: subscribe(IPC.HOOK_NOTICE),

  onSettingsFeedback: subscribe(IPC.SETTINGS_FEEDBACK),

  onSettingsApprovalRequested: subscribe(IPC.SETTINGS_APPROVAL_REQUESTED),

  onSettingsApprovalDismissed: subscribe(IPC.SETTINGS_APPROVAL_DISMISSED),

  requestPendingSettingsApproval: invoker(IPC.SETTINGS_APPROVAL_REQUEST_PENDING),

  resolveSettingsApproval: invoker(IPC.SETTINGS_APPROVAL_RESOLVE),

  listSettingsHistory: invoker(IPC.SETTINGS_HISTORY_LIST),

  revertSettingsChange: invoker(IPC.SETTINGS_HISTORY_REVERT),

  listStatusItems: invoker(IPC.STATUS_ITEMS_LIST),

  onStatusItemsChange: subscribe(IPC.STATUS_ITEMS_CHANGED),

  listStatusCommands: invoker(IPC.STATUS_COMMANDS_LIST),

  runStatusCommand: invoker(IPC.STATUS_COMMAND_RUN),

  runStatusPopover: invoker(IPC.STATUS_POPOVER_RUN),

  /** The sandboxed page of an agent item's HTML popover, or null when it has none. */
  statusItemPopoverPage: invoker(IPC.STATUS_ITEM_POPOVER_PAGE),

  runStatusButton: invoker(IPC.STATUS_BUTTON_RUN),

  onStatusCommandsChange: subscribe(IPC.STATUS_COMMANDS_CHANGED),

  /** Runs of status-items.json items that `komla status refresh` asked for. */
  onStatusCommandResult: subscribe(IPC.STATUS_COMMAND_RESULT),

  /** The sidebar panels a workspace shows, from sidebar-panels.json and the plugins that run. */
  listSidebarPanels: invoker(IPC.SIDEBAR_PANELS_LIST),

  runSidebarPanel: invoker(IPC.SIDEBAR_PANEL_RUN),

  runSidebarPanelButton: invoker(IPC.SIDEBAR_PANEL_BUTTON_RUN),

  /** A panel's own page for this window, in its theme, which stays loaded while it shows. */
  getSidebarPanelPage: invoker(IPC.SIDEBAR_PANEL_PAGE),

  /** Runs a page panel's command, for its page's data. */
  runSidebarPanelData: invoker(IPC.SIDEBAR_PANEL_DATA),

  /** A Komla Operation a panel's page sent through `komla.call`. */
  runSidebarPanelOperation: invoker(IPC.SIDEBAR_PANEL_OPERATION),

  onSidebarPanelsChange: subscribe(IPC.SIDEBAR_PANELS_CHANGED),

  /** The data plugin code posted for panels' pages. */
  listSidebarPanelStates: invoker(IPC.SIDEBAR_PANEL_STATES),

  onSidebarPanelStateChange: subscribe(IPC.SIDEBAR_PANEL_STATE_CHANGED),

  /** Opens the window's developer tools, to inspect a panel's page. */
  inspectSidebarPanel: invoker(IPC.SIDEBAR_PANEL_INSPECT),

  /** A message a panel's page sends its plugin's code, with the code's reply. */
  sendSidebarPanelMessage: invoker(IPC.SIDEBAR_PANEL_MESSAGE),

  /** What happens in workspaces, for refreshOn and panel pages' `komla.on`. */
  onKomlaEvent: subscribe(IPC.KOMLA_EVENT),

  /** The plugins in the plugins folder, read again first. */
  listPlugins: invoker(IPC.PLUGINS_LIST),

  /**
   * Turns a plugin on with the digest of the files the user saw, which fails once they've changed,
   * or off with `false`; resolves with every plugin.
   */
  setPluginEnabled: invoker(IPC.PLUGINS_SET_ENABLED),

  openPluginsFolder: invoker(IPC.PLUGINS_OPEN_FOLDER),

  /**
   * Runs a plugin that is on as its files change, without turning it on again, or with false only
   * as its files are now; resolves with every plugin.
   */
  setPluginDevelopment: invoker(IPC.PLUGINS_SET_DEVELOPMENT),

  /**
   * Sets some of a plugin's settings, or clears those given null; secrets go one way, as Settings
   * only ever gets whether one is set. Resolves with every plugin.
   */
  setPluginSettings: invoker(IPC.PLUGINS_SET_SETTINGS),

  /**
   * Moves a plugin's folder, by its name in the plugins folder, to the computer's trash, and
   * forgets its approval and settings; resolves with every plugin.
   */
  deletePlugin: invoker(IPC.PLUGINS_DELETE),

  onPluginsChange: subscribe(IPC.PLUGINS_CHANGED),

  onSettingsHistoryChange: subscribe(IPC.SETTINGS_HISTORY_CHANGED),

  /** `page` is the browser pane the shortcut was pressed in, if any. */
  onPaneCloseShortcut: subscribe(IPC.SHORTCUT_PANE_CLOSE),

  onForwardedShortcut: subscribe(IPC.SHORTCUT_FORWARDED),

  onMenuAddProject: subscribe(IPC.MENU_ADD_PROJECT),

  /** `path` is set for a folder from Open Recent. */
  onMenuOpenFolder: subscribe(IPC.MENU_OPEN_FOLDER),

  onMenuNewWorkspace: subscribe(IPC.MENU_NEW_WORKSPACE),

  onMenuOpenSettings: subscribe(IPC.MENU_OPEN_SETTINGS),

  onMenuOpenFeedback: subscribe(IPC.MENU_OPEN_FEEDBACK),

  onHoldToQuitHint: subscribe(IPC.HOLD_TO_QUIT_HINT),

  // Settings change listeners for hot-reload
  onProjectsChange: subscribe(IPC.PROJECTS_CHANGED),

  onAgentPresetsChange: subscribe(IPC.AGENT_PRESETS_CHANGED),

  // Announcement operations
  getAnnouncements: invoker(IPC.ANNOUNCEMENTS_GET),

  dismissAnnouncement: invoker(IPC.ANNOUNCEMENTS_DISMISS),

  onAnnouncementsUpdated: subscribe(IPC.ANNOUNCEMENTS_UPDATED),

  // System metrics
  getSystemMetrics: invoker(IPC.APP_GET_SYSTEM_METRICS),

  /** This computer, or the SSH host with this ID. */
  getResourceUsage: invoker(IPC.RESOURCE_USAGE_GET),

  /** Disks running out of space, on this computer and SSH hosts with workspaces. */
  getDiskSpaceAlerts: invoker(IPC.DISK_SPACE_GET),
  onDiskSpaceAlertsChange: subscribe(IPC.DISK_SPACE_CHANGED),

  // Agent plan usage limits
  getAgentUsage: invoker(IPC.AGENT_USAGE_GET),
  /** Reads these agents' usage again, each unless that happened in the last minute (force: 10 s). */
  refreshAgentUsage: invoker(IPC.AGENT_USAGE_REFRESH),
  onAgentUsageChange: subscribe(IPC.AGENT_USAGE_CHANGED),

  // Update operations
  getAppVersion: invoker(IPC.APP_GET_VERSION),
  getBasePath: invoker(IPC.APP_GET_BASE_PATH),

  /** Resolves false where the user kept unsaved edits, so the restart didn't start. */
  installUpdate: invoker(IPC.APP_INSTALL_UPDATE),

  checkForUpdates: invoker(IPC.APP_CHECK_UPDATES),

  downloadUpdate: invoker(IPC.APP_DOWNLOAD_UPDATE),

  syncDevPreview: sender(IPC.DEV_PREVIEW_SYNC),

  hideDevPreview: sender(IPC.DEV_PREVIEW_HIDE),

  closeDevPreview: sender(IPC.DEV_PREVIEW_CLOSE),

  reloadDevPreview: (workspaceId: string, tabId: string, ignoreCache = false): Promise<boolean> =>
    ipcRenderer.invoke(IPC.DEV_PREVIEW_RELOAD, workspaceId, tabId, ignoreCache),

  navigateDevPreview: invoker(IPC.DEV_PREVIEW_NAVIGATE),

  clearDevPreviewSiteData: invoker(IPC.DEV_PREVIEW_CLEAR_SITE_DATA),

  captureDevPreview: invoker(IPC.DEV_PREVIEW_CAPTURE),

  detectDevPreviewServices: (
    workspaceId: string,
    ports: number[],
    remotePorts: number[],
    ownPorts: number[] = []
  ): Promise<DevPreviewServiceDetection> =>
    ipcRenderer.invoke(IPC.DEV_PREVIEW_DETECT_SERVICES, workspaceId, ports, remotePorts, ownPorts),

  getLinkPreview: invoker(IPC.LINK_PREVIEW_GET),

  getLinkPreviewImage: invoker(IPC.LINK_PREVIEW_IMAGE),

  /** Opens one of the workspace's virtual desktops in the app this computer opens vnc:// links with. */
  openVirtualDesktopInVncApp: invoker(IPC.VIRTUAL_DESKTOP_OPEN_IN_VNC_APP),

  /** Forgets the workspace's virtual desktops on `vncPorts` shown before `checkedAt`, which stopped. */
  forgetVirtualDesktops: invoker(IPC.VIRTUAL_DESKTOP_FORGET),

  onDevPreviewFocused: subscribe(IPC.DEV_PREVIEW_FOCUSED),

  onDevPreviewNavigationStateChanged: subscribe(IPC.DEV_PREVIEW_NAVIGATION_STATE_CHANGED),

  onDevPreviewSnapshotUpdated: subscribe(IPC.DEV_PREVIEW_SNAPSHOT_UPDATED),

  onDevPreviewOpenTab: subscribe(IPC.DEV_PREVIEW_OPEN_TAB),

  // The macOS menu bar's agents item: its image, drawn here, and its popover page.
  onAgentsMenuBarDraw: subscribe(IPC.AGENTS_MENU_BAR_DRAW),

  setAgentsMenuBarImage: sender(IPC.AGENTS_MENU_BAR_IMAGE),

  setAgentsMenuBarTheme: sender(IPC.AGENTS_MENU_BAR_THEME),

  onAgentsMenuBarState: subscribe(IPC.AGENTS_MENU_BAR_STATE),

  requestAgentsMenuBarState: sender(IPC.AGENTS_MENU_BAR_STATE_REQUEST),

  resizeAgentsMenuBar: sender(IPC.AGENTS_MENU_BAR_RESIZE),

  setAgentsMenuBarPassThrough: sender(IPC.AGENTS_MENU_BAR_PASS_THROUGH),

  openFromAgentsMenuBar: sender(IPC.AGENTS_MENU_BAR_OPEN),

  closeAgentsMenuBar: sender(IPC.AGENTS_MENU_BAR_CLOSE),

  // The prompt draft, popped out into a window of its own: from Komla's windows.
  popOutPromptDraft: sender(IPC.PROMPT_DRAFT_POP_OUT),

  showPromptDraftWindow: sender(IPC.PROMPT_DRAFT_SHOW),

  hidePromptDraftWindow: sender(IPC.PROMPT_DRAFT_HIDE),

  getPromptDraftWindowStatus: invoker(IPC.PROMPT_DRAFT_STATUS_REQUEST),

  onPromptDraftWindowStatus: subscribe(IPC.PROMPT_DRAFT_STATUS),

  setPromptDraftContext: sender(IPC.PROMPT_DRAFT_CONTEXT),

  onPromptDraftReferenceRequest: subscribe(IPC.PROMPT_DRAFT_REFERENCE_REQUEST),

  sendPromptDraftReference: sender(IPC.PROMPT_DRAFT_REFERENCE),

  onPromptDraftSaveAsNote: subscribe(IPC.PROMPT_DRAFT_SAVE_AS_NOTE),

  sendPromptDraftNoteSaved: sender(IPC.PROMPT_DRAFT_NOTE_SAVED),

  onPromptDraftCopied: subscribe(IPC.PROMPT_DRAFT_COPIED),

  onPromptDraftPoppedIn: subscribe(IPC.PROMPT_DRAFT_POPPED_IN),

  // The popped-out prompt draft's own page.
  requestPromptDraftWindowState: sender(IPC.PROMPT_DRAFT_WINDOW_STATE_REQUEST),

  onPromptDraftWindowDraft: subscribe(IPC.PROMPT_DRAFT_WINDOW_DRAFT),

  onPromptDraftWindowContext: subscribe(IPC.PROMPT_DRAFT_WINDOW_CONTEXT),

  promptDraftWindowReady: sender(IPC.PROMPT_DRAFT_WINDOW_READY),

  setPromptDraftWindowText: sender(IPC.PROMPT_DRAFT_WINDOW_TEXT),

  requestPromptDraftWindowReference: sender(IPC.PROMPT_DRAFT_WINDOW_REQUEST_REFERENCE),

  onPromptDraftWindowInsert: subscribe(IPC.PROMPT_DRAFT_WINDOW_INSERT),

  savePromptDraftWindowAsNote: sender(IPC.PROMPT_DRAFT_WINDOW_SAVE_AS_NOTE),

  onPromptDraftWindowNoteSaved: subscribe(IPC.PROMPT_DRAFT_WINDOW_NOTE_SAVED),

  closePromptDraftWindow: sender(IPC.PROMPT_DRAFT_WINDOW_CLOSE),

  popInPromptDraft: sender(IPC.PROMPT_DRAFT_WINDOW_POP_IN),

  popOutQuickLook: sender(IPC.QUICK_LOOK_POP_OUT),

  requestQuickLookWindowState: sender(IPC.QUICK_LOOK_WINDOW_STATE_REQUEST),

  onQuickLookWindowState: subscribe(IPC.QUICK_LOOK_WINDOW_STATE),

  onQuickLookWindowTheme: subscribe(IPC.QUICK_LOOK_WINDOW_THEME),

  quickLookWindowReady: sender(IPC.QUICK_LOOK_WINDOW_READY),

  showToastOverlay: sender(IPC.TOAST_OVERLAY_SHOW),

  hideToastOverlay: sender(IPC.TOAST_OVERLAY_HIDE),

  onToastOverlayEvent: subscribe(IPC.TOAST_OVERLAY_EVENT),

  // Used by the toast overlay page (src/renderer/toast-overlay.tsx), not the main window.
  onToastOverlayContent: subscribe(IPC.TOAST_OVERLAY_CONTENT),

  sendToastOverlayEvent: sender(IPC.TOAST_OVERLAY_EVENT),

  releaseToastOverlayFocus: sender(IPC.TOAST_OVERLAY_POINTER_UP),

  onUpdateAvailable: subscribe(IPC.APP_UPDATE_AVAILABLE),

  onUpdateNotAvailable: subscribe(IPC.APP_UPDATE_NOT_AVAILABLE),

  onUpdateDownloaded: subscribe(IPC.APP_UPDATE_DOWNLOADED),

  onUpdateError: subscribe(IPC.APP_UPDATE_ERROR),

  // Window operations
  createWindow: invoker(IPC.WINDOW_CREATE),

  getAllWindowIds: invoker(IPC.WINDOW_GET_ALL_IDS),

  moveWorkspaceToWindow: invoker(IPC.WORKSPACE_MOVE_TO_WINDOW),

  focusWorkspaceWindow: invoker(IPC.WORKSPACE_FOCUS_WINDOW),

  saveWorkspaceLayouts: (windowId: string, layouts: Record<string, unknown>): void => {
    ipcRenderer.send(IPC.WORKSPACE_SAVE_LAYOUTS_ON_CLOSE, windowId, layouts);
  },
  // Snapshot workspace layouts synchronously so close-time updates are guaranteed delivery.
  saveWorkspaceLayoutsSync: (windowId: string, layouts: Record<string, unknown>): void => {
    ipcRenderer.sendSync(IPC.WORKSPACE_SAVE_LAYOUTS_ON_CLOSE, windowId, layouts);
  },

  /** The files this window has unsaved edits to, which closing it or quitting asks about first. */
  setUnsavedFiles: sender(IPC.WINDOW_SET_UNSAVED_FILES),
  /** The workspace this window shows; null while it shows no single one, as on the overview. */
  setShownWorkspace: sender(IPC.WINDOW_SET_SHOWN_WORKSPACE),

  // Window control operations (for Linux custom controls)
  minimizeWindow: invoker(IPC.WINDOW_MINIMIZE),

  maximizeWindow: invoker(IPC.WINDOW_MAXIMIZE),

  closeWindow: invoker(IPC.WINDOW_CLOSE),

  isWindowMaximized: invoker(IPC.WINDOW_IS_MAXIMIZED),

  isWindowFullscreen: invoker(IPC.WINDOW_IS_FULLSCREEN),

  setTitleBarOverlay: invoker(IPC.WINDOW_SET_TITLE_BAR_OVERLAY),

  showMessageBox: invoker(IPC.DIALOG_SHOW_MESSAGE_BOX),

  onWindowMaximizedChange: subscribe(IPC.WINDOW_MAXIMIZED_CHANGE),

  onWindowFullscreenChange: subscribe(IPC.WINDOW_FULLSCREEN_CHANGE),

  onWorkspaceWindowChanged: subscribe(IPC.WORKSPACE_WINDOW_CHANGED),

  onWorkspaceSelect: subscribe(IPC.WORKSPACE_SELECT),

  onWorkspaceMovedHere: subscribe(IPC.WORKSPACE_MOVED_HERE),

  onWindowListUpdated: subscribe(IPC.WINDOW_LIST_UPDATED),

  notifyRendererReady: (): void => {
    ipcRenderer.send(IPC.WINDOW_RENDERER_READY);
  },

  // Managed repo operations
  fetchProject: invoker(IPC.MANAGED_REPO_FETCH),

  // Feedback operations
  selectScreenshots: invoker(IPC.FEEDBACK_SELECT_SCREENSHOTS),

  sendFeedback: invoker(IPC.FEEDBACK_SEND),

  // Project sync status operations
  getAllProjectSyncStatuses: invoker(IPC.PROJECT_SYNC_GET_ALL_STATUSES),

  refreshProjectSyncStatus: invoker(IPC.PROJECT_SYNC_REFRESH),

  // Askpass operations (SSH passphrase prompting)
  onAskpassRequest: subscribe(IPC.ASKPASS_REQUEST),

  onAskpassEnded: subscribe(IPC.ASKPASS_ENDED),

  onAskpassNotRemembered: subscribe(IPC.ASKPASS_NOT_REMEMBERED),

  sendAskpassResponse: (id: string, passphrase: string | null, remember?: boolean): void =>
    ipcRenderer.send(IPC.ASKPASS_RESPONSE, { id, passphrase, remember }),

  // Error reporting
  reportError: invoker(IPC.ERROR_REPORT),

  // Data management
  deleteAllWorkspaces: invoker(IPC.DATA_DELETE_ALL_WORKSPACES),

  clearLogs: invoker(IPC.DATA_CLEAR_LOGS),

  // Diagnostics (renderer → main, fire-and-forget)
  reportRendererDiagnostics: sender(IPC.DIAGNOSTICS_RENDERER_STATS),

  // Matches main's shouldEnableDiagnostics: the preload may not import it at runtime, and main
  // only listens for these reports when KOMLA_DIAGNOSTICS turns its diagnostics on.
  isDiagnosticsEnabled: !['', '0', 'false', 'off', 'no'].includes(
    (process.env.KOMLA_DIAGNOSTICS ?? '').trim().toLowerCase()
  ),

  // Voice transcription
  voiceGetModelStatus: invoker(IPC.VOICE_MODEL_STATUS),

  voiceGetModels: invoker(IPC.VOICE_MODELS_LIST),

  voiceSelectModel: invoker(IPC.VOICE_MODEL_SELECT),

  voiceDownloadModel: invoker(IPC.VOICE_MODEL_DOWNLOAD),

  voiceCancelModelDownload: invoker(IPC.VOICE_MODEL_DOWNLOAD_CANCEL),

  voiceDeleteModel: invoker(IPC.VOICE_MODEL_DELETE),

  voiceTranscribe: (audioBuffer: Float32Array, requestId?: string): Promise<string> => {
    const samplesBuffer =
      audioBuffer.byteOffset === 0 && audioBuffer.byteLength === audioBuffer.buffer.byteLength
        ? (audioBuffer.buffer as ArrayBuffer)
        : (audioBuffer.buffer.slice(
            audioBuffer.byteOffset,
            audioBuffer.byteOffset + audioBuffer.byteLength
          ) as ArrayBuffer);
    return ipcRenderer.invoke(IPC.VOICE_TRANSCRIBE, { samples: samplesBuffer, requestId });
  },

  voiceCancelTranscription: invoker(IPC.VOICE_TRANSCRIBE_CANCEL),

  voiceWarmup: invoker(IPC.VOICE_WARMUP),

  voiceRequestMicAccess: invoker(IPC.VOICE_REQUEST_MIC_ACCESS),

  voiceSetRecordingState: invoker(IPC.VOICE_RECORDING_STATE),

  voiceHexStatus: invoker(IPC.VOICE_HEX_STATUS),

  voiceHexDictation: invoker(IPC.VOICE_HEX_DICTATION),

  onVoiceDownloadProgress: subscribe(IPC.VOICE_MODEL_DOWNLOAD_PROGRESS),

  copyToClipboard: (text: string): void => {
    void ipcRenderer.invoke(IPC.CLIPBOARD_WRITE_TEXT, text);
  },
  copyImageToClipboard: invoker(IPC.CLIPBOARD_WRITE_IMAGE),
  readFromClipboard: invoker(IPC.CLIPBOARD_READ_TEXT),
  /** Cuts, copies or pastes at what has focus, as the keyboard shortcut would. */
  runClipboardCommand: invoker(IPC.CLIPBOARD_RUN_COMMAND),
  importClipboardImage: invoker(IPC.CLIPBOARD_IMPORT_IMAGE),
  /** Saves the clipboard image to a temporary file and returns its path. */
  stageClipboardImage: invoker(IPC.CLIPBOARD_STAGE_IMAGE),

  // Remote control operations
  remoteControlDisconnectActive: (): Promise<void> =>
    ipcRenderer.invoke(IPC.REMOTE_CONTROL_DISCONNECT_ACTIVE, 'direct'),
  remoteControlDirectStart: invoker(IPC.REMOTE_CONTROL_DIRECT_START),
  remoteControlDirectStop: invoker(IPC.REMOTE_CONTROL_DIRECT_STOP),
  remoteControlDirectStartPairing: invoker(IPC.REMOTE_CONTROL_DIRECT_START_PAIRING),
  remoteControlDirectStartTailscaleServe: invoker(IPC.REMOTE_CONTROL_DIRECT_START_TAILSCALE_SERVE),
  remoteControlDirectGetTailscaleStatus: invoker(IPC.REMOTE_CONTROL_DIRECT_GET_TAILSCALE_STATUS),
  remoteControlDirectCancelPairing: invoker(IPC.REMOTE_CONTROL_DIRECT_CANCEL_PAIRING),
  remoteControlDirectGetState: invoker(IPC.REMOTE_CONTROL_DIRECT_GET_STATE),
  onRemoteControlDirectStateChanged: subscribe(IPC.REMOTE_CONTROL_DIRECT_STATE_CHANGED),

  // Paired devices registry operations
  pairedDevicesList: invoker(IPC.PAIRED_DEVICES_LIST),
  remoteControlHostAccessList: invoker(IPC.REMOTE_CONTROL_HOST_ACCESS_LIST),
  remoteControlHostAccessSet: (
    hostId: string,
    enabled: boolean
  ): Promise<RemoteControlHostAccessStatus> =>
    ipcRenderer.invoke(IPC.REMOTE_CONTROL_HOST_ACCESS_SET, { hostId, enabled }),
  onRemoteControlHostAccessChanged: subscribe(IPC.REMOTE_CONTROL_HOST_ACCESS_CHANGED),
  pairedDevicesRename: (credentialId: string, label: string): Promise<PairedDeviceRecord> =>
    ipcRenderer.invoke(IPC.PAIRED_DEVICES_RENAME, { credentialId, label }),
  pairedDevicesRemove: (credentialId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.PAIRED_DEVICES_REMOVE, { credentialId }),
  onPairedDevicesChanged: subscribe(IPC.PAIRED_DEVICES_CHANGED),

  // Agent Tokens for Outside Agents (ADR 0013)
  agentTokensList: invoker(IPC.AGENT_TOKENS_LIST),
  agentTokensRevoke: (id: string): Promise<void> =>
    ipcRenderer.invoke(IPC.AGENT_TOKENS_REVOKE, { id }),
  agentTokensCreate: invoker(IPC.AGENT_TOKENS_CREATE),
  onAgentTokensChanged: subscribe(IPC.AGENT_TOKENS_CHANGED),
};

export type ElectronAPI = typeof api;

contextBridge.exposeInMainWorld('api', api);
contextBridge.exposeInMainWorld('__KOMLA_IS_DEMO__', process.env.IS_DEMO === '1');

declare global {
  interface Window {
    api: ElectronAPI;
    __KOMLA_IS_DEMO__: boolean;
  }
}
