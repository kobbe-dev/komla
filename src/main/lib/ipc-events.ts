import { BrowserWindow } from 'electron';

import type { IpcEventChannel, IpcEvents } from '../../shared/ipc/contract/events';
import type { WebContents } from 'electron';

/** Sends a page an event. Main sends every one through here, so its payload is checked. */
export function sendIpcEvent<C extends IpcEventChannel>(
  page: Pick<WebContents, 'send'>,
  channel: C,
  ...args: IpcEvents[C]
): void {
  page.send(channel, ...args);
}

/** Broadcasts an IPC event to all non-destroyed BrowserWindows. */
export function broadcastIpcEvent<C extends IpcEventChannel>(
  channel: C,
  ...args: IpcEvents[C]
): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      sendIpcEvent(window.webContents, channel, ...args);
    }
  }
}
