/** The backend travels with the ID through saved layouts and workspace sync.
 * Legacy random IDs have twelve characters and cannot match this namespace. */
export const NATIVE_TERMINAL_PREFIX = 'npty_';

export function isNativeTerminal(id: string): boolean {
  return /^npty_[A-Za-z0-9_-]{12}$/.test(id);
}
