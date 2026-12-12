import { isAgentSessionId } from '../lib/agent-session-id';

/**
 * An agent chat: an agent run through the Agent Client Protocol (ACP) instead of its terminal UI,
 * whose messages, tool calls and permission requests a chat pane shows.
 */

/** The agents a chat can run. */
export type AgentChatAgentId = 'claude' | 'codex' | 'antigravity';

export const AGENT_CHAT_AGENT_IDS: readonly AgentChatAgentId[] = ['claude', 'codex', 'antigravity'];

export const AGENT_CHAT_AGENT_NAMES: Record<AgentChatAgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

/** The CLI each agent is, which a chat runs and an agent preset's command starts. */
export const AGENT_CHAT_CLIS: Record<AgentChatAgentId, string> = {
  claude: 'claude',
  codex: 'codex',
  antigravity: 'agy',
};

/**
 * The terminal command that continues a chat's session in the agent's own CLI, or null when the
 * agent has none Komla knows works with a chat's session id, or the id isn't a UUID.
 */
export function agentChatResumeCommand(
  agent: AgentChatAgentId,
  sessionId: string | undefined
): string | null {
  if (!sessionId || !isAgentSessionId(sessionId)) return null;
  switch (agent) {
    case 'claude':
      return `${AGENT_CHAT_CLIS.claude} --resume ${sessionId}`;
    case 'codex':
      return `${AGENT_CHAT_CLIS.codex} resume ${sessionId}`;
    default:
      return null;
  }
}

/** Which agents a workspace's chats can run, as found where they run: here or on its SSH host. */
export interface AgentChatAvailability {
  /** The agents whose CLI is installed there, or null when that couldn't be told. */
  installed: AgentChatAgentId[] | null;
  /** Why chats don't run there at all, when they don't. */
  unsupported?: string;
}

export function isAgentChatAgentId(value: unknown): value is AgentChatAgentId {
  return typeof value === 'string' && (AGENT_CHAT_AGENT_IDS as readonly string[]).includes(value);
}

export type AgentChatToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

/** What a tool call shows: text it reported, a file's change, or output. */
export type AgentChatToolContent =
  | { type: 'text'; text: string }
  | { type: 'diff'; path: string; oldText: string | null; newText: string };

export interface AgentChatPermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
}

export type AgentChatEntry =
  | { id: string; type: 'user'; text: string }
  | { id: string; type: 'agent'; text: string }
  | { id: string; type: 'thought'; text: string }
  | {
      id: string;
      type: 'tool';
      toolCallId: string;
      title: string;
      kind: string;
      status: AgentChatToolStatus;
      content: AgentChatToolContent[];
      /** Files it touches, relative to the workspace where they're inside it. */
      locations: string[];
    }
  | {
      id: string;
      type: 'plan';
      entries: { content: string; status: 'pending' | 'in_progress' | 'completed' }[];
    }
  | {
      id: string;
      type: 'permission';
      toolCallId: string;
      title: string;
      options: AgentChatPermissionOption[];
      /** The option chosen, or 'cancelled'; unset while it waits. */
      outcome?: string;
    }
  | {
      id: string;
      type: 'question';
      /** The tool call that asks it, as Claude Code's AskUserQuestion, which the card stands for. */
      toolCallId?: string;
      /** What the agent asks, as a whole. */
      message: string;
      fields: AgentChatQuestionField[];
      /** How it was answered; unset while it waits. */
      outcome?: 'answered' | 'skipped' | 'cancelled';
      /** The answers given, when it was answered. */
      answers?: AgentChatQuestionAnswers;
    }
  | { id: string; type: 'notice'; text: string; tone: 'info' | 'error' };

/**
 * One field of a question the agent asks the user, as an ACP form describes it: Claude Code's
 * AskUserQuestion is one such form, whose questions are choices, each with an "Other" text field.
 */
export type AgentChatQuestionField =
  | {
      key: string;
      kind: 'choice';
      title?: string;
      description?: string;
      required: boolean;
      /** Whether more than one option may be picked. */
      multiple: boolean;
      options: { value: string; label: string; description?: string }[];
    }
  | {
      key: string;
      kind: 'text' | 'number' | 'integer' | 'boolean';
      minimum?: number;
      maximum?: number;
      title?: string;
      description?: string;
      required: boolean;
    };

/** A question's answers by field key, as ACP takes them. */
export type AgentChatQuestionAnswers = Record<string, string | number | boolean | string[]>;

/** A setting of the session, such as its model, reasoning effort or permission mode. */
export interface AgentChatConfigOption {
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  options: { value: string; name: string; description?: string }[];
}

export type AgentChatStatus =
  /** Installing its adapter, starting the agent or loading its session. */
  | 'starting'
  | 'ready'
  /** Working on a prompt. */
  | 'working'
  /** Its process ended or never started; `error` says why. */
  | 'stopped';

export interface AgentChatState {
  chatId: string;
  workspaceId: string;
  agent: AgentChatAgentId;
  status: AgentChatStatus;
  /** What it's doing while it starts, such as installing its adapter. */
  statusDetail?: string;
  error?: string;
  /** The agent's id of its session, which a restart resumes. */
  sessionId?: string;
  title?: string;
  canLoadSession?: boolean;
  entries: AgentChatEntry[];
  configOptions: AgentChatConfigOption[];
  /** Slash commands the agent offers. */
  commands: { name: string; description: string }[];
  /** Tokens of its context window used, and its size. */
  usage?: { used: number; size: number };
  /** Messages the user sent while the agent worked, which it gets in turn as each turn ends. */
  queued: AgentChatQueuedMessage[];
}

export interface AgentChatQueuedMessage {
  id: string;
  text: string;
}

/** A change to a chat, sent from main to the windows. */
export type AgentChatEvent =
  | { chatId: string; type: 'state'; state: AgentChatState }
  | { chatId: string; type: 'entries'; entries: AgentChatEntry[] }
  | { chatId: string; type: 'closed' };

export interface AgentChatStartRequest {
  chatId: string;
  workspaceId: string;
  agent: AgentChatAgentId;
  /** A session to resume, from the saved layout. */
  sessionId?: string;
  /** What to ask the agent first, once it's ready, for a new chat. */
  initialPrompt?: string;
}
