import { ArrowSquareOut, Desktop, HardDrives } from '@phosphor-icons/react';
import React, { useEffect } from 'react';

import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import { useSshHostsStore } from '@/stores/ssh-hosts.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';
import { isSshWorkspace } from '@/types';

import { isProvisioning } from '../../../shared/lib/workspace-provision-state';

import type { Workspace } from '@/types';

/** Whether the workspace is one a move can carry: a branch of a Git project, or a scratch one. */
export function canContinueElsewhere(workspace: Workspace): boolean {
  return (
    workspace.status === 'active' &&
    (!!workspace.scratch ||
      (workspace.isWorktree && !!workspace.branchName && !!workspace.projectId)) &&
    !isProvisioning(workspace)
  );
}

/**
 * Continue on another machine: this computer and each SSH host but the one the workspace is on.
 * The workspace moves there with its branch and uncommitted changes, or a scratch one with its
 * files, and its agent's conversation.
 */
export function ContinueOnMachineSubmenu({ workspace }: { workspace: Workspace }) {
  const hosts = useSshHostsStore((state) => state.hosts);
  const hasLoaded = useSshHostsStore((state) => state.hasLoaded);
  const moveWorkspace = useWorkspacesStore((state) => state.moveWorkspace);
  useEffect(() => {
    if (!hasLoaded) void useSshHostsStore.getState().loadHosts();
  }, [hasLoaded]);

  if (!canContinueElsewhere(workspace)) return null;
  const currentHostId = isSshWorkspace(workspace) ? workspace.backend.hostId : undefined;
  const otherHosts = hosts.filter((host) => host.id !== currentHostId && !host.setupPending);
  const showsThisComputer = currentHostId !== undefined;
  if (!showsThisComputer && otherHosts.length === 0) return null;

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>
        <ArrowSquareOut />
        Continue on Another Machine
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        {showsThisComputer && (
          <ContextMenuItem onClick={() => void moveWorkspace(workspace.id, { kind: 'local' })}>
            <Desktop />
            This Computer
          </ContextMenuItem>
        )}
        {otherHosts.map((host) => (
          <ContextMenuItem
            key={host.id}
            onClick={() => void moveWorkspace(workspace.id, { kind: 'ssh', hostId: host.id })}
          >
            <HardDrives />
            {host.name || host.hostname}
          </ContextMenuItem>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
