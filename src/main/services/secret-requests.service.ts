import { randomUUID } from 'crypto';

import { BrowserWindow } from 'electron';

import { IPC } from '../../shared/constants/ipc-channels';
import { isSshWorkspace } from '../../shared/types/workspace';
import { sendIpcEvent } from '../lib/ipc-events';
import { createLogger } from '../lib/logger';

import { getKomlaBasePath } from './paths';
import { projectService } from './project.service';
import { secretFileStore } from './secret-files.service';
import { SecretRequestService } from './secret-requests/secret-request-service';
import { sshHostService } from './ssh-host.service';
import { sshWorkspaceService } from './ssh-workspace.service';
import {
  gitIgnoredFromOutput,
  readLocalSecretFile,
  remoteGitIgnoresCommand,
  remoteReadSecretFileCommand,
  remoteSecretFileCommand,
  secretFileContentsFromOutput,
  writeLocalSecretFile,
} from './workspace-setup/secret-file-write';
import { gitIgnoresLocally } from './workspace-setup/secret-file-writing';
import { workspaceService } from './workspace.service';

import type { Workspace } from '../../shared/types';

const logger = createLogger('SecretRequests');

/** Where the workspace's files are: its folder here, or on its SSH host. */
type FilesAt = { kind: 'local'; root: string } | { kind: 'ssh'; hostId: string; root: string };

function filesAt(workspaceId: string): FilesAt {
  const workspace: Workspace | undefined = workspaceService.get(workspaceId);
  if (!workspace) throw new Error('The workspace no longer exists');
  if (isSshWorkspace(workspace)) {
    return {
      kind: 'ssh',
      hostId: workspace.backend.hostId,
      root: workspace.backend.remoteDirectory,
    };
  }
  if (!workspace.workingDirectory) throw new Error('The workspace has no folder');
  return { kind: 'local', root: workspace.workingDirectory };
}

/** Runs `command` on the SSH host, with `input` as its stdin so a value never shows in it. */
function runOnHost(hostId: string, command: string, input = ''): Promise<string> {
  return sshWorkspaceService.runWithInput(sshWorkspaceService.getHost(hostId), command, input);
}

/** The keep in progress in each project, which the next one there waits for. */
const keeping = new Map<string, Promise<unknown>>();

/** Keeps the file's contents in the project's Secret file step for it, adding one if needed. */
async function keepInProject(
  projectId: string,
  file: string,
  ssh: boolean,
  update: (contents: string | undefined) => string
): Promise<void> {
  const step = projectService.secretFileStepFor(projectId, file, ssh);
  if (step) {
    await secretFileStore.set(
      projectId,
      step.id,
      update(await secretFileStore.read(projectId, step.id))
    );
    return;
  }
  const stepId = randomUUID();
  await secretFileStore.setForNewStep(projectId, stepId, update(undefined), () =>
    projectService.addSecretFileStep(projectId, file, ssh, stepId)
  );
}

export const secretRequestService = new SecretRequestService({
  publish: (requests) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) continue;
      try {
        sendIpcEvent(window.webContents, IPC.SECRET_REQUESTS_CHANGED, requests);
      } catch (error) {
        logger.warn('Failed to show Secret requests', error);
      }
    }
  },
  waiting: (request, terminalId) =>
    workspaceService.attention.secretAsked(
      request.id,
      request.workspaceId,
      terminalId,
      `${request.asker ?? 'An agent'} needs ${request.name ?? request.file}`
    ),
  ended: (request) => workspaceService.attention.secretSettled(request.id),
  hostName: (workspaceId) => {
    const workspace = workspaceService.get(workspaceId);
    if (!workspace || !isSshWorkspace(workspace)) return undefined;
    return sshHostService.get(workspace.backend.hostId)?.name ?? 'the SSH host';
  },
  hasProject: (workspaceId) => {
    const projectId = workspaceService.get(workspaceId)?.projectId;
    return !!projectId && !!projectService.get(projectId);
  },
  gitIgnores: async (workspaceId, file) => {
    const at = filesAt(workspaceId);
    if (at.kind === 'local') return gitIgnoresLocally(at.root, file);
    try {
      return gitIgnoredFromOutput(
        await runOnHost(at.hostId, remoteGitIgnoresCommand(at.root, file))
      );
    } catch (error) {
      logger.warn('Could not ask the SSH host whether Git ignores a Secret request’s file', error);
      return undefined;
    }
  },
  read: async (workspaceId, file) => {
    const at = filesAt(workspaceId);
    if (at.kind === 'local') return readLocalSecretFile(at.root, file);
    return secretFileContentsFromOutput(
      await runOnHost(at.hostId, remoteReadSecretFileCommand(at.root, file))
    );
  },
  write: async (workspaceId, file, contents) => {
    const at = filesAt(workspaceId);
    if (at.kind === 'local') {
      writeLocalSecretFile(at.root, file, contents, getKomlaBasePath());
    } else await runOnHost(at.hostId, remoteSecretFileCommand(at.root, file), contents);
  },
  keep: (workspaceId, file, update) => {
    const workspace = workspaceService.get(workspaceId);
    const projectId = workspace?.projectId;
    if (!projectId) return Promise.reject(new Error('The workspace belongs to no project'));
    // One at a time in a project, so two values kept for one file share one step.
    const kept = (keeping.get(projectId) ?? Promise.resolve()).then(() =>
      keepInProject(projectId, file, isSshWorkspace(workspace), update)
    );
    const settled = kept.catch(() => undefined);
    keeping.set(projectId, settled);
    void settled.then(() => {
      if (keeping.get(projectId) === settled) keeping.delete(projectId);
    });
    return kept;
  },
});
