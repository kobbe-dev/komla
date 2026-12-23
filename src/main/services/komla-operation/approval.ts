import type { AgentCapabilityId } from '../../../shared/constants/agent-capabilities';

/** What the user answered; `unanswered` when the prompt ended without their choice. */
export type ApprovalDecision = 'apply' | 'always' | 'cancel' | 'unanswered';

/** Why a prompt's signal aborted when it was open for as long as it may be. */
export const ASK_TIMED_OUT = Symbol('ask timed out');

/**
 * Asks the user with `ask`, giving up once `caller` aborts or `ms` pass, and closes the prompt
 * if `ask` left it open. Without `ms` it waits for as long as the caller does.
 */
export async function askUntil<T>(
  caller: AbortSignal | undefined,
  ms: number | undefined,
  ask: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const prompt = new AbortController();
  const giveUp = (): void => prompt.abort();
  if (caller?.aborted) giveUp();
  caller?.addEventListener('abort', giveUp, { once: true });
  const timer = ms === undefined ? undefined : setTimeout(() => prompt.abort(ASK_TIMED_OUT), ms);
  try {
    return await ask(prompt.signal);
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', giveUp);
    prompt.abort();
  }
}

export interface ApprovalRequest<T> {
  /** The capabilities the approved action needs, which the user may turn off while deciding. */
  capabilities: readonly AgentCapabilityId[];
  /** Aborts when the caller stops waiting. */
  signal: AbortSignal | undefined;
  timeoutMs: number;
  ask(signal: AbortSignal): Promise<ApprovalDecision>;
  /** The error for a request the user declined or didn't answer. */
  refused(decision: 'cancel' | 'unanswered'): Error;
  /**
   * Throws unless what the user was shown still holds, since they may have taken their time.
   * Resolves the approval with what it returns, so the caller acts on what is there now.
   */
  recheck(): T;
  /** Saves the user's "Always allow", once everything still holds. */
  allowAlways?(): void;
}

/**
 * Has the user allow what an agent asked for. Throws unless they do and it may still go ahead:
 * the approval is for what the prompt showed, under the settings as they are when it's answered.
 */
export async function askForApproval<T>(
  requireCapability: (capability: AgentCapabilityId) => void,
  request: ApprovalRequest<T>
): Promise<{ always: boolean; current: T }> {
  const decision = await askUntil(request.signal, request.timeoutMs, (signal) =>
    request.ask(signal)
  );
  if (decision === 'cancel' || decision === 'unanswered') throw request.refused(decision);
  for (const capability of request.capabilities) requireCapability(capability);
  const current = request.recheck();
  const always = decision === 'always';
  if (always) request.allowAlways?.();
  return { always, current };
}
