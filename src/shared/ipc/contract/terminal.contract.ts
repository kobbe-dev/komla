import { IPC } from '../../constants/ipc-channels';
import { idArgsSchema } from '../schemas/primitives';
import {
  terminalInputReportArgsSchema,
  ptyInputArgsSchema,
  ptyResizeArgsSchema,
  ptyAckArgsSchema,
  terminalSetFocusArgsSchema,
} from '../schemas/terminal-ipc.schemas';

import { invoke, send } from './define';

import type { TerminalHostInfo } from '../../types/terminal';

export const terminalContract = {
  [IPC.TERMINAL_INPUT_REPORT]: send(terminalInputReportArgsSchema),
  [IPC.PTY_INPUT]: send(ptyInputArgsSchema),
  [IPC.PTY_RESIZE]: send(ptyResizeArgsSchema),
  [IPC.TERMINAL_CLAIM_SIZE]: send(idArgsSchema),
  [IPC.PTY_ACK]: send(ptyAckArgsSchema),
  [IPC.TERMINAL_SET_FOCUS]: send(terminalSetFocusArgsSchema),
  [IPC.PTY_GET_BUFFER]: invoke(idArgsSchema).returns<{
    buffer: string;
    seq: number;
    hostInfo?: TerminalHostInfo;
  }>(),
} as const;
