import { describe, expect, it } from 'vitest';

import { presetChatAgent, presetChatLaunch } from '../../../src/shared/lib/agent-chat-preset';

const preset = (openCommand: string, openInChat?: boolean) => ({
  openCommand,
  promptCommand: `${openCommand} -- {{prompt}}`,
  openInChat,
});

describe('presetChatAgent', () => {
  it('knows the agents chats run by the program a preset starts', () => {
    expect(presetChatAgent(preset('claude {{launchMode}}'))).toBe('claude');
    expect(presetChatAgent(preset('/opt/bin/codex {{launchMode}}'))).toBe('codex');
    expect(presetChatAgent(preset('agy {{antigravityAutoTrustArgs}}'))).toBe('antigravity');
    expect(presetChatAgent(preset('grok {{launchMode}}'))).toBeNull();
    expect(presetChatAgent(null)).toBeNull();
  });
});

describe('presetChatLaunch', () => {
  it('opens a chat only for a preset set to, with an agent chats run', () => {
    expect(presetChatLaunch(preset('claude', true))).toBe('claude');
    expect(presetChatLaunch(preset('claude'))).toBeNull();
    expect(presetChatLaunch(preset('grok', true))).toBeNull();
  });
});
