import { IPC } from '../../../shared/constants/ipc-channels';
import { quickLookWindowService } from '../../services/quick-look-window.service';
import { windowService } from '../../services/window.service';
import { workspaceService } from '../../services/workspace.service';
import { onIpc } from '../validation/ipc-validators';

import type { IpcMainEvent } from 'electron';

/** The Komla window that sent it; undefined from a popped-out viewer or a preview. */
function senderWindowId(event: { sender: { id: number } }): string | undefined {
  return windowService.getWindowId(event.sender.id);
}

function fromPage(event: IpcMainEvent): boolean {
  return quickLookWindowService.isPage(event.sender.id);
}

export function registerQuickLookHandlers(): void {
  onIpc(IPC.QUICK_LOOK_POP_OUT, (event, [payload]) => {
    const windowId = senderWindowId(event);
    if (!windowId || !workspaceService.get(payload.workspaceId)) return;
    quickLookWindowService.popOut(windowId, payload);
  });

  onIpc(IPC.QUICK_LOOK_WINDOW_STATE_REQUEST, (event) => {
    if (fromPage(event)) quickLookWindowService.sendState(event.sender.id);
  });

  onIpc(IPC.QUICK_LOOK_WINDOW_READY, (event) => {
    if (fromPage(event)) quickLookWindowService.pageReady(event.sender.id);
  });
}
