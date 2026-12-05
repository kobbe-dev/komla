import { describe, expect, it } from 'vitest';

import {
  describeRemoteError,
  describeRemoteStartProblem,
} from '../../../src/renderer/lib/remote-pairing-errors';

const KEYRING_ERROR = new Error(
  "Error invoking remote method 'remote-control:direct-start-pairing': Error: Cannot access install identity: OS secure storage (Electron safeStorage) is unavailable or has selected the unprotected basic_text backend. On Linux this typically means no keyring (libsecret/kwallet) is configured for the current session."
);

describe('describeRemoteError', () => {
  it('names the missing keyring and its fix on Linux, keeping the raw error as details', () => {
    expect(describeRemoteError("Couldn't start pairing", KEYRING_ERROR, 'linux')).toEqual({
      message:
        'No keyring found. Komla keeps remote keys in your system keyring. Install or unlock GNOME Keyring or KWallet, then try again.',
      details: KEYRING_ERROR.message,
    });
  });

  it('words the secure-storage failure for macOS and Windows', () => {
    expect(describeRemoteError('x', KEYRING_ERROR, 'darwin').message).toMatch(
      /^Keychain unavailable\. .*Unlock it/
    );
    expect(describeRemoteError('x', KEYRING_ERROR, 'win32').message).toMatch(
      /^Secure storage unavailable\./
    );
  });

  it('recognizes a locked keychain', () => {
    const error = new Error(
      'Failed to encrypt new install identity. The OS keychain may be locked or unavailable. Unlock the keychain (or restart the session that owns it) and retry.'
    );
    expect(describeRemoteError('x', error, 'linux').message).toMatch(/^No keyring found\./);
  });

  it("strips Electron's IPC wrapper from any other error", () => {
    const error = new Error(
      "Error invoking remote method 'remote-control:direct-start': Error: port 52864 is in use"
    );
    expect(describeRemoteError("Couldn't turn on remote control", error, 'linux')).toEqual({
      message: "Couldn't turn on remote control: port 52864 is in use",
      details: null,
    });
    expect(describeRemoteError('Failed', 'plain text', 'linux').message).toBe('Failed: plain text');
  });
});

describe('describeRemoteStartProblem', () => {
  it('replaces a keyring problem with its fix and leaves others alone', () => {
    expect(
      describeRemoteStartProblem(
        "Remote control didn't start: OS secure storage (Electron safeStorage) is unavailable.",
        'linux'
      )
    ).toMatch(/^No keyring found\./);
    expect(describeRemoteStartProblem('Port taken. Komla keeps trying.', 'linux')).toBe(
      'Port taken. Komla keeps trying.'
    );
  });
});
