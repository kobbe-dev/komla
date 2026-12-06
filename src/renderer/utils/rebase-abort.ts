import { useGitProgressStore } from '@/stores/git-progress.store';
import { useGitStatusStore } from '@/stores/git-status.store';
import { type RebaseWorkspace, useRebaseAbortStore } from '@/stores/rebase-abort.store';
import { useToastStore } from '@/stores/toast.store';

/** Conflict toasts that still offer Abort rebase, by workspace, so an abort can retire them. */
const abortToastIds = new Map<string, string>();
const abortingWorkspaceIds = new Set<string>();
const resumingWorkspaceIds = new Set<string>();

/** Takes away the workspace's conflict toast, once its rebase moved on or ended. */
function retireAbortToast(workspaceId: string): void {
  const toastId = abortToastIds.get(workspaceId);
  if (!toastId) return;
  useToastStore.getState().removeToast(toastId);
  abortToastIds.delete(workspaceId);
}

/** Asks the user to confirm, since aborting discards conflict resolutions made during the pause. */
export function requestRebaseAbort(workspace: RebaseWorkspace): void {
  useRebaseAbortStore.getState().requestAbort(workspace);
}

/** Aborts the workspace's paused rebase, reports a failure, and refreshes its branch status. */
export async function abortWorkspaceRebase(workspace: RebaseWorkspace): Promise<void> {
  // The menu and the conflict toast can both ask; one abort is enough. An abort confirmed while
  // a continue runs would throw away what it just resolved, or find no rebase left to abort.
  if (abortingWorkspaceIds.has(workspace.id)) return;
  if (resumingWorkspaceIds.has(workspace.id)) {
    useToastStore.getState().addToast('Wait for the rebase to stop, then abort it', 'info');
    return;
  }
  abortingWorkspaceIds.add(workspace.id);

  const { addToast } = useToastStore.getState();
  retireAbortToast(workspace.id);

  try {
    const result = await window.api
      .abortRebase(workspace.workingDirectory)
      .catch((error: Error) => ({ success: false, message: error.message }));
    if (!result.success) addToast(result.message, 'error');

    const { invalidateStatus, fetchStatus } = useGitStatusStore.getState();
    invalidateStatus(workspace.id);
    await fetchStatus(workspace.id, workspace.workingDirectory, workspace.projectId);
  } finally {
    abortingWorkspaceIds.delete(workspace.id);
  }
}

/**
 * Reports a failed rebase. Conflicts leave the rebase paused for the user or an agent to
 * resolve, so read the refreshed branch status and offer the way back out.
 */
export function addRebaseFailureToast(message: string, workspace: RebaseWorkspace): void {
  const { addToast } = useToastStore.getState();
  const paused = useGitStatusStore.getState().getStatus(workspace.id)?.status.rebaseInProgress;
  if (!paused) {
    addToast(message, 'error');
    return;
  }

  const { id, workingDirectory, projectId } = workspace;
  // Each stop replaces the last one's toast, which spoke of an earlier conflict.
  retireAbortToast(id);
  const toastId = addToast(message, 'error', {
    action: {
      label: 'Abort rebase',
      onClick: () => requestRebaseAbort({ id, workingDirectory, projectId }),
    },
  });
  abortToastIds.set(id, toastId);
}

/**
 * Continues the workspace's paused rebase, or skips the commit it stopped on, then refreshes its
 * branch status. Stopping on conflicts again leaves the way back out in the toast.
 */
export async function resumeWorkspaceRebase(
  workspace: RebaseWorkspace,
  how: 'continue' | 'skip'
): Promise<void> {
  if (resumingWorkspaceIds.has(workspace.id) || abortingWorkspaceIds.has(workspace.id)) return;
  resumingWorkspaceIds.add(workspace.id);
  // Shown in the branch button as the rebase it continues.
  const operationId = `rebase-${how}-${workspace.id}-${Date.now()}`;
  const { startOperation, endOperation } = useGitProgressStore.getState();
  startOperation(operationId, 'rebase', workspace.workingDirectory);
  try {
    const result = await window.api
      .resumeRebase(workspace.workingDirectory, how)
      .catch((error: Error) => ({ success: false, message: error.message }));
    const { invalidateStatus, fetchStatus } = useGitStatusStore.getState();
    invalidateStatus(workspace.id);
    await fetchStatus(workspace.id, workspace.workingDirectory, workspace.projectId);
    retireAbortToast(workspace.id);
    if (result.success) useToastStore.getState().addToast(result.message, 'success');
    else addRebaseFailureToast(result.message, workspace);
  } finally {
    endOperation(operationId);
    resumingWorkspaceIds.delete(workspace.id);
  }
}
