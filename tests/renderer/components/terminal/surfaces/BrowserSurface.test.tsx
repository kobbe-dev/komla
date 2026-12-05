/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserSurface } from '../../../../../src/renderer/components/terminal/surfaces/BrowserSurface';
import { setDraggedPaneId } from '../../../../../src/renderer/lib/pane-drag';
import { usePaneSurfacesStore } from '../../../../../src/renderer/stores/pane-surfaces.store';
import { createWorkspace } from '../../../../factories';

const preview = vi.hoisted(() => ({ isCovered: undefined as boolean | undefined }));

vi.mock('../../../../../src/renderer/components/terminal/InlineDevServerPreviewPanel', () => ({
  InlineDevServerPreviewPanel: ({
    isCovered,
    toolbarTrailing,
  }: {
    isCovered?: boolean;
    toolbarTrailing?: React.ReactNode;
  }) => {
    preview.isCovered = isCovered;
    return <div data-testid="toolbar-trailing">{toolbarTrailing}</div>;
  },
}));
vi.mock('../../../../../src/renderer/components/terminal/BrowserTabList', () => ({
  BrowserTabList: () => <div data-testid="browser-tabs" />,
  NewBrowserTabButton: () => <button type="button">New browser tab</button>,
}));

const SURFACE = 'surface:browser:b1';

function setPages(count: number): void {
  usePaneSurfacesStore.setState({
    surfaces: {
      [SURFACE]: {
        kind: 'browser',
        workspaceId: 'ws-1',
        browserTabs: Array.from({ length: count }, (_, index) => ({
          id: `${SURFACE}#${index}`,
          url: `http://localhost:${5173 + index}/`,
        })),
        activeBrowserTabId: `${SURFACE}#0`,
      },
    },
  } as never);
}

describe('BrowserSurface', () => {
  beforeEach(() => {
    preview.isCovered = undefined;
    (window as unknown as { api: unknown }).api = { onDevPreviewFocused: () => () => {} };
  });

  afterEach(() => {
    act(() => setDraggedPaneId(null));
  });

  function renderSurface({ isOnlyPane = true }: { isOnlyPane?: boolean } = {}) {
    render(
      <BrowserSurface
        paneId="pane-1"
        isOnlyPane={isOnlyPane}
        surfaceId={SURFACE}
        workspace={createWorkspace({ id: 'ws-1' })}
        isTabActive
        isFocused
        header={(title) => <div data-testid="header">{title}</div>}
        closeButton={<button type="button">Close pane</button>}
        onClose={() => {}}
        onPageFocus={() => {}}
      />
    );
  }

  // The page sits over the window, where it would take the drag that's meant for the pane.
  it('hides its page while another pane is dragged', () => {
    renderSurface();
    expect(preview.isCovered).toBe(false);

    act(() => setDraggedPaneId('pane-2'));
    expect(preview.isCovered).toBe(true);

    act(() => setDraggedPaneId(null));
    expect(preview.isCovered).toBe(false);
  });

  it('keeps its page shown while its own pane is dragged', () => {
    renderSurface();
    act(() => setDraggedPaneId('pane-1'));
    expect(preview.isCovered).toBe(false);
  });

  // The workspace tab already names a lone page, so a tab strip of one would only repeat it.
  it('drops its tab strip for one page, keeping New tab and Close on the toolbar', () => {
    setPages(1);
    renderSurface();
    expect(screen.queryByTestId('header')).toBeNull();
    const trailing = screen.getByTestId('toolbar-trailing');
    expect(trailing.textContent).toContain('New browser tab');
    expect(trailing.textContent).toContain('Close pane');
  });

  it('shows its tabs in the header once it has several pages', () => {
    setPages(2);
    renderSurface();
    expect(screen.getByTestId('browser-tabs')).toBeTruthy();
    expect(screen.getByTestId('toolbar-trailing').textContent).toBe('');
  });

  // The workspace tab names its primary terminal, so beside one the page's title would show nowhere.
  it('keeps its header for one page beside other panes', () => {
    setPages(1);
    renderSurface({ isOnlyPane: false });
    expect(screen.getByTestId('browser-tabs')).toBeTruthy();
    expect(screen.getByTestId('toolbar-trailing').textContent).toBe('');
  });
});
