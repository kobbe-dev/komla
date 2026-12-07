import { IPC } from '../../constants/ipc-channels';
import { quickLookPopOutArgsSchema } from '../schemas/quick-look-ipc.schemas';

import { send } from './define';

export const quickLookContract = {
  // From Komla's windows.
  [IPC.QUICK_LOOK_POP_OUT]: send(quickLookPopOutArgsSchema),
  // From a popped-out Quick Look window's page.
  [IPC.QUICK_LOOK_WINDOW_STATE_REQUEST]: send(),
  [IPC.QUICK_LOOK_WINDOW_READY]: send(),
} as const;
