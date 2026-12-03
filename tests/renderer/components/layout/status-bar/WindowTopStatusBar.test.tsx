/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WindowTopStatusBar } from '../../../../../src/renderer/components/layout/status-bar/WindowTopStatusBar';
import { TooltipProvider } from '../../../../../src/renderer/components/ui/tooltip';
import { useWindowStore } from '../../../../../src/renderer/stores/window.store';

function renderOn(platform: 'darwin' | 'win32' | 'linux') {
  window.api = {
    platform,
    isWindowMaximized: vi.fn(() => new Promise(() => {})),
    onWindowMaximizedChange: vi.fn(() => () => {}),
    minimizeWindow: vi.fn(),
    maximizeWindow: vi.fn(),
    closeWindow: vi.fn(),
  } as unknown as typeof window.api;
  const { container } = render(
    <TooltipProvider>
      <WindowTopStatusBar>
        <span>bar items</span>
      </WindowTopStatusBar>
    </TooltipProvider>
  );
  return container.querySelector<HTMLElement>('[data-window-top-status-bar]')!;
}

describe('WindowTopStatusBar', () => {
  beforeEach(() => {
    useWindowStore.setState({ isFullscreen: false });
  });

  it('is the window top row: as tall as the title bar, and moves the window', () => {
    const row = renderOn('darwin');
    expect(row).toHaveStyle({ height: '36px' });
    expect(row).toHaveClass('drag-region');
    // Clicks and right-clicks anywhere on the bar reach it, not the window's title bar.
    expect(screen.getByText('bar items').parentElement).toHaveClass('no-drag');
  });

  it('keeps room at the left for the macOS traffic lights', () => {
    expect(renderOn('darwin')).toHaveStyle({ paddingLeft: '80px' });
  });

  it('keeps none in full screen, where the traffic lights hide', () => {
    useWindowStore.setState({ isFullscreen: true });
    expect(renderOn('darwin').style.paddingLeft).toBe('');
  });

  it('keeps room at the right for the Windows caption buttons, as tall as the title bar there', () => {
    const row = renderOn('win32');
    expect(row).toHaveStyle({ paddingRight: '138px', height: '40px' });
  });

  it("draws Linux's window controls at its right end", () => {
    renderOn('linux');
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });
});
