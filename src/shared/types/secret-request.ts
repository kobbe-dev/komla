/**
 * A Secret request: an agent asking the user, through `komla secret ask`, for a value Komla writes
 * into a file in the workspace, so the value never passes through the agent's terminal or chat.
 */
export interface SecretRequest {
  id: string;
  workspaceId: string;
  /** The variable a dotenv file sets to the value; absent when the value is the whole file. */
  name?: string;
  /** The file Komla writes, relative to the workspace's folder. */
  file: string;
  /** Why the agent asks, in its own words. */
  reason?: string;
  /** The name of the tab the agent asks from, such as Claude. */
  asker?: string;
  /** The SSH host the file is written on, by its name; absent on this computer. */
  hostName?: string;
  /** Git would commit the file, so the user must agree to write it there. */
  notIgnored?: true;
  /** The workspace belongs to a project, which can keep the value for its new workspaces. */
  canKeep: boolean;
}

/** What the user answered a Secret request with in the workspace's callout. */
export type SecretRequestAnswer =
  /**
   * Write `value`. `keep` also keeps it in the project's Secret file for that file, so Workspace
   * Setup writes it in new workspaces.
   */
  | { kind: 'save'; value: string; keep: boolean }
  | { kind: 'dismiss' }
  /** The file isn't ignored by Git, and the user won't have it written there. */
  | { kind: 'decline-not-ignored' };

/** Why writing an answer failed, which the callout shows so the user can try again. */
export interface SecretRequestAnswerResult {
  error?: string;
}
