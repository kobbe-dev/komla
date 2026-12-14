import { useEffect } from 'react';

import { applyBranchStatus, applyLocalTree } from '@/lib/apply-workspace-status';
import { useFileListStore } from '@/stores/file-list.store';
import { useWorkspaceObservationStore } from '@/stores/workspace-observation.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';
import { isSshWorkspace } from '@/types';

import { toGitBranchQuickStatus } from '../../shared/lib/workspace-branch-status';

import type { WorkspaceObservationProjection } from '@/types';

function applyProjection(
  projection: WorkspaceObservationProjection,
  revisions: Map<string, number>,
  live = false
): void {
  if ((revisions.get(projection.workspaceId) ?? 0) >= projection.revision) return;
  const workspacesStore = useWorkspacesStore.getState();
  const workspace = workspacesStore.workspaces.find(({ id }) => id === projection.workspaceId);
  if (!workspace) return;
  revisions.set(projection.workspaceId, projection.revision);
  const branchStatus = toGitBranchQuickStatus(
    projection.branch,
    workspace.backend?.kind === 'ssh' ? workspace.backend.defaultBranch : undefined
  );

  if (isSshWorkspace(workspace)) {
    // The companion's separate event names the affected file diffs.
    const store = useFileListStore.getState();
    store.invalidateBranchComparisonDiffs(workspace.workingDirectory, workspace.id);
    store.applyPushedFileStatus(workspace.workingDirectory, projection.workingTree, workspace.id);
  } else {
    // Startup and delayed hydration need the complete state, even if the latest
    // notification happened to describe just a comparison branch moving.
    applyLocalTree(
      workspace.workingDirectory,
      workspace.id,
      projection.workingTree,
      live ? projection.localChange : undefined
    );
  }
  applyBranchStatus(workspace, branchStatus);
}

/** Keeps renderer caches converged with the revisioned main-process projection. */
export function useWorkspaceObservations(): void {
  useEffect(() => {
    const revisions = new Map<string, number>();
    let disposed = false;
    const unsubscribe = window.api.onWorkspaceObservation((projection) => {
      if (disposed) return;
      useWorkspaceObservationStore.getState().applyProjection(projection);
      applyProjection(projection, revisions, true);
    });
    const unsubscribeWorkspaces = useWorkspacesStore.subscribe(() => {
      for (const projection of useWorkspaceObservationStore.getState().projections.values()) {
        applyProjection(projection, revisions);
      }
    });
    void window.api
      .getWorkspaceObservations()
      .then((projections) => {
        if (disposed) return;
        for (const projection of projections) {
          useWorkspaceObservationStore.getState().applyProjection(projection);
          applyProjection(projection, revisions);
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unsubscribe();
      unsubscribeWorkspaces();
    };
  }, []);
}
