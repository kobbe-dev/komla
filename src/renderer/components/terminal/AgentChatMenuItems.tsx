import { ChatCircleDots } from '@phosphor-icons/react';
import React from 'react';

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

import { AGENT_CHAT_AGENT_IDS, AGENT_CHAT_AGENT_NAMES } from '../../../shared/types/agent-chat';

import { AgentChatBetaBadge } from './surfaces/agent-chat/AgentChatBetaBadge';

/** Agent Chat, a submenu of the agents a chat pane can run through ACP. */
export function AgentChatMenuItems({
  workspaceId,
  menuType,
  placement,
}: {
  workspaceId: string | null | undefined;
  menuType: 'dropdown' | 'context';
  placement: PaneSurfacePlacement;
}) {
  if (!workspaceId) return null;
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
        {AGENT_CHAT_AGENT_IDS.map((agent) => (
          <Item key={agent} onSelect={() => openAgentChatPane(workspaceId, agent, placement)}>
            {AGENT_CHAT_AGENT_NAMES[agent]}
          </Item>
        ))}
      </Content>
    </Sub>
  );
}
