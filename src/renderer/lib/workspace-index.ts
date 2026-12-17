import type { Workspace } from '@/types';

// Every mounted pane and sidebar card runs its selectors on a switch. Share one index per
// immutable store snapshot so those selectors don't each scan the entire workspace list.
const indexes = new WeakMap<readonly Workspace[], ReadonlyMap<string, Workspace>>();

export function workspaceIndex(workspaces: readonly Workspace[]): ReadonlyMap<string, Workspace> {
  let index = indexes.get(workspaces);
  if (!index) {
    index = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
    indexes.set(workspaces, index);
  }
  return index;
}
