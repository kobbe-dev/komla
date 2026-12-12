import { beforeEach, expect, it, vi } from 'vitest';

import { nativeTerminalLaunch } from '../../../src/main/services/native-terminal-sessions';

const ssh = vi.hoisted(() => ({
  run: vi.fn(),
  runWithInput: vi.fn(),
  openTerminalStream: vi.fn(),
}));
vi.mock('../../../src/main/services/ssh-connection.service', () => ({ sshConnectionService: ssh }));
vi.mock('../../../src/main/services/remote-companion.service', () => ({
  remoteCompanionService: { ensureInstalled: async () => '/bin/komla' },
}));

const host = { id: 'dev', name: 'Dev', hostname: 'dev' };
const id = 'npty_abcdefgh1234';
const run = 'a'.repeat(32);
const live = JSON.stringify([{ id, run, version: 1 }]);

function attach(action: 'start' | 'reconnect') {
  return nativeTerminalLaunch(host, '/home/dev', id, action, () => 'start agent', '').open(
    { cols: 80, rows: 24 },
    new AbortController().signal
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

it('attaches once after losing a start reply without resubmitting the command', async () => {
  ssh.run.mockResolvedValueOnce('[]').mockResolvedValueOnce(live);
  ssh.runWithInput.mockRejectedValueOnce(new Error('connection lost'));
  await attach('start');
  expect(ssh.runWithInput).toHaveBeenCalledOnce();
  expect(ssh.openTerminalStream).toHaveBeenCalledExactlyOnceWith(
    host,
    expect.stringContaining(run)
  );
});

it('distinguishes an ended session from a failed lookup without starting a replacement', async () => {
  ssh.run.mockResolvedValueOnce('[]').mockRejectedValueOnce(new Error('unreachable'));
  await expect(attach('reconnect')).rejects.toThrow('Remote session ended');
  await expect(attach('reconnect')).rejects.toThrow('unreachable');
  expect(ssh.runWithInput).not.toHaveBeenCalled();
  expect(ssh.openTerminalStream).not.toHaveBeenCalled();
});
