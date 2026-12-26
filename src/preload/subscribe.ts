import { ipcRenderer } from 'electron';

import type {
  IpcArgsInput,
  IpcInvokeChannel,
  IpcResult,
  IpcSendChannel,
  IpcSyncChannel,
} from '../shared/ipc/contract';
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

/** Preload wrapper for a 1:1 `ipcRenderer.invoke` call, typed from the IPC contract. */
export function invoker<C extends IpcInvokeChannel>(
  channel: C
): (...args: IpcArgsInput<C>) => Promise<IpcResult<C>> {
  return (...args) => ipcRenderer.invoke(channel, ...args) as Promise<IpcResult<C>>;
}

/** Preload wrapper for a 1:1 `ipcRenderer.send` call, typed from the IPC contract. */
export function sender<C extends IpcSendChannel | IpcSyncChannel>(
  channel: C
): (...args: IpcArgsInput<C>) => void {
  return (...args) => ipcRenderer.send(channel, ...args);
}
