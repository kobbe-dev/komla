import { ipcRenderer } from 'electron';

import type { IpcEventChannel, IpcEvents } from '../shared/ipc/contract/events';

/**
 * The preload's `on…` function for an event main sends: it calls back with what each one carries,
 * and returns how to stop.
 */
export function subscribe<C extends IpcEventChannel>(
  channel: C
): (callback: (...args: IpcEvents[C]) => void) => () => void {
  return (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, ...args: unknown[]): void =>
      callback(...(args as IpcEvents[C]));
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };
}
