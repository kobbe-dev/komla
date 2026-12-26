/** True if the OS keyboard layout ID has easily accessible brackets and backslash. */
export function isUSLayout(layoutId: string): boolean {
  const lower = layoutId.toLowerCase();
  return (
    lower.includes('us') ||
    lower.includes('abc') ||
    lower.includes('british') ||
    lower.includes('uk') ||
    lower.includes('australian')
  );
}

/**
 * Replaces bracket/backslash shortcuts for non-US layouts (AZERTY, QWERTZ, Nordic, etc.).
 * macOS split-pane defaults use D, so those are restored after these overrides.
 */
export const UNIVERSAL_SHORTCUT_OVERRIDES: Record<string, string> = {
  'tab.next': 'Cmd+Shift+.',
  'tab.previous': 'Cmd+Shift+,',
  'pane.splitRight': 'Cmd+/',
  'pane.splitDown': 'Cmd+Shift+/',
};
