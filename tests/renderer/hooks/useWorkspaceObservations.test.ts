// @vitest-environment jsdom

import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/stores/window.store', () => ({
  useWindowStore: {
    getState: () => ({ windowId: 'window-1' }),
  },
}));
vi.mock('../../../src/renderer/lib/terminal-renderer-runtime', () => ({
  disposeTerminalRenderers: vi.fn(),
  getTerminalRendererDimensions: vi.fn(() => undefined),
}));

import { useWorkspaceObservations } from '../../../src/renderer/hooks/useWorkspaceObservations';
import { useWorktreeWatcher } from '../../../src/renderer/hooks/useWorktreeWatcher';
import { useFileListStore } from '../../../src/renderer/stores/file-list.store';
import { useGitStatusStore } from '../../../src/renderer/stores/git-status.store';
import { useProjectSyncStatusStore } from '../../../src/renderer/stores/project-sync-status.store';
import { useProjectsStore } from '../../../src/renderer/stores/projects.store';
import { useWorkspaceObservationStore } from '../../../src/renderer/stores/workspace-observation.store';
import { useWorkspacesStore } from '../../../src/renderer/stores/workspaces.store';
import { useWorktreeEventsStore } from '../../../src/renderer/stores/worktree-events.store';
import { createWorkspace } from '../../factories';

import type { WorkspaceObservationProjection } from '../../../src/shared/types';

const persistedProjection: WorkspaceObservationProjection = {
  workspaceId: 'ssh-ws',
  revision: 1,
  repositoryRevision: 0,
  workingTree: {
    files: [
      {
        path: 'src/app.ts',
        status: 'modified',
        staged: false,
        additions: 3,
        deletions: 1,
      },
    ],
    summary: { additions: 3, deletions: 1, filesChanged: 1 },
  },
  branch: {
    currentBranch: 'feature/remote',
    targetBranch: 'release',
    defaultBranch: 'main',
    aheadTargetBranch: 2,
    behindTargetBranch: 0,
    hasRemote: true,
    hasOriginRemote: true,
    unpushedCommits: 1,
    behindRemote: 0,
    targetBranchHasRemote: true,
    targetBranchAheadRemote: 0,
    targetBranchBehindRemote: 0,
  },
  confirmation: {
    kind: 'stale',
    staleSince: 2_000,
    lastConfirmedAt: 1_000,
    reason: 'source-unreachable',
  },
};

describe('useWorkspaceObservations', () => {
  beforeEach(() => {
    useFileListStore.setState(useFileListStore.getInitialState(), true);
    useGitStatusStore.setState(useGitStatusStore.getInitialState(), true);
    useProjectsStore.setState(useProjectsStore.getInitialState(), true);
    useProjectSyncStatusStore.setState({ statuses: new Map() });
    useWorkspaceObservationStore.setState(useWorkspaceObservationStore.getInitialState(), true);
    useWorkspacesStore.setState({
      workspaces: [
        createWorkspace({
          id: 'ssh-ws',
          workingDirectory: 'ssh://ssh-dev/home/dev/worktree',
          branchName: 'feature/remote',
          backend: {
            kind: 'ssh',
            hostId: 'ssh-dev',
            remoteDirectory: '/home/dev/worktree',
            remoteRepoPath: '/home/dev/repo.git',
            remoteProjectRoot: '/home/dev',
            gitUrl: 'git@example.test:repo.git',
            projectName: 'Repo',
          },
        }),
      ],
      selectedWorkspaceId: 'ssh-ws',
    });
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        getWorkspaceObservations: vi.fn(async () => [persistedProjection]),
        onWorkspaceObservation: vi.fn(() => vi.fn()),
      },
    });
  });

  it('applies each local revision once and keeps event activity and targeted caches', async () => {
    const workspace = createWorkspace({
      id: 'local',
      workingDirectory: '/repo',
      branchName: 'feature/remote',
      isWorktree: true,
    });
    useWorkspacesStore.setState({ workspaces: [workspace] });
    window.api.getWorkspaceObservations = vi.fn(async () => []);
    window.api.onWorktreeChanged = vi.fn(() => vi.fn());
    window.api.listWorkspaceFiles = vi.fn().mockResolvedValue({
      files: ['a', 'b'],
      emptyDirs: [],
      gitIgnoredFiles: [],
    });
    const store = useFileListStore.getState();
    await store.fetchFileList('/repo', false, 'local');
    vi.mocked(window.api.listWorkspaceFiles).mockClear();
    const apply = vi.fn(store.applyPushedFileStatus);
    const invalidate = vi.fn(store.invalidateFileDiffs);
    const comparisons = vi.fn(store.invalidateBranchComparisonDiffs);
    const branch = vi.fn(useGitStatusStore.getState().applyPushedStatus);
    useGitStatusStore.setState({ applyPushedStatus: branch });
    useFileListStore.setState({
      applyPushedFileStatus: apply,
      invalidateFileDiffs: invalidate,
      invalidateBranchComparisonDiffs: comparisons,
      fileDiffCache: new Map(
        ['a', 'b', 'b:branch:main'].map((key) => [
          'workspace:local:' + key,
          {
            isLoading: false,
            content: {
              path: key,
              oldContent: 'old',
              newContent: 'new',
              status: 'modified' as const,
              isBinary: false,
            },
          },
        ])
      ),
    });
    const { unmount } = renderHook(() => {
      useWorktreeWatcher();
      useWorkspaceObservations();
    });
    const project = vi.mocked(window.api.onWorkspaceObservation).mock.calls[0][0];
    const event = vi.mocked(window.api.onWorktreeChanged).mock.calls[0][0];
    const edit = {
      kind: 'files',
      events: [{ path: 'a', type: 'update' }],
    } as const;
    const projection = {
      ...persistedProjection,
      workspaceId: 'local',
      revision: 2,
      localChange: edit,
    };
    project(projection);
    project(projection);
    await event('local', ['file'], 123, undefined, undefined, undefined, {
      observed: true,
      change: edit,
    });
    expect(useWorkspacesStore.getState().workspaces[0].lastActivityAt).toBe(123);
    expect(useWorktreeEventsStore.getState().lastEventByWorkspace.local).toBeDefined();
    for (const action of [apply, branch, invalidate, comparisons])
      expect(action).toHaveBeenCalledTimes(1);
    const stale = (path: string) =>
      useFileListStore.getState().fileDiffCache.get('workspace:local:' + path)?.isStale;
    expect(stale('a')).toBe(true);
    expect(stale('b')).toBeFalsy();
    expect(stale('b:branch:main')).toBeFalsy();

    project({ ...projection, revision: 3, localChange: { kind: 'branch' } });
    await event('local', ['git-branch'], undefined, undefined, undefined, undefined, {
      observed: true,
      change: { kind: 'branch' },
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(branch).toHaveBeenCalledTimes(2);
    expect(comparisons).toHaveBeenCalledTimes(2);
    expect(stale('b')).toBeFalsy();
    expect(stale('b:branch:main')).toBe(true);
    expect(window.api.listWorkspaceFiles).not.toHaveBeenCalled();

    for (const type of ['create', 'delete'] as const) {
      await event('local', ['file'], undefined, projection.workingTree, undefined, undefined, {
        observed: false,
        change: { kind: 'files', events: [{ type, path: 'b' }] },
      });
    }
    await event('local', ['git-head'], undefined, undefined, undefined, undefined, {
      observed: true,
    });
    expect(window.api.listWorkspaceFiles).toHaveBeenCalledTimes(3);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(stale('b')).toBe(true);
    unmount();
  });

  it('projects the stale startup snapshot into the renderer status adapters', async () => {
    renderHook(() => useWorkspaceObservations());

    await waitFor(() => {
      expect(useWorkspaceObservationStore.getState().projections.get('ssh-ws')).toEqual(
        persistedProjection
      );
    });
    expect(useGitStatusStore.getState().getStatus('ssh-ws')).toMatchObject({
      status: {
        currentBranch: 'feature/remote',
        mainBranch: 'release',
        defaultBranch: 'main',
        aheadTargetBranch: 2,
      },
      isLoading: false,
    });
    expect(
      useFileListStore
        .getState()
        .getDiff('ssh://ssh-dev/home/dev/worktree', undefined, false, 'ssh-ws')
    ).toEqual({
      data: persistedProjection.workingTree,
      isLoading: false,
      hasFullDiff: false,
    });
  });

  it("keeps the SSH host clone's target counts out of the project's sync status", async () => {
    // The host's clone lags origin after a push made locally, so it would read as ↓N there.
    useWorkspacesStore.setState((state) => ({
      workspaces: state.workspaces.map((workspace) => ({ ...workspace, projectId: 'project-1' })),
    }));
    window.api.getWorkspaceObservations = vi.fn(async () => [
      {
        ...persistedProjection,
        branch: { ...persistedProjection.branch, targetBranchBehindRemote: 3 },
      },
    ]);

    renderHook(() => useWorkspaceObservations());

    await waitFor(() => {
      expect(useGitStatusStore.getState().getStatus('ssh-ws')?.status).toMatchObject({
        targetBranchBehindRemote: 3,
      });
    });
    expect(useProjectSyncStatusStore.getState().statuses.get('project-1')).toBeUndefined();
  });

  it('leaves SSH file diffs to the worktree change that names the changed files', async () => {
    const content = {
      path: 'src/app.ts',
      oldContent: 'old',
      newContent: 'new',
      status: 'modified' as const,
      isBinary: false,
    };
    useFileListStore.setState({
      fileDiffCache: new Map([['workspace:ssh-ws:src/app.ts', { content, isLoading: false }]]),
    });

    renderHook(() => useWorkspaceObservations());

    await waitFor(() => {
      expect(useWorkspaceObservationStore.getState().projections.get('ssh-ws')).toBeDefined();
    });
    expect(
      useFileListStore.getState().fileDiffCache.get('workspace:ssh-ws:src/app.ts')?.isStale
    ).toBeFalsy();
  });
});
