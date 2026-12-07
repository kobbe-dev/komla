import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../../../src/shared/constants/ipc-channels';

import type { QuickLookWindowPayload } from '../../../src/shared/types';

type Listener = (...args: unknown[]) => void;

const electron = vi.hoisted(() => {
  function emitter() {
    const handlers = new Map<string, Listener[]>();
    return {
      handlers,
      on: (event: string, handler: Listener) =>
        void handlers.set(event, [...(handlers.get(event) ?? []), handler]),
      emit: (event: string, ...args: unknown[]) =>
        handlers.get(event)?.forEach((handler) => handler(...args)),
    };
  }

  const windows: BrowserWindow[] = [];
  class BrowserWindow {
    events = emitter();
    on = this.events.on;
    visible = false;
    minimized = false;
    destroyed = false;
    title: string;
    bounds: { x: number; y: number; width: number; height: number };
    webContents = {
      id: 700 + windows.length,
      send: vi.fn(),
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      setZoomLevel: vi.fn(),
    };
    loadURL = vi.fn(() => Promise.resolve());
    loadFile = vi.fn(() => Promise.resolve());
    setTitle = vi.fn((title: string) => {
      this.title = title;
    });
    getBounds = () => this.bounds;
    show = vi.fn(() => {
      this.visible = true;
    });
    focus = vi.fn();
    restore = vi.fn(() => {
      this.minimized = false;
    });
    close = vi.fn(() => {
      this.destroyed = true;
      this.events.emit('closed');
    });
    destroy = vi.fn(() => {
      this.destroyed = true;
      this.events.emit('closed');
    });
    constructor(public options: Record<string, unknown>) {
      const { x = 0, y = 0, width = 0, height = 0 } = options as Record<string, number>;
      this.bounds = { x, y, width, height };
      this.title = String(options.title ?? '');
      windows.push(this);
    }
    isVisible() {
      return this.visible;
    }
    isMinimized() {
      return this.minimized;
    }
    isDestroyed() {
      return this.destroyed;
    }
  }

  return {
    windows,
    module: {
      BrowserWindow,
      nativeTheme: { shouldUseDarkColors: true },
      shell: { openExternal: vi.fn() },
      screen: {
        getDisplayMatching: vi.fn(() => ({
          workArea: { x: 0, y: 25, width: 1440, height: 875 },
        })),
        getPrimaryDisplay: vi.fn(() => ({
          workArea: { x: 0, y: 25, width: 1440, height: 875 },
        })),
      },
    },
  };
});

vi.mock('electron', () => electron.module);
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }));
vi.mock('../../../src/main/lib/edit-context-menu', () => ({ attachEditContextMenu: vi.fn() }));
vi.mock('../../../src/main/services/config.service', () => ({
  configService: { get: () => ({ zoomLevel: 0.5 }) },
}));

const komla = vi.hoisted(() => {
  const windows = new Map<
    string,
    {
      getBounds: () => { x: number; y: number; width: number; height: number };
      isDestroyed: () => boolean;
    }
  >();
  return {
    windows,
    service: {
      getWindow: (windowId: string) => windows.get(windowId),
      getAllWindowIds: () => [...windows.keys()],
    },
  };
});

vi.mock('../../../src/main/services/window.service', () => ({
  HIDDEN_WINDOW_OPTIONS: {},
  HIDDEN_WINDOW_WEB_PREFERENCES: {},
  TITLE_BAR_OVERLAY_HEIGHT_PX: 39,
  WINDOWS_TAKE_FOCUS: true,
  showWindow: (window: { show: () => void }) => window.show(),
  windowService: komla.service,
}));

import {
  computePopOutBounds,
  MAX_POPPED_OUT_WINDOWS,
  quickLookWindowKey,
  quickLookWindowService,
} from '../../../src/main/services/quick-look-window.service';

const makePayload = (
  filePath = '/home/agent/docs/overview.html',
  overrides: Partial<QuickLookWindowPayload> = {}
): QuickLookWindowPayload => ({
  workspaceId: 'ws-1',
  item: {
    path: filePath,
    terminalId: 'term-1',
    source: { kind: 'terminal', fullPath: filePath },
  },
  onSshHost: true,
  viewMode: 'preview',
  theme: { className: 'dark', style: '--background: 0 0% 10%;' },
  ...overrides,
});

describe('QuickLookWindowService', () => {
  beforeEach(() => {
    komla.windows.clear();
    quickLookWindowService.appWindowClosed();
    electron.windows.length = 0;
    komla.windows.set('win-1', {
      getBounds: () => ({ x: 100, y: 80, width: 1200, height: 800 }),
      isDestroyed: () => false,
    });
  });

  it('creates a popped-out window, sends state on request, and shows on pageReady', () => {
    const payload = makePayload();
    quickLookWindowService.popOut('win-1', payload);

    expect(electron.windows).toHaveLength(1);
    const win = electron.windows[0];
    expect(win.title).toBe('overview.html');
    expect(win.isVisible()).toBe(false);
    expect(quickLookWindowService.isPage(win.webContents.id)).toBe(true);

    quickLookWindowService.sendState(win.webContents.id);
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.QUICK_LOOK_WINDOW_STATE, payload);

    quickLookWindowService.pageReady(win.webContents.id);
    expect(win.webContents.setZoomLevel).toHaveBeenCalledWith(0.5);
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('reuses and focuses an existing popped-out window for the same file', () => {
    const payload = makePayload();
    quickLookWindowService.popOut('win-1', payload);
    const win = electron.windows[0];
    quickLookWindowService.pageReady(win.webContents.id);
    win.focus.mockClear();

    const updated = makePayload('/home/agent/docs/overview.html', { viewMode: 'source' });
    quickLookWindowService.popOut('win-1', updated);

    expect(electron.windows).toHaveLength(1);
    expect(win.webContents.send).toHaveBeenCalledWith(IPC.QUICK_LOOK_WINDOW_STATE, updated);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('opens separate cascaded windows for distinct files', () => {
    quickLookWindowService.popOut('win-1', makePayload('/tmp/a.html'));
    quickLookWindowService.popOut('win-1', makePayload('/tmp/b.md'));

    expect(electron.windows).toHaveLength(2);
    expect(electron.windows[0].title).toBe('a.html');
    expect(electron.windows[1].title).toBe('b.md');
    expect(electron.windows[1].bounds.x).toBeGreaterThan(electron.windows[0].bounds.x);
  });

  it('broadcasts theme updates to all open popped-out windows', () => {
    quickLookWindowService.popOut('win-1', makePayload('/tmp/a.html'));
    quickLookWindowService.popOut('win-1', makePayload('/tmp/b.md'));

    const nextTheme = { className: 'light', style: '--background: 0 0% 100%;' };
    quickLookWindowService.setTheme(nextTheme);

    for (const win of electron.windows) {
      expect(win.webContents.send).toHaveBeenCalledWith(IPC.QUICK_LOOK_WINDOW_THEME, nextTheme);
    }
  });

  it('destroys popped-out windows when the last main Komla window closes', () => {
    quickLookWindowService.popOut('win-1', makePayload('/tmp/a.html'));
    const win = electron.windows[0];

    // Still one main window open: keep popped-out window alive.
    quickLookWindowService.appWindowClosed();
    expect(win.isDestroyed()).toBe(false);

    // Last main window closed: clean up popped-out window.
    komla.windows.clear();
    quickLookWindowService.appWindowClosed();
    expect(win.isDestroyed()).toBe(true);
    expect(quickLookWindowService.isPage(win.webContents.id)).toBe(false);
  });

  it('produces distinct keys for workspace and terminal sources', () => {
    const a = quickLookWindowKey('ws-1', {
      path: 'docs/a.html',
      terminalId: 't-1',
      source: { kind: 'workspace', filePath: 'docs/a.html' },
    });
    const b = quickLookWindowKey('ws-1', {
      path: '/tmp/a.html',
      terminalId: 't-1',
      source: { kind: 'terminal', fullPath: '/tmp/a.html' },
    });
    expect(a).not.toBe(b);
  });

  it('uses light cold-start chrome when Komla uses a light theme on a dark OS', () => {
    electron.module.nativeTheme.shouldUseDarkColors = true;
    quickLookWindowService.popOut(
      'win-1',
      makePayload('/tmp/light.html', { theme: { className: 'light', style: '' } })
    );

    expect(electron.windows[0].options.backgroundColor).toBe('#f0f0f0');
  });

  it('only allows http, https, and mailto URLs in setWindowOpenHandler', () => {
    quickLookWindowService.popOut('win-1', makePayload('/tmp/doc.pdf'));
    const handler = electron.windows[0].webContents.setWindowOpenHandler.mock
      .calls[0][0] as (details: { url: string }) => { action: string };

    electron.module.shell.openExternal.mockClear();
    expect(handler({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' });
    expect(handler({ url: 'mailto:user@example.com' })).toEqual({ action: 'deny' });
    expect(handler({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
    expect(handler({ url: 'smb://evil.example/share' })).toEqual({ action: 'deny' });
    expect(handler({ url: 'not a url' })).toEqual({ action: 'deny' });

    expect(electron.module.shell.openExternal).toHaveBeenCalledTimes(2);
    expect(electron.module.shell.openExternal).toHaveBeenNthCalledWith(
      1,
      'https://example.com/docs'
    );
    expect(electron.module.shell.openExternal).toHaveBeenNthCalledWith(
      2,
      'mailto:user@example.com'
    );
  });

  it('restores a minimized window on duplicate popOut and reopens cleanly after closed', () => {
    const payload = makePayload('/tmp/a.html');
    quickLookWindowService.popOut('win-1', payload);
    const first = electron.windows[0];
    quickLookWindowService.pageReady(first.webContents.id);
    first.minimized = true;

    quickLookWindowService.popOut('win-1', payload);
    expect(first.restore).toHaveBeenCalledTimes(1);

    first.close();
    expect(quickLookWindowService.isPage(first.webContents.id)).toBe(false);

    quickLookWindowService.popOut('win-1', payload);
    expect(electron.windows).toHaveLength(2);
  });

  it('closes the oldest popped-out window once MAX_POPPED_OUT_WINDOWS is reached', () => {
    for (let i = 0; i < MAX_POPPED_OUT_WINDOWS; i++) {
      quickLookWindowService.popOut('win-1', makePayload(`/tmp/file-${i}.html`));
    }
    const oldest = electron.windows[0];
    expect(oldest.isDestroyed()).toBe(false);

    quickLookWindowService.popOut('win-1', makePayload('/tmp/overflow.html'));
    expect(oldest.close).toHaveBeenCalledTimes(1);
    expect(quickLookWindowService.isPage(oldest.webContents.id)).toBe(false);
    expect(electron.windows).toHaveLength(MAX_POPPED_OUT_WINDOWS + 1);
  });

  it('computes clamped bounds when sourceBounds is null', () => {
    const bounds = computePopOutBounds(null, 0);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(25);
    expect(bounds.width).toBeLessThanOrEqual(1440);
    expect(bounds.height).toBeLessThanOrEqual(875);
  });
});
