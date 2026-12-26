import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invoker, sender, subscribe } from '../../src/preload/subscribe';
import { IPC } from '../../src/shared/constants/ipc-channels';

const ipcRenderer = vi.hoisted(() => ({
  on: vi.fn(),
  removeListener: vi.fn(),
  invoke: vi.fn(),
  send: vi.fn(),
}));
vi.mock('electron', () => ({ ipcRenderer }));

describe('subscribe', () => {
  beforeEach(() => vi.clearAllMocks());

  it('passes on what the event carries, without the Electron event', () => {
    const callback = vi.fn();
    subscribe(IPC.TERMINAL_EXIT)(callback);

    const [channel, listener] = ipcRenderer.on.mock.calls[0];
    listener({ sender: 'electron' }, 'terminal-1', 1, 15);

    expect(channel).toBe(IPC.TERMINAL_EXIT);
    expect(callback.mock.calls).toEqual([['terminal-1', 1, 15]]);
  });

  it('stops only the subscription it was returned for', () => {
    const onExit = subscribe(IPC.TERMINAL_EXIT);
    const stopFirst = onExit(vi.fn());
    onExit(vi.fn());

    stopFirst();

    const [first, second] = ipcRenderer.on.mock.calls.map(([, listener]) => listener);
    expect(first).not.toBe(second);
    expect(ipcRenderer.removeListener.mock.calls).toEqual([[IPC.TERMINAL_EXIT, first]]);
  });
});

describe('invoker', () => {
  beforeEach(() => vi.clearAllMocks());

  it('forwards arguments to ipcRenderer.invoke and returns its promise', async () => {
    ipcRenderer.invoke.mockResolvedValue({ id: 'ws-1' });
    const fn = invoker(IPC.WORKSPACE_GET);
    await expect(fn('ws-1')).resolves.toEqual({ id: 'ws-1' });
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.WORKSPACE_GET, 'ws-1');
  });
});

describe('sender', () => {
  beforeEach(() => vi.clearAllMocks());

  it('forwards arguments to ipcRenderer.send', () => {
    const fn = sender(IPC.TERMINAL_WRITE);
    fn('term-1', 'echo hi\n');
    expect(ipcRenderer.send).toHaveBeenCalledWith(IPC.TERMINAL_WRITE, 'term-1', 'echo hi\n');
  });
});
