/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const monacoMocks = vi.hoisted(() => ({
  setMonacoPalette: vi.fn(),
}));

vi.mock('@/lib/monaco-loader', () => ({
  ensureMonacoInitialized: () => Promise.resolve(),
  setMonacoPalette: monacoMocks.setMonacoPalette,
}));
vi.mock('@/components/workspaces/file-viewer/EditorPane', () => ({
  EditorPane: ({ filePath, fileContent }: { filePath: string; fileContent: string }) => (
    <pre aria-label={`Editor for ${filePath}`}>{fileContent}</pre>
  ),
}));

import { claimShortcutEvent } from '../../../../src/renderer/lib/shortcut-claims';
import { PoppedOutQuickLook } from '../../../../src/renderer/components/terminal/PoppedOutQuickLook';

import type { AgentsMenuBarTheme, QuickLookWindowPayload } from '../../../../src/shared/types';

let stateListener: ((payload: QuickLookWindowPayload) => void) | null = null;
let themeListener: ((theme: AgentsMenuBarTheme) => void) | null = null;

const api = {
  readViewerFile: vi.fn(),
  getViewerPreviewUrl: vi.fn(),
  downloadViewerFile: vi.fn(),
  copyToClipboard: vi.fn(),
  openPath: vi.fn(),
  showItemInFolder: vi.fn(),
  isWindowMaximized: vi.fn(async () => false),
  onWindowMaximizedChange: vi.fn(() => () => {}),
  isWindowFullscreen: vi.fn(async () => false),
  onWindowFullscreenChange: vi.fn(() => () => {}),
  setTitleBarOverlay: vi.fn(async () => {}),
  requestQuickLookWindowState: vi.fn(),
  quickLookWindowReady: vi.fn(),
  onQuickLookWindowState: vi.fn((cb: (payload: QuickLookWindowPayload) => void) => {
    stateListener = cb;
    return () => {
      stateListener = null;
    };
  }),
  onQuickLookWindowTheme: vi.fn((cb: (theme: AgentsMenuBarTheme) => void) => {
    themeListener = cb;
    return () => {
      themeListener = null;
    };
  }),
  platform: 'darwin',
};

const htmlPayload = (overrides: Partial<QuickLookWindowPayload> = {}): QuickLookWindowPayload => ({
  workspaceId: 'ws-1',
  item: {
    path: '/home/agent/docs/overview.html',
    terminalId: 'term-1',
    source: { kind: 'terminal', fullPath: '/home/agent/docs/overview.html' },
  },
  onSshHost: true,
  viewMode: 'preview',
  theme: { className: 'dark', style: '--background: 0 0% 10%;' },
  ...overrides,
});

describe('PoppedOutQuickLook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stateListener = null;
    themeListener = null;
    (window as unknown as { api: typeof api }).api = api;
    api.getViewerPreviewUrl.mockResolvedValue('komla-preview://tok-1/overview.html');
    api.readViewerFile.mockResolvedValue({
      data: Buffer.from('<h1>Overview</h1>').toString('base64'),
      mimeType: 'text/html',
    });
    api.downloadViewerFile.mockResolvedValue('/Users/me/Downloads/overview.html');
  });

  it('requests initial state, applies theme, renders HTML preview, and signals ready', async () => {
    render(<PoppedOutQuickLook />);
    expect(api.requestQuickLookWindowState).toHaveBeenCalledTimes(1);

    act(() => {
      stateListener?.(htmlPayload());
    });

    expect(document.documentElement.className).toBe('dark');
    expect(document.title).toBe('overview.html');
    const iframe = await screen.findByTitle('/home/agent/docs/overview.html browser preview');
    expect(iframe).toHaveAttribute('src', 'komla-preview://tok-1/overview.html');
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();

    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
    expect(api.quickLookWindowReady).toHaveBeenCalledTimes(1);

    act(() => {
      themeListener?.({ className: 'light', style: '--background: 0 0% 100%;' });
    });
    expect(document.documentElement.className).toBe('light');
    expect(monacoMocks.setMonacoPalette).toHaveBeenCalledWith('light', null, null);
  });

  it('renders CorrectedNotice for fuzzy-matched files and ignores claimed Cmd+Shift+C events', async () => {
    render(<PoppedOutQuickLook />);

    act(() => {
      stateListener?.(
        htmlPayload({
          item: {
            path: '/home/agent/docs/overview.html',
            terminalId: 'term-1',
            source: { kind: 'terminal', fullPath: '/home/agent/docs/overview.html' },
            correctedFrom: 'docs/overvew.html',
          },
        })
      );
    });

    await screen.findByTitle('/home/agent/docs/overview.html browser preview');
    expect(screen.getByText('overvew.html')).toBeInTheDocument();

    const claimed = new KeyboardEvent('keydown', {
      key: 'c',
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    claimShortcutEvent(claimed);
    window.dispatchEvent(claimed);
    expect(api.copyToClipboard).not.toHaveBeenCalled();

    const unclaimed = new KeyboardEvent('keydown', {
      key: 'c',
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(unclaimed);
    expect(api.copyToClipboard).toHaveBeenCalledWith('@/home/agent/docs/overview.html ');
  });

  it('switches between Preview and Source, reloads, copies @path, and downloads SSH files', async () => {
    const user = userEvent.setup();
    render(<PoppedOutQuickLook />);

    act(() => {
      stateListener?.(htmlPayload());
    });

    await screen.findByTitle('/home/agent/docs/overview.html browser preview');

    // Reload refetches the preview URL
    api.getViewerPreviewUrl.mockResolvedValueOnce('komla-preview://tok-2/overview.html');
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    const reloaded = await screen.findByTitle('/home/agent/docs/overview.html browser preview');
    expect(reloaded).toHaveAttribute('src', 'komla-preview://tok-2/overview.html');

    // Switch to Source
    await user.click(screen.getByRole('radio', { name: 'Source' }));
    expect(
      await screen.findByLabelText('Editor for /home/agent/docs/overview.html')
    ).toHaveTextContent('<h1>Overview</h1>');

    // Copy @path
    await user.click(screen.getByRole('button', { name: 'Copy @path' }));
    expect(api.copyToClipboard).toHaveBeenCalledWith('@/home/agent/docs/overview.html ');

    // Download on SSH host
    await user.click(screen.getByRole('button', { name: 'Download' }));
    expect(api.downloadViewerFile).toHaveBeenCalledWith('ws-1', 'term-1', {
      kind: 'terminal',
      fullPath: '/home/agent/docs/overview.html',
    });
  });
});
