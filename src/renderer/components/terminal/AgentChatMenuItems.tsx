import { ChatCircleDots } from '@phosphor-icons/react';
import React, { useEffect, useMemo } from 'react';

import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import {
  openAgentChatPane,
  openAgentChatSessions,
  openRecentAgentChat,
  type PaneSurfacePlacement,
} from '@/lib/pane-surfaces';
import { chatSessionKey, recentAgentChats } from '@/lib/recent-agent-chats';
import { useAgentChatAvailabilityStore } from '@/stores/agent-chat-availability.store';
import { useConfigStore } from '@/stores/config.store';

import { formatRelativeTime } from '../../../shared/lib/format-time';
import {
  AGENT_CHAT_AGENT_IDS,
  AGENT_CHAT_AGENT_NAMES,
  AGENT_CHAT_CLIS,
} from '../../../shared/types/agent-chat';

import { AgentIconChip } from './AgentLaunchTargetLabel';
import { AgentChatBetaBadge } from './surfaces/agent-chat/AgentChatBetaBadge';

/** How many closed chats the menu offers to reopen. */
const RECENT_SHOWN = 5;

/**
 * Agent Chat, a submenu of the agents a chat pane can run through ACP: those installed where the
 * workspace's chats run, or all of them until that's known. Below them, the workspace's chats that
 * closed, which reopen resuming their session.
 */
export function AgentChatMenuItems({
  workspaceId,
  menuType,
  placement,
  disabled,
}: {
  workspaceId: string | null | undefined;
  menuType: 'dropdown' | 'context';
  disabled?: boolean;
  placement:
    | PaneSurfacePlacement
    | {
        kind: 'replace';
        replace: (openChat: (placement: PaneSurfacePlacement) => string) => void;
      };
}) {
  const enabled = useConfigStore((s) => s.config?.agentChatEnabled === true);
  const availability = useAgentChatAvailabilityStore((s) =>
    workspaceId ? s.byWorkspace[workspaceId] : undefined
  );
  const refresh = useAgentChatAvailabilityStore((s) => s.refresh);
  // The menu mounts as it opens, so an agent installed since shows up the next time.
  useEffect(() => {
    if (enabled && workspaceId) refresh(workspaceId);
  }, [enabled, workspaceId, refresh]);
  const recent = useMemo(
    () =>
      enabled && workspaceId
        ? recentAgentChats(workspaceId, openAgentChatSessions(workspaceId))
            .filter(
              (chat) => !availability?.installed || availability.installed.includes(chat.agent)
            )
            .slice(0, RECENT_SHOWN)
        : [],
    [enabled, workspaceId, availability]
  );
  if (!enabled || !workspaceId) return null;
  // Replacement may need confirmation before the selected chat opens.
  const open = (openChat: (where: PaneSurfacePlacement) => string) => {
    if (placement.kind === 'replace') placement.replace(openChat);
    else openChat(placement);
  };
  const agents = availability?.installed ?? AGENT_CHAT_AGENT_IDS;
  const [Sub, Trigger, Content, Item, Separator, Label] =
    menuType === 'dropdown'
      ? ([
          DropdownMenuSub,
          DropdownMenuSubTrigger,
          DropdownMenuSubContent,
          DropdownMenuItem,
          DropdownMenuSeparator,
          DropdownMenuLabel,
        ] as const)
      : ([
          ContextMenuSub,
          ContextMenuSubTrigger,
          ContextMenuSubContent,
          ContextMenuItem,
          ContextMenuSeparator,
          ContextMenuLabel,
        ] as const);
  return (
    <Sub>
      <Trigger disabled={disabled}>
        <ChatCircleDots />
        Agent Chat
        <AgentChatBetaBadge />
      </Trigger>
      <Content>
        {availability?.unsupported ? (
          <Item disabled className="max-w-64 whitespace-normal">
            {availability.unsupported}
          </Item>
        ) : (
          agents.map((agent) => (
            <Item
              key={agent}
              onSelect={() => open((where) => openAgentChatPane(workspaceId, agent, where))}
            >
              <AgentIconChip
                preset={{
                  name: AGENT_CHAT_AGENT_NAMES[agent],
                  openCommand: AGENT_CHAT_CLIS[agent],
                }}
              />
              {AGENT_CHAT_AGENT_NAMES[agent]}
            </Item>
          ))
        )}
        {!availability?.unsupported && recent.length > 0 && (
          <>
            <Separator />
            <Label>Reopen</Label>
            {recent.map((chat) => (
              <Item
                key={chatSessionKey(workspaceId, chat.agent, chat.sessionId)}
                title={chat.title}
                onSelect={() => open((where) => openRecentAgentChat(chat, where))}
              >
                <AgentIconChip
                  preset={{
                    name: AGENT_CHAT_AGENT_NAMES[chat.agent],
                    openCommand: AGENT_CHAT_CLIS[chat.agent],
                  }}
                />
                <span className="max-w-56 min-w-0 flex-1 truncate">
                  {chat.title || `${AGENT_CHAT_AGENT_NAMES[chat.agent]} chat`}
                </span>
                <span className="ml-3 shrink-0 text-xs text-muted-foreground tabular-nums">
                  {formatRelativeTime(chat.closedAt)}
                </span>
              </Item>
            ))}
          </>
        )}
      </Content>
    </Sub>
  );
}
