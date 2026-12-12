/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentChatMenuItems } from '../../../../src/renderer/components/terminal/AgentChatMenuItems';
import {
  chatSessionKey,
  recordClosedAgentChat,
} from '../../../../src/renderer/lib/recent-agent-chats';
import { useAgentChatAvailabilityStore } from '../../../../src/renderer/stores/agent-chat-availability.store';
import { useConfigStore } from '../../../../src/renderer/stores/config.store';

import type { AppConfig } from '../../../../src/renderer/types';
import type { AgentChatAvailability } from '../../../../src/shared/types/agent-chat';

const openAgentChatPane = vi.fn();
const openRecentAgentChat = vi.fn();
const openSessions = new Set<string>();

vi.mock('../../../../src/renderer/lib/pane-surfaces', () => ({
  openAgentChatPane: (...args: unknown[]) => openAgentChatPane(...args),
  openRecentAgentChat: (...args: unknown[]) => openRecentAgentChat(...args),
  openAgentChatSessions: () => openSessions,
}));

// Menus render inline, their items as buttons.
vi.mock('../../../../src/renderer/components/ui/dropdown-menu', () => ({
  DropdownMenuSub: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuLabel: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
  }: React.PropsWithChildren<{ onSelect?: () => void; disabled?: boolean }>) => (
    <button onClick={onSelect} disabled={disabled}>
      {children}
    </button>
  ),
}));

describe('AgentChatMenuItems', () => {
  const agentChatAvailability = vi.fn<(workspaceId: string) => Promise<AgentChatAvailability>>();

  beforeEach(() => {
    useConfigStore.setState({ config: { agentChatEnabled: true } as AppConfig });
    openAgentChatPane.mockClear();
    openRecentAgentChat.mockClear();
    openSessions.clear();
    localStorage.clear();
    useAgentChatAvailabilityStore.setState({ byWorkspace: {} });
    // Never answers unless a test says, so the menu shows what it knew before.
    agentChatAvailability.mockReset().mockReturnValue(new Promise(() => {}));
    (window as unknown as { api: unknown }).api = { agentChatAvailability };
  });

  function renderMenu() {
    return render(
      <AgentChatMenuItems workspaceId="ws-local" menuType="dropdown" placement={{ kind: 'tab' }} />
    );
  }

  function agentButtons() {
    return screen
      .getAllByRole('button')
      .map((button) => button.textContent)
      .filter((name) => name !== '');
  }

  it('hides the menu and skips agent discovery until Labs is enabled', () => {
    useConfigStore.setState({ config: {} as AppConfig });
    renderMenu();
    expect(screen.queryByText('Agent Chat')).not.toBeInTheDocument();
    expect(agentChatAvailability).not.toHaveBeenCalled();
    act(() => {
      useConfigStore.setState({ config: { agentChatEnabled: true } as AppConfig });
    });
    expect(screen.getByText('Agent Chat')).toBeInTheDocument();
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

  it('waits for the terminal replacement to place a new or reopened chat', async () => {
    const chat = {
      workspaceId: 'ws-local',
      agent: 'claude' as const,
      sessionId: 'session-1',
      title: 'Fix login',
      closedAt: Date.now(),
    };
    recordClosedAgentChat(chat);
    const replace = vi.fn();
    render(
      <AgentChatMenuItems
        workspaceId="ws-local"
        menuType="dropdown"
        placement={{ kind: 'replace', replace }}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Codex' }));
    await userEvent.click(screen.getByRole('button', { name: /Fix login/ }));
    expect(openAgentChatPane).not.toHaveBeenCalled();
    expect(openRecentAgentChat).not.toHaveBeenCalled();
    const placement = { kind: 'split', direction: 'vertical', paneId: 'pane-1' };
    replace.mock.calls[0][0](placement);
    replace.mock.calls[1][0](placement);
    expect(openAgentChatPane).toHaveBeenCalledWith('ws-local', 'codex', placement);
    expect(openRecentAgentChat).toHaveBeenCalledWith(chat, placement);
  });

  it('offers every agent until it knows which are installed', () => {
    renderMenu();
    expect(agentButtons()).toEqual(['Claude Code', 'Codex', 'Antigravity']);
    expect(agentChatAvailability).toHaveBeenCalledWith('ws-local');
  });

  it('offers only the agents installed where the workspace’s chats run', async () => {
    agentChatAvailability.mockResolvedValue({ installed: ['claude', 'antigravity'] });
    renderMenu();
    await act(async () => {});
    expect(agentButtons()).toEqual(['Claude Code', 'Antigravity']);
  });

  it('offers every agent when it couldn’t tell which are installed', async () => {
    useAgentChatAvailabilityStore.setState({ byWorkspace: { 'ws-local': { installed: null } } });
    renderMenu();
    expect(agentButtons()).toEqual(['Claude Code', 'Codex', 'Antigravity']);
  });

  it('says why when chats don’t run there at all', () => {
    useAgentChatAvailabilityStore.setState({
      byWorkspace: { 'ws-local': { installed: [], unsupported: 'Not under WSL yet.' } },
    });
    renderMenu();
    expect(screen.getByRole('button', { name: 'Not under WSL yet.' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Codex' })).not.toBeInTheDocument();
  });

  it("offers the workspace's closed chats to reopen, but not one open again", async () => {
    const fixLogin = {
      workspaceId: 'ws-local',
      agent: 'claude' as const,
      sessionId: 'session-1',
      title: 'Fix the login bug',
      closedAt: Date.now(),
    };
    recordClosedAgentChat(fixLogin);
    recordClosedAgentChat({ ...fixLogin, sessionId: 'session-2', title: 'Open again' });
    recordClosedAgentChat({ ...fixLogin, workspaceId: 'ws-other', sessionId: 'session-3' });
    openSessions.add(chatSessionKey('ws-local', 'claude', 'session-2'));
    renderMenu();

    expect(screen.getByText('Reopen')).toBeInTheDocument();
    expect(screen.queryByText('Open again')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Fix the login bug/ }));
    expect(openRecentAgentChat).toHaveBeenCalledWith(fixLogin, { kind: 'tab' });
  });

  it('has no Reopen section before a chat closed', () => {
    renderMenu();
    expect(screen.queryByText('Reopen')).not.toBeInTheDocument();
  });

  it('is not offered without a workspace to chat in', () => {
    const { container } = render(
      <AgentChatMenuItems workspaceId={null} menuType="dropdown" placement={{ kind: 'tab' }} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
