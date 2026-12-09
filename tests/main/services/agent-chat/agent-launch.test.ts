/* eslint-disable import/order -- Vitest needs the mocked modules declared before their imports. */
import { readFileSync } from 'fs';
import { join } from 'path';

import { describe, expect, it, vi } from 'vitest';

import { pinPlatform } from '../../../helpers/platform';
import { mockElectron } from '../../../mocks/electron';

vi.mock('electron', () => mockElectron());
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: true } }));
vi.mock('../../../../src/main/lib/wsl', () => ({ isWslMode: () => false }));
vi.mock('../../../../src/main/lib/shell', () => ({ getShell: () => '/bin/sh' }));
vi.mock('../../../../src/main/services/paths', () => ({ getKomlaBasePath: () => '/komla' }));

import {
  AGENT_LAUNCH_SPECS,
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
