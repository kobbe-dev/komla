import { chmod, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A minimal PE image: DOS header, PE signature and an optional header with 16 data directories. */
function peImage({ pe32Plus = true, signed = false } = {}) {
  const peOffset = 0x80;
  const optionalHeader = peOffset + 24;
  const directories = optionalHeader + (pe32Plus ? 112 : 96);
  const image = Buffer.alloc(directories + 16 * 8);
  image.write('MZ', 0, 'latin1');
  image.writeUInt32LE(peOffset, 0x3c);
  image.write('PE\0\0', peOffset, 'latin1');
  image.writeUInt16LE(pe32Plus ? 0x20b : 0x10b, optionalHeader);
  image.writeUInt32LE(16, directories - 4);
  if (signed) {
    image.writeUInt32LE(0x2000, directories + 4 * 8);
    image.writeUInt32LE(0x200, directories + 4 * 8 + 4);
  }
  return image;
}

describe('Windows signing hook', () => {
  let directory: string;
  let record: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'komla-windows-sign-'));
    record = join(directory, 'jsign-calls.txt');
    const jsign = join(directory, 'jsign');
    await writeFile(
      jsign,
      `#!/bin/sh\nprintf '%s\\n' "$@" >> '${record}'\necho "storepass=$WIN_SIGN_STOREPASS" >> '${record}'\nexit "\${JSIGN_STUB_EXIT:-0}"\n`
    );
    await chmod(jsign, 0o755);
    vi.stubEnv('JSIGN', jsign);
    vi.stubEnv('WIN_SIGN_STORETYPE', 'ESIGNER');
    vi.stubEnv('WIN_SIGN_KEYSTORE', '');
    vi.stubEnv('WIN_SIGN_STOREPASS', 'user|secret');
    vi.stubEnv('WIN_SIGN_KEYPASS', '');
    vi.stubEnv('WIN_SIGN_ALIAS', 'certificate-id');
    vi.stubEnv('WIN_SIGN_CERTFILE', '');
    vi.stubEnv('WIN_SIGN_TSA_URL', '');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  async function signFile(name: string, contents: Buffer) {
    const file = join(directory, name);
    await writeFile(file, contents);
    const { default: hook } = await import('../../../scripts/windows-sign.cjs');
    await hook.sign({ path: file, name: 'Komla' });
    return file;
  }

  async function jsignCalls() {
    return readFile(record, 'utf8').catch(() => '');
  }

  it('does nothing when no signing store is configured', async () => {
    vi.stubEnv('WIN_SIGN_STORETYPE', '');

    await signFile('Komla.exe', peImage());

    expect(await jsignCalls()).toBe('');
  });

  // The jsign stub is a sh script, which Windows can't run as a command. Releases sign
  // Windows builds from macOS (see docs/RELEASING.md).
  it.skipIf(process.platform === 'win32')(
    'signs an unsigned binary without putting the password on the command line',
    async () => {
      const file = await signFile('Komla.exe', peImage({ pe32Plus: false }));

      const calls = await jsignCalls();
      expect(calls.split('\n')).toEqual([
        '--storetype',
        'ESIGNER',
        '--storepass',
        'env:WIN_SIGN_STOREPASS',
        '--alias',
        'certificate-id',
        '--alg',
        'SHA-256',
        '--tsaurl',
        'http://timestamp.digicert.com,http://timestamp.sectigo.com',
        '--tsmode',
        'RFC3161',
        '--name',
        'Komla',
        file,
        'storepass=user|secret',
        '',
      ]);
    }
  );

  it('keeps the signature of a binary that is already signed', async () => {
    await signFile('conpty.dll', peImage({ signed: true }));

    expect(await jsignCalls()).toBe('');
  });

  it('skips files that are not Windows binaries', async () => {
    await signFile('pty.node', Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]));

    expect(await jsignCalls()).toBe('');
  });

  describe('Azure Artifact Signing', () => {
    let azRecord: string;

    beforeEach(async () => {
      azRecord = join(directory, 'az-calls.txt');
      const az = join(directory, 'az');
      await writeFile(
        az,
        [
          '#!/bin/sh',
          `printf '%s\\n' "$*" >> '${azRecord}'`,
          `if [ -n "$AZ_STUB_FAIL" ]; then echo 'Please run az login' >&2; exit 1; fi`,
          'if [ -n "$AZ_STUB_EMPTY" ]; then exit 0; fi',
          'expires=$(( $(date +%s) + ${AZ_STUB_EXPIRES_IN:-3600} ))',
          `echo "{\\"accessToken\\": \\"azure-token\\", \\"expires_on\\": $expires}"`,
          '',
        ].join('\n')
      );
      await chmod(az, 0o755);
      vi.stubEnv('AZ', az);
      vi.stubEnv('WIN_SIGN_STORETYPE', 'TRUSTEDSIGNING');
      vi.stubEnv('WIN_SIGN_KEYSTORE', 'neu.codesigning.azure.net');
      vi.stubEnv('WIN_SIGN_STOREPASS', '');
      vi.stubEnv('WIN_SIGN_ALIAS', 'account/profile');
      vi.resetModules();
    });

    // The az and jsign stubs are sh scripts, which Windows can't run as commands.
    it.skipIf(process.platform === 'win32')(
      'signs with an access token from the Azure CLI and Microsoft’s timestamp server',
      async () => {
        const file = await signFile('Komla.exe', peImage());
        await signFile('komla.exe', peImage());

        // One token serves the whole build.
        expect((await readFile(azRecord, 'utf8')).trim().split('\n')).toEqual([
          'account get-access-token --resource https://codesigning.azure.net --output json',
        ]);
        const calls = (await jsignCalls()).split('\n');
        expect(calls.slice(0, 20)).toEqual([
          '--storetype',
          'TRUSTEDSIGNING',
          '--keystore',
          'neu.codesigning.azure.net',
          '--storepass',
          'env:WIN_SIGN_STOREPASS',
          '--alias',
          'account/profile',
          '--alg',
          'SHA-256',
          '--tsaurl',
          'http://timestamp.acs.microsoft.com',
          '--tsmode',
          'RFC3161',
          '--name',
          'Komla',
          file,
          'storepass=azure-token',
          '--storetype',
          'TRUSTEDSIGNING',
        ]);
      }
    );

    it.skipIf(process.platform === 'win32')(
      'uses a token given in the environment instead of the Azure CLI',
      async () => {
        vi.stubEnv('WIN_SIGN_STOREPASS', 'given-token');

        await signFile('Komla.exe', peImage());

        expect(await readFile(azRecord, 'utf8').catch(() => '')).toBe('');
        expect(await jsignCalls()).toContain('storepass=given-token');
      }
    );

    it.skipIf(process.platform === 'win32')(
      'asks the Azure CLI again for a token close to expiry',
      async () => {
        // The Azure CLI hands out its cached token until about five minutes before expiry.
        vi.stubEnv('AZ_STUB_EXPIRES_IN', '420');

        await signFile('Komla.exe', peImage());
        await signFile('komla.exe', peImage());

        expect((await readFile(azRecord, 'utf8')).trim().split('\n')).toHaveLength(2);
      }
    );

    it.skipIf(process.platform === 'win32')(
      'shares one refresh between files signed at the same time',
      async () => {
        vi.stubEnv('AZ_STUB_EXPIRES_IN', '420');
        await signFile('first.exe', peImage());
        const files = ['Komla.exe', 'komla.exe'].map((name) => join(directory, name));
        await Promise.all(files.map((file) => writeFile(file, peImage())));
        const { default: hook } = await import('../../../scripts/windows-sign.cjs');

        // Started in the same tick, both find the cached token close to expiry.
        await Promise.all(files.map((file) => hook.sign({ path: file, name: 'Komla' })));

        expect((await readFile(azRecord, 'utf8')).trim().split('\n')).toHaveLength(2);
      }
    );

    it.skipIf(process.platform === 'win32')(
      'keeps signing with a token that has time left when a refresh fails',
      async () => {
        vi.stubEnv('AZ_STUB_EXPIRES_IN', '420');
        await signFile('first.exe', peImage());
        vi.stubEnv('AZ_STUB_FAIL', '1');
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        await signFile('Komla.exe', peImage());

        expect((await readFile(azRecord, 'utf8')).trim().split('\n')).toHaveLength(2);
        expect((await jsignCalls()).match(/storepass=azure-token/g)).toHaveLength(2);
      }
    );

    it.skipIf(process.platform === 'win32')(
      'fails the build when the Azure CLI prints no token',
      async () => {
        vi.stubEnv('AZ_STUB_EMPTY', '1');

        await expect(signFile('Komla.exe', peImage())).rejects.toThrow('printed no access token');
        expect(await jsignCalls()).toBe('');
      }
    );

    it.skipIf(process.platform === 'win32')(
      'fails the build with a hint when the Azure CLI has no token',
      async () => {
        vi.stubEnv('AZ_STUB_FAIL', '1');

        await expect(signFile('Komla.exe', peImage())).rejects.toThrow('az login');
        expect(await jsignCalls()).toBe('');
      }
    );
  });

  // The jsign stub is a sh script, which Windows can't run as a command.
  it.skipIf(process.platform === 'win32')('fails the build when jsign fails', async () => {
    vi.stubEnv('JSIGN_STUB_EXIT', '2');

    await expect(signFile('Komla.exe', peImage())).rejects.toThrow('exited with 2');
  });
});
