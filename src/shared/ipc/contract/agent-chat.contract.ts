import { IPC } from '../../constants/ipc-channels';
import {
  agentChatArgsSchema,
  agentChatAvailabilityArgsSchema,
  agentChatLaunchOpenedArgsSchema,
  agentChatPromptArgsSchema,
  agentChatRespondPermissionArgsSchema,
  agentChatSetConfigOptionArgsSchema,
  agentChatStartArgsSchema,
} from '../schemas/agent-chat-ipc.schemas';

import { invoke } from './define';

import type { AgentChatAvailability, AgentChatState } from '../../types/agent-chat';

export const agentChatContract = {
  [IPC.AGENT_CHAT_START]: invoke(agentChatStartArgsSchema).returns<AgentChatState>(),
  [IPC.AGENT_CHAT_RESTART]: invoke(agentChatArgsSchema).returns<AgentChatState | null>(),
  [IPC.AGENT_CHAT_PROMPT]: invoke(agentChatPromptArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_CANCEL]: invoke(agentChatArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_RESPOND_PERMISSION]: invoke(agentChatRespondPermissionArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_SET_CONFIG_OPTION]: invoke(agentChatSetConfigOptionArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_CLOSE]: invoke(agentChatArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_LAUNCH_OPENED]: invoke(agentChatLaunchOpenedArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_AVAILABILITY]: invoke(
    agentChatAvailabilityArgsSchema
  ).returns<AgentChatAvailability>(),
} as const;
