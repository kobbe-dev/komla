import { BrowserWindow } from 'electron';

import { IPC } from '../../shared/constants/ipc-channels';
import { normalizeWorkspaceTags } from '../../shared/lib/workspace-tags';
import { getWorkspaceDisplayTitle } from '../../shared/lib/workspace-title';
import { createLogger } from '../lib/logger';

import { agentPresetService } from './agent-preset.service';
import { configService } from './config.service';
import { gitService } from './git.service';
import { approveHostLaunch } from './host-launch-approval';
import { watchAgentTurnEnd } from './komla-operation/agent-turn-end';
import {
  KomlaOperationError,
  KomlaOperationService,
  type KomlaOperationDependencies,
} from './komla-operation/operation';
import { approveLaunchMode } from './launch-mode-approval';
import { notificationDeliveryService } from './notification-delivery.service';
import { requestOpenFolder } from './open-folder-request';
import { getKomlaBasePath } from './paths';
import { projectService } from './project.service';
import { ptyService } from './pty.service';
import { secretRequestService } from './secret-requests.service';
import { sshHostService } from './ssh-host.service';
import { statusCommandsService } from './status-commands.service';
import { statusItemsService } from './status-items.service';
import { approveTerminalSend } from './terminal-send-approval';
import { updateWorkspace } from './update-workspace';
import { getVncAppName, openInVncApp } from './virtual-desktop.service';
import { windowService } from './window.service';
import {
  NO_MATCHING_WORKSPACE,
  workspaceCwdResolutionService,
} from './workspace-cwd-resolution.service';
import { workspaceLinksService } from './workspace-links.service';
import { moveBlocker } from './workspace-move/workspace-move';
import { unsavedFilesBlocker, workspaceMoveService } from './workspace-move.service';
import { deleteTrashedWorkspace } from './workspace-trash.service';
import { workspaceService } from './workspace.service';

import type { AgentTrashResult, NewWorkspaceDraft } from '../../shared/types/workspace';

const logger = createLogger('KomlaOperationService');

export type {
  AgentLaunchResult,
  KomlaOperation,
  KomlaOperationContext,
  KomlaOperationDependencies,
  KomlaOperationResult,
} from './komla-operation/operation';
export {
  komlaCommandContext,
  KomlaOperationError,
  KomlaOperationService,
} from './komla-operation/operation';

function projectRepoPath(projectId: string): string | undefined {
  const project = projectService.get(projectId);
  if (!project) return undefined;
  return project.managed && project.managedRepoPath
    ? project.managedRepoPath
    : project.repositoryPath;
}

/** Whether an agent, not a `komla notify --` command, is mid-turn in the terminal. */
function isAgentTurnActive(terminalId: string): boolean {
  return (
    workspaceService
      .findWorkspaceByTerminalId(terminalId)
      ?.terminals.some(
        (terminal) => terminal.id === terminalId && terminal.agentActive && !terminal.commandActive
      ) === true
  );
}

const productionDependencies: KomlaOperationDependencies = {
  getConfig: () => configService.get(),
  listPresets: () => agentPresetService.list(),
  getActivePresets: () => agentPresetService.getActivePresets(),
  listProjects: () => projectService.list(),
  getWorkspace: (id) => workspaceService.get(id),
  listWorkspaces: () => workspaceService.list(),
  workspaceTags: () => normalizeWorkspaceTags(configService.get().workspaceTags),
  saveWorkspaceTags: (tags) => {
    const config = configService.update({ workspaceTags: [...tags] });
    windowService.broadcastToAll(IPC.CONFIG_CHANGED, config);
  },
  findWorkspaceByTerminalId: (id) => workspaceService.findWorkspaceByTerminalId(id),
  getProject: (id) => projectService.get(id),
  getProjectRemoteUrl: async (id) => {
    const repoPath = projectRepoPath(id);
    if (!repoPath) return null;
    return gitService.getRemoteUrl(repoPath).catch(() => null);
  },
  resolveWorkspaceByCwd: (cwd, sshHostId, forTrash) =>
    workspaceCwdResolutionService.resolveWorkspaceByCwd(
      cwd,
      {
        workspaces: workspaceService
          .list()
          .filter(
            (workspace) =>
              !sshHostId ||
              (workspace.backend?.kind === 'ssh' && workspace.backend.hostId === sshHostId)
          ),
        getProject: (id) => projectService.get(id),
        komlaBasePath: getKomlaBasePath(),
      },
      { rejectAmbiguousMatches: true, forTrash }
    ),
  resolveProjectByCwd: (cwd, sshHostId) => {
    const resolution = workspaceCwdResolutionService.findProjectByCwd(cwd, {
      workspaces: workspaceService
        .list()
        .filter(
          (workspace) =>
            !sshHostId ||
            (workspace.backend?.kind === 'ssh' && workspace.backend.hostId === sshHostId)
        ),
      getProject: (id) => projectService.get(id),
      komlaBasePath: getKomlaBasePath(),
    });
    // A cwd outside every workspace isn't ambiguous: the launch names its project instead.
    return resolution.error === NO_MATCHING_WORKSPACE ? {} : resolution;
  },
  isSshHostReady: (hostId) => sshHostService.isReady(hostId),
  listSshHosts: () => sshHostService.list(),
  getCheckedOutBranch: async (workspace) => {
    // Status snapshots keep an SSH workspace's branch current; a local one is read from Git.
    if (workspace.backend?.kind === 'ssh' || !workspace.workingDirectory) {
      return workspace.branchName;
    }
    return gitService.getCheckedOutBranch(workspace.workingDirectory);
  },
  isBranchOnOrigin: async (projectId, branch) => {
    const repoPath = projectRepoPath(projectId);
    if (!repoPath) return false;
    const startPoint = await gitService
      .fetchOriginStartPoint(repoPath, branch)
      .catch(() => undefined);
    return startPoint !== undefined;
  },
  createWorkspace: (params) => workspaceService.create(params),
  addAgentTab: (...args) => workspaceService.addAgentTab(...args),
  addCommandTerminal: (...args) => workspaceService.addCommandTerminal(...args),
  addAgentCommandTab: (...args) => workspaceService.addAgentCommandTab(...args),
  updateWorkspace: (id, updates) => workspaceService.update(id, updates),
  linkWorkspaces: (originId, targetIds) => workspaceLinksService.link(originId, targetIds),
  unlinkWorkspace: (originId, targetId) => workspaceLinksService.unlink(originId, targetId),
  notify: async ({ id }, target, notification) => {
    const workspace = workspaceService.get(id);
    if (!workspace) {
      throw new KomlaOperationError(
        'WORKSPACE_NOT_FOUND',
        'The current Komla workspace no longer exists.',
        404
      );
    }
    await notificationDeliveryService.notify({ workspace, ...target }, notification);
  },
  setStatusItem: (workspaceId, id, content) =>
    statusItemsService.set(workspaceId, id, content) !== undefined,
  clearStatusItems: (workspaceId, id) => statusItemsService.clear(workspaceId, id),
  refreshStatusCommand: (workspaceId, id) => statusCommandsService.refresh(workspaceId, id),
  publish: (channel, payload) => {
    if (channel === IPC.WORKSPACE_OPEN_DEV_PREVIEW || channel === IPC.VIRTUAL_DESKTOP_STARTED) {
      // One window opens the page or says the desktop started: the one showing the workspace,
      // else the main window, else the next one to open.
      const { workspaceId } = payload as { workspaceId: string };
      windowService.sendToWindowOrNext(
        workspaceService.get(workspaceId)?.windowId,
        channel,
        payload
      );
      return;
    }
    if (channel === IPC.NEW_WORKSPACE_DRAFT) {
      // The window showing the calling workspace opens New Workspace, brought forward since the
      // call can come from a terminal outside Komla.
      const { workspaceId } = payload as NewWorkspaceDraft;
      const windowId =
        (workspaceId && workspaceService.get(workspaceId)?.windowId) ||
        windowService.getMainWindowId();
      const window = windowId ? windowService.getWindow(windowId) : undefined;
      if (window && !window.isDestroyed()) {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      }
      windowService.sendToWindowOrNext(windowId, channel, payload);
      return;
    }
    if (channel === IPC.WORKSPACE_CREATED) {
      for (const windowId of windowService.getAllWindowIds()) {
        windowService.sendWhenReady(windowId, channel, payload);
      }
      return;
    }
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        window.webContents.send(channel, payload);
      } catch (error) {
        logger.warn('Failed to publish Komla operation result', {
          channel,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  },
  getMainWindowId: () => windowService.getMainWindowId(),
  getVncAppName,
  isWorkspaceShown: (workspaceId) => windowService.isWorkspaceShown(workspaceId),
  hasCodexTurn: (workspaceId, terminalId, threadId) =>
    workspaceService.attention.hasCodexTurn(workspaceId, terminalId, threadId),
  isAgentTurnActive,
  watchAgentTurnEnd: (workspaceId, terminalId, ended) =>
    watchAgentTurnEnd(
      {
        isTurnActive: isAgentTurnActive,
        onWorkspaceUpdated: (listener) =>
          workspaceService.onWorkspaceUpdated((workspace) => listener(workspace.id)),
        onAttentionRaised: (listener) =>
          workspaceService.onAttentionRaised((event) => listener(event.attention)),
      },
      workspaceId,
      terminalId,
      ended
    ),
  readTerminalText: (terminalId, history) => ptyService.readText(terminalId, history),
  bindPane: (id, shell) => workspaceService.attention.bindPaneSchedule(id, shell),
  bindReminder: (id, thread) => {
    const state = thread
      ? workspaceService.attention.bindCodexReminder(id, thread)
      : () => 'ready' as const;
    const send = ptyService.bindScheduledInput(id);
    return state && send ? { state, send } : undefined;
  },
  submitToTerminal: (terminalId, text, bracketed) => ptyService.submit(terminalId, text, bracketed),
  approveTerminalSend,
  allowTerminalSendAlways: () => {
    if (configService.get().alwaysAllowTerminalSend) return;
    // The user allowed this message either way, so a setting that can't be saved doesn't stop it.
    try {
      const config = configService.update({ alwaysAllowTerminalSend: true });
      windowService.broadcastToAll(IPC.CONFIG_CHANGED, config);
    } catch (error) {
      logger.warn('Could not save that agents may always send terminal messages', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
  approveHostLaunch,
  allowHostLaunchTarget: (hostId, target) => {
    const host = sshHostService.get(hostId);
    if (!host || host.launchesElsewhere || host.launchTargets?.includes(target)) return;
    if (target !== 'local' && !sshHostService.has(target.slice('ssh:'.length))) return;
    // The user allowed this launch either way, so a setting that can't be saved doesn't stop it.
    try {
      sshHostService.save({
        ...host,
        launchTargets: [...(host.launchTargets ?? []), target],
      });
    } catch (error) {
      logger.warn('Could not save that an SSH host may start workspaces on another machine', {
        hostId,
        target,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const hosts = sshHostService.list();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC.SSH_HOSTS_CHANGED, hosts);
    }
  },
  approveLaunchMode,
  allowLaunchModeAnywhere: (presetId, modeId) => {
    const preset = agentPresetService.get(presetId);
    if (!preset) return;
    const mode = preset.launchModes.find((entry) => entry.id === modeId);
    if (!mode || mode.agentLaunch === 'always' || mode.agentLaunch === 'never') return;
    // The user allowed this launch either way, so a setting that can't be saved doesn't stop it.
    try {
      agentPresetService.update(presetId, {
        launchModes: preset.launchModes.map((entry) =>
          entry.id === modeId ? { ...entry, agentLaunch: 'always' as const } : entry
        ),
      });
    } catch (error) {
      logger.warn('Could not save that agents may always start a launch mode', {
        presetId,
        modeId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
  openAddSshHost: (address) => {
    // The main window opens it, brought forward since the call comes from a terminal.
    const windowId = windowService.getMainWindowId();
    const window = windowId ? windowService.getWindow(windowId) : undefined;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
    windowService.sendToWindowOrNext(windowId, IPC.SSH_OPEN_ADD_HOST, address);
  },
  askForSecret: (ask, signal) => secretRequestService.ask(ask, signal),
  // A PTY still starting runs, as far as a wait is concerned.
  isTerminalRunning: (terminalId) => {
    const status = ptyService.getStatus(terminalId);
    return status !== null && status !== 'stopped';
  },
  onWorkspaceUpdated: (listener) =>
    workspaceService.onWorkspaceUpdated((workspace) => listener(workspace.id)),
  onPromptSubmitted: (listener) => workspaceService.onPromptSubmitted(listener),
  onAttentionRaised: (listener) =>
    workspaceService.onAttentionRaised((event) => listener(event.attention)),
  onTerminalOutput: (listener) =>
    ptyService.onData((terminalId, data) => listener(terminalId, data)),
  onTerminalExit: (listener) => ptyService.onExit((terminalId) => listener(terminalId)),
  onTerminalReset: (listener) => ptyService.onReset((terminalId) => listener(terminalId)),
  requestOpenFolder,
  moveBlocker: (workspaceId, target) => {
    const workspace = workspaceService.get(workspaceId);
    if (!workspace) return 'That workspace no longer exists.';
    return unsavedFilesBlocker(workspace) ?? moveBlocker(workspace, target);
  },
  isMovingWorkspace: (workspaceId) => workspaceMoveService.isMoving(workspaceId),
  moveWorkspace: async (workspaceId, target, cutShort, refusal) => {
    await workspaceMoveService.move(workspaceId, target, {
      requester: 'agent',
      cutShort,
      ...(refusal ? { refusal } : {}),
    });
  },
  requestTrash: async (workspaceId) => {
    const current = workspaceService.get(workspaceId);
    const notify = (result: AgentTrashResult) => {
      windowService.sendToWindowOrNext(current?.windowId, IPC.AGENT_TRASH_RESULT, result);
    };
    let workspace;
    try {
      if (!current)
        throw new KomlaOperationError('WORKSPACE_NOT_FOUND', 'Workspace no longer exists.', 404);
      if (windowService.hasUnsavedEdits(workspaceId)) {
        throw new KomlaOperationError(
          'UNSAVED_FILES',
          'Save or close unsaved files in this workspace before trashing it.',
          409
        );
      }
      workspace = await updateWorkspace(workspaceId, { status: 'trashed' });
    } catch (error) {
      const message = `Failed to move "${current ? getWorkspaceDisplayTitle(current) : workspaceId}" to the Trash: ${error instanceof Error ? error.message : String(error)}`;
      logger.warn(message);
      notify({ error: message });
      throw error;
    }
    workspaceService.broadcastWorkspaceUpdate(workspace);
    notify({ workspace });
  },
  deleteTrashedWorkspace,
  openInVncApp,
};

export const komlaOperationService = new KomlaOperationService(productionDependencies);
