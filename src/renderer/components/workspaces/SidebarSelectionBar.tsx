import { Square, Trash, X, XCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { IconButton } from '@/components/ui/icon-button';
import { useWorkspacesStore } from '@/stores/workspaces.store';
import { canStop } from '@/types';

import { BulkDeleteDialog } from './BulkDeleteDialog';
import { BulkTrashDialog, needsBulkTrashConfirmation } from './BulkTrashDialog';

/**
 * Bulk-action bar at the bottom of the sidebar while selection mode is active: shows the
 * selection count alongside one-click Stop, Move to Trash, Delete Permanently, and Exit controls.
 */
export function SidebarSelectionBar() {
  const {
    workspaces,
    selectedWorkspaceIds,
    exitSelectionMode,
    stopSelectedWorkspaces,
    trashSelectedWorkspaces,
    deleteSelectedWorkspaces,
  } = useWorkspacesStore(
    useShallow((s) => ({
      workspaces: s.workspaces,
      selectedWorkspaceIds: s.selectedWorkspaceIds,
      exitSelectionMode: s.exitSelectionMode,
      stopSelectedWorkspaces: s.stopSelectedWorkspaces,
      trashSelectedWorkspaces: s.trashSelectedWorkspaces,
      deleteSelectedWorkspaces: s.deleteSelectedWorkspaces,
    }))
  );

  const [bulkTrashDialogOpen, setBulkTrashDialogOpen] = useState(false);
  const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);

  const selectedWorkspaces = workspaces.filter((w) => selectedWorkspaceIds.has(w.id));
  const runningCount = selectedWorkspaces.filter(canStop).length;
  const trashableWorkspaces = selectedWorkspaces.filter((w) => w.status !== 'trashed');

  return (
    <>
      <div
        data-testid="sidebar-selection-bar"
        className="flex items-center justify-between gap-1 border-t border-border/20 px-2 py-1 text-xs"
      >
        <span className="min-w-0 truncate pl-0.5 font-medium tabular-nums">
          {selectedWorkspaceIds.size} selected
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            label="Stop"
            size="xs"
            disabled={runningCount === 0}
            onClick={() => void stopSelectedWorkspaces()}
          >
            <Square className="size-3.5" />
          </IconButton>
          <IconButton
            label="Move to Trash"
            size="xs"
            disabled={trashableWorkspaces.length === 0}
            onClick={() => {
              if (needsBulkTrashConfirmation(trashableWorkspaces.length)) {
                setBulkTrashDialogOpen(true);
              } else {
                void trashSelectedWorkspaces();
              }
            }}
          >
            <Trash className="size-3.5" />
          </IconButton>
          <IconButton
            label="Delete Permanently"
            size="xs"
            className="text-error hover:text-error"
            disabled={selectedWorkspaces.length === 0}
            onClick={() => setBulkDeleteDialogOpen(true)}
          >
            <XCircle className="size-3.5" />
          </IconButton>
          <IconButton label="Exit selection" size="xs" onClick={exitSelectionMode}>
            <X className="size-3.5" />
          </IconButton>
        </div>
      </div>

      <BulkTrashDialog
        open={bulkTrashDialogOpen}
        onOpenChange={setBulkTrashDialogOpen}
        workspaces={trashableWorkspaces}
        onConfirm={() => void trashSelectedWorkspaces()}
      />
      <BulkDeleteDialog
        open={bulkDeleteDialogOpen}
        onOpenChange={setBulkDeleteDialogOpen}
        workspaces={selectedWorkspaces}
        onConfirm={(deleteBranch) => void deleteSelectedWorkspaces(true, deleteBranch)}
      />
    </>
  );
}
