/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { addToast, branchPickerProps, branchCleanupProps } = vi.hoisted(() => ({
  addToast: vi.fn(),
  branchPickerProps: vi.fn(),
  branchCleanupProps: vi.fn(),
}));

vi.mock('../../../../src/renderer/components/workspaces/file-viewer/CommitComposer', () => ({
  CommitComposer: () => null,
}));
vi.mock('../../../../src/renderer/components/layout/BranchActionPicker', () => ({
  BranchActionPicker: (props: unknown) => {
    branchPickerProps(props);
    return null;
  },
}));
vi.mock('../../../../src/renderer/components/layout/PublishRepoDialog', () => ({
  PublishRepoDialog: () => null,
}));
vi.mock('../../../../src/renderer/components/projects/BranchCleanupDialog', () => ({
  BranchCleanupDialog: (props: unknown) => {
    branchCleanupProps(props);
    return null;
  },
}));
vi.mock('../../../../src/renderer/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: React.PropsWithChildren) => <>{children}</>,
  DropdownMenuItem: ({
    children,
    disabled,
    onClick,
  }: React.PropsWithChildren<{ disabled?: boolean; onClick?: () => void }>) => (
    <button role="menuitem" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuLabel: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuSub: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
}));
vi.mock('../../../../src/renderer/components/ui/tooltip', () => ({
  Tooltip: ({ children }: React.PropsWithChildren) => <>{children}</>,
  TooltipTrigger: ({ children }: React.PropsWithChildren) => <>{children}</>,
  TooltipContent: ({ children }: React.PropsWithChildren) => (
    <div data-testid="tooltip">{children}</div>
  ),
}));

const state = {
  aheadTargetAction: 'merge' as string | undefined,
  projectId: 'project-1' as string | null,
  backend: undefined as object | undefined,
  behindTargetBranch: 0,
  aheadTargetBranch: 0,
  hasOriginRemote: false,
  hasRemote: false,
  unpushedCommits: 0,
  behindRemote: 0,
  autoPushAfterMerge: undefined as boolean | undefined,
};

vi.mock('../../../../src/renderer/stores/projects.store', () => ({
  useProjectsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      projects: [
        {
          id: 'project-1',
          name: 'Project',
          repositoryPath: '/repo',
          kind: 'git',
          autoPushAfterMerge: state.autoPushAfterMerge,
          aheadTargetAction: state.aheadTargetAction,
        },
      ],
    }),
}));
vi.mock('../../../../src/renderer/stores/workspaces.store', () => ({
  useWorkspacesStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      selectedWorkspaceId: 'ws',
      workspaces: [
        {
          id: 'ws',
          branchName: 'feature',
          workingDirectory: '/worktrees/feature',
          projectId: state.projectId,
          backend: state.backend,
          isWorktree: true,
        },
      ],
      addTerminal: vi.fn(),
      updateWorkspace: vi.fn(),
    }),
}));
vi.mock('../../../../src/renderer/stores/git-status.store', () => ({
  useGitStatusStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      statusMap: {
        get: () => ({
          status: {
            behindTargetBranch: state.behindTargetBranch,
            aheadTargetBranch: state.aheadTargetBranch,
            mainBranch: 'develop',
            defaultBranch: 'main',
            hasRemote: state.hasRemote,
            hasOriginRemote: state.hasOriginRemote,
            unpushedCommits: state.unpushedCommits,
            behindRemote: state.behindRemote,
            currentBranch: 'feature',
            targetBranchHasRemote: false,
            targetBranchAheadRemote: 0,
            targetBranchBehindRemote: 0,
          },
        }),
      },
      invalidateStatus: vi.fn(),
      fetchStatus: vi.fn(),
      fetchStatusIfStale: vi.fn(),
    }),
}));
vi.mock('../../../../src/renderer/stores/toast.store', () => ({
  useToastStore: (selector: (state: Record<string, unknown>) => unknown) => selector({ addToast }),
}));
vi.mock('../../../../src/renderer/stores/config.store', () => ({
  useConfigStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ config: {}, updateConfig: vi.fn() }),
}));
vi.mock('../../../../src/renderer/stores/project-sync-status.store', () => ({
  useProjectSyncStatusStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ statuses: new Map(), refreshStatus: vi.fn() }),
}));
vi.mock('../../../../src/renderer/stores/file-viewer.store', () => ({
  useFileViewerStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({ requestFileViewerTransition: vi.fn() }),
    { getState: () => ({ setFileViewerDiffComparisonBranch: vi.fn() }) }
  ),
}));
vi.mock('../../../../src/renderer/stores/actions.store', () => ({
  useActionsStore: Object.assign(() => ({}), { getState: () => ({ actions: [] }) }),
}));

import {
  TargetMenuShown,
  TargetNextStepItems,
  useTargetBranchSteps,
} from '../../../../src/renderer/components/layout/target-branch-steps';
import { UnifiedMenu } from '../../../../src/renderer/components/layout/UnifiedMenu';
import { useGitProgressStore } from '../../../../src/renderer/stores/git-progress.store';

type PickerProps = { onFetch: () => Promise<void> };

/** The next step against the target, as the target branch menu leads with it. */
function NextSteps() {
  const steps = useTargetBranchSteps();
  return (
    <>
      <TargetNextStepItems steps={steps} />
      {steps.dialogs}
    </>
  );
}

describe('UnifiedMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useGitProgressStore.setState(useGitProgressStore.getInitialState(), true);
    state.projectId = 'project-1';
    state.backend = undefined;
    state.behindTargetBranch = 0;
    state.aheadTargetBranch = 0;
    state.hasOriginRemote = false;
    state.hasRemote = false;
    state.unpushedCommits = 0;
    state.behindRemote = 0;
    state.autoPushAfterMerge = undefined;
    state.aheadTargetAction = 'merge';
    window.api = {
      fetchProject: vi.fn().mockResolvedValue({ success: true, message: 'Fetched' }),
      fetchFromRemote: vi.fn().mockResolvedValue({ success: true, message: 'Fetched' }),
      listWorkspaceBranches: vi.fn().mockResolvedValue([]),
    } as unknown as typeof window.api;
  });

  it('marks the branch button as a menu with a caret and a tooltip', () => {
    render(<UnifiedMenu />);

    expect(screen.getByText('Branch actions')).toBeInTheDocument();
    const trigger = screen.getAllByTitle('feature')[0].closest('button');
    expect(trigger?.querySelectorAll('svg')).toHaveLength(2);
  });

  it("spells out the branch's counts against the target and origin in the tooltip", () => {
    state.hasOriginRemote = true;
    state.hasRemote = true;
    state.unpushedCommits = 2;
    state.aheadTargetBranch = 5;
    render(
      <>
        <UnifiedMenu />
        <TargetMenuShown />
      </>
    );

    expect(screen.getByTestId('tooltip')).toHaveTextContent(
      "Branch actions ↑ 5 commits develop doesn't have 2 commits not pushed to origin"
    );
  });

  it('counts against the target, with unpushed commits as a cloud without a number', () => {
    state.hasOriginRemote = true;
    state.hasRemote = true;
    state.unpushedCommits = 2;
    state.aheadTargetBranch = 5;
    render(
      <>
        <UnifiedMenu />
        <TargetMenuShown />
      </>
    );

    // The status bar's only numbers are ↑/↓ against the target; the cloud's count is read out.
    const trigger = screen.getAllByTitle('feature')[0].closest('button')!;
    expect(trigger).toHaveTextContent(/^feature↑52 not pushed$/);
    expect(trigger.querySelector('.sr-only')).toHaveTextContent('2 not pushed');
  });

  it('marks a branch that has diverged from origin with one cloud', () => {
    state.hasOriginRemote = true;
    state.hasRemote = true;
    state.unpushedCommits = 1;
    state.behindRemote = 3;
    render(<UnifiedMenu />);

    const trigger = screen.getAllByTitle('feature')[0].closest('button')!;
    expect(trigger.querySelector('.sr-only')).toHaveTextContent('1 not pushed, 3 to pull');
  });

  it('shows no cloud count for a branch not yet published to origin', () => {
    state.hasOriginRemote = true;
    state.aheadTargetBranch = 2;
    render(<UnifiedMenu />);

    const trigger = screen.getAllByTitle('feature')[0].closest('button')!;
    expect(trigger).not.toHaveTextContent('not pushed');
    expect(screen.getByTestId('tooltip')).not.toHaveTextContent('not pushed to origin');
  });

  it('tells what a running operation is doing in the tooltip', () => {
    useGitProgressStore.getState().startOperation('fetch-1', 'fetch', '/worktrees/feature');
    useGitProgressStore.getState().updateProgress('/worktrees/feature', 45, 'Receiving objects');
    render(<UnifiedMenu />);

    expect(screen.getByTestId('tooltip')).toHaveTextContent('Fetching…Receiving objects 45%');
    expect(screen.queryByText('Branch actions')).not.toBeInTheDocument();
  });

  it('explains why Fast-forward target is disabled while the branch is behind', () => {
    state.aheadTargetBranch = 2;
    state.behindTargetBranch = 3;
    render(<NextSteps />);

    const mergeItem = screen.getByRole('menuitem', { name: /Fast-forward develop/ });
    expect(mergeItem).toBeDisabled();
    expect(mergeItem).toHaveTextContent('Update from develop first (↓3)');
  });

  it('does not show the reason when Fast-forward target is available', () => {
    state.aheadTargetBranch = 2;
    render(<NextSteps />);

    const mergeItem = screen.getByRole('menuitem', { name: /Fast-forward develop/ });
    expect(mergeItem).toBeEnabled();
    expect(mergeItem).not.toHaveTextContent('first');
  });

  it('pushes the target after a fast-forward, when the project pushes after merging', async () => {
    state.aheadTargetBranch = 2;
    state.hasOriginRemote = true;
    const mergeToTargetBranch = vi
      .fn()
      .mockResolvedValue({ success: true, message: 'Fast-forwarded develop' });
    const pushTargetBranch = vi
      .fn()
      .mockResolvedValue({ success: true, message: 'Published develop to origin' });
    window.api = { ...window.api, mergeToTargetBranch, pushTargetBranch } as typeof window.api;
    render(<NextSteps />);

    fireEvent.click(screen.getByRole('menuitem', { name: /Fast-forward develop/ }));

    await waitFor(() => expect(pushTargetBranch).toHaveBeenCalledWith('/worktrees/feature'));
  });

  it('confirms a fast-forward and offers the push when the project does not push after merging', async () => {
    state.aheadTargetBranch = 2;
    state.hasOriginRemote = true;
    state.autoPushAfterMerge = false;
    const mergeToTargetBranch = vi
      .fn()
      .mockResolvedValue({ success: true, message: 'Fast-forwarded develop' });
    const pushTargetBranch = vi.fn();
    window.api = { ...window.api, mergeToTargetBranch, pushTargetBranch } as typeof window.api;
    render(<NextSteps />);

    fireEvent.click(screen.getByRole('menuitem', { name: /Fast-forward develop/ }));

    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith('Fast-forwarded develop', 'success', {
        action: expect.objectContaining({ label: 'Publish branch' }),
      })
    );
    expect(pushTargetBranch).not.toHaveBeenCalled();
  });

  it('confirms a fast-forward in a repo without origin, with nothing to push to', async () => {
    state.aheadTargetBranch = 2;
    const mergeToTargetBranch = vi
      .fn()
      .mockResolvedValue({ success: true, message: 'Fast-forwarded develop' });
    window.api = { ...window.api, mergeToTargetBranch } as typeof window.api;
    render(<NextSteps />);

    fireEvent.click(screen.getByRole('menuitem', { name: /Fast-forward develop/ }));

    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith('Fast-forwarded develop', 'success', undefined)
    );
  });

  it('holds back merging and rebasing in one menu while another runs one', () => {
    state.aheadTargetBranch = 2;
    state.behindTargetBranch = 3;
    useGitProgressStore.getState().startOperation('merge-1', 'merge', '/worktrees/feature');
    render(<NextSteps />);

    expect(screen.getByRole('menuitem', { name: /^(Merge|Rebase on) develop/ })).toBeDisabled();
  });

  it("doesn't hold back merging while the target merges from origin", () => {
    state.behindTargetBranch = 3;
    useGitProgressStore
      .getState()
      .startOperation('merge-main-remote-ws-1', 'merge', '/worktrees/feature');
    render(<NextSteps />);

    expect(screen.getByRole('menuitem', { name: /^(Merge|Rebase on) develop/ })).toBeEnabled();
  });

  it('offers no next step, and no stray separator, when ↑N does nothing', () => {
    state.aheadTargetAction = 'disabled';
    state.aheadTargetBranch = 2;
    render(<UnifiedMenu />);

    expect(screen.queryByRole('menuitem', { name: /Fast-forward|Create PR/ })).toBeNull();
    // The menu opens on the branch's own actions, with nothing above them.
    expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('Commit…');
    expect(document.querySelector('hr + hr')).toBeNull();
  });

  it('reports a failed fetch for a workspace without a project', async () => {
    state.projectId = null;
    vi.mocked(window.api.fetchFromRemote).mockResolvedValue({
      success: false,
      message: 'Could not reach origin',
    });
    render(<UnifiedMenu />);

    await (branchPickerProps.mock.lastCall![0] as PickerProps).onFetch();

    await waitFor(() => expect(addToast).toHaveBeenCalledWith('Could not reach origin', 'error'));
  });

  it('reports a fetch that throws', async () => {
    vi.mocked(window.api.fetchProject).mockRejectedValue(new Error('Network down'));
    render(<UnifiedMenu />);

    await (branchPickerProps.mock.lastCall![0] as PickerProps).onFetch();

    await waitFor(() =>
      expect(addToast).toHaveBeenCalledWith(expect.stringContaining('Network down'), 'error')
    );
  });

  it("opens the project's branch cleanup from the project section", () => {
    render(<UnifiedMenu />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Clean up branches…' }));

    expect(branchCleanupProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'project-1', hostId: null, open: true })
    );
  });

  it("opens branch cleanup for the host's clone in an SSH workspace", () => {
    state.backend = { kind: 'ssh', hostId: 'host-1', remoteDirectory: '/repo' };
    render(<UnifiedMenu />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Clean up branches…' }));

    expect(branchCleanupProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'project-1', hostId: 'host-1', open: true })
    );
  });
});
