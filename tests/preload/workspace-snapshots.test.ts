// @vitest-environment jsdom

import { expect, it, vi } from 'vitest';

import { createDeferred } from '../setup';

import type { Workspace } from '../../src/shared/types';

const { read, expose } = vi.hoisted(() => ({ read: vi.fn(), expose: vi.fn() }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: expose },
  ipcRenderer: { invoke: read, on: vi.fn() },
  webUtils: {},
}));

it('re-reads a late snapshot after a newer empty list removed the last workspace', async () => {
  const delayed = createDeferred<{ revision: number; workspaces: Workspace[] }>();
  read
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ revision: 2, workspaces: [] })
    .mockResolvedValueOnce({ revision: 3, workspaces: [] });
  vi.stubGlobal('process', { ...process, getSystemVersion: () => '1' });
  try {
    await import('../../src/preload/index');
  } finally {
    vi.unstubAllGlobals();
  }
  const api = expose.mock.calls.find(([key]) => key === 'api')?.[1] as Window['api'];
  const list = api.getWorkspaces;
  const old = list();
  expect(await list()).toEqual([]);
  delayed.resolve({ revision: 1, workspaces: [{ id: 'gone' } as Workspace] });
  expect(await old).toEqual([]);
  expect(read).toHaveBeenCalledTimes(3);
});
