import { describe, expect, it } from 'vitest';

import { agentChatResumeCommand } from '../../src/shared/types/agent-chat';

describe('agentChatResumeCommand', () => {
  const id = '6b606288-2921-4197-a696-dcb16a5f2077';

  it("resumes a Claude Code chat's session with claude --resume", () => {
    expect(agentChatResumeCommand('claude', id)).toBe(`claude --resume ${id}`);
  });

  it("resumes a Codex chat's session with codex resume", () => {
    expect(agentChatResumeCommand('codex', id)).toBe(`codex resume ${id}`);
  });

  it('has no command for an agent whose chat session id the CLI may not take', () => {
    expect(agentChatResumeCommand('antigravity', id)).toBeNull();
  });

  it('has none before the chat has a session', () => {
    expect(agentChatResumeCommand('claude', undefined)).toBeNull();
  });

  it('refuses a session id that is no UUID, which a shell or the CLI could misread', () => {
    expect(agentChatResumeCommand('claude', '--dangerously-skip-permissions')).toBeNull();
    expect(agentChatResumeCommand('claude', 'abc; rm -rf ~')).toBeNull();
    expect(agentChatResumeCommand('claude', '$(whoami)')).toBeNull();
  });
});
