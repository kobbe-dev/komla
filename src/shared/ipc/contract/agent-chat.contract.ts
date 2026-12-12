import { IPC } from '../../constants/ipc-channels';
import {
  agentChatAnswerQuestionArgsSchema,
  agentChatArgsSchema,
  agentChatAvailabilityArgsSchema,
  agentChatLaunchOpenedArgsSchema,
  agentChatPromptArgsSchema,
  agentChatQueuedMessageArgsSchema,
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
  /** Returns the messages that were queued, which the user gets back to send again. */
  [IPC.AGENT_CHAT_CANCEL]: invoke(agentChatArgsSchema).returns<string[]>(),
  [IPC.AGENT_CHAT_SEND_QUEUED_NOW]: invoke(agentChatQueuedMessageArgsSchema).returns<void>(),
  /** Returns the message's text, or null when it was sent meanwhile. */
  [IPC.AGENT_CHAT_UNQUEUE]: invoke(agentChatQueuedMessageArgsSchema).returns<string | null>(),
  [IPC.AGENT_CHAT_RESPOND_PERMISSION]: invoke(agentChatRespondPermissionArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_ANSWER_QUESTION]: invoke(agentChatAnswerQuestionArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_SET_CONFIG_OPTION]: invoke(agentChatSetConfigOptionArgsSchema).returns<void>(),
  /** Returns the messages that were queued, which the user gets back. */
  [IPC.AGENT_CHAT_HAND_OFF_TO_TERMINAL]: invoke(agentChatArgsSchema).returns<string[]>(),
  [IPC.AGENT_CHAT_CLOSE]: invoke(agentChatArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_LAUNCH_OPENED]: invoke(agentChatLaunchOpenedArgsSchema).returns<void>(),
  [IPC.AGENT_CHAT_AVAILABILITY]: invoke(
    agentChatAvailabilityArgsSchema
  ).returns<AgentChatAvailability>(),
} as const;
