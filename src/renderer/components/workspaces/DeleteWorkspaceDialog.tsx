import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { readUnsavedWork, type UnsavedWork } from '@/lib/workspace-unsaved-work';
import { useFileListStore } from '@/stores/file-list.store';
import { useGitStatusStore } from '@/stores/git-status.store';
import { useProjectsStore } from '@/stores/projects.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';

import { countUnpushedBranchCommits } from '../../../shared/lib/workspace-branch-status';
import { getWorkspaceDisplayTitle } from '../../../shared/lib/workspace-title';
import { canDeleteWorkspaceBranch, isSshWorkspace } from '../../../shared/types/workspace';

import type { Workspace } from '@/types';

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** What to say about work that would be lost, and about work Komla couldn't check for. */
function getDeleteWorkspaceWarnings(
  { uncommittedFiles, unpushedCommits }: Partial<UnsavedWork>,
  deletesBranch: boolean
) {
  const warnings: string[] = [];
  if (uncommittedFiles === undefined) {
    warnings.push("Komla couldn't check for uncommitted changes.");
  } else if (uncommittedFiles > 0) {
    warnings.push(
      `Uncommitted changes in ${pluralize(uncommittedFiles, 'file', 'files')} will be lost.`
    );
  }
  if (deletesBranch && unpushedCommits === undefined) {
    warnings.push("Komla couldn't check for unpushed commits.");
  } else if (deletesBranch && unpushedCommits) {
    warnings.push(
      `${pluralize(unpushedCommits, 'unpushed commit', 'unpushed commits')} will be lost with the branch.`
    );
  }
  return warnings;
}

function getDeleteWorkspaceDescription(workspace: Workspace, displayTitle: string): string {
  if (workspace.scratch) {
    return `Delete scratch workspace "${displayTitle}"? Its folder and everything in it will be deleted too.`;
  }
  if (!workspace.isWorktree) {
    return `Delete workspace "${displayTitle}"? The directory will NOT be deleted.`;
  }
  const remoteWorkspace = isSshWorkspace(workspace);
  const branchSuffix = workspace.branchName ? ` on branch "${workspace.branchName}"` : '';
  const worktreeLabel = remoteWorkspace ? 'remote git worktree and its local copy' : 'git worktree';
  return `Delete workspace "${displayTitle}"${branchSuffix}? This will also remove the ${worktreeLabel}.`;
}

interface DeleteWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: Workspace;
}

/**
 * Deletes a workspace for good once the user confirms, saying what they'd lose, wherever the
 * workspace is listed.
 */
export function DeleteWorkspaceDialog({
  open,
  onOpenChange,
  workspace,
}: DeleteWorkspaceDialogProps) {
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          // Delete is focused for fast cleanup; any warning stays visible above it.
          deleteButtonRef.current?.focus();
        }}
      >
        <DeleteWorkspaceForm
          workspace={workspace}
          deleteButtonRef={deleteButtonRef}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/** How long Delete waits for git, which on an SSH host that hangs could take minutes. */
const CHECK_WAIT_MS = 5_000;

/** One part of the unsaved work, asked of git once, when the dialog opens. */
function useUnsavedWorkPart(workspace: Workspace, part: keyof UnsavedWork, lastSeen?: number) {
  const [answer, setAnswer] = useState<number>();
  const [waiting, setWaiting] = useState(workspace.isWorktree);
  const opened = useRef(workspace);

  useEffect(() => {
    if (!opened.current.isWorktree) return;
    let closed = false;
    const stopWaiting = () => {
      if (!closed) setWaiting(false);
    };
    const timer = setTimeout(stopWaiting, CHECK_WAIT_MS);
    readUnsavedWork[part](opened.current)
      .then((count) => {
        if (!closed) setAnswer(count);
      })
      // It can't be told, as while an SSH host is away.
      .catch(() => {})
      .finally(stopWaiting);
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [part]);

  if (!workspace.isWorktree) return { count: 0, checking: false };
  // The larger, so that neither an old look, nor work done since git answered, nor a git that
  // failed quietly makes the workspace look safe to delete.
  const count =
    answer === undefined || lastSeen === undefined
      ? (answer ?? lastSeen)
      : Math.max(answer, lastSeen);
  return { count, checking: waiting && count === undefined };
}

/**
 * What deleting the workspace would lose, by git and by what Komla last saw. A part neither knows
 * is undefined; `checking` while git may still tell it.
 */
function useUnsavedWork(workspace: Workspace): Partial<UnsavedWork> & { checking: boolean } {
  const lastSeenFiles = useFileListStore((state) => {
    const diff = state.getDiff(
      workspace.workingDirectory,
      undefined,
      false,
      isSshWorkspace(workspace) ? workspace.id : undefined
    );
    return diff?.isPlaceholder ? undefined : diff?.data.files.length;
  });
  const lastSeenCommits = useGitStatusStore((state) => {
    const seen = state.statusMap.get(workspace.id);
    // A status that was never fetched holds only zeros.
    return seen?.lastFetched ? countUnpushedBranchCommits(seen.status) : undefined;
  });
  const files = useUnsavedWorkPart(workspace, 'uncommittedFiles', lastSeenFiles);
  const commits = useUnsavedWorkPart(workspace, 'unpushedCommits', lastSeenCommits);
  return {
    uncommittedFiles: files.count,
    unpushedCommits: commits.count,
    checking: files.checking || commits.checking,
  };
}

/** Mounted only while the dialog is open, so idle lists skip its subscriptions. */
function DeleteWorkspaceForm({
  workspace,
  deleteButtonRef,
  onClose,
}: {
  workspace: Workspace;
  deleteButtonRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const branchSwitchId = useId();
  const deleteWorkspace = useWorkspacesStore((state) => state.deleteWorkspace);
  const gitStatus = useGitStatusStore((state) => state.statusMap.get(workspace.id)?.status);
  const projectBaseBranch = useProjectsStore((state) =>
    workspace.projectId
      ? state.projects.find((project) => project.id === workspace.projectId)?.baseBranch
      : undefined
  );
  // On by default: most clean up the branch along with its worktree.
  const [deleteBranchChecked, setDeleteBranchChecked] = useState(true);
  const canDeleteBranch = !!canDeleteWorkspaceBranch(workspace, projectBaseBranch);
  const deletesBranch = canDeleteBranch && deleteBranchChecked;
  const { checking, ...unsavedWork } = useUnsavedWork(workspace);
  const warnings = checking ? [] : getDeleteWorkspaceWarnings(unsavedWork, deletesBranch);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Delete Workspace Permanently</DialogTitle>
        <DialogDescription>
          {getDeleteWorkspaceDescription(workspace, getWorkspaceDisplayTitle(workspace))}
        </DialogDescription>
      </DialogHeader>
      {checking && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="xs" />
          Checking for uncommitted changes and unpushed commits…
        </p>
      )}
      {warnings.length > 0 && (
        <Callout tone="warning">
          <div className="space-y-0.5">
            {warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        </Callout>
      )}
      {canDeleteBranch && (
        <div className="flex items-center justify-between py-2">
          <div className="flex flex-col gap-0.5">
            <label htmlFor={branchSwitchId} className="text-sm">
              {isSshWorkspace(workspace)
                ? `Also delete branch "${workspace.branchName}" on remote host`
                : `Also delete local branch "${workspace.branchName}"`}
            </label>
            {gitStatus?.hasRemote && (
              <span className="text-xs text-muted-foreground">
                The upstream branch will not be deleted
              </span>
            )}
          </div>
          <Switch
            id={branchSwitchId}
            checked={deleteBranchChecked}
            onCheckedChange={setDeleteBranchChecked}
          />
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          ref={deleteButtonRef}
          variant="destructive"
          // Not `disabled`, which would drop the focus it opens with.
          aria-disabled={checking}
          className="aria-disabled:opacity-50"
          onClick={() => {
            if (checking) return;
            onClose();
            void deleteWorkspace(workspace.id, true, deletesBranch);
          }}
        >
          Delete
        </Button>
      </DialogFooter>
    </>
  );
}
