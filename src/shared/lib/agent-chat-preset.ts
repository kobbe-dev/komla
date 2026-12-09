import { AGENT_CHAT_AGENT_IDS, AGENT_CHAT_CLIS, type AgentChatAgentId } from '../types/agent-chat';

import { presetExecutable } from './agent-skills';

import type { AgentPreset } from '../types/agent-preset';

type ChatPreset = Pick<AgentPreset, 'openCommand' | 'promptCommand' | 'openInChat'>;

/** The agent a chat runs for a preset, by the program its command starts, or null for none. */
export function presetChatAgent(
  preset: Omit<ChatPreset, 'openInChat'> | null | undefined
): AgentChatAgentId | null {
  const program = presetExecutable(preset);
  return AGENT_CHAT_AGENT_IDS.find((agent) => AGENT_CHAT_CLIS[agent] === program) ?? null;
}

/** The agent a preset opens a chat with instead of a terminal, or null when it opens one. */
export function presetChatLaunch(preset: ChatPreset | null | undefined): AgentChatAgentId | null {
  return preset?.openInChat ? presetChatAgent(preset) : null;
}
