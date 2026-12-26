import { isAgentChatAgentId, type AgentChatAgentId } from '../../shared/types/agent-chat';

import { readStorageJson, writeStorageJson } from './storage';

/**
 * The agent chats whose pane closed, by workspace, which the Agent Chat menu offers to open again:
 * a chat's session is otherwise only known to its pane, and gone with it.
 */
export interface RecentAgentChat {
  workspaceId: string;
  agent: AgentChatAgentId;
  sessionId: string;
  title?: string;
  closedAt: number;
}

/** ACP session ids are assigned independently by each agent and host. */
export function chatSessionKey(
  workspaceId: string,
  agent: AgentChatAgentId,
  sessionId: string
): string {
  return JSON.stringify([workspaceId, agent, sessionId]);
}

function keyOf(chat: RecentAgentChat): string {
  return chatSessionKey(chat.workspaceId, chat.agent, chat.sessionId);
}

const STORAGE_KEY = 'komla.recentAgentChats';
/** How many closed chats each workspace keeps, and all of them together. */
const MAX_PER_WORKSPACE = 10;
const MAX_TOTAL = 200;

function readRecent(): RecentAgentChat[] {
  const parsed: unknown = readStorageJson<unknown>(STORAGE_KEY, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item: unknown): RecentAgentChat[] => {
    const { workspaceId, agent, sessionId, title, closedAt } = (item ?? {}) as Record<
      string,
      unknown
    >;
    if (
      typeof workspaceId !== 'string' ||
      !isAgentChatAgentId(agent) ||
      typeof sessionId !== 'string' ||
      typeof closedAt !== 'number'
    ) {
      return [];
    }
    return [
      { workspaceId, agent, sessionId, closedAt, ...(typeof title === 'string' && { title }) },
    ];
  });
}

/** Remembers a chat that closed, latest first, in its session's place if it closed before. */
export function recordClosedAgentChat(chat: RecentAgentChat, reopenable = true): void {
  const kept: RecentAgentChat[] = [];
  const perWorkspace = new Map<string, number>();
  const previous = readRecent().filter((recent) => keyOf(recent) !== keyOf(chat));
  for (const recent of reopenable ? [chat, ...previous] : previous) {
    const count = perWorkspace.get(recent.workspaceId) ?? 0;
    if (count >= MAX_PER_WORKSPACE) continue;
    perWorkspace.set(recent.workspaceId, count + 1);
    kept.push(recent);
  }
  writeStorageJson(STORAGE_KEY, kept.slice(0, MAX_TOTAL));
}

/** The workspace's closed chats, latest first, but for those whose session is open again. */
export function recentAgentChats(
  workspaceId: string,
  openSessionKeys: ReadonlySet<string>
): RecentAgentChat[] {
  return readRecent().filter(
    (chat) => chat.workspaceId === workspaceId && !openSessionKeys.has(keyOf(chat))
  );
}
