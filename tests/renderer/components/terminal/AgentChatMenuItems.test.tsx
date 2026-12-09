/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentChatMenuItems } from '../../../../src/renderer/components/terminal/AgentChatMenuItems';

const openAgentChatPane = vi.fn();

vi.mock('../../../../src/renderer/lib/pane-surfaces', () => ({
  openAgentChatPane: (...args: unknown[]) => openAgentChatPane(...args),
}));

// Menus render inline, their items as buttons.
vi.mock('../../../../src/renderer/components/ui/dropdown-menu', () => ({
  DropdownMenuSub: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect,
  }: React.PropsWithChildren<{ onSelect?: () => void }>) => (
    <button onClick={onSelect}>{children}</button>
  ),
}));

describe('AgentChatMenuItems', () => {
  beforeEach(() => {
    openAgentChatPane.mockClear();
  });

  it('opens a chat with the agent picked where the menu says', async () => {
    render(
      <AgentChatMenuItems workspaceId="ws-local" menuType="dropdown" placement={{ kind: 'tab' }} />
    );
    expect(screen.getByText('Agent Chat')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Codex' }));
    expect(openAgentChatPane).toHaveBeenCalledWith('ws-local', 'codex', { kind: 'tab' });
  });

  it('is not offered without a workspace to chat in', () => {
    const { container } = render(
      <AgentChatMenuItems workspaceId={null} menuType="dropdown" placement={{ kind: 'tab' }} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
