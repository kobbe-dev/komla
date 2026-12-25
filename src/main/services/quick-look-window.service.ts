import { join } from 'path';

import { is } from '@electron-toolkit/utils';
import { BrowserWindow, nativeTheme, screen, shell } from 'electron';

import { IPC } from '../../shared/constants/ipc-channels';
import { attachEditContextMenu } from '../lib/edit-context-menu';
import { sendIpcEvent } from '../lib/ipc-events';
import { MAIN_BUNDLE_DIR } from '../lib/module-path';

import { configService } from './config.service';
import {
  HIDDEN_WINDOW_OPTIONS,
  HIDDEN_WINDOW_WEB_PREFERENCES,
  showWindow,
  TITLE_BAR_OVERLAY_HEIGHT_PX,
  WINDOWS_TAKE_FOCUS,
  windowService,
} from './window.service';

import type {
  AgentsMenuBarTheme,
  QuickLookWindowItem,
  QuickLookWindowPayload,
} from '../../shared/types';
import type { Rectangle } from 'electron';

const DEFAULT_WIDTH = 1000;
const DEFAULT_HEIGHT = 760;
const MIN_WIDTH = 420;
const MIN_HEIGHT = 320;
const CASCADE_STEP_PX = 28;
const CASCADE_SLOTS = 6;

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(value, max)));
}

function coldStartChromeHex(isDark: boolean): string {
  return isDark ? '#090d10' : '#f0f0f0';
}

function fileNameOf(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]$/, '');
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

/** Stable key identifying a file shown in a popped-out Quick Look window. */
export function quickLookWindowKey(workspaceId: string, item: QuickLookWindowItem): string {
  const itemKey =
    item.source.kind === 'workspace'
      ? `workspace:${item.source.filePath}`
      : `terminal:${item.terminalId}:${item.source.fullPath}`;
  return `${workspaceId}:${itemKey}`;
}

/** Computes initial bounds near `sourceBounds`, cascaded by `offsetIndex` and clamped to the display. */
export function computePopOutBounds(
  sourceBounds: Rectangle | null,
  offsetIndex: number
): Rectangle {
  const display = sourceBounds
    ? screen.getDisplayMatching(sourceBounds)
    : screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = clamp(DEFAULT_WIDTH, MIN_WIDTH, area.width);
  const height = clamp(DEFAULT_HEIGHT, MIN_HEIGHT, area.height);
  const cascade = (offsetIndex % CASCADE_SLOTS) * CASCADE_STEP_PX;
  const baseX = sourceBounds
    ? sourceBounds.x + Math.round((sourceBounds.width - width) / 2) + 40
    : area.x + Math.round((area.width - width) / 2);
  const baseY = sourceBounds
    ? sourceBounds.y + Math.round((sourceBounds.height - height) / 2) + 24
    : area.y + Math.round((area.height - height) / 2);
  return {
    x: clamp(baseX + cascade, area.x, area.x + area.width - width),
    y: clamp(baseY + cascade, area.y, area.y + area.height - height),
    width,
    height,
  };
}

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(['https:', 'http:', 'mailto:']);
export const MAX_POPPED_OUT_WINDOWS = 16;

function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    return ALLOWED_EXTERNAL_PROTOCOLS.has(new URL(rawUrl).protocol);
  } catch {
    return false;
  }
}

interface PoppedOutEntry {
  key: string;
  window: BrowserWindow;
  webContentsId: number;
  payload: QuickLookWindowPayload;
  shown: boolean;
}

/**
 * Manages standalone Quick Look document windows popped out from Komla's main windows so the user
 * can keep reading a document side-by-side while returning to work in Komla.
 */
class QuickLookWindowService {
  private entries = new Map<string, PoppedOutEntry>();
  private keyByWebContentsId = new Map<number, string>();

  /** Whether `webContentsId` belongs to a popped-out Quick Look window. */
  isPage(webContentsId: number): boolean {
    const key = this.keyByWebContentsId.get(webContentsId);
    if (!key) return false;
    const entry = this.entries.get(key);
    return !!entry && !entry.window.isDestroyed() && entry.webContentsId === webContentsId;
  }

  /**
   * Opens a popped-out window for `payload`, or focuses and refreshes the existing one if this
   * file is already popped out.
   */
  popOut(sourceWindowId: string, payload: QuickLookWindowPayload): void {
    const key = quickLookWindowKey(payload.workspaceId, payload.item);
    const existing = this.entries.get(key);
    if (existing && !existing.window.isDestroyed()) {
      existing.payload = payload;
      existing.window.setTitle(fileNameOf(payload.item.path));
      sendIpcEvent(existing.window.webContents, IPC.QUICK_LOOK_WINDOW_STATE, payload);
      if (existing.window.isMinimized()) existing.window.restore();
      if (existing.shown) {
        if (!existing.window.isVisible()) showWindow(existing.window);
        if (WINDOWS_TAKE_FOCUS) existing.window.focus();
      }
      return;
    }

    // Bound concurrent viewer windows so repeated pop-outs cannot exhaust resources.
    while (this.entries.size >= MAX_POPPED_OUT_WINDOWS) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.keyByWebContentsId.delete(oldest.webContentsId);
        if (!oldest.window.isDestroyed()) oldest.window.close();
      }
    }

    const source = windowService.getWindow(sourceWindowId);
    const sourceBounds = source && !source.isDestroyed() ? source.getBounds() : null;
    const bounds = computePopOutBounds(sourceBounds, this.entries.size);
    const themeClasses = payload.theme.className.split(/\s+/);
    const isDark = themeClasses.includes('dark')
      ? true
      : themeClasses.includes('light')
        ? false
        : nativeTheme.shouldUseDarkColors;

    const window = new BrowserWindow({
      ...bounds,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      title: fileNameOf(payload.item.path),
      show: false,
      ...HIDDEN_WINDOW_OPTIONS,
      backgroundColor: coldStartChromeHex(isDark),
      autoHideMenuBar: true,
      ...(process.platform !== 'darwin' && {
        icon:
          is.dev || !process.resourcesPath
            ? join(MAIN_BUNDLE_DIR, '../../resources/icon.png')
            : join(process.resourcesPath, 'icon.png'),
      }),
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
      ...(process.platform === 'darwin' && {
        trafficLightPosition: { x: 15, y: 12 },
      }),
      ...(process.platform === 'win32' && {
        titleBarOverlay: {
          height: TITLE_BAR_OVERLAY_HEIGHT_PX,
          color: coldStartChromeHex(isDark),
          symbolColor: isDark ? '#fafafa' : '#0a0a0a',
        },
      }),
      webPreferences: {
        preload: join(MAIN_BUNDLE_DIR, '../preload/quick-look.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        plugins: true,
        ...HIDDEN_WINDOW_WEB_PREFERENCES,
      },
    });

    const webContentsId = window.webContents.id;
    const entry: PoppedOutEntry = {
      key,
      window,
      webContentsId,
      payload,
      shown: false,
    };
    this.entries.set(key, entry);
    this.keyByWebContentsId.set(webContentsId, key);

    attachEditContextMenu(window);
    window.webContents.setWindowOpenHandler((details) => {
      if (isSafeExternalUrl(details.url)) {
        void shell.openExternal(details.url);
      }
      return { action: 'deny' };
    });
    window.webContents.on('will-navigate', (event) => event.preventDefault());

    window.on('maximize', () => {
      if (!window.isDestroyed())
        sendIpcEvent(window.webContents, IPC.WINDOW_MAXIMIZED_CHANGE, true);
    });
    window.on('unmaximize', () => {
      if (!window.isDestroyed())
        sendIpcEvent(window.webContents, IPC.WINDOW_MAXIMIZED_CHANGE, false);
    });
    window.on('enter-full-screen', () => {
      if (!window.isDestroyed())
        sendIpcEvent(window.webContents, IPC.WINDOW_FULLSCREEN_CHANGE, true);
    });
    window.on('leave-full-screen', () => {
      if (!window.isDestroyed())
        sendIpcEvent(window.webContents, IPC.WINDOW_FULLSCREEN_CHANGE, false);
    });

    window.on('closed', () => {
      this.keyByWebContentsId.delete(webContentsId);
      if (this.entries.get(key) === entry) {
        this.entries.delete(key);
      }
    });

    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      void window.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/quick-look.html`);
    } else {
      void window.loadFile(join(MAIN_BUNDLE_DIR, '../renderer/quick-look.html'));
    }
  }

  /** Sends the initial payload once the popped-out window's page is listening. */
  sendState(webContentsId: number): void {
    const entry = this.entryFor(webContentsId);
    if (!entry) return;
    sendIpcEvent(entry.window.webContents, IPC.QUICK_LOOK_WINDOW_STATE, entry.payload);
  }

  /** Shows and focuses the window once its page has applied the theme and drawn. */
  pageReady(webContentsId: number): void {
    const entry = this.entryFor(webContentsId);
    if (!entry || entry.shown) return;
    entry.shown = true;
    const zoomLevel = configService.get().zoomLevel ?? 0;
    entry.window.webContents.setZoomLevel(zoomLevel);
    showWindow(entry.window);
    if (WINDOWS_TAKE_FOCUS) entry.window.focus();
  }

  /** Updates the theme on every open popped-out Quick Look window. */
  setTheme(theme: AgentsMenuBarTheme): void {
    for (const entry of this.entries.values()) {
      if (entry.window.isDestroyed()) continue;
      entry.payload = { ...entry.payload, theme };
      sendIpcEvent(entry.window.webContents, IPC.QUICK_LOOK_WINDOW_THEME, theme);
    }
  }

  /** Closes all popped-out windows once no main Komla windows remain. */
  appWindowClosed(): void {
    if (windowService.getAllWindowIds().length > 0) return;
    for (const entry of Array.from(this.entries.values())) {
      if (!entry.window.isDestroyed()) entry.window.destroy();
    }
    this.entries.clear();
    this.keyByWebContentsId.clear();
  }

  private entryFor(webContentsId: number): PoppedOutEntry | null {
    const key = this.keyByWebContentsId.get(webContentsId);
    if (!key) return null;
    const entry = this.entries.get(key);
    if (!entry || entry.window.isDestroyed()) return null;
    return entry;
  }
}

export const quickLookWindowService = new QuickLookWindowService();
