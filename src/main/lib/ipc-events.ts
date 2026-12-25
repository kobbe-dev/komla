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
