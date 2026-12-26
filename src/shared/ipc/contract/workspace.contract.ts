import { IPC } from '../../constants/ipc-channels';
import { idArgsSchema } from '../schemas/primitives';
import {
  workspaceCreateArgsSchema,
  workspaceCreateBatchArgsSchema,
  workspaceAddTerminalArgsSchema,
  workspaceAddAgentTabArgsSchema,
  workspaceRemoveTerminalArgsSchema,
  workspaceMoveArgsSchema,
  workspaceRestartTerminalArgsSchema,
  workspaceReconnectSshTerminalArgsSchema,
  workspaceFindInSshTerminalArgsSchema,
  workspaceAdoptRemoteSshArgsSchema,
  workspaceLinkSshProjectArgsSchema,
  workspaceRetrySetupStepArgsSchema,
  workspaceDismissSetupActivityArgsSchema,
  workspaceRunBackgroundActionArgsSchema,
  workspaceStopBackgroundActionRunArgsSchema,
  workspaceDeleteArgsSchema,
  workspaceRemoveMarkerArgsSchema,
  workspaceUpdateArgsSchema,
  workspaceUpdateTerminalArgsSchema,
  workspaceReorderArgsSchema,
  workspaceLinkArgsSchema,
  workspaceForgetRunningAtLastQuitArgsSchema,
  workspaceUnlinkArgsSchema,
  workspaceSetManualSpinnerArgsSchema,
  workspaceStartSshPreviewForwardArgsSchema,
  workspaceStopSshPreviewForwardArgsSchema,
  workspaceStartSshLinkForwardArgsSchema,
  workspaceStopSshLinkForwardArgsSchema,
  stagePromptAttachmentsArgsSchema,
} from '../schemas/workspace-ipc.schemas';

import { invoke } from './define';

import type { ManagedTmuxFindResult } from '../../lib/ssh-tmux-attach';
import type { SshLinkForward, SshPreviewForward } from '../../types/ssh';
import type { RemoteSshWorkspace } from '../../types/ssh-workspace-manifest';
import type { Terminal } from '../../types/terminal';
import type {
  Workspace,
  UpdatedWorkspace,
  WorkspaceCreateBatchResult,
  WorkspaceCreateResult,
} from '../../types/workspace';

export const workspaceContract = {
  [IPC.WORKSPACE_CREATE]: invoke(workspaceCreateArgsSchema).returns<WorkspaceCreateResult>(),
  [IPC.WORKSPACE_CREATE_BATCH]: invoke(
    workspaceCreateBatchArgsSchema
  ).returns<WorkspaceCreateBatchResult>(),
  [IPC.WORKSPACE_ADD_TERMINAL]: invoke(workspaceAddTerminalArgsSchema).returns<Terminal>(),
  [IPC.WORKSPACE_ADD_AGENT_TAB]: invoke(workspaceAddAgentTabArgsSchema).returns<Terminal>(),
  [IPC.WORKSPACE_REMOVE_TERMINAL]: invoke(workspaceRemoveTerminalArgsSchema).returns<void>(),
  [IPC.WORKSPACE_STOP]: invoke(idArgsSchema).returns<void>(),
  [IPC.WORKSPACE_MOVE]: invoke(workspaceMoveArgsSchema).returns<{ workspaceId: string }>(),
  [IPC.WORKSPACE_STOP_TERMINAL]: invoke(idArgsSchema).returns<void>(),
  [IPC.WORKSPACE_RESTART_TERMINAL]: invoke(workspaceRestartTerminalArgsSchema).returns<Terminal>(),
  [IPC.WORKSPACE_RECONNECT_SSH_TERMINAL]: invoke(
    workspaceReconnectSshTerminalArgsSchema
  ).returns<Terminal>(),
  [IPC.WORKSPACE_FIND_IN_SSH_TERMINAL]: invoke(
    workspaceFindInSshTerminalArgsSchema
  ).returns<ManagedTmuxFindResult>(),
  [IPC.WORKSPACE_RECOVER_SSH_SESSIONS]: invoke(idArgsSchema).returns<Workspace | undefined>(),
  [IPC.WORKSPACE_LIST_REMOTE_SSH]: invoke(idArgsSchema).returns<RemoteSshWorkspace[]>(),
  [IPC.WORKSPACE_ADOPT_REMOTE_SSH]: invoke(workspaceAdoptRemoteSshArgsSchema).returns<Workspace>(),
  [IPC.WORKSPACE_LINK_SSH_PROJECT]: invoke(workspaceLinkSshProjectArgsSchema).returns<void>(),
  [IPC.WORKSPACE_REMOVE_MISSING_SSH]: invoke(idArgsSchema).returns<void>(),
  [IPC.WORKSPACE_SYNC_SSH_HOST]: invoke(idArgsSchema).returns<void>(),
  [IPC.WORKSPACE_RETRY_SETUP_STEP]: invoke(workspaceRetrySetupStepArgsSchema).returns<Workspace>(),
  [IPC.WORKSPACE_RETRY_LOCAL_COPY_SYNC]: invoke(idArgsSchema).returns<void>(),
  [IPC.WORKSPACE_DISMISS_SETUP_ACTIVITY]: invoke(
    workspaceDismissSetupActivityArgsSchema
  ).returns<Workspace>(),
  [IPC.WORKSPACE_RUN_BACKGROUND_ACTION]: invoke(
    workspaceRunBackgroundActionArgsSchema
  ).returns<Workspace>(),
  [IPC.WORKSPACE_STOP_BACKGROUND_ACTION_RUN]: invoke(
    workspaceStopBackgroundActionRunArgsSchema
  ).returns<void>(),
  [IPC.WORKSPACE_DELETE]: invoke(workspaceDeleteArgsSchema).returns<void>(),
  [IPC.WORKSPACE_LIST]: invoke().returns<{ revision: number; workspaces: Workspace[] }>(),
  [IPC.WORKSPACE_GET]: invoke(idArgsSchema).returns<Workspace | undefined>(),
  [IPC.WORKSPACE_UPDATE]: invoke(workspaceUpdateArgsSchema).returns<UpdatedWorkspace>(),
  [IPC.WORKSPACE_REMOVE_MARKER]: invoke(workspaceRemoveMarkerArgsSchema).returns<void>(),
  [IPC.WORKSPACE_KEEP_SCRATCH]: invoke(idArgsSchema).returns<Workspace>(),
  [IPC.WORKSPACE_NOTIFY_CHANGED]: invoke().returns<void>(),
  [IPC.WORKSPACE_UPDATE_TERMINAL]: invoke(workspaceUpdateTerminalArgsSchema).returns<Terminal>(),
  [IPC.WORKSPACE_RESTART]: invoke(idArgsSchema).returns<Terminal>(),
  [IPC.WORKSPACE_LIST_RUNNING_AT_LAST_QUIT]: invoke().returns<string[]>(),
  [IPC.WORKSPACE_FORGET_RUNNING_AT_LAST_QUIT]: invoke(
    workspaceForgetRunningAtLastQuitArgsSchema
  ).returns<void>(),
  [IPC.WORKSPACE_REORDER]: invoke(workspaceReorderArgsSchema).returns<void>(),
  [IPC.NOTIFICATIONS_CLEAR_ATTENTION]: invoke(idArgsSchema).returns<void>(),
  [IPC.WORKSPACE_CLEAR_TERMINAL_ATTENTION]: invoke(idArgsSchema).returns<void>(),
  [IPC.WORKSPACE_TERMINAL_ATTENTION_SEEN]: invoke(idArgsSchema).returns<void>(),
  [IPC.WORKSPACE_SELECT_PROMPT_ATTACHMENTS]: invoke().returns<string[]>(),
  [IPC.WORKSPACE_STAGE_PROMPT_ATTACHMENTS]: invoke(stagePromptAttachmentsArgsSchema).returns<
    string[]
  >(),
  [IPC.WORKSPACE_REGENERATE_NAME]: invoke(idArgsSchema).returns<Workspace>(),
  [IPC.WORKSPACE_LINK]: invoke(workspaceLinkArgsSchema).returns<void>(),
  [IPC.WORKSPACE_UNLINK]: invoke(workspaceUnlinkArgsSchema).returns<void>(),
  [IPC.WORKSPACE_LINK_PATHS]:
    invoke(idArgsSchema).returns<Array<{ workspaceId: string; path: string }>>(),
  [IPC.WORKSPACE_SET_MANUAL_SPINNER]: invoke(workspaceSetManualSpinnerArgsSchema).returns<void>(),
  [IPC.WORKSPACE_START_SSH_PREVIEW_FORWARD]: invoke(
    workspaceStartSshPreviewForwardArgsSchema
  ).returns<SshPreviewForward>(),
  [IPC.WORKSPACE_STOP_SSH_PREVIEW_FORWARD]: invoke(
    workspaceStopSshPreviewForwardArgsSchema
  ).returns<void>(),
  [IPC.WORKSPACE_START_SSH_LINK_FORWARD]: invoke(
    workspaceStartSshLinkForwardArgsSchema
  ).returns<SshLinkForward>(),
  [IPC.WORKSPACE_STOP_SSH_LINK_FORWARD]: invoke(
    workspaceStopSshLinkForwardArgsSchema
  ).returns<void>(),
} as const;
