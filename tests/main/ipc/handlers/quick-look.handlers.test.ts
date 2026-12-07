import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../../../../src/shared/constants/ipc-channels';

import type { QuickLookWindowPayload } from '../../../../src/shared/types';

type IpcHandler = (event: { sender: { id: number } }, args: unknown[]) => void;

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, IpcHandler>();
  return {
    handlers,
    onIpc: vi.fn((channel: string, handler: IpcHandler) => {
      handlers.set(channel, handler);
    }),
    windowService: {
      getWindowId: vi.fn(),
    },
    workspaceService: {
      get: vi.fn(),
    },
    quickLookWindowService: {
      isPage: vi.fn(),
      popOut: vi.fn(),
      sendState: vi.fn(),
      pageReady: vi.fn(),
    },
  };
});

vi.mock('../../../../src/main/ipc/validation/ipc-validators', () => ({
  onIpc: mocks.onIpc,
}));
vi.mock('../../../../src/main/services/window.service', () => ({
  windowService: mocks.windowService,
}));
vi.mock('../../../../src/main/services/workspace.service', () => ({
  workspaceService: mocks.workspaceService,
}));
vi.mock('../../../../src/main/services/quick-look-window.service', () => ({
  quickLookWindowService: mocks.quickLookWindowService,
}));

import { registerQuickLookHandlers } from '../../../../src/main/ipc/handlers/quick-look.handlers';

const payload: QuickLookWindowPayload = {
  workspaceId: 'ws-1',
  item: {
    path: '/home/agent/docs/overview.html',
    terminalId: 'term-1',
    source: { kind: 'terminal', fullPath: '/home/agent/docs/overview.html' },
  },
  onSshHost: true,
  viewMode: 'preview',
  theme: { className: 'dark', style: '' },
};

describe('registerQuickLookHandlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    registerQuickLookHandlers();
  });

  it('pops out only when sent from a Komla main window for a known workspace', () => {
    const handler = mocks.handlers.get(IPC.QUICK_LOOK_POP_OUT)!;

    // Non-Komla sender is ignored
    mocks.windowService.getWindowId.mockReturnValue(undefined);
    mocks.workspaceService.get.mockReturnValue({ id: 'ws-1' });
    handler({ sender: { id: 99 } }, [payload]);
    expect(mocks.quickLookWindowService.popOut).not.toHaveBeenCalled();

    // Unknown workspace is ignored
    mocks.windowService.getWindowId.mockReturnValue('win-1');
    mocks.workspaceService.get.mockReturnValue(undefined);
    handler({ sender: { id: 1 } }, [payload]);
    expect(mocks.quickLookWindowService.popOut).not.toHaveBeenCalled();

    // Valid main window + known workspace pops out
    mocks.workspaceService.get.mockReturnValue({ id: 'ws-1' });
    handler({ sender: { id: 1 } }, [payload]);
    expect(mocks.quickLookWindowService.popOut).toHaveBeenCalledWith('win-1', payload);
  });

  it('only serves state requests and ready signals from popped-out Quick Look pages', () => {
    const stateHandler = mocks.handlers.get(IPC.QUICK_LOOK_WINDOW_STATE_REQUEST)!;
    const readyHandler = mocks.handlers.get(IPC.QUICK_LOOK_WINDOW_READY)!;

    mocks.quickLookWindowService.isPage.mockReturnValue(false);
    stateHandler({ sender: { id: 10 } }, []);
    readyHandler({ sender: { id: 10 } }, []);
    expect(mocks.quickLookWindowService.sendState).not.toHaveBeenCalled();
    expect(mocks.quickLookWindowService.pageReady).not.toHaveBeenCalled();

    mocks.quickLookWindowService.isPage.mockReturnValue(true);
    stateHandler({ sender: { id: 700 } }, []);
    readyHandler({ sender: { id: 700 } }, []);
    expect(mocks.quickLookWindowService.sendState).toHaveBeenCalledWith(700);
    expect(mocks.quickLookWindowService.pageReady).toHaveBeenCalledWith(700);
  });
});
