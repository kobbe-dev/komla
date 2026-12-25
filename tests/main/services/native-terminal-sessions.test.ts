import { beforeEach, expect, it, vi } from 'vitest';

import {
  nativeTerminalIds,
  nativeTerminalLaunch,
} from '../../../src/main/services/native-terminal-sessions';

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
  ssh.run.mockResolvedValueOnce(live);
  ssh.runWithInput.mockRejectedValueOnce(new Error('connection lost'));
  await attach('start');
  expect(ssh.runWithInput).toHaveBeenCalledOnce();
  expect(ssh.openTerminalStream).toHaveBeenCalledExactlyOnceWith(
    host,
    expect.stringContaining(run),
    expect.any(AbortSignal),
    undefined,
    false
  );
});

it('lets the helper resolve the current owner without listing sessions or starting a replacement', async () => {
  await attach('reconnect');
  expect(ssh.run).not.toHaveBeenCalled();
  expect(ssh.runWithInput).not.toHaveBeenCalled();
  expect(ssh.openTerminalStream).toHaveBeenCalledExactlyOnceWith(
    host,
    expect.stringMatching(/follow .*current.* 80 24$/),
    expect.any(AbortSignal),
    undefined,
    false
  );
});

it('pins a successful start to the returned run without a separate lookup', async () => {
  ssh.runWithInput.mockResolvedValueOnce(JSON.stringify({ version: 1, id, run }));
  await attach('start');
  expect(ssh.run).not.toHaveBeenCalled();
  expect(ssh.openTerminalStream).toHaveBeenCalledExactlyOnceWith(
    host,
    expect.stringContaining(run),
    expect.any(AbortSignal),
    undefined,
    false
  );
});

it('shares overlapping host inventories without caching stale runs', async () => {
  ssh.run.mockResolvedValueOnce(live).mockResolvedValueOnce('[]');
  const ids = (target: string) => nativeTerminalIds(host, '/home/dev', [target], true);
  expect(await Promise.all([ids(id), ids('npty_otherabc1234')])).toEqual([
    new Set([id]),
    new Set(),
  ]);
  expect(ssh.run).toHaveBeenCalledOnce();
  expect(await ids(id)).toEqual(new Set());
  expect(ssh.run).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  'checks replacement or exit with a fresh inventory (background %s)',
  async (background) => {
    let finish!: (value: string) => void;
    ssh.run
      .mockReturnValueOnce(
        new Promise<string>((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValueOnce(live);
    const check = () =>
      nativeTerminalIds(host, '/home/dev', [id], background, { fresh: background });
    const earlier = nativeTerminalIds(host, '/home/dev', [id], true);
    await vi.waitFor(() => expect(ssh.run).toHaveBeenCalledOnce());
    const later = check();
    await vi.waitFor(() => expect(ssh.run).toHaveBeenCalledTimes(2));
    finish('[]');
    expect(await Promise.all([earlier, later])).toEqual([new Set(), new Set([id])]);
  }
);
