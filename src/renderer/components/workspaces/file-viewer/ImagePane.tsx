import { useState, useRef, useCallback } from 'react';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { useToastStore } from '@/stores/toast.store';

import { useImageFrame, ZoomableImage, ZoomControls, type ImageZoom } from './ZoomableImage';

interface ImagePaneProps {
  data: string;
  mimeType: string;
  fileName: string;
}

export function ImagePane({ data, mimeType, fileName }: ImagePaneProps) {
  const [zoom, setZoom] = useState<ImageZoom>(null);
  const [shownData, setShownData] = useState(data);
  const frame = useImageFrame();
  const imgRef = useRef<HTMLImageElement>(null);

  // Reset zoom when image data changes
  if (shownData !== data) {
    setShownData(data);
    setZoom(null);
  }

  const copyImage = useCallback(async () => {
    try {
      const pngBase64 =
        mimeType === 'image/png' ? data : imageElementToPngBase64(imgRef.current, mimeType);
      if (!pngBase64) throw new Error('Image data is empty');
      // Route through Electron's main-process clipboard rather than
      // navigator.clipboard.write: the session denies browser clipboard
      // permissions and focus/user-activation can be lost as the menu closes.
      await window.api.copyImageToClipboard(pngBase64);
      useToastStore.getState().addToast('Copied image to clipboard', 'success');
    } catch {
      useToastStore.getState().addToast('Failed to copy image', 'error');
    }
  }, [data, mimeType]);

  const fileSize = Math.ceil((data.length * 3) / 4); // approximate decoded size from base64

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="flex min-h-0 flex-1 flex-col">
            <ZoomableImage
              frame={frame}
              zoom={zoom}
              onZoomChange={setZoom}
              src={`data:${mimeType};base64,${data}`}
              alt={fileName}
              imgRef={imgRef}
            />
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => void copyImage()}>Copy Image</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <div className="flex items-center gap-3 border-t border-border bg-background px-3 py-1.5 text-xs text-muted-foreground">
        {frame.dimensions && (
          <span>
            {frame.dimensions.w} x {frame.dimensions.h}
          </span>
        )}
        <span>{formatFileSize(fileSize)}</span>
        <ZoomControls frame={frame} zoom={zoom} onZoomChange={setZoom} />
      </div>
    </div>
  );
}

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const MAX_CLIPBOARD_CANVAS_DIMENSION = 4096;

function imageElementToPngBase64(img: HTMLImageElement | null, mimeType: string): string {
  if (!img || !img.complete) throw new Error('Image not loaded');
  const allowClientFallback = mimeType === 'image/svg+xml';
  const rawWidth = img.naturalWidth || (allowClientFallback ? img.clientWidth : 0);
  const rawHeight = img.naturalHeight || (allowClientFallback ? img.clientHeight : 0);
  if (rawWidth === 0 || rawHeight === 0) throw new Error('Image has no dimensions');
  const scale = Math.min(1, MAX_CLIPBOARD_CANVAS_DIMENSION / Math.max(rawWidth, rawHeight));
  const width = Math.max(1, Math.round(rawWidth * scale));
  const height = Math.max(1, Math.round(rawHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');
  ctx.drawImage(img, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/png');
  if (!dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    throw new Error('Failed to encode image as PNG');
  }
  const base64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length);
  if (!base64) throw new Error('Failed to encode image as PNG');
  return base64;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
