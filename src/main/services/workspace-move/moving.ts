/**
 * Workspaces being moved to another machine now. A moving workspace stays stopped: work started in
 * it after its files were copied would go to the Trash with it.
 */
export const movingWorkspaceIds = new Set<string>();
