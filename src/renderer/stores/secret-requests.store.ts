import { create } from 'zustand';

import type { SecretRequest } from '../../shared/types/secret-request';

interface SecretRequestsState {
  /** Every Secret request waiting for the user, oldest first, as the main process lists them. */
  requests: SecretRequest[];
}

export const useSecretRequestsStore = create<SecretRequestsState>(() => ({
  requests: [],
}));

/** The oldest request waiting in the workspace, which its callout asks for first. */
export function selectWaitingSecretRequest(
  state: SecretRequestsState,
  workspaceId: string
): SecretRequest | undefined {
  return state.requests.find((request) => request.workspaceId === workspaceId);
}

/** Keeps the store in step with the main process. Returns a function that stops. */
export function followSecretRequests(): () => void {
  let changed = false;
  const stop = window.api.onSecretRequestsChanged((requests) => {
    changed = true;
    useSecretRequestsStore.setState({ requests });
  });
  // Requests made before this window loaded; a change since already says more.
  window.api
    .getSecretRequests()
    .then((requests) => {
      if (!changed) useSecretRequestsStore.setState({ requests });
    })
    .catch((error: unknown) => console.error('Failed to load Secret requests:', error));
  return stop;
}
