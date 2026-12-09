import { describe, expect, it } from 'vitest';

import {
  AgentChatTranscript,
  displayPath,
  toConfigOptions,
} from '../../../../src/main/services/agent-chat/transcript';

import type { SessionUpdate } from '@agentclientprotocol/sdk';

const cwd = '/work/repo';

function agentChunk(text: string, messageId?: string): SessionUpdate {
  return {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
    ...(messageId ? { messageId } : {}),
  } as SessionUpdate;
}

describe('AgentChatTranscript', () => {
  it('joins the chunks of a message, and starts another after a tool call', () => {
    const transcript = new AgentChatTranscript(cwd);
    transcript.apply(agentChunk('Hel', 'm1'));
    transcript.apply(agentChunk('lo', 'm1'));
    transcript.apply({
      sessionUpdate: 'tool_call',
      toolCallId: 't1',
      title: 'ls',
      kind: 'execute',
      status: 'pending',
    });
    transcript.apply(agentChunk('Done', 'm2'));
    expect(transcript.entries.map((entry) => entry.type)).toEqual(['agent', 'tool', 'agent']);
    expect(transcript.entries[0]).toMatchObject({ text: 'Hello' });
    expect(transcript.entries[2]).toMatchObject({ text: 'Done' });
  });

  it('starts a new message when the message id changes', () => {
    const transcript = new AgentChatTranscript(cwd);
    transcript.apply(agentChunk('One.', 'm1'));
    transcript.apply(agentChunk('Two.', 'm2'));
    expect(transcript.entries).toHaveLength(2);
  });

  it("updates a tool call in place, with its diff's path relative to the workspace", () => {
    const transcript = new AgentChatTranscript(cwd);
    transcript.apply({
      sessionUpdate: 'tool_call',
      toolCallId: 't1',
      title: 'Preparing file…',
      kind: 'edit',
      status: 'pending',
    });
    transcript.takeChanged();
    transcript.apply({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't1',
      title: 'Write hello.txt',
      status: 'completed',
      content: [{ type: 'diff', path: '/work/repo/hello.txt', oldText: null, newText: 'hello' }],
      locations: [{ path: '/work/repo/hello.txt' }],
    });
    const changed = transcript.takeChanged();
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({
      type: 'tool',
      title: 'Write hello.txt',
      status: 'completed',
      content: [{ type: 'diff', path: 'hello.txt', oldText: null, newText: 'hello' }],
      locations: ['hello.txt'],
    });
    expect(transcript.entries).toHaveLength(1);
  });

  it('keeps one plan where it first showed, updating its steps', () => {
    const transcript = new AgentChatTranscript(cwd);
    const plan = (status: 'pending' | 'completed'): SessionUpdate => ({
      sessionUpdate: 'plan',
      entries: [{ content: 'Write it', priority: 'medium', status }],
    });
    transcript.apply(plan('pending'));
    transcript.apply(agentChunk('Working on it'));
    transcript.apply(plan('completed'));
    expect(transcript.entries.map((entry) => entry.type)).toEqual(['plan', 'agent']);
    expect(transcript.entries[0]).toMatchObject({
      entries: [{ content: 'Write it', status: 'completed' }],
    });
  });

  it('reports the title, usage and commands an update carries', () => {
    const transcript = new AgentChatTranscript(cwd);
    expect(transcript.apply({ sessionUpdate: 'session_info_update', title: 'Greeting' })).toEqual({
      title: 'Greeting',
    });
    expect(transcript.apply({ sessionUpdate: 'usage_update', used: 10, size: 100 })).toEqual({
      usage: { used: 10, size: 100 },
    });
    expect(transcript.entries).toEqual([]);
  });

  it('records the choice made on a permission request', () => {
    const transcript = new AgentChatTranscript(cwd);
    const entry = transcript.addPermission('t1', 'Run ls', [
      { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
    ]);
    transcript.takeChanged();
    transcript.resolvePermission(entry, 'yes');
    expect(transcript.takeChanged()).toEqual([expect.objectContaining({ outcome: 'yes' })]);
  });
});

describe('displayPath', () => {
  it('shortens a path inside the workspace and leaves one outside it', () => {
    expect(displayPath('/work/repo/src/a.ts', cwd)).toBe('src/a.ts');
    expect(displayPath('/etc/hosts', cwd)).toBe('/etc/hosts');
  });
});

describe('toConfigOptions', () => {
  it('keeps select options, flattening grouped choices, and drops the others', () => {
    expect(
      toConfigOptions([
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'b',
          options: [
            { value: 'a', name: 'A' },
            { group: 'more', name: 'More', options: [{ value: 'b', name: 'B' }] },
          ],
        },
        { id: 'fast', name: 'Fast', type: 'boolean', currentValue: false },
      ] as never)
    ).toEqual([
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'b',
        options: [
          { value: 'a', name: 'A', description: undefined },
          { value: 'b', name: 'B', description: undefined },
        ],
      },
    ]);
  });
});
