import { IPC } from '../../constants/ipc-channels';
import { shellOpenInEditorArgsSchema } from '../schemas/config-ipc.schemas';
import { nonEmptyStringArgsSchema, safePathArgsSchema } from '../schemas/primitives';

import { invoke } from './define';

import type { CommandShell } from '../../types';

export const shellContract = {
  [IPC.SHELL_OPEN_EXTERNAL]: invoke(nonEmptyStringArgsSchema).returns<void>(),
  [IPC.SHELL_SHOW_ITEM_IN_FOLDER]: invoke(safePathArgsSchema).returns<void>(),
  [IPC.SHELL_OPEN_PATH]: invoke(safePathArgsSchema).returns<void>(),
  [IPC.SHELL_GET_AVAILABLE_EDITORS]: invoke().returns<{ id: string; name: string }[]>(),
  [IPC.SHELL_OPEN_IN_EDITOR]: invoke(shellOpenInEditorArgsSchema).returns<void>(),
  [IPC.SHELL_GET_WSL_DISTROS]: invoke().returns<string[]>(),
  [IPC.SHELL_GET_COMMAND_SHELL]: invoke().returns<CommandShell>(),
} as const;
