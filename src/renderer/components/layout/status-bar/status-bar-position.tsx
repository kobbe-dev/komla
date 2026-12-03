import { useConfigStore } from '@/stores/config.store';

import { DEFAULT_STATUS_BAR_POSITION } from '../../../../shared/lib/status-bar-size';

/** Whether the status bar shows, along the top of the window rather than the bottom. */
export function useStatusBarAtTop(): boolean {
  return useConfigStore(
    (s) =>
      s.config?.showStatusBar !== false &&
      (s.config?.statusBarPosition ?? DEFAULT_STATUS_BAR_POSITION) === 'top'
  );
}

/**
 * The side the bar's popovers, menus and tooltips open on: away from the window's edge, into the
 * window, so above the bar at the bottom and below it at the top.
 */
export function useStatusBarPopoverSide(): 'top' | 'bottom' {
  return useStatusBarAtTop() ? 'bottom' : 'top';
}
