import { IPC } from '../../constants/ipc-channels';
import { secretRequestAnswerArgsSchema } from '../schemas/secret-request-ipc.schemas';

import { invoke } from './define';

import type { SecretRequest, SecretRequestAnswerResult } from '../../types/secret-request';

export const secretRequestsContract = {
  [IPC.SECRET_REQUESTS_LIST]: invoke().returns<SecretRequest[]>(),
  // The value goes one way, from the callout to the main process, which writes it.
  [IPC.SECRET_REQUEST_ANSWER]: invoke(
    secretRequestAnswerArgsSchema
  ).returns<SecretRequestAnswerResult>(),
} as const;
