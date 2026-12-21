import { execFile } from 'child_process';
import { realpath } from 'fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'path';
import { promisify } from 'util';

import { isSshWorkspace, type UpdatedWorkspace } from '../../shared/types/workspace';
import { createLogger } from '../lib/logger';
import { removePathInChild } from '../lib/remove-path';
import { buildTerminalEnv } from '../lib/shell';
import { getConfiguredShellCommand } from '../lib/shell-command';

import { configService } from './config.service';
import { localCopyService } from './local-copy.service';
import { projectService } from './project.service';
import { sshWorkspaceService } from './ssh-workspace.service';
import { workspaceService, type Workspace } from './workspace.service';
import { worktreeWatcherService } from './worktree-watcher.service';

const execFileAsync = promisify(execFile);
const TRASH_SCRIPT_TIMEOUT_MS = 15 * 60 * 1000;
const logger = createLogger('WorkspaceHandlers');
// Serialize native disk deletion across agents and windows. Never queue a shell or
// SSH script here: it may itself wait for another workspace to be trashed.
let deletionTail = Promise.resolve();
const SIMPLE_RM_RF_PATTERN = /^\s*rm\s+-(?:rf|fr)\s+(.+?)\s*$/;
// Allowlist: relative POSIX path chars only. Anything with shell metacharacters
// (&, ;, |, >, <, $, `, parens, etc.) falls back to shell exec so we never
// silently treat `rm -rf foo && bar` as the literal paths "foo", "&&", "bar".
const SAFE_PATH_TOKEN = /^[A-Za-z0-9._\-/]+$/;

function parseSimpleRmRfScript(script: string): string[] | null {
  const match = SIMPLE_RM_RF_PATTERN.exec(script);
  if (!match) return null;

  const paths = match[1].split(/\s+/).filter(Boolean);
  if (paths.length === 0) return null;

  for (const path of paths) {
    if (
      path === '.' ||
      path.startsWith('-') ||
      !SAFE_PATH_TOKEN.test(path) ||
      isAbsolute(path) ||
      path.split('/').includes('..')
    ) {
      return null;
    }
  }

  return paths;
}

async function runSimpleRmRfScript(paths: string[], cwd: string): Promise<void> {
  const cwdPath = resolve(cwd);
  // realpath the workspace once so symlinked workspace roots still match.
  let realCwd: string;
  try {
    realCwd = await realpath(cwdPath);
  } catch {
    realCwd = cwdPath;
  }

  let failure: unknown;
  for (const path of paths) {
    const target = resolve(cwdPath, path);
    const relativeTarget = relative(cwdPath, target);
    if (!relativeTarget || relativeTarget.startsWith('..') || isAbsolute(relativeTarget)) {
      throw new Error(`Refusing to remove path outside workspace: ${path}`);
    }
    // resolve() is purely lexical, so a symlinked intermediate (e.g. vendor ->
    // /shared) would let `rm` follow the link and delete outside the workspace.
    // Realpath the target's parent and re-check containment. If the parent
    // doesn't exist, the target can't exist either — skip it (force:true would).
    const parent = dirname(target);
    let realParent: string;
    try {
      realParent = await realpath(parent);
    } catch {
      continue;
    }
    const relativeParent = relative(realCwd, realParent);
    if (relativeParent !== '' && (relativeParent.startsWith('..') || isAbsolute(relativeParent))) {
      throw new Error(`Refusing to remove path outside workspace: ${path}`);
    }
    // Like `rm -rf a b c`, one path that can't go doesn't keep the rest.
    try {
      await removePathInChild(target, { timeoutMs: TRASH_SCRIPT_TIMEOUT_MS });
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

function trashCleanupStderr(error: unknown): string {
  const stderr =
    error && typeof error === 'object' && 'stderr' in error
      ? (error as { stderr?: unknown }).stderr
      : undefined;
  return typeof stderr === 'string' ? stderr.trim() : '';
}

const TRASH_CLEANUP_DETAIL_LINES = 3;
const TRASH_CLEANUP_DETAIL_LENGTH = 300;

/**
 * Why Trash cleanup failed, short enough for a toast: the end of what the script printed, not
 * Node's "Command failed: <command line>" with that output again. The log has the rest.
 */
function trashCleanupFailureDetail(error: unknown): string {
  const { killed, code } = (error ?? {}) as { killed?: boolean; code?: unknown };
  // Whatever it printed before then isn't why it failed.
  if (killed) return `it ran longer than ${TRASH_SCRIPT_TIMEOUT_MS / 60_000} minutes`;
  const message = error instanceof Error ? error.message : String(error);
  // Node puts what the command printed after its "Command failed" line, for one that keeps no
  // stderr of its own.
  const printed =
    trashCleanupStderr(error) ||
    (message.startsWith('Command failed:') ? message.split('\n').slice(1).join('\n').trim() : '');
  if (printed) {
    const lines = printed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-TRASH_CLEANUP_DETAIL_LINES)
      .join('\n');
    return lines.length > TRASH_CLEANUP_DETAIL_LENGTH
      ? `…${lines.slice(-TRASH_CLEANUP_DETAIL_LENGTH)}`
      : lines;
  }
  if (!message.startsWith('Command failed:')) return message;
  return typeof code === 'number' ? `it exited with code ${code}` : 'it did not finish';
}

/**
 * Runs the project's Trash cleanup in the workspace. Resolves with why it failed, since a broken
 * script shouldn't keep a workspace the user is done with out of the Trash.
 */
async function runWorkspaceTrashScript(workspace: Workspace): Promise<string | undefined> {
  if (!workspace.projectId) return undefined;
  const project = projectService.get(workspace.projectId);
  const script = project?.trashCleanupScript?.trim();
  if (!script) return undefined;

  // Directory-mode workspaces point at the user's real project directory, so a
  // destructive cleanup would delete files from there. Skip for safety.
  if (!workspace.isWorktree) {
    logger.info(
      `Skipping trash cleanup for ${workspace.id}: workspace is a directory project, not a worktree`
    );
    return undefined;
  }

  logger.info(`Running trash cleanup for ${workspace.id} in ${workspace.workingDirectory}`);
  const startedAt = Date.now();
  try {
    if (isSshWorkspace(workspace)) {
      await sshWorkspaceService.runTrashCleanup(workspace.backend, script);
    } else {
      const simpleRmPaths = parseSimpleRmRfScript(script);
      if (simpleRmPaths) {
        const deletion = deletionTail.then(() =>
          runSimpleRmRfScript(simpleRmPaths, workspace.workingDirectory)
        );
        deletionTail = deletion.catch(() => {});
        await deletion;
      } else {
        const { shell, args } = getConfiguredShellCommand(script, configService.get().wslDistro);
        await execFileAsync(shell, args, {
          cwd: workspace.workingDirectory,
          env: buildTerminalEnv(),
          timeout: TRASH_SCRIPT_TIMEOUT_MS,
          maxBuffer: 10 * 1024 * 1024,
        });
      }
    }
    logger.info(`Trash cleanup for ${workspace.id} finished in ${Date.now() - startedAt}ms`);
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stderr = trashCleanupStderr(error);
    logger.error(
      `Trash cleanup for ${workspace.id} failed after ${Date.now() - startedAt}ms: ${message}${
        stderr ? `\nstderr: ${stderr}` : ''
      }`
    );
    return trashCleanupFailureDetail(error);
  }
}

/** A terminal of it runs or is starting, such as a launch that hasn't reached its PTY yet. */
function startedTerminal(workspace: Workspace | undefined): boolean {
  return !!workspace?.terminals.some((terminal) => terminal.status !== 'stopped');
}

type Updates = Parameters<typeof workspaceService.update>[1];

const trashing = new Map<string, Promise<UpdatedWorkspace>>();

/** Manual and agent moves share one stop and cleanup, even when their requests overlap. */
export async function updateWorkspace(
  workspaceId: string,
  updates: Updates
): Promise<UpdatedWorkspace> {
  if (updates.status !== 'trashed') return applyUpdate(workspaceId, updates);
  const pending = trashing.get(workspaceId);
  if (pending) {
    const result = await pending;
    if (Object.keys(updates).length === 1) return result;
    return workspaceService.update(workspaceId, updates);
  }
  const move = applyUpdate(workspaceId, updates);
  trashing.set(workspaceId, move);
  try {
    return await move;
  } finally {
    trashing.delete(workspaceId);
  }
}

async function applyUpdate(workspaceId: string, updates: Updates): Promise<UpdatedWorkspace> {
  // Get current workspace state to detect dormancy transitions
  const currentWorkspace = workspaceService.get(workspaceId);
  const wasDormant = currentWorkspace?.status !== 'active';

  const isTrashing =
    currentWorkspace !== undefined &&
    currentWorkspace.status !== 'trashed' &&
    updates.status === 'trashed';

  let trashCleanupFailure: string | undefined;
  if (isTrashing && currentWorkspace) {
    // Trusts the watcher's own state, not workspace.status: a window stops the workspace,
    // and with it the watcher, before it asks for the move.
    const watcherWasActive =
      !isSshWorkspace(currentWorkspace) && worktreeWatcherService.isWatching(workspaceId);
    try {
      // Main stops it whatever a window's own stop did, and fails the move if it can't: a
      // workspace is never hidden in the Trash while its agent may run. Stopping also stops
      // the watcher, so cleanup deleting node_modules or build outputs fires no flood of
      // changes.
      await workspaceService.stop(workspaceId);
      trashCleanupFailure = await runWorkspaceTrashScript(currentWorkspace);
      if (isSshWorkspace(currentWorkspace)) {
        await localCopyService.remove(workspaceId, currentWorkspace.backend);
      }
      // Cleanup can take minutes, and it is still an active workspace until it's done: the
      // CLI or a schedule may have started a terminal there since.
      if (startedTerminal(workspaceService.get(workspaceId))) {
        await workspaceService.stop(workspaceId);
      }
    } catch (error) {
      if (watcherWasActive) {
        worktreeWatcherService
          .startWatching(workspaceId, currentWorkspace.workingDirectory)
          .catch((err) => {
            console.error(
              `Failed to restart watcher after a failed move to the Trash for ${workspaceId}:`,
              err
            );
          });
      }
      throw error;
    }
    currentWorkspace.setupActivities = undefined;
  }

  const result = workspaceService.update(workspaceId, updates);

  const isDormant = result.status !== 'active';

  if (wasDormant !== isDormant) {
    if (isDormant) {
      worktreeWatcherService.stopWatching(workspaceId).catch((err) => {
        console.error(`Failed to stop watcher for dormant workspace ${workspaceId}:`, err);
      });
    } else if (!isSshWorkspace(result)) {
      worktreeWatcherService.startWatching(workspaceId, result.workingDirectory).catch((err) => {
        console.error(`Failed to start watcher for activated workspace ${workspaceId}:`, err);
      });
    }
  }

  return trashCleanupFailure ? { ...result, trashCleanupFailure } : result;
}
