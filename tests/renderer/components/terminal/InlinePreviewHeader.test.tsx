/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { InlinePreviewHeader } from '../../../../src/renderer/components/terminal/TerminalTabs';
import { TooltipProvider } from '../../../../src/renderer/components/ui/tooltip';
import { setHtmlViewMode } from '../../../../src/renderer/components/workspaces/file-viewer/html-view-mode';

vi.mock('../../../../src/renderer/components/dashboard', () => ({
  DashboardView: () => null,
}));

vi.mock('../../../../src/renderer/components/workspaces/SetupActivityPanel', () => ({
  SetupActivityNotificationCenter: () => null,
  WorkspaceSetupActivity: ({ workspaceId }: { workspaceId: string }) => (
    <span>setup of {workspaceId}</span>
  ),
}));

function renderHeader(
  previewFilePath: string | null = '.github/workflows/ci.yml',
  setInlineFilePreviewLayout = vi.fn(),
  previewNoteTitle: string | null = null,
  fullscreen = true,
  { close = vi.fn(), dirty = false, diff = false, ssh = true } = {}
) {
  return render(
    <TooltipProvider>
      <InlinePreviewHeader
        isInlinePreviewOpen={true}
        isInlinePreviewFullscreen={fullscreen}
        isFileTreeOpen={true}
        contentWidth={0}
        resolvedPreviewWidthPx={0}
        previewFilePath={previewFilePath}
        previewNoteTitle={previewNoteTitle}
        previewFileStats={null}
        previewIsDirty={dirty}
        previewWorkingDirectory="/repo"
        onSshHost={ssh}
        previewMode={diff ? 'diff' : 'browse'}
        previewHideUnchanged={false}
        setDiffHideUnchangedRegions={vi.fn()}
        previewTotalChanges={0}
        changeNavRef={{ current: null }}
        inlinePreviewLayout="full"
        selectedWorkspaceId="ws-1"
        setInlineFilePreviewLayout={setInlineFilePreviewLayout}
        handleOpenPreviewFullscreen={vi.fn()}
        previewCloseRef={{ current: close }}
      />
    </TooltipProvider>
  );
}

describe('InlinePreviewHeader', () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  it('shows setup progress while it covers the tab row, full screen', () => {
    const { unmount } = renderHeader();
    expect(screen.getByText('setup of ws-1')).toBeInTheDocument();
    unmount();

    renderHeader(undefined, undefined, null, false);
    expect(screen.queryByText('setup of ws-1')).toBeNull();
  });

  it('isolates the left-truncated file path so a leading dot stays at the start', () => {
    renderHeader('.github/workflows/ci.yml');

    const pathText = screen.getByText(
      (_, element) =>
        element?.tagName === 'BDI' && element.textContent === '.github/workflows/ci.yml'
    );
    // The RTL container truncates from the left; the path itself must render LTR
    // inside a bidi isolate, otherwise `.github/x` displays as `github/x.`.
    expect(pathText.parentElement).toHaveStyle({ direction: 'rtl' });
  });

  it("titles the preview by its file's name, in the text color, after its muted folder", () => {
    renderHeader('src/utils/helpers.ts');

    expect(screen.getByText('helpers.ts')).toHaveClass('text-foreground');
    expect(screen.getByText('src/utils/', { exact: false }).tagName).toBe('BDI');
  });

  it('names a note by its title and offers no full-screen file viewer for it', () => {
    renderHeader('\0note:2026-10-15-143210.md', vi.fn(), '');

    expect(screen.getByText('Untitled note')).toBeInTheDocument();
    expect(screen.queryByText(/2026-10-15/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open full screen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pop out' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close preview' })).toBeInTheDocument();
  });

  it.each(['browser', 'source'] as const)(
    'pops out HTML in the selected %s view without a terminal',
    (mode) => {
      setHtmlViewMode('/repo', mode);
      const popOutQuickLook = vi.fn();
      const close = vi.fn();
      vi.stubGlobal('api', { ...window.api, popOutQuickLook });
      try {
        renderHeader('site/index.html', undefined, null, false, { close });
        fireEvent.click(screen.getByRole('button', { name: 'Pop out' }));
        expect(popOutQuickLook).toHaveBeenCalledWith({
          workspaceId: 'ws-1',
          item: {
            path: 'site/index.html',
            terminalId: null,
            source: { kind: 'workspace', filePath: 'site/index.html' },
          },
          onSshHost: true,
          viewMode: mode === 'browser' ? 'preview' : 'source',
          theme: expect.any(Object),
        });
        expect(close).toHaveBeenCalledOnce();
      } finally {
        setHtmlViewMode('/repo', 'browser');
        vi.unstubAllGlobals();
      }
    }
  );

  it('keeps large local files inline and provides the full path for supported files', async () => {
    const popOutQuickLook = vi.fn();
    const close = vi.fn();
    const getFileMetadata = vi
      .fn()
      .mockResolvedValueOnce({ size: 6 * 1024 * 1024 })
      .mockResolvedValue({ size: 42 });
    vi.stubGlobal('api', { ...window.api, popOutQuickLook, getFileMetadata });
    try {
      renderHeader('docs/file.txt', undefined, null, true, { close, ssh: false });
      const button = screen.getByRole('button', { name: 'Pop out' });
      fireEvent.click(button);
      await Promise.resolve();
      expect(popOutQuickLook).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      fireEvent.click(button);
      await Promise.resolve();
      expect(popOutQuickLook).toHaveBeenCalledWith(
        expect.objectContaining({
          item: expect.objectContaining({ hostPath: '/repo/docs/file.txt' }),
        })
      );
      expect(close).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not pop out unsaved edits or diffs as saved files', () => {
    const { unmount } = renderHeader(undefined, undefined, null, true, {
      dirty: true,
    });
    const button = screen.getByRole('button', { name: 'Save changes to pop out' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    unmount();
    renderHeader(undefined, undefined, null, true, { diff: true });
    expect(screen.queryByRole('button', { name: 'Pop out' })).toBeNull();
  });

  it('keeps the close-preview button muted at rest and destructive only on hover', () => {
    renderHeader();

    const closeButton = screen.getByRole('button', { name: 'Close preview' });
    // The tint behind the red matches it, as on a destructive menu row.
    expect(closeButton).toHaveClass(
      'text-muted-foreground',
      'hover:text-error',
      'hover:bg-error/10'
    );
    expect(closeButton).not.toHaveClass('text-error');
  });

  it('switches the preview layout from a Beside/Full radio group', () => {
    const setInlineFilePreviewLayout = vi.fn();
    renderHeader(undefined, setInlineFilePreviewLayout);

    expect(screen.getByRole('radiogroup', { name: 'Preview layout' })).toBeInTheDocument();
    const full = screen.getByRole('radio', { name: 'Full' });
    expect(full).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('radio', { name: 'Beside' }));
    expect(setInlineFilePreviewLayout).toHaveBeenCalledWith('ws-1', 'side-by-side');

    setInlineFilePreviewLayout.mockClear();
    fireEvent.keyDown(full, { key: 'ArrowRight' });
    expect(setInlineFilePreviewLayout).toHaveBeenCalledWith('ws-1', 'side-by-side');
  });

  it("marks the header as part of its workspace's inline file preview for Escape handling", () => {
    const { container } = renderHeader();

    expect(container.querySelector('[data-inline-file-preview-scope="ws-1"]')).not.toBeNull();
  });
});
