/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { loadChatDraft, saveChatDraft } from '../../../src/renderer/lib/agent-chat-drafts';

describe('agent chat drafts', () => {
  beforeEach(() => localStorage.clear());

  it("keeps a session's unsent text for the next chat of that session", () => {
    saveChatDraft('session-1', 'Fix the login');
    saveChatDraft('session-2', 'Other chat');

    expect(loadChatDraft('session-1')).toBe('Fix the login');
    expect(loadChatDraft('session-2')).toBe('Other chat');
    expect(loadChatDraft('session-3')).toBe('');
  });

  it('forgets a draft once the box is blank, as after sending', () => {
    saveChatDraft('session-1', 'Fix the login');
    saveChatDraft('session-1', '  ');

    expect(loadChatDraft('session-1')).toBe('');
    expect(localStorage.getItem('komla.agentChatDrafts')).toBe('{}');
  });

  it('keeps the 50 latest drafts', () => {
    for (let index = 0; index < 52; index++) saveChatDraft(`session-${index}`, 'draft', index);

    expect(loadChatDraft('session-0')).toBe('');
    expect(loadChatDraft('session-1')).toBe('');
    expect(loadChatDraft('session-2')).toBe('draft');
    expect(loadChatDraft('session-51')).toBe('draft');
  });

  it('starts empty when what was stored is not drafts', () => {
    localStorage.setItem('komla.agentChatDrafts', '[1, 2]');
    expect(loadChatDraft('session-1')).toBe('');
    localStorage.setItem('komla.agentChatDrafts', 'not json');
    expect(loadChatDraft('session-1')).toBe('');
  });
});
