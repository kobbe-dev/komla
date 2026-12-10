/* eslint-disable import/order -- Vitest needs the mocked modules declared before their imports. */
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mockElectron } from '../../../mocks/electron';

vi.mock('electron', () => mockElectron());
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: true } }));
vi.mock('../../../../src/main/lib/module-path', () => ({
  MAIN_BUNDLE_DIR: join(process.cwd(), 'out', 'main'),
}));
vi.mock('../../../../src/main/lib/wsl', () => ({ isWslMode: () => false }));
vi.mock('../../../../src/main/lib/shell', () => ({ getShell: () => '/bin/sh' }));
vi.mock('../../../../src/main/services/paths', () => ({ getKomlaBasePath: () => '/komla' }));
vi.mock('../../../../src/main/services/ssh-connection.service', () => ({
  sshConnectionService: {},
}));
vi.mock('../../../../src/main/services/ssh-workspace.service', () => ({
  sshWorkspaceService: {},
}));

import { AGENT_LAUNCH_SPECS } from '../../../../src/main/services/agent-chat/agent-launch';
import {
  adapterBin,
  parseRemoteInstalledAgents,
  remoteInstallScript,
  remoteInstalledAgentsScript,
  remoteLaunchScript,
} from '../../../../src/main/services/agent-chat/remote-agent-launch';
import { displayPath } from '../../../../src/main/services/agent-chat/transcript';

// The scripts run on an SSH host, so they're tried here in a POSIX shell, with fake programs.
describe.skipIf(process.platform === 'win32')('remote agent scripts', () => {
  let root: string;
  let bin: string;

  function program(name: string, body: string): void {
    const file = join(bin, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  }

  function run(script: string, input?: string) {
    return spawnSync('sh', ['-c', script], {
      // Only what the login shell reports puts the fake programs on PATH.
      env: { PATH: '/usr/bin:/bin', SHELL: join(root, 'login-shell') },
      input,
      encoding: 'utf8',
    });
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'komla-remote-agent-'));
    bin = join(root, 'bin');
    spawnSync('mkdir', ['-p', bin, join(root, 'work')]);
    // A login shell whose startup files print something before PATH.
    writeFileSync(
      join(root, 'login-shell'),
      `#!/bin/sh\necho 'Welcome!'\necho __KOMLA_SHELL_PATH__\necho ${bin}\n`
    );
    chmodSync(join(root, 'login-shell'), 0o755);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('runs the adapter with the host’s Node, pointed at its CLI, in the workspace', () => {
    program('claude', 'exit 0');
    program(
      'node',
      [
        'if [ "$1" = -p ]; then echo 22; exit 0; fi',
        'echo "$* cli=$CLAUDE_CODE_EXECUTABLE ws=$KOMLA_WORKSPACE_ID dir=$(pwd)"',
      ].join('\n')
    );
    const result = run(
      remoteLaunchScript(
        'claude',
        join(root, 'work'),
        { KOMLA_WORKSPACE_ID: 'ws-1' },
        'devbox',
        '/k/acp/entry.js'
      )
    );
    expect(result.stdout.trim()).toBe(
      `/k/acp/entry.js cli=${join(bin, 'claude')} ws=ws-1 dir=${join(root, 'work')}`
    );
  });

  it('says what the host is missing', () => {
    program('node', 'if [ "$1" = -p ]; then echo 20; exit 0; fi');
    const script = (agent: 'claude' | 'codex') =>
      remoteLaunchScript(agent, join(root, 'work'), {}, 'devbox', '/k/acp/entry.js');

    const noCli = run(script('codex'));
    expect(noCli.status).toBe(127);
    expect(noCli.stderr).toContain("Codex isn't installed on devbox: `codex` isn't on its PATH.");

    program('claude', 'exit 0');
    const oldNode = run(script('claude'));
    expect(oldNode.status).toBe(127);
    expect(oldNode.stderr).toContain('Claude Code chats need Node.js 22 or later on devbox.');
  });

  it('finds the agents on the host’s login PATH, whatever the login shell prints', () => {
    program('claude', 'exit 0');
    program('agy', 'exit 0');
    const result = run(remoteInstalledAgentsScript());
    expect(result.status).toBe(0);
    expect(parseRemoteInstalledAgents(result.stdout)).toEqual(['claude', 'antigravity']);
  });

  it('can’t tell when the host’s login shell doesn’t say its PATH', () => {
    program('claude', 'exit 0');
    writeFileSync(join(root, 'login-shell'), '#!/bin/sh\necho Welcome!\n');
    const result = run(remoteInstalledAgentsScript());
    expect(result.status).toBe(0);
    expect(parseRemoteInstalledAgents(result.stdout)).toBeNull();
  });

  it('finds no agents on a host without them', () => {
    const result = run(remoteInstalledAgentsScript());
    expect(result.status).toBe(0);
    expect(parseRemoteInstalledAgents(result.stdout)).toEqual([]);
  });

  it('runs an agent that serves ACP itself without an adapter', () => {
    program('agy', 'echo "agy $*"');
    const result = run(remoteLaunchScript('antigravity', root, {}, 'devbox', null));
    expect(result.stdout.trim()).toBe('agy acp');
  });

  it('installs the adapter from the lockfile it gets on stdin, all at once', () => {
    const adapter = AGENT_LAUNCH_SPECS.claude.adapter!;
    program(
      'npm',
      [
        'echo "npm $*" > npm-args',
        `mkdir -p node_modules/${adapter.packageName}/dist`,
        `touch node_modules/${adapter.packageName}/${adapterBin(adapter)}`,
      ].join('\n')
    );
    const target = join(root, 'acp-adapters', 'claude');
    const entry = join(target, 'node_modules', adapter.packageName, adapterBin(adapter));
    const result = run(
      remoteInstallScript(adapter, target, entry, '{"name":"x"}', 'devbox'),
      '{"lockfileVersion":3}'
    );
    expect(result.status).toBe(0);
    expect(readFileSync(join(target, 'package-lock.json'), 'utf8')).toBe('{"lockfileVersion":3}');
    expect(readFileSync(join(target, 'package.json'), 'utf8')).toBe('{"name":"x"}');
    expect(readFileSync(join(target, 'npm-args'), 'utf8')).toContain('npm ci --omit=optional');
    expect(existsSync(join(target, 'node_modules', adapter.packageName, 'dist/index.js'))).toBe(
      true
    );
  });

  it('leaves nothing behind when the install fails', () => {
    const adapter = AGENT_LAUNCH_SPECS.codex.adapter!;
    program('npm', 'echo "network down" >&2; exit 1');
    const target = join(root, 'acp-adapters', 'codex');
    const result = run(
      remoteInstallScript(adapter, target, join(target, 'x'), '{}', 'devbox'),
      '{}'
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('network down');
    expect(spawnSync('ls', [join(root, 'acp-adapters')], { encoding: 'utf8' }).stdout).toBe('');
  });

  it('keeps an install that finished first, which a running agent may be using', () => {
    const adapter = AGENT_LAUNCH_SPECS.codex.adapter!;
    const target = join(root, 'acp-adapters', 'codex');
    const entry = join(target, 'entry.js');
    // npm "finishes" after another install already put the adapter in place.
    program('npm', `mkdir -p ${target} && echo first > ${entry}`);
    const result = run(remoteInstallScript(adapter, target, entry, '{}', 'devbox'), '{}');
    expect(result.status).toBe(0);
    expect(readFileSync(entry, 'utf8').trim()).toBe('first');
    expect(spawnSync('ls', [join(root, 'acp-adapters')], { encoding: 'utf8' }).stdout.trim()).toBe(
      'codex'
    );
  });
});

describe('displayPath', () => {
  it('shows an SSH host’s paths relative to the workspace there', () => {
    expect(displayPath('/home/me/repo/src/a.ts', '/home/me/repo')).toBe('src/a.ts');
    expect(displayPath('/etc/hosts', '/home/me/repo')).toBe('/etc/hosts');
  });
});
