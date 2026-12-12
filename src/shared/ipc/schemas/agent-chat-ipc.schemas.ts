import { z } from 'zod';

import { AGENT_CHAT_AGENT_IDS, type AgentChatAgentId } from '../../types/agent-chat';

import { safeStringSchema } from './primitives';

const chatIdSchema = z.string().min(1).max(200);
const idSchema = z.string().min(1).max(500);

export const agentChatStartArgsSchema = z.tuple([
  z
    .object({
      chatId: chatIdSchema,
      workspaceId: idSchema,
      agent: z.enum(AGENT_CHAT_AGENT_IDS as [AgentChatAgentId, ...AgentChatAgentId[]]),
      sessionId: idSchema.optional(),
      initialPrompt: safeStringSchema.max(1_000_000).optional(),
    })
    .strict(),
]);
export const agentChatArgsSchema = z.tuple([chatIdSchema]);
export const agentChatAvailabilityArgsSchema = z.tuple([idSchema]);
export const agentChatLaunchOpenedArgsSchema = z.tuple([idSchema, chatIdSchema]);
export const agentChatPromptArgsSchema = z.tuple([
  chatIdSchema,
  safeStringSchema.refine((text) => text.trim().length > 0 && text.length <= 1_000_000, {
    message: 'prompt must be non-empty and under 1 MB',
  }),
]);
export const agentChatQueuedMessageArgsSchema = z.tuple([chatIdSchema, idSchema]);
export const agentChatRespondPermissionArgsSchema = z.tuple([chatIdSchema, idSchema, idSchema]);
/** A question's answers by field key, or null to skip it. */
const questionAnswersSchema = z
  .record(
    z.string().min(1).max(200),
    z.union([
      safeStringSchema.max(100_000),
      z.number().finite(),
      z.boolean(),
      z.array(safeStringSchema.max(10_000)).max(200),
    ])
  )
  .refine((answers) => Object.keys(answers).length <= 200, {
    message: 'too many answers',
  })
  .nullable();
export const agentChatAnswerQuestionArgsSchema = z.tuple([
  chatIdSchema,
  idSchema,
  questionAnswersSchema,
]);
export const agentChatSetConfigOptionArgsSchema = z.tuple([chatIdSchema, idSchema, idSchema]);
