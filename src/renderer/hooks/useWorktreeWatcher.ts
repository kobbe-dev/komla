import { useEffect } from 'react';

import { applyBranchStatus, applyLocalTree, targetScope } from '@/lib/apply-workspace-status';
import { useFileListStore } from '@/stores/file-list.store';
import { useGitStatusStore } from '@/stores/git-status.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';
import { useWorktreeEventsStore } from '@/stores/worktree-events.store';
import { isSshWorkspace } from '@/types';

import type { RemoteWorkingTreeChange } from '@/types';

/**
 * Refreshes a workspace's cached file list after a change, leaving out gitignored files on this
 * hot path. An SSH listing is a round trip, so that list is only marked stale, unless the Remote
 * Companion's fingerprint shows it lists the same files: a tree on screen re-lists it, and a
 * hidden one waits until it is shown.
 */
function refreshCachedFileList(
  workspaceId: string,
  workingDirectory: string,
  remoteChange: RemoteWorkingTreeChange | undefined,
  isRemoteWorkspace: boolean
): void {
  const fileListStore = useFileListStore.getState();
  if (!fileListStore.getFileList(workingDirectory)) return;
  if (isRemoteWorkspace) {
    fileListStore.markFileListStale(workingDirectory, remoteChange?.fileListHash);
    return;
  }
  fileListStore.fetchFileList(workingDirectory, false, workspaceId).catch(() => {});
}

/**
 * Record every event and refresh file lists when membership may have changed.
 * Revisioned observations own status delivery, with local IPC data as a fallback.
 */
export function useWorktreeWatcher(): void {
  useEffect(() => {
    const unsubscribe = window.api.onWorktreeChanged(
      async (
        workspaceId,
        changeTypes,
        activityAt,
        pushedFileStatus,
        pushedGitStatus,
        remoteChange,
        local
      ) => {
        // Get workspace directly from store to avoid stale closure
        const workspacesStore = useWorkspacesStore.getState();
        const workspace = workspacesStore.workspaces.find((w) => w.id === workspaceId);
        if (!workspace?.workingDirectory) return;
        const isGitWorkspace = workspace.isWorktree;
        const isRemoteWorkspace = isSshWorkspace(workspace);
        useWorktreeEventsStore.getState().recordEvent(workspaceId);

        const fileListStore = useFileListStore.getState();
        const hasFileChange = changeTypes.includes('file');
        const hasGitHeadChange = changeTypes.includes('git-head');
        const hasGitBranchChange = changeTypes.includes('git-branch');

        // Main process is the source of truth for activity updates.
        if (activityAt !== undefined) {
          workspacesStore.updateWorkspace(workspaceId, {
            lastActivityAt: activityAt,
          });
        }

        if (hasFileChange || hasGitHeadChange || hasGitBranchChange) {
          const change = hasGitHeadChange ? undefined : local?.change;
          if (
            !change ||
            (change.kind === 'files' && change.events.some((event) => event.type !== 'update'))
          ) {
            refreshCachedFileList(
              workspaceId,
              workspace.workingDirectory,
              remoteChange,
              isRemoteWorkspace
            );
          }
          // An accepted observation owns both status caches and their invalidations.
          if (local?.observed) return;
          if (isRemoteWorkspace) {
            fileListStore.invalidateFileDiffs(
              workspace.workingDirectory,
              workspaceId,
              remoteChange?.changedPaths
            );
            return;
          }
          applyLocalTree(workspace.workingDirectory, workspaceId, pushedFileStatus, change);
          if (!pushedFileStatus && (hasFileChange || hasGitBranchChange)) {
            fileListStore.fetchFileStatuses(workspace.workingDirectory).catch(() => {});
          }
        }

        if (!isGitWorkspace) return;
        if (pushedGitStatus) {
          applyBranchStatus(workspace, pushedGitStatus);
          return;
        }

        // Branch state may have changed - full status refresh needed
        const needsBranchRefresh = hasGitHeadChange || hasGitBranchChange;
        if (needsBranchRefresh) {
          const { fetchStatus } = useGitStatusStore.getState();
          const status = await fetchStatus(
            workspaceId,
            workspace.workingDirectory,
            workspace.projectId,
            targetScope(workspace)
          );

          // Update workspace branch name if it changed
          if (status?.currentBranch && status.currentBranch !== workspace.branchName) {
            useWorkspacesStore
              .getState()
              .updateWorkspace(workspaceId, { branchName: status.currentBranch });
            void window.api.updateWorkspace(workspaceId, { branchName: status.currentBranch });
          }
        }
      }
    );

    return unsubscribe;
  }, []);
}
