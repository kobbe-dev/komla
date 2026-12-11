import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTerminal, createWorkspace } from '../../factories';
import { createAttentionHarness } from '../../helpers/terminal-attention';

vi.mock('electron', async () => (await import('../../mocks/electron')).mockElectron());

/** Workspace ws-1 with Terminal t1, beside which chats run. */
function harness() {
  return createAttentionHarness([
    createWorkspace({ id: 'ws-1', terminals: [createTerminal({ id: 't1' })] }),
  ]);
}

describe('TerminalAttention Agent Chats', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the workspace working while a chat turn runs, as a prompt hook would', () => {
    const h = harness();
    h.attention.chatTurnStarted('ws-1', 'chat-1', 'claude-code', 'Fix the login bug');

    expect(h.workspace('ws-1').agentActive).toBe(true);
    // The chat is no Terminal, so the Terminal's tab doesn't spin.
    expect(h.terminal('t1').agentActive).toBeFalsy();
    expect(h.promptSubmitted).toHaveBeenCalledExactlyOnceWith('ws-1', 'Fix the login bug');

    h.attention.chatTurnEnded('ws-1', 'chat-1');
    expect(h.workspace('ws-1').agentActive).toBe(false);
  });

  it("keeps working while another chat's turn runs", () => {
    const h = harness();
    h.attention.chatTurnStarted('ws-1', 'chat-1', 'claude-code', 'one');
    h.attention.chatTurnStarted('ws-1', 'chat-2', 'claude-code', 'two');
    h.attention.chatTurnEnded('ws-1', 'chat-1');

    expect(h.workspace('ws-1').agentActive).toBe(true);
    h.attention.chatTurnEnded('ws-1', 'chat-2');
    expect(h.workspace('ws-1').agentActive).toBe(false);
  });

  it("leaves a terminal agent's spinner to its own hooks", async () => {
    const h = harness();
    await h.settle(h.toTerminal('t1'), { source: 'claude-code', kind: 'prompt-submit' });
    h.attention.chatTurnStarted('ws-1', 'chat-1', 'claude-code', 'one');
    h.attention.chatTurnEnded('ws-1', 'chat-1');
    h.attention.chatAttention('ws-1', { kind: 'turn-complete', source: 'claude-code' });

    expect(h.terminal('t1').agentActive).toBe(true);
    expect(h.workspace('ws-1').agentActive).toBe(true);
  });

  it("leaves a Terminal's pending alert to show when a chat finishes beside it", () => {
    const h = harness();
    h.attention.alertRaised({ terminalId: 't1', message: 'Build finished' });
    h.attention.chatTurnStarted('ws-1', 'chat-1', 'claude-code', 'one');
    h.attention.chatTurnEnded('ws-1', 'chat-1');
    h.attention.chatAttention('ws-1', { kind: 'turn-complete', source: 'claude-code' });

    vi.advanceTimersByTime(2_500);
    expect(h.terminal('t1').attention).toMatchObject({ message: 'Build finished' });
  });

  it('shows a done with the reply once the turn ends, raising it for notifications and hooks', () => {
    const h = harness();
    h.attention.chatTurnStarted('ws-1', 'chat-1', 'codex', 'one');
    h.attention.chatTurnEnded('ws-1', 'chat-1');
    h.attention.chatAttention('ws-1', {
      kind: 'turn-complete',
      source: 'codex',
      message: 'Fixed it.',
    });

    expect(h.workspace('ws-1').attention).toMatchObject({
      kind: 'turn-complete',
      source: 'codex',
      message: 'Fixed it.',
    });
    expect(h.windows.attentionRaised).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        attention: expect.objectContaining({ kind: 'turn-complete' }),
      })
    );
    expect(h.agentReplied).toHaveBeenCalledWith('ws-1', 'Fixed it.', undefined);
  });

  it('shows a permission request as needing input without keeping the spinner on past the turn', () => {
    const h = harness();
    h.attention.chatTurnStarted('ws-1', 'chat-1', 'claude-code', 'one');
    h.attention.chatAttention('ws-1', {
      kind: 'input-required',
      source: 'claude-code',
      message: 'Run npm test',
    });

    expect(h.workspace('ws-1')).toMatchObject({
      needsAttention: true,
      attention: { kind: 'input-required', message: 'Run npm test' },
    });
    h.attention.chatTurnEnded('ws-1', 'chat-1');
    expect(h.workspace('ws-1').agentActive).toBe(false);
  });

  it('clears what the workspace showed when the user sends the next prompt', () => {
    const h = harness();
    h.attention.chatAttention('ws-1', { kind: 'turn-complete', source: 'claude-code' });
    expect(h.workspace('ws-1').attention).toBeDefined();

    h.attention.chatTurnStarted('ws-1', 'chat-1', 'claude-code', 'two');
    expect(h.workspace('ws-1').attention).toBeUndefined();
  });
});
