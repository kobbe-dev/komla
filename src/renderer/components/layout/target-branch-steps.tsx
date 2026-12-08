import { GitFork, GitMerge, GitPullRequest, Sparkle, Terminal } from '@phosphor-icons/react';
import React, { useLayoutEffect, useState } from 'react';
import { create } from 'zustand';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { useActionLauncher } from '@/hooks/useActionLauncher';
import { findActionForProject } from '@/lib/action-visibility';
import { cn } from '@/lib/utils';
import { useWorkspaceExceptTitles } from '@/lib/workspace-except-titles';
import { useActionsStore } from '@/stores/actions.store';
import { useConfigStore } from '@/stores/config.store';
import { useGitProgressStore } from '@/stores/git-progress.store';
import { useGitStatusStore } from '@/stores/git-status.store';
import { useProjectSyncStatusStore } from '@/stores/project-sync-status.store';
import { useProjectsStore } from '@/stores/projects.store';
import { useToastStore } from '@/stores/toast.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';
import { isSshWorkspace, resolveWorkspaceTargetBranch } from '@/types';
import { pushWithAutoRecover } from '@/utils/push-with-recover';
import { addRebaseFailureToast } from '@/utils/rebase-abort';

import {
  resolveActionId,
  resolveAheadAction,
  resolveBehindAction,
  resolveRemoteWriteAction,
} from '../../../shared/lib/ahead-action';
import { withGitDefaults } from '../../../shared/lib/project-git-defaults';

/** How many target branch menus are on screen; while none is, the branch menu offers their steps. */
const useTargetMenusShown = create<{ count: number }>(() => ({ count: 0 }));

/** Rendered by a target branch menu that shows, so the branch menu leaves the steps to it. */
export function TargetMenuShown() {
  // Before paint, so the branch button never shows the counts for a frame first.
  useLayoutEffect(() => {
    useTargetMenusShown.setState((s) => ({ count: s.count + 1 }));
    return () => useTargetMenusShown.setState((s) => ({ count: s.count - 1 }));
  }, []);
  return null;
}

/** Whether a target branch menu shows the branch's ↑/↓ and next steps. */
export function useTargetMenuShown(): boolean {
  return useTargetMenusShown((s) => s.count > 0);
}

/** Whether a push of the target branch is running in `repoPath`, from any menu. */
export function useTargetPushRunning(repoPath: string | undefined): boolean {
  return useGitProgressStore((s) =>
    [...s.operations.values()].some(
      (op) =>
        op.repoPath === repoPath &&
        // The sidebar's push after a fast-forward too
        (op.id.startsWith(`${TARGET_PUSH_PREFIX}-`) ||
          op.id.startsWith(`auto-${TARGET_PUSH_PREFIX}-`))
    )
  );
}

/** Operation ids of pushes of the target branch start with this. */
export const TARGET_PUSH_PREFIX = 'push-main';

/**
 * The active workspace's branch against its target: how far apart they are, and the merges,
 * rebases, fast-forwards and PRs that close the gap, with the dialogs those can open. The branch
 * menu and the target branch menu each use their own.
 */
export function useTargetBranchSteps() {
  const activeWorkspace = useWorkspacesStore(
    useWorkspaceExceptTitles((s) => s.workspaces.find((w) => w.id === s.selectedWorkspaceId))
  );
  const projects = useProjectsStore((s) => s.projects);
  const config = useConfigStore((s) => s.config);
  const gitStatus = useGitStatusStore((s) =>
    activeWorkspace ? s.statusMap.get(activeWorkspace.id)?.status : undefined
  );
  const invalidateStatus = useGitStatusStore((s) => s.invalidateStatus);
  const fetchStatus = useGitStatusStore((s) => s.fetchStatus);
  const fetchStatusIfStale = useGitStatusStore((s) => s.fetchStatusIfStale);
  const refreshProjectSyncStatus = useProjectSyncStatusStore((s) => s.refreshStatus);
  const addToast = useToastStore((s) => s.addToast);
  const startOperation = useGitProgressStore((s) => s.startOperation);
  const endOperation = useGitProgressStore((s) => s.endOperation);

  // Read from the operations running in the workspace, so no menu starts one while another runs
  const runningKinds = useGitProgressStore((s) =>
    [...s.operations.values()]
      // Not the target menu's merge of origin into the target, which leaves this branch alone
      .filter(
        (op) =>
          op.repoPath === activeWorkspace?.workingDirectory &&
          !op.id.startsWith('merge-main-remote-')
      )
      .map((op) => op.operation)
      .sort()
      .join(' ')
  ).split(' ');
  const isRebasing = runningKinds.includes('rebase');
  const isMerging = runningKinds.includes('merge');
  const isFastForwarding = runningKinds.includes('fast-forward');
  const [publishPrDialogOpen, setPublishPrDialogOpen] = useState(false);
  const [publishingForPr, setPublishingForPr] = useState(false);
  // Stash & retry for a merge or rebase that uncommitted changes blocked
  const [stashDialog, setStashDialog] = useState<{
    open: boolean;
    operation: 'merge' | 'rebase';
    branchName: string;
  }>({ open: false, operation: 'rebase', branchName: '' });
  const { runAction, actionInputDialog } = useActionLauncher(activeWorkspace?.id);

  const projectCandidate = activeWorkspace?.projectId
    ? projects.find((p) => p.id === activeWorkspace.projectId)
    : undefined;
  const project =
    projectCandidate?.kind === 'directory'
      ? undefined
      : projectCandidate &&
        withGitDefaults(projectCandidate, config?.gitDefaults, {
          hasOriginRemote: gitStatus?.hasOriginRemote,
        });
  const isRemoteWorkspace = activeWorkspace ? isSshWorkspace(activeWorkspace) : false;
  const targetBranch =
    resolveWorkspaceTargetBranch(activeWorkspace, project?.baseBranch, gitStatus?.mainBranch) ||
    'main';
  const hasRemote = gitStatus?.hasRemote ?? false;
  const hasOriginRemote = gitStatus?.hasOriginRemote ?? false;
  const remoteDefaultBranch = gitStatus?.remoteDefaultBranch;
  const isOnTargetBranch = activeWorkspace?.branchName === targetBranch;
  // A paused rebase leaves HEAD on a partly rebased commit, so nothing is sent to or taken from
  // the target until it ends.
  const rebaseInProgress = gitStatus?.rebaseInProgress ?? false;
  const offered = !!activeWorkspace?.isWorktree && !rebaseInProgress && !isOnTargetBranch;
  const behind = gitStatus?.behindTargetBranch ?? 0;
  const ahead = gitStatus?.aheadTargetBranch ?? 0;
  const behindAction = resolveBehindAction({ project, hasRemote });
  const aheadAction = resolveAheadAction({
    project,
    targetBranch,
    remoteDefaultBranch,
    hasOriginRemote,
  });
  const targetBranchWriteAction = resolveRemoteWriteAction({
    hasOriginRemote,
    hasRemote: gitStatus?.targetBranchHasRemote ?? false,
  });

  const refreshStatus = async (): Promise<void> => {
    if (!activeWorkspace) return;
    invalidateStatus(activeWorkspace.id);
    await fetchStatus(
      activeWorkspace.id,
      activeWorkspace.workingDirectory,
      activeWorkspace.projectId
    );
  };

  const rebase = async (
    branchName: string,
    onTarget: boolean,
    options?: { stash?: boolean }
  ): Promise<void> => {
    if (!activeWorkspace) return;

    const operationId = `rebase-${activeWorkspace.id}-${Date.now()}`;
    startOperation(operationId, 'rebase', activeWorkspace.workingDirectory);
    try {
      const { workingDirectory } = activeWorkspace;
      const result = isRemoteWorkspace
        ? await window.api.rebaseWorkspaceOnBranch(activeWorkspace.id, branchName, options)
        : onTarget
          ? await window.api.rebaseOnTargetBranch(workingDirectory, options)
          : await window.api.rebaseOnBranch(workingDirectory, branchName, options);
      if (result.outcome.kind === 'uncommitted-changes') {
        setStashDialog({ open: true, operation: 'rebase', branchName });
        return;
      }
      await refreshStatus();
      if (!result.success) addRebaseFailureToast(result.message, activeWorkspace);
    } catch (error) {
      addToast((error as Error).message, 'error');
    } finally {
      endOperation(operationId);
    }
  };
  const rebaseOnTarget = (options?: { stash?: boolean }) => rebase(targetBranch, true, options);
  const rebaseOn = (branchName: string, options?: { stash?: boolean }) =>
    rebase(branchName, false, options);

  const mergeFrom = async (branchName: string, options?: { stash?: boolean }) => {
    if (!activeWorkspace) return;

    const operationId = `merge-${activeWorkspace.id}-${Date.now()}`;
    startOperation(operationId, 'merge', activeWorkspace.workingDirectory);
    try {
      const result = isRemoteWorkspace
        ? await window.api.mergeWorkspaceFrom(activeWorkspace.id, branchName, options)
        : await window.api.mergeFrom(activeWorkspace.workingDirectory, branchName, options);
      if (result.outcome.kind === 'uncommitted-changes') {
        setStashDialog({ open: true, operation: 'merge', branchName });
        return;
      }
      if (!result.success) addToast(result.message, 'error');
      await refreshStatus();
    } catch (error) {
      addToast((error as Error).message, 'error');
    } finally {
      endOperation(operationId);
    }
  };

  const pushTargetBranch = async () => {
    if (!activeWorkspace) return;

    const result = await pushWithAutoRecover({
      workingDir: activeWorkspace.workingDirectory,
      operationPrefix: TARGET_PUSH_PREFIX,
      workspaceKey: activeWorkspace.id,
      pushFn: isRemoteWorkspace
        ? () => window.api.pushWorkspaceTargetBranch(activeWorkspace.id)
        : window.api.pushTargetBranch,
      pullFn: isRemoteWorkspace
        ? () => window.api.pullWorkspaceTargetBranch(activeWorkspace.id)
        : window.api.pullTargetBranch,
      recoverySuccessMessage: `Pulled and pushed ${targetBranch}`,
      startOperation,
      endOperation,
      addToast,
    });
    await refreshStatus();
    if (result.success && project) {
      await refreshProjectSyncStatus(project.id, true);
    }
  };

  const fastForward = async () => {
    if (!activeWorkspace) return;

    const operationId = `merge-${activeWorkspace.id}-${Date.now()}`;
    startOperation(operationId, 'fast-forward', activeWorkspace.workingDirectory);
    try {
      const result = isRemoteWorkspace
        ? await window.api.mergeWorkspaceToTargetBranch(activeWorkspace.id)
        : await window.api.mergeToTargetBranch(activeWorkspace.workingDirectory);
      await refreshStatus();

      if (!result.success) {
        addToast(result.message, 'error');
      } else if (project?.autoPushAfterMerge !== false && targetBranchWriteAction !== 'none') {
        // The push confirms itself, so the fast-forward needs no toast of its own.
        void pushTargetBranch();
      } else {
        addToast(
          result.message,
          'success',
          targetBranchWriteAction === 'none'
            ? undefined
            : {
                action: {
                  label:
                    targetBranchWriteAction === 'publish' ? 'Publish branch' : 'Push to remote',
                  onClick: () => {
                    void pushTargetBranch();
                  },
                },
              }
        );
      }
    } catch (error) {
      addToast((error as Error).message, 'error');
    } finally {
      endOperation(operationId);
    }
  };

  const createPr = async () => {
    if (!activeWorkspace) return;

    try {
      // If the branch isn't published yet, show dialog to publish first
      if (!hasRemote) {
        setPublishPrDialogOpen(true);
        return;
      }

      const url = await window.api.getCreatePrUrl(activeWorkspace.workingDirectory);
      if (url) {
        await window.api.openExternal(url);
      } else {
        addToast('Could not determine PR URL', 'error');
      }
    } catch (error) {
      addToast((error as Error).message, 'error');
    }
  };

  const publishAndCreatePr = async () => {
    if (!activeWorkspace) return;
    setPublishingForPr(true);
    try {
      const pushResult = await window.api.push(activeWorkspace.workingDirectory);
      if (!pushResult.success) {
        addToast(pushResult.message, 'error');
        return;
      }
      invalidateStatus(activeWorkspace.id);
      void fetchStatusIfStale(
        activeWorkspace.id,
        activeWorkspace.workingDirectory,
        activeWorkspace.projectId
      );
      const url = await window.api.getCreatePrUrl(activeWorkspace.workingDirectory);
      if (url) {
        await window.api.openExternal(url);
      } else {
        addToast('Could not determine PR URL', 'error');
      }
      setPublishPrDialogOpen(false);
    } catch {
      addToast('Failed to publish branch', 'error');
    } finally {
      setPublishingForPr(false);
    }
  };

  // The ↑N Action, as the project resolves it
  const agentActionId = project
    ? resolveActionId({ project, targetBranch, remoteDefaultBranch })
    : undefined;
  const agentTemplate =
    project && agentActionId
      ? findActionForProject(useActionsStore.getState().actions, agentActionId, project.id)
      : undefined;
  const runAgentPrompt = () => {
    if (!activeWorkspace || !project || !agentActionId) return;
    if (!agentTemplate) {
      addToast('Quick command not available for this project', 'error');
      return;
    }
    // ↑N runs its Action in front, without making it the run button's.
    runAction(agentTemplate, { kind: 'tab', setsDefault: false, front: true });
  };

  const stashAndRetry = async () => {
    const { operation, branchName } = stashDialog;
    setStashDialog((prev) => ({ ...prev, open: false }));
    if (operation === 'merge') await mergeFrom(branchName, { stash: true });
    else if (branchName === targetBranch) await rebaseOnTarget({ stash: true });
    else await rebaseOn(branchName, { stash: true });
  };

  const dialogs = (
    <>
      {actionInputDialog}
      <Dialog
        open={publishPrDialogOpen}
        onOpenChange={(open) => !open && setPublishPrDialogOpen(false)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Branch not published</DialogTitle>
            <DialogDescription>Publish it to origin to open its PR.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setPublishPrDialogOpen(false)}
              disabled={publishingForPr}
            >
              Cancel
            </Button>
            <Button onClick={publishAndCreatePr} disabled={publishingForPr}>
              {publishingForPr ? 'Publishing…' : 'Publish & create PR'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={stashDialog.open}
        onOpenChange={(open) => !open && setStashDialog((prev) => ({ ...prev, open: false }))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Uncommitted changes</DialogTitle>
            <DialogDescription>
              This branch has uncommitted changes. Stash them,{' '}
              {stashDialog.operation === 'rebase' ? 'rebase on' : 'merge from'}{' '}
              {stashDialog.branchName}, then re-apply?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setStashDialog((prev) => ({ ...prev, open: false }))}
            >
              Cancel
            </Button>
            <Button onClick={stashAndRetry}>
              Stash, {stashDialog.operation === 'rebase' ? 'rebase' : 'merge'} & unstash
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  return {
    targetBranch,
    /** Whether merging, rebasing and sending to the target are offered now. */
    offered,
    ahead,
    behind,
    behindAction,
    aheadAction,
    isRemoteWorkspace,
    hasRemote,
    isRebasing,
    isMerging,
    isFastForwarding,
    rebaseOnTarget,
    rebaseOn,
    mergeFrom,
    fastForward,
    createPr,
    runAgentPrompt,
    /** The ↑N Action's menu item, or null where the project has none. */
    agentPromptItem: agentTemplate && (
      <AheadAgentPromptItem template={agentTemplate} ahead={ahead} onClick={runAgentPrompt} />
    ),
    dialogs,
  };
}

export type TargetBranchSteps = ReturnType<typeof useTargetBranchSteps>;

function AheadAgentPromptItem({
  template,
  ahead,
  onClick,
}: {
  template: { type?: string; title: string };
  ahead: number;
  onClick: () => void;
}) {
  return (
    <DropdownMenuItem onClick={onClick}>
      {template.type === 'command' ? <Terminal /> : <Sparkle />}
      <span>{template.title}</span>
      <span className="ml-auto text-xs text-ahead">↑{ahead}</span>
    </DropdownMenuItem>
  );
}

/** Whether the branch and its target are apart, with a step offered to bring them together. */
export function hasTargetNextSteps(steps: TargetBranchSteps): boolean {
  if (!steps.offered) return false;
  if (steps.behind > 0) return true;
  if (steps.ahead === 0) return false;
  const { aheadAction, isRemoteWorkspace } = steps;
  return (
    aheadAction === 'merge' ||
    (aheadAction === 'pr' && !isRemoteWorkspace) ||
    // An SSH workspace offers Fast-forward whatever the action
    isRemoteWorkspace ||
    (aheadAction === 'agent-prompt' && !!steps.agentPromptItem)
  );
}

/**
 * The next step against the target: catch up with it (the project's choice of rebase or merge),
 * then send to it. The step to take now is in bold.
 */
export function TargetNextStepItems({ steps }: { steps: TargetBranchSteps }) {
  const { targetBranch, behind, ahead, behindAction, aheadAction, isRemoteWorkspace, hasRemote } =
    steps;
  if (!hasTargetNextSteps(steps)) return null;
  const sendIsNext = behind === 0;
  const UpdateIcon = behindAction === 'rebase' ? GitFork : GitMerge;
  return (
    <>
      {behind > 0 && (
        <DropdownMenuItem
          onClick={() =>
            void (behindAction === 'rebase'
              ? steps.rebaseOnTarget()
              : steps.mergeFrom(targetBranch))
          }
          disabled={steps.isRebasing || steps.isMerging}
          className="font-medium"
        >
          {steps.isRebasing || steps.isMerging ? (
            <Spinner />
          ) : (
            <UpdateIcon className="text-behind" />
          )}
          <span>
            {behindAction === 'rebase' ? `Rebase on ${targetBranch}` : `Merge ${targetBranch}`}
          </span>
          <span className="ml-auto text-xs font-normal text-behind">↓{behind}</span>
        </DropdownMenuItem>
      )}
      {ahead > 0 && (aheadAction === 'merge' || isRemoteWorkspace) && (
        <DropdownMenuItem
          onClick={() => void steps.fastForward()}
          disabled={steps.isFastForwarding || !sendIsNext}
          className={cn(sendIsNext && 'font-medium')}
        >
          {steps.isFastForwarding ? <Spinner /> : <GitMerge className="text-ahead" />}
          <span className="flex min-w-0 flex-col">
            <span>Fast-forward {targetBranch}</span>
            {!sendIsNext && (
              <span className="text-xs font-normal text-muted-foreground">
                Update from {targetBranch} first (↓{behind})
              </span>
            )}
          </span>
          <span className="ml-auto text-xs font-normal text-ahead">↑{ahead}</span>
        </DropdownMenuItem>
      )}
      {!isRemoteWorkspace && ahead > 0 && aheadAction === 'pr' && (
        <DropdownMenuItem
          onClick={() => void steps.createPr()}
          className={cn(sendIsNext && 'font-medium')}
        >
          <GitPullRequest className="text-ahead" />
          <span>{hasRemote ? 'Create PR' : 'Publish & create PR'}</span>
          <span className="ml-auto text-xs font-normal text-ahead">↑{ahead}</span>
        </DropdownMenuItem>
      )}
      {ahead > 0 && (aheadAction === 'agent-prompt' || isRemoteWorkspace) && steps.agentPromptItem}
    </>
  );
}
