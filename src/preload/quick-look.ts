import { contextBridge, ipcRenderer as electronIpcRenderer } from 'electron';

import { IPC } from '../shared/constants/ipc-channels';

import { invoker, sender, subscribe } from './subscribe';

import type { TypedIpcRenderer } from '../shared/ipc/contract';
import type { ViewerFileSource } from '../shared/types/viewer-file';

const ipcRenderer: TypedIpcRenderer = electronIpcRenderer;

/**
 * Minimal preload for popped-out Quick Look windows: exposes only the viewer, clipboard,
 * theme, and window-control IPCs that PoppedOutQuickLook uses.
 */
const api = {
  platform: process.platform,

  // Popped-out Quick Look window lifecycle & state
  requestQuickLookWindowState: sender(IPC.QUICK_LOOK_WINDOW_STATE_REQUEST),
  onQuickLookWindowState: subscribe(IPC.QUICK_LOOK_WINDOW_STATE),
  onQuickLookWindowTheme: subscribe(IPC.QUICK_LOOK_WINDOW_THEME),
  quickLookWindowReady: sender(IPC.QUICK_LOOK_WINDOW_READY),

  // Read-only viewer operations
  readViewerFile: invoker(IPC.WORKSPACE_READ_VIEWER_FILE),
  getViewerPreviewUrl: (
    workspaceId: string,
    terminalId: string | null,
    source: ViewerFileSource,
    options?: { replacesPrevious?: boolean }
  ): Promise<string> =>
    options === undefined
      ? ipcRenderer.invoke(IPC.WORKSPACE_GET_VIEWER_PREVIEW_URL, workspaceId, terminalId, source)
      : ipcRenderer.invoke(
          IPC.WORKSPACE_GET_VIEWER_PREVIEW_URL,
          workspaceId,
          terminalId,
          source,
          options
        ),
  downloadViewerFile: invoker(IPC.WORKSPACE_DOWNLOAD_VIEWER_FILE),

  // Clipboard & shell helpers
  copyToClipboard: (text: string): void => {
    void ipcRenderer.invoke(IPC.CLIPBOARD_WRITE_TEXT, text);
  },
  copyImageToClipboard: invoker(IPC.CLIPBOARD_WRITE_IMAGE),
  openExternal: invoker(IPC.SHELL_OPEN_EXTERNAL),
  openPath: invoker(IPC.SHELL_OPEN_PATH),
  showItemInFolder: (filePath: string): void => {
    void ipcRenderer.invoke(IPC.SHELL_SHOW_ITEM_IN_FOLDER, filePath);
  },

  // Window controls & title bar overlay
  minimizeWindow: invoker(IPC.WINDOW_MINIMIZE),
  maximizeWindow: invoker(IPC.WINDOW_MAXIMIZE),
  closeWindow: invoker(IPC.WINDOW_CLOSE),
  isWindowMaximized: invoker(IPC.WINDOW_IS_MAXIMIZED),
  onWindowMaximizedChange: subscribe(IPC.WINDOW_MAXIMIZED_CHANGE),
  isWindowFullscreen: invoker(IPC.WINDOW_IS_FULLSCREEN),
  onWindowFullscreenChange: subscribe(IPC.WINDOW_FULLSCREEN_CHANGE),
  setTitleBarOverlay: invoker(IPC.WINDOW_SET_TITLE_BAR_OVERLAY),
};

contextBridge.exposeInMainWorld('api', api);
