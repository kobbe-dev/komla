/** A lifecycle operation still owns the workspace. Its project must stay in place too. */
export class WorkspaceBusyError extends Error {
  constructor(workspaceId: string) {
    super(`Workspace ${workspaceId} is busy. Deletion cancelled. Try again when it finishes.`);
  }
}
