import path from 'path';

import type {
  AgentChatConfigOption,
  AgentChatEntry,
  AgentChatPermissionOption,
  AgentChatQuestionAnswers,
  AgentChatQuestionField,
  AgentChatToolContent,
} from '../../../shared/types/agent-chat';
import type {
  ContentBlock,
  SessionConfigOption,
  SessionUpdate,
  ToolCallContent,
} from '@agentclientprotocol/sdk';

type ToolEntry = Extract<AgentChatEntry, { type: 'tool' }>;
type PermissionEntry = Extract<AgentChatEntry, { type: 'permission' }>;
export type QuestionEntry = Extract<AgentChatEntry, { type: 'question' }>;

/** What the rest of the chat learns from an update that isn't an entry of its transcript. */
export interface TranscriptSideEffects {
  title?: string;
  configOptions?: AgentChatConfigOption[];
  currentModeId?: string;
  commands?: { name: string; description: string }[];
  usage?: { used: number; size: number };
}

/**
 * A chat's transcript, built from the agent's session updates: chunks of a message join the
 * message they continue, and a tool call's updates change its entry in place.
 */
export class AgentChatTranscript {
  readonly entries: AgentChatEntry[] = [];
  private readonly toolEntries = new Map<string, ToolEntry>();
  private readonly changed = new Set<AgentChatEntry>();
  private nextId = 0;
  /** The message a chunk continues: a new message id or another entry between starts another. */
  private lastMessage: { type: 'user' | 'agent' | 'thought'; messageId?: string } | null = null;

  constructor(private readonly cwd: string) {}

  /** The entries added or changed since the last call. */
  takeChanged(): AgentChatEntry[] {
    const changed = [...this.changed];
    this.changed.clear();
    return changed;
  }

  addUserMessage(text: string): void {
    this.add({ id: this.newId(), type: 'user', text });
  }

  addNotice(text: string, tone: 'info' | 'error' = 'info'): void {
    this.add({ id: this.newId(), type: 'notice', text, tone });
  }

  addPermission(
    toolCallId: string,
    title: string,
    options: AgentChatPermissionOption[]
  ): PermissionEntry {
    const entry: PermissionEntry = {
      id: this.newId(),
      type: 'permission',
      toolCallId,
      title,
      options,
    };
    this.add(entry);
    return entry;
  }

  resolvePermission(entry: PermissionEntry, outcome: string): void {
    entry.outcome = outcome;
    this.changed.add(entry);
  }

  addQuestion(
    message: string,
    fields: AgentChatQuestionField[],
    toolCallId?: string
  ): QuestionEntry {
    const entry: QuestionEntry = {
      id: this.newId(),
      type: 'question',
      ...(toolCallId && { toolCallId }),
      message,
      fields,
    };
    this.add(entry);
    return entry;
  }

  resolveQuestion(
    entry: QuestionEntry,
    outcome: NonNullable<QuestionEntry['outcome']>,
    answers?: AgentChatQuestionAnswers
  ): void {
    entry.outcome = outcome;
    if (answers) entry.answers = answers;
    this.changed.add(entry);
  }

  /** Applies a session update, returning what it says about the session besides its entries. */
  apply(update: SessionUpdate): TranscriptSideEffects {
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        this.appendChunk('user', update.content, messageIdOf(update));
        return {};
      case 'agent_message_chunk':
        this.appendChunk('agent', update.content, messageIdOf(update));
        return {};
      case 'agent_thought_chunk':
        this.appendChunk('thought', update.content, messageIdOf(update));
        return {};
      case 'tool_call':
      case 'tool_call_update':
        this.applyToolCall(update);
        return {};
      case 'plan': {
        this.applyPlan(update.entries);
        return {};
      }
      case 'available_commands_update':
        return {
          commands: update.availableCommands.map((command) => ({
            name: command.name,
            description: command.description,
          })),
        };
      case 'config_option_update':
        return { configOptions: toConfigOptions(update.configOptions) };
      case 'current_mode_update':
        return { currentModeId: update.currentModeId };
      case 'session_info_update':
        return typeof update.title === 'string' ? { title: update.title } : {};
      case 'usage_update':
        return { usage: { used: update.used, size: update.size } };
      default:
        return {};
    }
  }

  private newId(): string {
    this.nextId += 1;
    return `e${this.nextId}`;
  }

  private add(entry: AgentChatEntry): void {
    this.entries.push(entry);
    this.changed.add(entry);
    this.lastMessage = null;
  }

  private appendChunk(
    type: 'user' | 'agent' | 'thought',
    content: ContentBlock,
    messageId: string | undefined
  ): void {
    const text = contentText(content);
    if (!text) return;
    const last = this.entries.at(-1);
    const continues =
      last?.type === type &&
      this.lastMessage?.type === type &&
      (messageId === undefined ||
        this.lastMessage.messageId === undefined ||
        this.lastMessage.messageId === messageId);
    if (continues && (last.type === 'user' || last.type === 'agent' || last.type === 'thought')) {
      last.text += text;
      this.changed.add(last);
    } else {
      this.add({ id: this.newId(), type, text });
    }
    this.lastMessage = { type, messageId };
  }

  private applyToolCall(
    update: Extract<SessionUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>
  ): void {
    let entry = this.toolEntries.get(update.toolCallId);
    if (!entry) {
      entry = {
        id: this.newId(),
        type: 'tool',
        toolCallId: update.toolCallId,
        title: update.title || 'Tool',
        kind: update.kind || 'other',
        status: 'pending',
        content: [],
        locations: [],
      };
      this.toolEntries.set(update.toolCallId, entry);
      this.add(entry);
    }
    if (update.title) entry.title = update.title;
    if (update.kind) entry.kind = update.kind;
    if (update.status) entry.status = update.status;
    if (update.content && update.content.length > 0) {
      entry.content = update.content.flatMap((content) => toToolContent(content, this.cwd));
    }
    if (update.locations && update.locations.length > 0) {
      entry.locations = update.locations.map((location) => displayPath(location.path, this.cwd));
    }
    this.changed.add(entry);
  }

  private applyPlan(
    entries: { content: string; status: 'pending' | 'in_progress' | 'completed' }[]
  ): void {
    // The plan stays where it first showed, so it doesn't jump below each step's messages.
    const plan = this.entries.find((entry) => entry.type === 'plan');
    const planEntries = entries.map(({ content, status }) => ({ content, status }));
    if (plan?.type === 'plan') {
      plan.entries = planEntries;
      this.changed.add(plan);
      return;
    }
    this.add({ id: this.newId(), type: 'plan', entries: planEntries });
  }
}

function messageIdOf(update: object): string | undefined {
  const messageId = (update as { messageId?: unknown }).messageId;
  return typeof messageId === 'string' ? messageId : undefined;
}

function contentText(content: ContentBlock): string {
  switch (content.type) {
    case 'text':
      return content.text;
    case 'resource_link':
      return `@${content.name}`;
    case 'image':
      return '[image]';
    default:
      return '';
  }
}

function toToolContent(content: ToolCallContent, cwd: string): AgentChatToolContent[] {
  if (content.type === 'diff') {
    return [
      {
        type: 'diff',
        path: displayPath(content.path, cwd),
        oldText: content.oldText ?? null,
        newText: content.newText,
      },
    ];
  }
  if (content.type === 'content') {
    const text = contentText(content.content);
    return text ? [{ type: 'text', text }] : [];
  }
  return [];
}

/**
 * A path relative to the workspace when it's inside it, else as it is. An SSH workspace's paths
 * are its host's, POSIX ones whatever this computer is.
 */
export function displayPath(filePath: string, cwd: string): string {
  const pathApi = cwd.startsWith('/') ? path.posix : path;
  const relative = pathApi.relative(cwd, filePath);
  return relative && !relative.startsWith('..') && !pathApi.isAbsolute(relative)
    ? relative
    : filePath;
}

/** The session's select settings, with grouped choices flattened. */
export function toConfigOptions(
  options: SessionConfigOption[] | null | undefined
): AgentChatConfigOption[] {
  if (!options) return [];
  return options.flatMap((option): AgentChatConfigOption[] => {
    if (option.type !== 'select') return [];
    const choices = (option.options as unknown[]).flatMap((choice) => {
      const group = choice as { options?: unknown[] };
      return Array.isArray(group.options) ? group.options : [choice];
    }) as { value: string; name: string; description?: string | null }[];
    return [
      {
        id: option.id,
        name: option.name,
        category: option.category ?? undefined,
        currentValue: String(option.currentValue),
        options: choices.map((choice) => ({
          value: choice.value,
          name: choice.name,
          description: choice.description ?? undefined,
        })),
      },
    ];
  });
}
