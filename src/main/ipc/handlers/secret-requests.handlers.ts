import { IPC } from '../../../shared/constants/ipc-channels';
import { secretRequestService } from '../../services/secret-requests.service';
import { handleIpc } from '../validation/ipc-validators';

import type { SecretRequestAnswerResult } from '../../../shared/types/secret-request';

export function registerSecretRequestsHandlers(): void {
  handleIpc(IPC.SECRET_REQUESTS_LIST, async () => secretRequestService.list());

  // The value goes no further than the file it's written to: never to a log or back to a window.
  handleIpc(
    IPC.SECRET_REQUEST_ANSWER,
    async (_, [id, answer]): Promise<SecretRequestAnswerResult> =>
      secretRequestService.answer(id, answer)
  );
}
