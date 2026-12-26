import { readStorageJson, writeStorageJson } from './storage';

// Sidebar group keys (`project:<id>`, `repo:<name>`, `dir:<path>`, `none:<workspace id>`, `all`,
// SCRATCH_GROUP_KEY, or PINNED_GROUP_KEY for the Pinned shelf) the user collapsed. Kept per
// machine, like the sidebar width.
const COLLAPSED_GROUPS_STORAGE_KEY = 'komla.sidebarCollapsedGroups';

/** The Pinned shelf's key, which collapses with the groups; no group key starts with `shelf:`. */
export const PINNED_GROUP_KEY = 'shelf:pinned';

/** The group every Scratch workspace is in. */
export const SCRATCH_GROUP_KEY = 'scratch';

export function readStoredCollapsedGroups(): Set<string> {
  const parsed: unknown = readStorageJson<unknown>(COLLAPSED_GROUPS_STORAGE_KEY, []);
  return new Set(
    Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : []
  );
}

export function storeCollapsedGroups(groupKeys: ReadonlySet<string>): void {
  writeStorageJson(COLLAPSED_GROUPS_STORAGE_KEY, Array.from(groupKeys));
}
