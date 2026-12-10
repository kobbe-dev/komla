import { ChatCircleDots } from '@phosphor-icons/react';
import React, { useEffect } from 'react';

import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { openAgentChatPane, type PaneSurfacePlacement } from '@/lib/pane-surfaces';
import { useAgentChatAvailabilityStore } from '@/stores/agent-chat-availability.store';

import {
  AGENT_CHAT_AGENT_IDS,
  AGENT_CHAT_AGENT_NAMES,
  AGENT_CHAT_CLIS,
} from '../../../shared/types/agent-chat';

import { AgentIconChip } from './AgentLaunchTargetLabel';
import { AgentChatBetaBadge } from './surfaces/agent-chat/AgentChatBetaBadge';

/**
 * Agent Chat, a submenu of the agents a chat pane can run through ACP: those installed where the
 * workspace's chats run, or all of them until that's known.
 */
export function AgentChatMenuItems({
  workspaceId,
  menuType,
  placement,
}: {
  workspaceId: string | null | undefined;
  menuType: 'dropdown' | 'context';
  placement: PaneSurfacePlacement;
}) {
  const availability = useAgentChatAvailabilityStore((s) =>
    workspaceId ? s.byWorkspace[workspaceId] : undefined
  );
  const refresh = useAgentChatAvailabilityStore((s) => s.refresh);
  // The menu mounts as it opens, so an agent installed since shows up the next time.
  useEffect(() => {
    if (workspaceId) refresh(workspaceId);
  }, [workspaceId, refresh]);
  if (!workspaceId) return null;
  const agents = availability?.installed ?? AGENT_CHAT_AGENT_IDS;
  const [Sub, Trigger, Content, Item] =
    menuType === 'dropdown'
      ? ([
          DropdownMenuSub,
          DropdownMenuSubTrigger,
          DropdownMenuSubContent,
          DropdownMenuItem,
        ] as const)
      : ([ContextMenuSub, ContextMenuSubTrigger, ContextMenuSubContent, ContextMenuItem] as const);
  return (
    <Sub>
      <Trigger>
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
            <Item key={agent} onSelect={() => openAgentChatPane(workspaceId, agent, placement)}>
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
      </Content>
    </Sub>
  );
}
