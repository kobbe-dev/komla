import { beforeEach, describe, expect, it, vi } from 'vitest';

import { subscribe } from '../../src/preload/subscribe';
import { IPC } from '../../src/shared/constants/ipc-channels';

const ipcRenderer = vi.hoisted(() => ({ on: vi.fn(), removeListener: vi.fn() }));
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
