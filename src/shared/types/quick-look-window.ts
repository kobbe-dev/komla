import type { AgentsMenuBarTheme } from './agents-menu-bar';
import type { ViewerFileSource } from './viewer-file';

/** A file shown in a popped-out Quick Look window. */
export interface QuickLookWindowItem {
  /** The displayed path, ending in a separator for a folder. */
  path: string;
  /** The originating terminal, or null for a file opened from the workspace tree. */
  terminalId: string | null;
  source: ViewerFileSource;
  /** The file's path on this computer, when it is on this computer. */
  hostPath?: string;
  /** The line the link pointed to, which the viewer shows. */
  lineNumber?: number;
  /** The path the link printed, when it isn't there and this is the file it surely meant. */
  correctedFrom?: string;
}

export type QuickLookViewMode = 'preview' | 'source';

/** What a popped-out Quick Look window needs to display a file in Komla's theme. */
export interface QuickLookWindowPayload {
  workspaceId: string;
  item: QuickLookWindowItem;
  onSshHost: boolean;
  viewMode: QuickLookViewMode;
  theme: AgentsMenuBarTheme;
}
