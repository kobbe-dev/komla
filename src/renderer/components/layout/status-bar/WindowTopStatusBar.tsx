import { LinuxWindowControls } from '../LinuxWindowControls';
import {
  MAC_TRAFFIC_LIGHT_INSET_PX,
  WINDOWS_CAPTION_BUTTONS_WIDTH_PX,
  titleBarHeightPx,
  useHasTrafficLights,
} from '../title-bar-metrics';

import type { ReactNode } from 'react';

// A hairline between the bar's items and the window controls, as in the title bar.
const WINDOW_CONTROLS_DIVIDER_CLASS = 'h-4 w-px shrink-0 bg-foreground/15';

/**
 * The window's top row while the status bar runs along the top: the bar across the whole window,
 * over the sidebar too, with the window's controls at its ends (the macOS traffic lights, the
 * Windows caption buttons, Linux's own). As tall as the title bar, so the controls sit where they
 * do in it. Only its ends, around the controls, move the window: the bar itself takes clicks.
 */
export function WindowTopStatusBar({ children }: { children: ReactNode }) {
  const hasTrafficLights = useHasTrafficLights();
  const platform = window.api.platform;
  return (
    <div
      data-window-top-status-bar=""
      className="window-chrome drag-region relative flex w-full shrink-0 items-center border-b border-border/40"
      style={{
        height: titleBarHeightPx(),
        ...(hasTrafficLights && { paddingLeft: MAC_TRAFFIC_LIGHT_INSET_PX }),
        ...(platform === 'win32' && { paddingRight: WINDOWS_CAPTION_BUTTONS_WIDTH_PX }),
      }}
    >
      {/* The bar takes clicks and right-clicks across its whole length, its menu among them; the
          rows below it move the window. */}
      <div className="no-drag min-w-0 flex-1">{children}</div>
      {platform === 'linux' && (
        <div className="flex shrink-0 items-center pr-2">
          <div aria-hidden className={`mx-2 ${WINDOW_CONTROLS_DIVIDER_CLASS}`} />
          <LinuxWindowControls />
        </div>
      )}
      {/* At the edge of the Windows caption buttons, as in the title bar. */}
      {platform === 'win32' && (
        <div
          aria-hidden
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${WINDOW_CONTROLS_DIVIDER_CLASS}`}
          style={{ right: WINDOWS_CAPTION_BUTTONS_WIDTH_PX + 2 }}
        />
      )}
    </div>
  );
}
