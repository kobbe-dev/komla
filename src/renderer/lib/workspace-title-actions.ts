import { useToastStore } from '@/stores/toast.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';

/**
 * Gives a workspace the title the user typed. An empty one takes it off, with the prompts it was
 * generated from, so the workspace goes by its agent's title again.
 */
export async function saveWorkspaceTitle(workspaceId: string, title: string): Promise<void> {
  const { updateWorkspace } = useWorkspacesStore.getState();
  const customName = title.trim() || undefined;
  updateWorkspace(
    workspaceId,
    customName ? { customName } : { customName, promptSubmits: undefined }
  );
  const updated = await window.api.updateWorkspace(workspaceId, { customName });
  if (customName) return;
  updateWorkspace(workspaceId, {
    customName: updated.customName,
    customNameSource: updated.customNameSource,
    customNameGeneratedAt: updated.customNameGeneratedAt,
    promptSubmitsSinceCustomNameGeneration: updated.promptSubmitsSinceCustomNameGeneration,
    promptSubmits: updated.promptSubmits,
    autoNaming: updated.autoNaming,
  });
}

/** Has Komla write the workspace's title from its prompts, telling the user if it can't. */
export async function regenerateWorkspaceTitle(workspaceId: string): Promise<void> {
  try {
    const updated = await window.api.regenerateWorkspaceName(workspaceId);
    useWorkspacesStore.getState().updateWorkspace(workspaceId, updated);
  } catch (err) {
    useToastStore
      .getState()
      .addToast(err instanceof Error ? err.message : 'Failed to regenerate title', 'error');
  }
}
