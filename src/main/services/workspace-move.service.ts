import { IPC } from '../../shared/constants/ipc-channels';
import { presetCarriedExecutable } from '../../shared/lib/carried-agent';
import { isSshWorkspace, isSshWorktreeWorkspace, type Workspace } from '../../shared/types';
import { createLogger } from '../lib/logger';
import { isWslMode } from '../lib/wsl';

import { buildGitEnv } from './git/git-exec';
import { gitService } from './git.service';
import { projectService } from './project.service';
import { sshHostService } from './ssh-host.service';
import { sshWorkspaceService } from './ssh-workspace.service';
import { windowService } from './window.service';
import {
  resolveContinueCommand,
  resolvePreset,
  workspaceAgentSettings,
} from './workspace/agent-launch';
import { hostMachine } from './workspace-move/host-machine';
import { localMachine, type MoveMachine } from './workspace-move/machines';
import { movingWorkspaceIds } from './workspace-move/moving';
import {
  WorkspaceMove,
  type MoveTarget,
  type WorkspaceMoveEvent,
} from './workspace-move/workspace-move';
import { workspaceService } from './workspace.service';

const logger = createLogger('WorkspaceMove');

// In WSL mode the agents keep their conversations in the WSL distro, under its own paths.
const WSL_CONVERSATIONS = "Komla can't reach conversations of agents that run in WSL yet,";

function thisComputer(): MoveMachine {
  return localMachine(buildGitEnv, isWslMode() ? WSL_CONVERSATIONS : undefined);
}

function machineFor(target: MoveTarget): MoveMachine {
  if (target.kind === 'local') return thisComputer();
  if (!sshHostService.has(target.hostId)) {
    throw new Error('That SSH host is no longer configured.');
  }
  return hostMachine(target.hostId);
}

function publish(event: WorkspaceMoveEvent): void {
  const workspace = workspaceService.get(event.workspaceId);
  windowService.sendToWindowOrNext(workspace?.windowId, IPC.WORKSPACE_MOVE_PROGRESS, event);
  if (event.phase === 'failed') logger.warn(`Moving ${event.workspaceId} failed: ${event.error}`);
}

async function discardUnpublished(workspace: Workspace): Promise<void> {
  if (isSshWorktreeWorkspace(workspace)) {
    // A branch this attempt made goes too, so trying again takes the same name.
    const madeBranch = workspace.provisioningBranchCreated === true;
    await sshWorkspaceService.deleteWorkspace(workspace.backend, madeBranch, workspace.branchName, {
      allowBranchToRemain: true,
    });
    return;
  }
  const project = workspace.projectId ? projectService.get(workspace.projectId) : undefined;
  if (!project || isSshWorkspace(workspace)) return;
  const repoPath =
    project.managed && project.managedRepoPath ? project.managedRepoPath : project.repositoryPath;
  await gitService.deleteWorktree(repoPath, workspace.workingDirectory, true);
}

/** Why moving the workspace would leave edits only an editor holds, or undefined. */
export function unsavedFilesBlocker(workspace: Workspace): string | undefined {
  // The window says which files have unsaved edits, not whose, so any of them keeps it here.
  const windowId =
    workspace.windowId && windowService.getWindow(workspace.windowId)
      ? workspace.windowId
      : windowService.getMainWindowId();
  const unsaved = windowId ? windowService.unsavedFilesIn(windowId) : [];
  return unsaved.length > 0
    ? `Its window has unsaved files: ${unsaved.join(', ')}. Save or close them, then move again.`
    : undefined;
}

export const workspaceMoveService = new WorkspaceMove({
  moving: movingWorkspaceIds,
  unsavedFilesBlocker,
  getWorkspace: (workspaceId) => workspaceService.get(workspaceId),
  machineOf: (workspace) =>
    isSshWorkspace(workspace) ? hostMachine(workspace.backend.hostId) : thisComputer(),
  machineFor,
  presetOf: (workspace) =>
    workspace.agentCommand?.length && !workspace.presetId
      ? undefined
      : (resolvePreset(workspace.presetId, workspace) ?? undefined),
  executableOf: (preset) => presetCarriedExecutable(preset),
  continueCommand: (preset, workspace) =>
    resolveContinueCommand(preset, workspaceAgentSettings(workspace, preset)),
  isAgentTurnActive: (terminalId) =>
    workspaceService
      .findWorkspaceByTerminalId(terminalId)
      ?.terminals.some(
        (terminal) => terminal.id === terminalId && terminal.agentActive && !terminal.commandActive
      ) === true,
  earlierCopies: (source, target) =>
    workspaceService.list().filter(
      (copy) =>
        copy.id !== source.id &&
        // Only a copy a move left behind: one the user trashed may hold work of its own.
        copy.movedToWorkspaceId !== undefined &&
        copy.status === 'trashed' &&
        copy.isWorktree &&
        copy.projectId === source.projectId &&
        copy.branchName === source.branchName &&
        (target.kind === 'local'
          ? !isSshWorkspace(copy)
          : isSshWorkspace(copy) && copy.backend.hostId === target.hostId)
    ),
  restart: async (workspaceId) => {
    await workspaceService.restart(workspaceId);
    const workspace = workspaceService.get(workspaceId);
    if (workspace) workspaceService.broadcastWorkspaceUpdate(workspace);
  },
  markMoved: (source, movedTo) => {
    workspaceService.broadcastWorkspaceUpdate(
      workspaceService.update(source.id, { movedToWorkspaceId: movedTo.id })
    );
  },
  removeEarlierCopy: async (copy) => {
    await workspaceService.delete(copy.id, true, false);
    windowService.broadcastToAll(IPC.WORKSPACES_CHANGED);
  },
  stop: async (workspaceId) => {
    await workspaceService.stop(workspaceId);
    const workspace = workspaceService.get(workspaceId);
    if (workspace) workspaceService.broadcastWorkspaceUpdate(workspace);
  },
  // Loaded already, by its IPC handlers; imported here only when used, so this module doesn't
  // take Electron's windows in with it.
  stopChats: async (workspaceId) => {
    const { agentChatService } = await import('./agent-chat/agent-chat.service');
    return agentChatService.stopWorkspace(workspaceId, 'Stopped while the workspace moved.');
  },
  create: (params) => workspaceService.create(params),
  discardUnpublished,
  publish,
});
