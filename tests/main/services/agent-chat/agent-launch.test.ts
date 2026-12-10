/* eslint-disable import/order -- Vitest needs the mocked modules declared before their imports. */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { describe, expect, it, vi } from 'vitest';

import { pinPlatform } from '../../../helpers/platform';
import { mockElectron } from '../../../mocks/electron';

vi.mock('electron', () => mockElectron());
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: true } }));
vi.mock('../../../../src/main/lib/wsl', () => ({ isWslMode: () => false }));
const shell = vi.hoisted(() => ({ path: '/bin/sh' }));
vi.mock('../../../../src/main/lib/shell', () => ({ getShell: () => shell.path }));
vi.mock('../../../../src/main/services/paths', () => ({ getKomlaBasePath: () => '/komla' }));

import {
  AGENT_LAUNCH_SPECS,
  installedLocalAgents,
  processCommand,
} from '../../../../src/main/services/agent-chat/agent-launch';

describe('ACP adapters', () => {
  const adapters = Object.values(AGENT_LAUNCH_SPECS).flatMap((spec) =>
    spec.adapter ? [spec.adapter] : []
  );

  it.each(adapters)('ships a lockfile pinning $packageName@$version', (adapter) => {
    const folder = join(process.cwd(), 'resources', 'acp-adapters', adapter.folder);
    const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const lock = JSON.parse(readFileSync(join(folder, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string; integrity?: string }>;
    };
    expect(manifest.dependencies).toEqual({ [adapter.packageName]: adapter.version });
    expect(lock.packages[`node_modules/${adapter.packageName}`]?.version).toBe(adapter.version);
    const dependencies = Object.entries(lock.packages).filter(([key]) => key !== '');
    expect(dependencies.every(([, entry]) => entry.integrity)).toBe(true);
  });
});

describe('processCommand', () => {
  it('runs a program as it is', () => {
    pinPlatform('linux');
    expect(processCommand('/usr/bin/agy', ['acp'], {})).toEqual({
      command: '/usr/bin/agy',
      args: ['acp'],
      env: {},
    });
  });

  it('runs a Windows .cmd script through cmd.exe with each part quoted', () => {
    pinPlatform('win32');
    const env = { ComSpec: 'C:\\Windows\\system32\\cmd.exe' };
    expect(
      processCommand('C:\\Program Files\\nodejs\\npm.cmd', ['ci', '--omit=optional'], env)
    ).toEqual({
      command: 'C:\\Windows\\system32\\cmd.exe',
      args: ['/d', '/s', '/c', '""C:\\Program Files\\nodejs\\npm.cmd" "ci" "--omit=optional""'],
      env,
      windowsVerbatimArguments: true,
    });
  });

  it('runs a Windows .exe as it is', () => {
    pinPlatform('win32');
    expect(processCommand('C:\\tools\\agy.exe', ['acp'], {}).windowsVerbatimArguments).toBe(
      undefined
    );
  });
});

describe.skipIf(process.platform === 'win32')('installedLocalAgents', () => {
  it('finds the agents whose CLI is on PATH, as a launch looks them up', async () => {
    const root = mkdtempSync(join(tmpdir(), 'komla-local-agents-'));
    try {
      for (const name of ['claude', 'agy']) {
        writeFileSync(join(root, name), '#!/bin/sh\n');
        chmodSync(join(root, name), 0o755);
      }
      // A file that isn't executable doesn't count.
      writeFileSync(join(root, 'codex'), '');
      const agents = await installedLocalAgents({ PATH: `${root}:/usr/bin:/bin`, HOME: root });
      expect(agents).toEqual(['claude', 'antigravity']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('can’t tell when the login shell doesn’t say its PATH', async () => {
    shell.path = '/bin/false';
    try {
      expect(await installedLocalAgents({ PATH: '/usr/bin:/bin' })).toBeNull();
    } finally {
      shell.path = '/bin/sh';
    }
  });
});
