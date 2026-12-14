/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ImagePane } from '../../../../../src/renderer/components/workspaces/file-viewer/ImagePane';
import { useToastStore } from '../../../../../src/renderer/stores/toast.store';

class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(element: HTMLElement) {
    Object.defineProperty(element, 'clientWidth', { configurable: true, value: 800 });
    Object.defineProperty(element, 'clientHeight', { configurable: true, value: 600 });
    this.callback([], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

function renderImage(
  props?: Partial<{
    data: string;
    mimeType: string;
    fileName: string;
    naturalWidth: number;
    naturalHeight: number;
    complete: boolean;
  }>
) {
  const {
    data = 'aW1hZ2U=',
    mimeType = 'image/png',
    fileName = 'shot.png',
    naturalWidth = 1600,
    naturalHeight = 600,
    complete = true,
  } = props ?? {};
  render(<ImagePane data={data} mimeType={mimeType} fileName={fileName} />);
  const image = screen.getByRole('img', { name: fileName });
  Object.defineProperty(image, 'naturalWidth', { configurable: true, value: naturalWidth });
  Object.defineProperty(image, 'naturalHeight', { configurable: true, value: naturalHeight });
  Object.defineProperty(image, 'complete', { configurable: true, value: complete });
  if (complete) {
    fireEvent.load(image);
  }
  return { viewer: screen.getByRole('group', { name: `${fileName} image viewer` }), image };
}

describe('ImagePane', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    Element.prototype.setPointerCapture = vi.fn();
    useToastStore.setState({ toasts: [] });
    Object.assign(window, {
      api: {
        ...window.api,
        copyImageToClipboard: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  it('fits a large image and shows its zoom against the real size', () => {
    const { image } = renderImage();

    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(image.style.transform).toBe('translate(0px, 150px) scale(0.5)');
  });

  it('zooms toward the cursor on pinch and pans on plain scrolling', () => {
    const { viewer, image } = renderImage();

    fireEvent.wheel(viewer, {
      ctrlKey: true,
      deltaY: -100 * Math.log(1.2),
      clientX: 0,
      clientY: 0,
    });
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(image.style.transform).toMatch(/^translate\(0px, 120px\) scale\(0\.6/);

    // A mouse-wheel notch zooms one modest step, not a jump
    fireEvent.wheel(viewer, { ctrlKey: true, deltaY: -100, clientX: 0, clientY: 0 });
    expect(screen.getByText('77%')).toBeInTheDocument();

    fireEvent.wheel(viewer, { deltaX: 300, deltaY: 0 });
    expect(image.style.transform).toMatch(/^translate\(-300px, /);
  });

  it('pans a zoomed image by dragging, stopping at its edges', () => {
    const { viewer, image } = renderImage();
    fireEvent.doubleClick(viewer, { clientX: 0, clientY: 300 });

    fireEvent.pointerDown(viewer, { button: 0, clientX: 500, clientY: 300 });
    fireEvent.pointerMove(viewer, { clientX: 300, clientY: 300 });
    expect(image.style.transform).toBe('translate(-200px, 0px) scale(1)');

    fireEvent.pointerMove(viewer, { clientX: -5000, clientY: 300 });
    fireEvent.pointerUp(viewer);
    expect(image.style.transform).toBe('translate(-800px, 0px) scale(1)');
  });

  it('toggles fit and actual size with double-click, buttons and keys', async () => {
    const user = userEvent.setup();
    const { viewer } = renderImage();

    fireEvent.doubleClick(viewer, { clientX: 400, clientY: 300 });
    expect(screen.getByText('100%')).toBeInTheDocument();
    fireEvent.doubleClick(viewer, { clientX: 400, clientY: 300 });
    expect(screen.getByText('50%')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByText('67%')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Fit' }));
    expect(screen.getByText('50%')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '1:1' }));
    expect(screen.getByText('100%')).toBeInTheDocument();

    viewer.focus();
    await user.keyboard('0');
    expect(screen.getByText('50%')).toBeInTheDocument();
    await user.keyboard('-');
    expect(screen.getByText('33%')).toBeInTheDocument();
    await user.keyboard('1');
    expect(screen.getByText('100%')).toBeInTheDocument();
  });

  it('copies a PNG image via the main-process clipboard IPC from the context menu', async () => {
    const user = userEvent.setup();
    const { viewer } = renderImage({ data: 'cG5nLWJ5dGVz', mimeType: 'image/png' });

    fireEvent.contextMenu(viewer);
    await user.click(await screen.findByRole('menuitem', { name: 'Copy Image' }));

    await waitFor(() => {
      expect(window.api.copyImageToClipboard).toHaveBeenCalledWith('cG5nLWJ5dGVz');
    });
    expect(useToastStore.getState().toasts).toContainEqual(
      expect.objectContaining({ message: 'Copied image to clipboard', type: 'success' })
    );
  });

  it('converts non-PNG images via canvas before copying to the clipboard', async () => {
    const user = userEvent.setup();
    const drawImage = vi.fn();
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    const toDataURLSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,Y29udmVydGVkLXBuZw==');

    try {
      const { viewer, image } = renderImage({
        data: 'anBlZy1ieXRlcw==',
        mimeType: 'image/jpeg',
        fileName: 'photo.jpg',
      });

      fireEvent.contextMenu(viewer);
      await user.click(await screen.findByRole('menuitem', { name: 'Copy Image' }));

      await waitFor(() => {
        expect(window.api.copyImageToClipboard).toHaveBeenCalledWith('Y29udmVydGVkLXBuZw==');
      });
      expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 1600, 600);
      expect(useToastStore.getState().toasts).toContainEqual(
        expect.objectContaining({ message: 'Copied image to clipboard', type: 'success' })
      );
    } finally {
      getContextSpy.mockRestore();
      toDataURLSpy.mockRestore();
    }
  });

  it('shows an error toast when copying the image fails', async () => {
    const user = userEvent.setup();
    vi.mocked(window.api.copyImageToClipboard).mockRejectedValueOnce(new Error('clipboard busy'));
    const { viewer } = renderImage();

    fireEvent.contextMenu(viewer);
    await user.click(await screen.findByRole('menuitem', { name: 'Copy Image' }));

    await waitFor(() => {
      expect(useToastStore.getState().toasts).toContainEqual(
        expect.objectContaining({ message: 'Failed to copy image', type: 'error' })
      );
    });
  });

  it('fails fast without invoking IPC for empty PNG data', async () => {
    const user = userEvent.setup();
    const { viewer } = renderImage({ data: '', mimeType: 'image/png' });

    fireEvent.contextMenu(viewer);
    await user.click(await screen.findByRole('menuitem', { name: 'Copy Image' }));

    await waitFor(() => {
      expect(useToastStore.getState().toasts).toContainEqual(
        expect.objectContaining({ message: 'Failed to copy image', type: 'error' })
      );
    });
    expect(window.api.copyImageToClipboard).not.toHaveBeenCalled();
  });

  it('refuses to copy an incomplete or zero-dimension raster image', async () => {
    const user = userEvent.setup();
    const { viewer, image } = renderImage({
      data: 'anBlZy1ieXRlcw==',
      mimeType: 'image/jpeg',
      fileName: 'broken.jpg',
      naturalWidth: 0,
      naturalHeight: 0,
      complete: true,
    });
    Object.defineProperty(image, 'clientWidth', { configurable: true, value: 100 });
    Object.defineProperty(image, 'clientHeight', { configurable: true, value: 100 });

    fireEvent.contextMenu(viewer);
    await user.click(await screen.findByRole('menuitem', { name: 'Copy Image' }));

    await waitFor(() => {
      expect(useToastStore.getState().toasts).toContainEqual(
        expect.objectContaining({ message: 'Failed to copy image', type: 'error' })
      );
    });
    expect(window.api.copyImageToClipboard).not.toHaveBeenCalled();
  });

  it('clamps oversized non-PNG canvas dimensions proportionally before encoding', async () => {
    const user = userEvent.setup();
    const drawImage = vi.fn();
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    const toDataURLSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,c2NhbGVkLXBuZw==');

    try {
      const { viewer, image } = renderImage({
        data: 'c3Zn',
        mimeType: 'image/svg+xml',
        fileName: 'huge.svg',
        naturalWidth: 8192,
        naturalHeight: 4096,
      });

      fireEvent.contextMenu(viewer);
      await user.click(await screen.findByRole('menuitem', { name: 'Copy Image' }));

      await waitFor(() => {
        expect(window.api.copyImageToClipboard).toHaveBeenCalledWith('c2NhbGVkLXBuZw==');
      });
      expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 4096, 2048);
    } finally {
      getContextSpy.mockRestore();
      toDataURLSpy.mockRestore();
    }
  });

  it('shows an error toast when canvas encoding returns an empty data URL', async () => {
    const user = userEvent.setup();
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    const toDataURLSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:,');

    try {
      const { viewer } = renderImage({
        data: 'anBlZy1ieXRlcw==',
        mimeType: 'image/jpeg',
        fileName: 'photo.jpg',
      });

      fireEvent.contextMenu(viewer);
      await user.click(await screen.findByRole('menuitem', { name: 'Copy Image' }));

      await waitFor(() => {
        expect(useToastStore.getState().toasts).toContainEqual(
          expect.objectContaining({ message: 'Failed to copy image', type: 'error' })
        );
      });
      expect(window.api.copyImageToClipboard).not.toHaveBeenCalled();
    } finally {
      getContextSpy.mockRestore();
      toDataURLSpy.mockRestore();
    }
  });
});
