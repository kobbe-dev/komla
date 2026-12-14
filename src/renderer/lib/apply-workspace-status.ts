import { getGitTargetStatusScope } from '@/lib/git-target-status-scope';
import { useFileListStore } from '@/stores/file-list.store';
import { localProjectIdOf, useGitStatusStore } from '@/stores/git-status.store';
import { useProjectsStore } from '@/stores/projects.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';
import { resolveWorkspaceTargetBranch } from '@/types';

import type {
  GitBranchQuickStatus,
  LocalWorktreeChange,
  WorkingTreeSnapshot,
  Workspace,
} from '@/types';

export function targetScope(workspace: Workspace): string | undefined {
  const project = workspace.projectId
    ? useProjectsStore.getState().projects.find(({ id }) => id === workspace.projectId)
    : undefined;
  return getGitTargetStatusScope(
    workspace,
    resolveWorkspaceTargetBranch(workspace, project?.baseBranch)
  );
}

export function applyBranchStatus(workspace: Workspace, branch: GitBranchQuickStatus): void {
  useGitStatusStore
    .getState()
    .applyPushedStatus(workspace.id, branch, localProjectIdOf(workspace), targetScope(workspace));
  if (branch.currentBranch && branch.currentBranch !== workspace.branchName) {
    useWorkspacesStore
      .getState()
      .updateWorkspace(workspace.id, { branchName: branch.currentBranch });
  }
}

/** Shared by revisioned observations and the fallback when publication fails. */
export function applyLocalTree(
  directory: string,
  workspaceId: string,
  tree?: WorkingTreeSnapshot,
  change?: LocalWorktreeChange
): void {
  const store = useFileListStore.getState();
  const branchOnly = change?.kind === 'branch';
  store.invalidateFileDiffs(
    directory,
    workspaceId,
    branchOnly ? 'comparisons' : change?.events.map(({ path }) => path)
  );
  store.invalidateBranchComparisonDiffs(directory, workspaceId);
  if (tree && (!branchOnly || !store.getDiff(directory, undefined, false, workspaceId))) {
    store.applyPushedFileStatus(directory, tree, workspaceId);
  }
}
