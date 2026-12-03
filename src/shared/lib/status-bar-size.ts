/** How tall the status bar is. */
export const STATUS_BAR_SIZES = ['small', 'medium', 'large'] as const;

export type StatusBarSize = (typeof STATUS_BAR_SIZES)[number];

export const DEFAULT_STATUS_BAR_SIZE: StatusBarSize = 'medium';

/** Which edge of the window the status bar runs along. The top keeps it clear of a Dock that
 *  slides up from the bottom of the screen. */
export const STATUS_BAR_POSITIONS = ['bottom', 'top'] as const;

export type StatusBarPosition = (typeof STATUS_BAR_POSITIONS)[number];

export const DEFAULT_STATUS_BAR_POSITION: StatusBarPosition = 'bottom';
