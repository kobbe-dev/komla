import { ipcErrorMessage } from './ipc-error-message';

/** What to tell someone about a failed remote-control step, and the raw text behind it. */
export interface RemoteErrorText {
  /** Plain text for a toast or callout. */
  message: string;
  /** The original error, when `message` replaced it with a known explanation. */
  details: string | null;
}

// install-identity.service and the secure-storage helpers say this when safeStorage can't keep
// keys: no keyring on Linux, a locked keychain, or Electron's unprotected basic_text backend.
const SECURE_STORAGE_PATTERN =
  /safeStorage|secure storage|basic_text|libsecret|kwallet|keychain may be locked or unavailable/i;

function currentPlatform(): string | undefined {
  return typeof window === 'undefined' ? undefined : window.api?.platform;
}

function secureStorageText(platform: string | undefined): string {
  if (platform === 'linux') {
    return 'No keyring found. Komla keeps remote keys in your system keyring. Install or unlock GNOME Keyring or KWallet, then try again.';
  }
  if (platform === 'darwin') {
    return 'Keychain unavailable. Komla keeps remote keys in your keychain. Unlock it, then try again.';
  }
  return "Secure storage unavailable. Komla keeps remote keys in your system's secure storage. Sign out and back in, then try again.";
}

/**
 * Turns an error from starting remote control or pairing into plain text: a known cause gets its
 * fix, anything else loses Electron's "Error invoking remote method" wrapper and gets `action`
 * ("Couldn't start pairing") in front.
 */
export function describeRemoteError(
  action: string,
  error: unknown,
  platform: string | undefined = currentPlatform()
): RemoteErrorText {
  const raw = error instanceof Error ? error.message : String(error);
  if (SECURE_STORAGE_PATTERN.test(raw)) {
    return { message: secureStorageText(platform), details: raw };
  }
  return { message: `${action}: ${ipcErrorMessage(error)}`, details: null };
}

/** A start problem from the main process, with a known cause replaced by its fix. */
export function describeRemoteStartProblem(
  problem: string,
  platform: string | undefined = currentPlatform()
): string {
  return SECURE_STORAGE_PATTERN.test(problem) ? secureStorageText(platform) : problem;
}
