import type { FileChange } from '@/types';

/** View mode for diff display */
export type ViewMode = 'split' | 'unified';

/** File viewer mode */
export type FileViewerMode = 'browse' | 'diff';

/** Changed files shown in tree order */
export interface GroupedFiles {
  files: FileChange[];
}

/** Item used to build file tree */
export interface FileTreeItem {
  path: string;
  gitIgnored?: boolean;
  /** Hint that this item is a directory (e.g. untracked dir from git status -unormal) */
  isDirectory?: boolean;
}

/** File search result with match highlighting */
export interface FileSearchResult {
  path: string;
  gitIgnored?: boolean;
  fileNameMatches?: ReadonlyArray<readonly [number, number]>;
  pathMatches?: ReadonlyArray<readonly [number, number]>;
}

export const FILE_VIEW_TAB_ACTIVE_CLASS = 'bg-[var(--file-viewer-surface)]';
