import { ArrowsClockwise, Copy, DownloadSimple } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { LinuxWindowControlsEnd } from '@/components/layout/LinuxWindowControls';
import { useTopRowStyle } from '@/components/layout/title-bar-metrics';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { ToastItem } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { downloadViewerFile } from '@/lib/download-viewer-file';
import { setMonacoPalette } from '@/lib/monaco-loader';
import {
  applyPalette,
  getActivePalette,
  pausePaletteCache,
  readStoredPaletteId,
  syncWindowsTitleBarOverlay,
} from '@/lib/palette-runtime';
import { applyAccent, readStoredAccent } from '@/lib/primary-color';
import { isShortcutEventClaimed } from '@/lib/shortcut-claims';
import { quickLookItemKey } from '@/stores/quick-look.store';
import { useToastStore } from '@/stores/toast.store';
import { useWindowStore } from '@/stores/window.store';

import { getViewableFileKind } from '../../../shared/image-utils';

import { PaneOutline } from './PaneOutline';
import {
  copyReference,
  CorrectedNotice,
  EntryIcon,
  fileName,
  folderOf,
  getCopyReferenceShortcutLabel,
  isCopyReference,
  isolatedLtr,
  QuickLookBody,
  ReferenceMenu,
  referenceTo,
  VIEW_MODE_OPTIONS,
  type ShownEditor,
} from './QuickLookDialog';

import type {
  AgentsMenuBarTheme,
  QuickLookViewMode,
  QuickLookWindowPayload,
} from '../../../shared/types';

/**
 * A Quick Look document popped out into its own Komla window so the user can keep reading it
 * side-by-side while working in Komla. Supports local and SSH files across all Quick Look types.
 */
export function PoppedOutQuickLook() {
  const [payload, setPayload] = useState<QuickLookWindowPayload | null>(null);
  const [theme, setTheme] = useState<AgentsMenuBarTheme | null>(null);
  const [viewMode, setViewMode] = useState<QuickLookViewMode>('preview');
  const [reloadCount, setReloadCount] = useState(0);
  const shownEditor = useRef<ShownEditor | null>(null);
  const readySent = useRef(false);
  const topRowStyle = useTopRowStyle();

  useEffect(() => {
    const unsubscribers = [
      window.api.onQuickLookWindowState((next) => {
        setPayload(next);
        setTheme(next.theme);
        setViewMode(next.viewMode);
      }),
      window.api.onQuickLookWindowTheme((nextTheme) => {
        setTheme(nextTheme);
      }),
      window.api.onWindowFullscreenChange((isFullscreen) => {
        useWindowStore.getState().setIsFullscreen(isFullscreen);
      }),
    ];
    void window.api.isWindowFullscreen().then((isFullscreen) => {
      useWindowStore.getState().setIsFullscreen(isFullscreen);
    });
    // Main sends state once this page asks, so no initial message is missed.
    window.api.requestQuickLookWindowState();
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, []);

  useEffect(() => {
    const syncStoredPalette = () => {
      pausePaletteCache(true);
      applyPalette(readStoredPaletteId());
      const accent = readStoredAccent();
      if (accent) applyAccent(accent, getActivePalette().mode);
    };
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === 'komla.palette' ||
        event.key === 'komla.customPalette' ||
        event.key === 'komla.accent'
      ) {
        syncStoredPalette();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useLayoutEffect(() => {
    if (!theme) return;
    pausePaletteCache(true);
    applyPalette(readStoredPaletteId());
    const classes = theme.className.split(/\s+/);
    const themeMode = classes.includes('light')
      ? 'light'
      : classes.includes('dark')
        ? 'dark'
        : null;
    if (themeMode && getActivePalette().mode !== themeMode) {
      setMonacoPalette(themeMode, null, null);
    }
    document.documentElement.className = theme.className;
    document.documentElement.style.cssText = theme.style;
    syncWindowsTitleBarOverlay();
  }, [theme]);

  useLayoutEffect(() => {
    if (!payload) return;
    document.title = fileName(payload.item.path);
    if (readySent.current) return;
    const frame = requestAnimationFrame(() => {
      readySent.current = true;
      window.api.quickLookWindowReady();
    });
    return () => cancelAnimationFrame(frame);
  }, [payload]);

  useEffect(() => {
    if (!payload) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isShortcutEventClaimed(event)) return;
      if (isCopyReference(event)) {
        event.preventDefault();
        copyReference(referenceTo(payload.item, shownEditor.current));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [payload]);

  if (!payload) return null;

  const { workspaceId, item, onSshHost } = payload;
  const name = fileName(item.path);
  const kind = getViewableFileKind(item.path);
  const reference = () => referenceTo(item, shownEditor.current);

  return (
    <TooltipProvider delayDuration={350}>
      <div className="flex h-screen w-full flex-col overflow-hidden bg-[oklch(var(--chrome))]">
        <div
          className="quick-look-chrome drag-region flex shrink-0 items-center gap-2 px-1.5"
          style={topRowStyle}
        >
          <ReferenceMenu item={item} reference={reference}>
            <div
              className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-lg border border-foreground/10 bg-foreground/[0.03] pr-0.5 pl-2.5 text-[13px]"
              title={item.path}
            >
              <EntryIcon item={item} className="size-4" />
              <span className="flex min-w-0 flex-1">
                <span className="min-w-0 truncate text-muted-foreground" dir="rtl">
                  {isolatedLtr(folderOf(item.path))}
                </span>
                <span className="max-w-full shrink-0 truncate text-[13px] leading-5 font-medium tracking-normal">
                  {name}
                </span>
              </span>
              <IconButton
                label="Copy @path"
                shortcut={getCopyReferenceShortcutLabel()}
                size="xs"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => copyReference(reference())}
              >
                <Copy className="size-3.5" />
              </IconButton>
            </div>
          </ReferenceMenu>
          <IconButton
            label="Reload"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setReloadCount((count) => count + 1)}
          >
            <ArrowsClockwise className="size-3.5" />
          </IconButton>
          {(kind === 'html' || kind === 'markdown') && (
            <div onMouseDown={(event) => event.preventDefault()}>
              <SegmentedControl
                aria-label="View"
                iconOnly
                value={viewMode}
                onValueChange={setViewMode}
                options={VIEW_MODE_OPTIONS}
              />
            </div>
          )}
          {onSshHost && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5"
              onClick={() => void downloadViewerFile(workspaceId, item.terminalId, item.source)}
            >
              <DownloadSimple className="size-3.5" />
              Download
            </Button>
          )}
          <LinuxWindowControlsEnd />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-(--pane-gap) pb-(--pane-gap)">
          <div className="relative flex min-h-0 flex-1 flex-col overflow-clip rounded-(--pane-radius) bg-background">
            {item.correctedFrom && <CorrectedNotice printed={item.correctedFrom} />}
            <QuickLookBody
              key={`${quickLookItemKey(item)}:${item.lineNumber ?? ''}:${reloadCount}`}
              workspaceId={workspaceId}
              item={item}
              kind={kind}
              name={name}
              viewMode={viewMode}
              shownEditor={shownEditor}
            />
            <PaneOutline focused={false} />
          </div>
        </div>
      </div>
      <PoppedOutToastStack />
    </TooltipProvider>
  );
}

function PoppedOutToastStack() {
  const toasts = useToastStore((s) => s.toasts);
  return (
    <div role="status" aria-live="polite">
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed right-4 bottom-4 z-[100] flex flex-col gap-2">
          {toasts.map((toast) => (
            <ToastItem key={toast.id} toast={toast} />
          ))}
        </div>
      )}
    </div>
  );
}
