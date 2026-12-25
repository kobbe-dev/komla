import { stat } from 'fs/promises';

import { BrowserWindow, dialog } from 'electron';

import { IPC } from '../../../shared/constants/ipc-channels';
import {
  DUPLICATE_WORKSPACE_ERROR_PREFIX,
  SshProjectNeedsRemoteError,
  isSshWorkspace,
  type WorkspaceCreateBatchResult,
  type WorkspaceCreateError,
  type WorkspaceCreateResult,
} from '../../../shared/types/workspace';
import { sendIpcEvent } from '../../lib/ipc-events';
import { sshPortForwardService } from '../../services/ssh-port-forward.service';
import { sshWorkspaceService } from '../../services/ssh-workspace.service';
import { updateWorkspace } from '../../services/update-workspace';
import { stagePromptAttachments } from '../../services/workspace/staged-attachments';
import {
  workspaceLinksService,
  type WorkspaceLinkPath,
} from '../../services/workspace-links.service';
import { workspaceMoveService } from '../../services/workspace-move.service';
import { workspaceService, Workspace, Terminal } from '../../services/workspace.service';
import { handleIpc } from '../validation/ipc-validators';

import type { ManagedTmuxFindResult } from '../../../shared/lib/ssh-tmux-attach';
import type { SshLinkForward, SshPreviewForward, SshWorkspaceBackend } from '../../../shared/types';
import type { RemoteSshWorkspace } from '../../../shared/types/ssh-workspace-manifest';

/** The backend of an SSH workspace, whose ports Komla can forward. */
function sshWorkspaceBackend(workspaceId: string): SshWorkspaceBackend {
  const workspace = workspaceService.get(workspaceId);
  if (!workspace) {
    throw new Error(`Workspace ${workspaceId} not found`);
  }
  if (!isSshWorkspace(workspace)) {
    throw new Error('SSH preview forwarding is only available for SSH workspaces');
  }
  return workspace.backend;
}

function isExpectedWorkspaceCreateError(message: string): boolean {
  return (
    message.includes(DUPLICATE_WORKSPACE_ERROR_PREFIX) ||
    message.includes('already open in workspace') ||
    message.includes('already has an active worktree')
  );
}

/** Expected user-facing create errors, as values, so Electron doesn't log them as IPC errors. */
function workspaceCreateErrorValue(error: unknown): WorkspaceCreateError | null {
  if (error instanceof SshProjectNeedsRemoteError) {
    return {
      __workspaceCreateError: true,
      message: error.message,
      sshProjectNeedsRemote: error.detail,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return isExpectedWorkspaceCreateError(message) ? { __workspaceCreateError: true, message } : null;
}

export function registerWorkspaceHandlers(): void {
  handleIpc(IPC.WORKSPACE_CREATE, async (_, [params]): Promise<WorkspaceCreateResult> => {
    try {
      return await workspaceService.create(params);
    } catch (error) {
      const value = workspaceCreateErrorValue(error);
      if (value) return value;
      throw error;
    }
  });

  handleIpc(
    IPC.WORKSPACE_CREATE_BATCH,
    async (_, [params]): Promise<WorkspaceCreateBatchResult> => {
      try {
        return await workspaceService.createBatch(params);
      } catch (error) {
        const value = workspaceCreateErrorValue(error);
        if (value) return value;
        throw error;
      }
    }
  );

  handleIpc(
    IPC.WORKSPACE_ADD_TERMINAL,
    async (
      _,
      [workspaceId, name, command, layoutHint, commandKind, executionLocation]
    ): Promise<Terminal> => {
      return workspaceService.addTerminalWithPreparation(
        workspaceId,
        name,
        command,
        layoutHint,
        commandKind,
        executionLocation
      );
    }
  );

  handleIpc(
    IPC.WORKSPACE_ADD_AGENT_TAB,
    async (_, [workspaceId, prompt, launchModeId, presetId, options]): Promise<Terminal> => {
      return workspaceService.addAgentTab(workspaceId, prompt, launchModeId, presetId, options);
    }
  );

  handleIpc(IPC.WORKSPACE_REMOVE_TERMINAL, async (_, [workspaceId, terminalId]): Promise<void> => {
    return workspaceService.removeTerminal(workspaceId, terminalId);
  });

  handleIpc(IPC.WORKSPACE_STOP, async (_, [workspaceId]): Promise<void> => {
    return workspaceService.stop(workspaceId);
  });

  handleIpc(
    IPC.WORKSPACE_MOVE,
    async (_, [workspaceId, environment]): Promise<{ workspaceId: string }> => {
      const moved = await workspaceMoveService.move(workspaceId, environment);
      return { workspaceId: moved.id };
    }
  );

  handleIpc(IPC.WORKSPACE_STOP_TERMINAL, async (_, [terminalId]): Promise<void> => {
    return workspaceService.stopTerminal(terminalId);
  });

  handleIpc(
    IPC.WORKSPACE_RESTART_TERMINAL,
    async (_, [terminalId, presetId, launchModeId, cols, rows, options]): Promise<Terminal> => {
      if (!options) {
        return workspaceService.restartTerminal(
          terminalId,
          presetId,
          launchModeId ?? undefined,
          cols,
          rows
        );
      }
      const { replaceSession, ...restartOptions } = options;
      return workspaceService.restartTerminal(
        terminalId,
        presetId,
        launchModeId ?? undefined,
        cols,
        rows,
        {
          ...restartOptions,
          sshAction: replaceSession ? 'replace' : undefined,
        }
      );
    }
  );

  handleIpc(
    IPC.WORKSPACE_RECONNECT_SSH_TERMINAL,
    async (_, [terminalId, cols, rows]): Promise<Terminal> => {
      return workspaceService.reconnectSshTerminal(terminalId, cols, rows);
    }
  );

  handleIpc(
    IPC.WORKSPACE_FIND_IN_SSH_TERMINAL,
    async (_, [terminalId, query]): Promise<ManagedTmuxFindResult> => {
      return workspaceService.findInSshTerminal(terminalId, query);
    }
  );

  handleIpc(
    IPC.WORKSPACE_RECOVER_SSH_SESSIONS,
    async (_, [workspaceId]): Promise<Workspace | undefined> => {
      return workspaceService.recoverSshSessions(workspaceId);
    }
  );

  handleIpc(IPC.WORKSPACE_LIST_REMOTE_SSH, async (_, [hostId]): Promise<RemoteSshWorkspace[]> =>
    workspaceService.sshSync.listOnHost(hostId)
  );

  handleIpc(IPC.WORKSPACE_ADOPT_REMOTE_SSH, async (_, [hostId, workspaceId]): Promise<Workspace> =>
    workspaceService.sshSync.adopt(hostId, workspaceId)
  );

  handleIpc(IPC.WORKSPACE_LINK_SSH_PROJECT, async (_, [workspaceId, projectId]): Promise<void> =>
    workspaceService.linkSshWorkspaceToProject(workspaceId, projectId)
  );

  handleIpc(IPC.WORKSPACE_REMOVE_MISSING_SSH, async (_, [workspaceId]): Promise<void> =>
    workspaceService.sshSync.removeMissing(workspaceId)
  );

  handleIpc(IPC.WORKSPACE_SYNC_SSH_HOST, async (_, [hostId]): Promise<void> => {
    sshWorkspaceService.getHost(hostId);
    await workspaceService.sshSync.syncSoon(hostId, { now: true });
  });

  handleIpc(
    IPC.WORKSPACE_RETRY_SETUP_STEP,
    async (_, [workspaceId, stepId]): Promise<Workspace> => {
      return workspaceService.retrySetupStep(workspaceId, stepId);
    }
  );

  handleIpc(IPC.WORKSPACE_RETRY_LOCAL_COPY_SYNC, async (_, [workspaceId]): Promise<void> => {
    workspaceService.retryLocalCopySync(workspaceId);
  });

  handleIpc(
    IPC.WORKSPACE_DISMISS_SETUP_ACTIVITY,
    async (_, [workspaceId, activityId]): Promise<Workspace> => {
      return workspaceService.dismissSetupActivity(workspaceId, activityId);
    }
  );

  handleIpc(
    IPC.WORKSPACE_RUN_BACKGROUND_ACTION,
    async (_, [workspaceId, actionId, launch]): Promise<Workspace> => {
      return workspaceService.runBackgroundAction(workspaceId, actionId, launch);
    }
  );

  handleIpc(
    IPC.WORKSPACE_STOP_BACKGROUND_ACTION_RUN,
    async (_, [workspaceId, activityId]): Promise<void> => {
      return workspaceService.stopBackgroundActionRun(workspaceId, activityId);
    }
  );

  handleIpc(
    IPC.WORKSPACE_DELETE,
    async (_, [workspaceId, force = false, deleteBranch = false]): Promise<void> => {
      return workspaceService.delete(workspaceId, force, deleteBranch);
    }
  );

  // Order reads in main, where PTY statuses are reconciled, across all windows.
  let listRevision = 0;
  handleIpc(IPC.WORKSPACE_LIST, async () => ({
    revision: ++listRevision,
    workspaces: workspaceService.list(),
  }));

  handleIpc(IPC.WORKSPACE_GET, async (_, [workspaceId]): Promise<Workspace | undefined> => {
    return workspaceService.get(workspaceId);
  });

  handleIpc(IPC.WORKSPACE_UPDATE, (_, [workspaceId, updates]) =>
    updateWorkspace(workspaceId, updates)
  );

  handleIpc(IPC.WORKSPACE_REMOVE_MARKER, (_, [workspaceId, key]) => {
    workspaceService.removeMarker(workspaceId, key);
  });

  handleIpc(IPC.WORKSPACE_KEEP_SCRATCH, (_, [workspaceId]) =>
    workspaceService.keepScratch(workspaceId)
  );

  // Notify all other windows that workspace data has changed (used after bulk operations)
  handleIpc(IPC.WORKSPACE_NOTIFY_CHANGED, (event) => {
    const senderId = event.sender?.id;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && win.webContents.id !== senderId) {
        sendIpcEvent(win.webContents, IPC.WORKSPACES_CHANGED);
      }
    }
  });

  handleIpc(IPC.WORKSPACE_UPDATE_TERMINAL, async (_, [terminalId, updates]): Promise<Terminal> => {
    return workspaceService.updateTerminal(terminalId, updates);
  });

  handleIpc(IPC.WORKSPACE_RESTART, async (_, [workspaceId]): Promise<Terminal> =>
    workspaceService.restartWithCleanup(workspaceId)
  );

  handleIpc(IPC.WORKSPACE_LIST_RUNNING_AT_LAST_QUIT, () =>
    workspaceService.listRunningAtLastQuit()
  );

  handleIpc(IPC.WORKSPACE_FORGET_RUNNING_AT_LAST_QUIT, (_, [workspaceIds]) =>
    workspaceService.forgetRunningAtLastQuit(workspaceIds)
  );

  handleIpc(IPC.WORKSPACE_REORDER, async (_, [workspaceId, newOrder]): Promise<void> => {
    return workspaceService.reorderWorkspace(workspaceId, newOrder);
  });

  handleIpc(IPC.NOTIFICATIONS_CLEAR_ATTENTION, (_, [workspaceId]) => {
    workspaceService.attention.workspaceSeen(workspaceId);
  });

  handleIpc(IPC.WORKSPACE_CLEAR_TERMINAL_ATTENTION, (_, [terminalId]): void => {
    workspaceService.attention.dismissed(terminalId);
  });

  handleIpc(IPC.WORKSPACE_TERMINAL_ATTENTION_SEEN, (_, [terminalId]): void => {
    workspaceService.attention.terminalSeen(terminalId);
  });

  handleIpc(IPC.WORKSPACE_GENERATE_BRANCH_NAME, async (_, [promptText]): Promise<string | null> => {
    return workspaceService.generateBranchName(promptText);
  });

  handleIpc(IPC.WORKSPACE_REGENERATE_NAME, async (_, [workspaceId]): Promise<Workspace> => {
    return workspaceService.regenerateWorkspaceName(workspaceId);
  });

  handleIpc(IPC.WORKSPACE_CANCEL_BRANCH_NAMING, async (): Promise<void> => {
    workspaceService.cancelBranchNaming();
  });

  handleIpc(IPC.WORKSPACE_LINK, async (_, [originId, targetIds]): Promise<void> => {
    await workspaceLinksService.link(originId, targetIds);
  });

  handleIpc(IPC.WORKSPACE_UNLINK, async (_, [originId, targetId]): Promise<void> => {
    await workspaceLinksService.unlink(originId, targetId);
  });

  // Files for a new workspace's prompt. Folders are left out, as paste and drop leave them out.
  // macOS opens a package, like Notes.rtfd, as a folder; a folder that still gets through is dropped.
  handleIpc(IPC.WORKSPACE_SELECT_PROMPT_ATTACHMENTS, async (event): Promise<string[]> => {
    const options: Electron.OpenDialogOptions = {
      title: 'Attach Files',
      properties: ['openFile', 'multiSelections', 'treatPackageAsDirectory'],
    };
    const window = BrowserWindow.fromWebContents(event.sender);
    const result = await (window
      ? dialog.showOpenDialog(window, options)
      : dialog.showOpenDialog(options));
    if (result.canceled) return [];
    const isFile = await Promise.all(
      result.filePaths.map((path) =>
        stat(path).then(
          (stats) => stats.isFile(),
          () => false
        )
      )
    );
    return result.filePaths.filter((_, i) => isFile[i]);
  });

  handleIpc(IPC.WORKSPACE_STAGE_PROMPT_ATTACHMENTS, (_, [paths]): Promise<string[]> =>
    stagePromptAttachments(paths)
  );

  handleIpc(IPC.WORKSPACE_LINK_PATHS, (_, [workspaceId]): Promise<WorkspaceLinkPath[]> =>
    workspaceLinksService.listLinkPaths(workspaceId)
  );

  handleIpc(IPC.WORKSPACE_SET_MANUAL_SPINNER, (_, [workspaceId, active]): void => {
    workspaceService.attention.spinnerToggled(workspaceId, active);
  });

  handleIpc(
    IPC.WORKSPACE_START_SSH_PREVIEW_FORWARD,
    async (_, [workspaceId, tabId, remotePort, scheme]): Promise<SshPreviewForward> => {
      return sshPortForwardService.startPreviewForward({
        workspaceId,
        tabId,
        backend: sshWorkspaceBackend(workspaceId),
        remotePort,
        scheme,
      });
    }
  );

  handleIpc(
    IPC.WORKSPACE_STOP_SSH_PREVIEW_FORWARD,
    async (_, [workspaceId, tabId]): Promise<void> => {
      await sshPortForwardService.stopPreviewForward(workspaceId, tabId);
    }
  );

  handleIpc(
    IPC.WORKSPACE_START_SSH_LINK_FORWARD,
    async (_, [workspaceId, remotePort, scheme]): Promise<SshLinkForward> => {
      return sshPortForwardService.startLinkForward({
        workspaceId,
        backend: sshWorkspaceBackend(workspaceId),
        remotePort,
        scheme,
      });
    }
  );

  handleIpc(
    IPC.WORKSPACE_STOP_SSH_LINK_FORWARD,
    async (_, [workspaceId, forwardId]): Promise<void> => {
      await sshPortForwardService.stopLinkForward(workspaceId, forwardId);
    }
  );
}
