import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { saveWorkspaceTitle } from '@/lib/workspace-title-actions';

import { getWorkspaceDisplayTitle } from '../../../shared/lib/workspace-title';

import type { Workspace } from '@/types';

interface RenameWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: Workspace;
}

/** Sets the workspace's static title, or resets it, wherever the workspace is listed. */
export function RenameWorkspaceDialog({
  open,
  onOpenChange,
  workspace,
}: RenameWorkspaceDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <RenameWorkspaceForm workspace={workspace} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted only while the dialog is open, so it starts from the title shown then. */
function RenameWorkspaceForm({
  workspace,
  onClose,
}: {
  workspace: Workspace;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(() => getWorkspaceDisplayTitle(workspace));
  const inputRef = useRef<HTMLInputElement>(null);
  const hasCustomName = !!workspace.customName;

  useEffect(() => {
    // After the dialog has moved focus into it.
    const timer = setTimeout(() => inputRef.current?.select(), 0);
    return () => clearTimeout(timer);
  }, []);

  const save = async () => {
    if (title.trim() || hasCustomName) await saveWorkspaceTitle(workspace.id, title);
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Set Static Title</DialogTitle>
        <DialogDescription>
          Enter a static title for this workspace. It will be displayed instead of the terminal
          title.
          {hasCustomName && ' Leave it empty to reset the title and its prompt history.'}
        </DialogDescription>
      </DialogHeader>
      <Input
        ref={inputRef}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
        }}
        placeholder="Custom workspace name"
        autoFocus
      />
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={() => void save()}>
          {hasCustomName && !title.trim() ? 'Reset' : 'Save'}
        </Button>
      </DialogFooter>
    </>
  );
}
