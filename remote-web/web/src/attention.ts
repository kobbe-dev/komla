import { isRemoteAttentionCustomTitle, type RemoteWorkspaceSummary } from '@komla/remote-protocol';

type RemoteWorkspaceAttention = NonNullable<RemoteWorkspaceSummary['attention']>;

export function attentionMessageIsLabel(attention: RemoteWorkspaceAttention): boolean {
  const message = attention.message?.trim();
  return Boolean(
    message && (attention.kind === 'generic' || isRemoteAttentionCustomTitle(attention.source))
  );
}

export function attentionLabel(attention: RemoteWorkspaceAttention): string {
  const message = attention.message?.trim();
  if (message && attentionMessageIsLabel(attention)) return message;

  switch (attention.kind) {
    case 'input-required':
      return 'Input';
    case 'turn-complete':
      return 'Done';
    case 'error':
      return 'Error';
    case 'idle':
      return 'Idle';
    default:
      return 'Notice';
  }
}

/** What a workspace that needs the user is waiting for, as the list's second line says it. */
export function attentionAsk(attention: RemoteWorkspaceAttention): string {
  return attention.message?.trim() || attentionKindAsk(attention.kind);
}

/** The kind of wait in words, for when the agent sent no message. */
export function attentionKindAsk(kind: RemoteWorkspaceAttention['kind']): string {
  switch (kind) {
    case 'input-required':
      return 'Needs input';
    case 'turn-complete':
      return 'Ready for review';
    case 'error':
      return 'Failed';
    case 'idle':
      return 'Idle';
    default:
      return 'Notice';
  }
}
