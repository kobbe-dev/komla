import { describe, expect, it } from 'vitest';

import {
  addDiffStats,
  diffStats,
  groupChatRows,
  summarizeWork,
  type WorkEntry,
} from '../../../../../../src/renderer/components/terminal/surfaces/agent-chat/chat-rows';

import type { AgentChatEntry } from '../../../../../../src/shared/types/agent-chat';

function tool(id: string, kind: string): Extract<AgentChatEntry, { type: 'tool' }> {
  return {
    type: 'tool',
    id,
    toolCallId: id,
    title: id,
    kind,
    status: 'completed',
    content: [],
    locations: [],
  };
}

describe('groupChatRows', () => {
  it('gathers each run of tool calls and thinking between messages into one row', () => {
    const entries: AgentChatEntry[] = [
      { type: 'user', id: 'u', text: 'hi' },
      { type: 'thought', id: 't', text: 'hmm' },
      tool('a', 'read'),
      tool('b', 'edit'),
      { type: 'agent', id: 'm', text: 'done' },
      tool('c', 'execute'),
    ];
    expect(
      groupChatRows(entries).map((row) =>
        row.type === 'work' ? row.entries.map((entry) => entry.id) : row.entry.id
      )
    ).toEqual(['u', ['t', 'a', 'b'], 'm', ['c']]);
  });

  it('leaves out the tool call a question card stands for', () => {
    const rows = groupChatRows([
      tool('read', 'read'),
      tool('ask', 'other'),
      { type: 'question', id: 'q', toolCallId: 'ask', message: 'Which auth?', fields: [] },
    ]);
    expect(
      rows.map((row) => (row.type === 'work' ? row.entries.map((entry) => entry.id) : row.entry.id))
    ).toEqual([['read'], 'q']);
  });

  it('leaves out a permission granted to a call it shows, so the calls stay one run', () => {
    const permission = (id: string, toolCallId: string, outcome: string): AgentChatEntry => ({
      type: 'permission',
      id,
      toolCallId,
      title: toolCallId,
      options: [
        { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
        { optionId: 'no', name: 'No', kind: 'reject_once' },
      ],
      outcome,
    });
    const rows = groupChatRows([
      permission('p1', 'a', 'yes'),
      tool('a', 'execute'),
      permission('p2', 'b', 'no'),
      tool('b', 'execute'),
      permission('p3', 'gone', 'yes'),
    ]);
    expect(
      rows.map((row) => (row.type === 'work' ? row.entries.map((entry) => entry.id) : row.entry.id))
    ).toEqual([['a'], 'p2', ['b'], 'p3']);
  });
});

describe('summarizeWork', () => {
  it('says what a run did, edits first', () => {
    const entries: WorkEntry[] = [
      tool('a', 'execute'),
      tool('b', 'read'),
      tool('c', 'edit'),
      tool('d', 'execute'),
      tool('e', 'think'),
      { type: 'thought', id: 't', text: 'hmm' },
    ];
    expect(summarizeWork(entries)).toBe('Edited a file, read a file, ran 2 commands, used a tool');
  });

  it('counts a file once however often it is touched', () => {
    const write = { ...tool('a', 'edit'), locations: ['notes.md'] };
    const edit = { ...tool('b', 'edit'), locations: ['notes.md'] };
    const other = { ...tool('c', 'edit'), locations: ['README.md'] };
    expect(summarizeWork([write, edit])).toBe('Edited a file');
    expect(summarizeWork([write, edit, other])).toBe('Edited 2 files');
  });

  it('says it thought when it only thought', () => {
    expect(summarizeWork([{ type: 'thought', id: 't', text: 'hmm' }])).toBe('Thought');
  });
});

describe('diffStats', () => {
  it('counts the lines edits add and remove', () => {
    const stats = diffStats([
      { type: 'diff', path: 'a.md', oldText: 'one\ntwo\nthree', newText: 'one\n2\nthree\nfour' },
      { type: 'text', text: 'ok' },
    ]);
    expect(stats).toEqual({ added: 2, removed: 1 });
    expect(diffStats([{ type: 'text', text: 'ok' }])).toBeNull();
    expect(addDiffStats([stats, null, { added: 1, removed: 0 }])).toEqual({ added: 3, removed: 1 });
    expect(addDiffStats([null])).toBeNull();
  });
});
