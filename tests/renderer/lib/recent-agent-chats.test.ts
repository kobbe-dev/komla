/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  chatSessionKey,
  recentAgentChats,
  recordClosedAgentChat,
  type RecentAgentChat,
} from '../../../src/renderer/lib/recent-agent-chats';

const NONE_OPEN = new Set<string>();

function closed(sessionId: string, closedAt: number, workspaceId = 'ws-1'): RecentAgentChat {
  return { workspaceId, agent: 'claude', sessionId, title: `Chat ${sessionId}`, closedAt };
}

describe('recent agent chats', () => {
  beforeEach(() => localStorage.clear());

  it("lists a workspace's closed chats, latest first", () => {
    recordClosedAgentChat(closed('a', 1));
    recordClosedAgentChat(closed('b', 2));
    recordClosedAgentChat(closed('c', 3, 'ws-2'));

    expect(recentAgentChats('ws-1', NONE_OPEN).map((chat) => chat.sessionId)).toEqual(['b', 'a']);
    expect(recentAgentChats('ws-2', NONE_OPEN).map((chat) => chat.sessionId)).toEqual(['c']);
  });

  it('lists a session once, where it last closed, with its latest title', () => {
    recordClosedAgentChat(closed('a', 1));
    recordClosedAgentChat(closed('b', 2));
    recordClosedAgentChat({ ...closed('a', 3), title: 'Renamed' });

    expect(recentAgentChats('ws-1', NONE_OPEN)).toEqual([
      { ...closed('a', 3), title: 'Renamed' },
      closed('b', 2),
    ]);
  });

  it('leaves out a session that is open again', () => {
    recordClosedAgentChat(closed('a', 1));
    recordClosedAgentChat(closed('b', 2));

    expect(
      recentAgentChats('ws-1', new Set([chatSessionKey('ws-1', 'claude', 'b')])).map(
        (chat) => chat.sessionId
      )
    ).toEqual(['a']);
  });

  it('isolates identical session ids across workspaces and agents', () => {
    recordClosedAgentChat(closed('a', 1));
    recordClosedAgentChat(closed('a', 2, 'ws-2'));
    const other = { ...closed('a', 3), agent: 'codex' as const };
    recordClosedAgentChat(other);
    expect(recentAgentChats('ws-1', NONE_OPEN)).toEqual([other, closed('a', 1)]);
    recordClosedAgentChat(other, false);
    expect(recentAgentChats('ws-1', NONE_OPEN)).toEqual([closed('a', 1)]);
    expect(recentAgentChats('ws-2', NONE_OPEN)).toEqual([closed('a', 2, 'ws-2')]);
  });

  it('keeps 10 chats a workspace', () => {
    for (let index = 0; index < 12; index++) recordClosedAgentChat(closed(`s${index}`, index));
    recordClosedAgentChat(closed('other', 99, 'ws-2'));

    const kept = recentAgentChats('ws-1', NONE_OPEN).map((chat) => chat.sessionId);
    expect(kept).toHaveLength(10);
    expect(kept[0]).toBe('s11');
    expect(kept).not.toContain('s1');
    expect(recentAgentChats('ws-2', NONE_OPEN)).toHaveLength(1);
  });

  it('skips stored entries that are not chats', () => {
    localStorage.setItem(
      'komla.recentAgentChats',
      JSON.stringify([closed('a', 1), { workspaceId: 'ws-1', agent: 'gemini', sessionId: 'x' }, 7])
    );
    expect(recentAgentChats('ws-1', NONE_OPEN).map((chat) => chat.sessionId)).toEqual(['a']);
  });
});
