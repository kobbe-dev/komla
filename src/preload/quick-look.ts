import { contextBridge, ipcRenderer } from 'electron';

import { IPC } from '../shared/constants/ipc-channels';

import { subscribe } from './subscribe';

import type { ViewerFile, ViewerFileSource } from '../shared/types/viewer-file';

/**
 * Minimal preload for popped-out Quick Look windows: exposes only the viewer, clipboard,
 * theme, and window-control IPCs that PoppedOutQuickLook uses.
 */
const api = {
  platform: process.platform,

  // Popped-out Quick Look window lifecycle & state
  requestQuickLookWindowState: (): void => ipcRenderer.send(IPC.QUICK_LOOK_WINDOW_STATE_REQUEST),
  onQuickLookWindowState: subscribe(IPC.QUICK_LOOK_WINDOW_STATE),
  onQuickLookWindowTheme: subscribe(IPC.QUICK_LOOK_WINDOW_THEME),
  quickLookWindowReady: (): void => ipcRenderer.send(IPC.QUICK_LOOK_WINDOW_READY),

  // Read-only viewer operations
  readViewerFile: (
    workspaceId: string,
    terminalId: string | null,
    source: ViewerFileSource
  ): Promise<ViewerFile> =>
    ipcRenderer.invoke(IPC.WORKSPACE_READ_VIEWER_FILE, workspaceId, terminalId, source),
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
  downloadViewerFile: (
    workspaceId: string,
    terminalId: string | null,
    source: ViewerFileSource
  ): Promise<string | null> =>
    ipcRenderer.invoke(IPC.WORKSPACE_DOWNLOAD_VIEWER_FILE, workspaceId, terminalId, source),

  // Clipboard & shell helpers
  copyToClipboard: (text: string): void => {
    void ipcRenderer.invoke(IPC.CLIPBOARD_WRITE_TEXT, text);
  },
  copyImageToClipboard: (pngBase64: string): Promise<void> =>
    ipcRenderer.invoke(IPC.CLIPBOARD_WRITE_IMAGE, pngBase64),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.SHELL_OPEN_EXTERNAL, url),
  openPath: (filePath: string): Promise<void> => ipcRenderer.invoke(IPC.SHELL_OPEN_PATH, filePath),
  showItemInFolder: (filePath: string): void => {
    void ipcRenderer.invoke(IPC.SHELL_SHOW_ITEM_IN_FOLDER, filePath);
  },

  // Window controls & title bar overlay
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke(IPC.WINDOW_MINIMIZE),
  maximizeWindow: (): Promise<void> => ipcRenderer.invoke(IPC.WINDOW_MAXIMIZE),
  closeWindow: (): Promise<void> => ipcRenderer.invoke(IPC.WINDOW_CLOSE),
  isWindowMaximized: (): Promise<boolean> => ipcRenderer.invoke(IPC.WINDOW_IS_MAXIMIZED),
  onWindowMaximizedChange: subscribe(IPC.WINDOW_MAXIMIZED_CHANGE),
  isWindowFullscreen: (): Promise<boolean> => ipcRenderer.invoke(IPC.WINDOW_IS_FULLSCREEN),
  onWindowFullscreenChange: subscribe(IPC.WINDOW_FULLSCREEN_CHANGE),
  setTitleBarOverlay: (colors: { color: string; symbolColor: string }): Promise<void> =>
    ipcRenderer.invoke(IPC.WINDOW_SET_TITLE_BAR_OVERLAY, colors),
};

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api);
} else {
  // @ts-expect-error fallback when contextIsolation is disabled
  window.api = api;
}
