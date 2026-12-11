import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTerminal, createWorkspace } from '../../factories';
import { createAttentionHarness } from '../../helpers/terminal-attention';

import { SECRET_REQUEST_BADGE } from '../../../src/main/services/terminal-attention/terminal-attention';
import { SECRET_REQUEST_ATTENTION_SOURCE } from '../../../src/shared/types';

import type { AgentHook } from '../../../src/main/services/terminal-attention/terminal-attention';

vi.mock('electron', async () => (await import('../../mocks/electron')).mockElectron());

/** Workspace ws-1 with Terminals t1 and t2. */
function harness() {
  return createAttentionHarness([
    createWorkspace({
      id: 'ws-1',
      terminals: [createTerminal({ id: 't1' }), createTerminal({ id: 't2' })],
    }),
  ]);
}

const secret = {
  kind: 'input-required',
  source: SECRET_REQUEST_ATTENTION_SOURCE,
  badge: SECRET_REQUEST_BADGE,
  message: 'Claude needs API_KEY',
  terminalId: 't1',
};

describe('TerminalAttention Secret requests', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows an agent waiting on a Secret request as needing input, though it still works', async () => {
    const h = harness();
    await h.settle(h.toTerminal('t1'), { source: 'claude-code', kind: 'prompt-submit' });
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');

    expect(h.terminal('t1').attention).toMatchObject(secret);
    expect(h.workspace('ws-1')).toMatchObject({ needsAttention: true, attention: secret });
    expect(h.windows.attentionRaised).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ workspaceId: 'ws-1', attention: expect.objectContaining(secret) })
    );
    expect(h.windows.badge).toHaveBeenLastCalledWith(1);
    expect(h.terminal('t1').agentActive).toBe(true);
  });

  it('takes the prompt back once the request ends', () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    h.attention.secretSettled('r1');

    expect(h.terminal('t1').attention).toBeUndefined();
    expect(h.workspace('ws-1').needsAttention).toBe(false);
    expect(h.windows.badge).toHaveBeenLastCalledWith(0);
  });

  it('keeps a done that comes meanwhile behind the request, and shows it once the request ends', async () => {
    const h = harness();
    await h.settle(h.toTerminal('t1'), { source: 'claude-code', kind: 'prompt-submit' });
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    // The agent ran `komla secret ask` in the background and ended its turn.
    await h.settle(h.toTerminal('t1'), { source: 'claude-code', kind: 'turn-complete' });

    expect(h.terminal('t1').attention).toMatchObject(secret);
    expect(h.workspace('ws-1').attention).toMatchObject(secret);
    expect(h.terminal('t1').agentActive).toBeFalsy();

    h.attention.secretSettled('r1');
    expect(h.terminal('t1').attention).toMatchObject({ kind: 'turn-complete' });
    expect(h.workspace('ws-1').attention).toMatchObject({ kind: 'turn-complete' });
  });

  it('stays through a dismiss or a new prompt, which only drop what it held back', async () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    await h.settle(h.toTerminal('t1'), { source: 'claude-code', kind: 'turn-complete' });
    h.attention.dismissed('t1');
    expect(h.terminal('t1').attention).toMatchObject(secret);

    h.attention.secretSettled('r1');
    expect(h.terminal('t1').attention).toBeUndefined();
  });

  it('comes back after a permission prompt shown meanwhile is answered', async () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    await h.settle(h.toTerminal('t1'), {
      source: 'claude-code',
      kind: 'input-required',
      message: 'Claude needs your permission to use Bash',
    });
    expect(h.terminal('t1').attention).toMatchObject({ source: 'claude-code' });

    await h.settle(h.toTerminal('t1'), { source: 'claude-code', kind: 'prompt-submit' });
    expect(h.terminal('t1').attention).toMatchObject(secret);
  });

  it("leaves a permission prompt that took the request's place when the request ends", async () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    await h.settle(h.toTerminal('t1'), {
      source: 'claude-code',
      kind: 'input-required',
      message: 'Claude needs your permission to use Bash',
    });
    h.attention.secretSettled('r1');

    expect(h.terminal('t1').attention).toMatchObject({
      source: 'claude-code',
      message: 'Claude needs your permission to use Bash',
    });
  });

  it("shows a Terminal's next waiting request when one of two ends", () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    h.attention.secretAsked('r2', 'ws-1', 't1', 'Claude needs DB_URL');
    h.attention.secretSettled('r2');
    expect(h.terminal('t1').attention).toMatchObject(secret);

    h.attention.secretSettled('r1');
    expect(h.terminal('t1').attention).toBeUndefined();
  });

  it('shows a request asked from outside any Terminal on the workspace', () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', undefined, 'An agent needs .env');
    expect(h.workspace('ws-1')).toMatchObject({
      needsAttention: true,
      attention: { kind: 'input-required', source: SECRET_REQUEST_ATTENTION_SOURCE },
    });
    expect(h.workspace('ws-1').attention?.terminalId).toBeUndefined();

    h.attention.secretSettled('r1');
    expect(h.workspace('ws-1').attention).toBeUndefined();
    expect(h.workspace('ws-1').needsAttention).toBe(false);
  });
});

describe('TerminalAttention Secret requests, alongside other prompts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const permission = {
    source: 'claude-code',
    kind: 'input-required',
    message: 'Claude needs your permission to use Bash',
  } as const;

  it('keeps a permission prompt over the next waiting request when one of two ends', async () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    h.attention.secretAsked('r2', 'ws-1', 't1', 'Claude needs DB_URL');
    await h.settle(h.toTerminal('t1'), permission);
    h.attention.secretSettled('r1');

    expect(h.terminal('t1').attention).toMatchObject({ source: 'claude-code' });
    expect(h.workspace('ws-1').attention).toMatchObject({ source: 'claude-code' });
  });

  it('brings back a prompt it covered until Claude says its tool call ended', async () => {
    const h = harness();
    const run = { command: 'komla secret ask API_KEY --to .env' };
    const bash = (event: string): AgentHook => ({
      kind: event === 'PermissionRequest' ? 'input-required' : 'activity',
      source: 'claude-code',
      message: run.command,
      hookInput: { hook_event_name: event, session_id: 's1', tool_name: 'Bash', tool_input: run },
    });
    // The user lets Claude run `komla secret ask`, whose call ends only once it is answered.
    await h.settle(h.toTerminal('t1'), bash('PermissionRequest'));
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    expect(h.terminal('t1').attention).toMatchObject(secret);
    h.attention.secretSettled('r1');
    expect(h.terminal('t1').attention).toMatchObject({ source: 'claude-code' });
    await h.settle(h.toTerminal('t1'), bash('PostToolUse'));
    expect(h.terminal('t1').attention).toBeUndefined();

    // Ended under the request, as a call run beside it can, the prompt doesn't come back.
    await h.settle(h.toTerminal('t1'), bash('PermissionRequest'));
    h.attention.secretAsked('r2', 'ws-1', 't1', 'Claude needs API_KEY');
    await h.settle(h.toTerminal('t1'), bash('PostToolUse'));
    h.attention.secretSettled('r2');
    expect(h.terminal('t1').attention).toBeUndefined();
    expect(h.workspace('ws-1').needsAttention).toBe(false);
  });

  it('brings back an error it covered', async () => {
    const h = harness();
    await h.settle(h.toTerminal('t1'), { source: 'claude-code', kind: 'error', message: 'boom' });
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    h.attention.secretSettled('r1');
    expect(h.terminal('t1').attention).toMatchObject({ kind: 'error', message: 'boom' });
  });

  it('leaves attention no Terminal shows when a request on a Terminal ends', async () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    await h.settle(h.toTerminal('t2'), permission);
    h.attention.secretSettled('r1');
    expect(h.workspace('ws-1').attention).toMatchObject({ terminalId: 't2' });

    for (const terminalId of [undefined, 't1']) {
      h.attention.secretAsked('r2', 'ws-1', terminalId, 'An agent needs .env');
      await h.settle(h.toWorkspace('ws-1'), { source: 'command', kind: 'error', message: 'boom' });
      h.attention.secretSettled('r2');
      expect(h.workspace('ws-1').attention).toMatchObject({ kind: 'error', message: 'boom' });
    }
  });

  it('keeps showing a request asked from no Terminal until it ends, though another ends first', () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', undefined, 'An agent needs .env');
    h.attention.secretAsked('r2', 'ws-1', undefined, 'An agent needs API_KEY');
    h.attention.workspaceSeen('ws-1');
    h.attention.secretSettled('r2');

    expect(h.workspace('ws-1')).toMatchObject({
      needsAttention: true,
      attention: { source: SECRET_REQUEST_ATTENTION_SOURCE, message: 'An agent needs .env' },
    });
    h.attention.secretSettled('r1');
    expect(h.workspace('ws-1').needsAttention).toBe(false);
  });

  it('shows a request on the workspace once the Terminal that asked is closed', () => {
    const h = harness();
    h.attention.secretAsked('r1', 'ws-1', 't1', 'Claude needs API_KEY');
    h.attention.removed('ws-1', 't1');

    expect(h.workspace('ws-1')).toMatchObject({
      needsAttention: true,
      attention: { source: SECRET_REQUEST_ATTENTION_SOURCE },
    });
    expect(h.workspace('ws-1').attention?.terminalId).toBeUndefined();
    h.attention.secretSettled('r1');
    expect(h.workspace('ws-1').needsAttention).toBe(false);
  });
});
