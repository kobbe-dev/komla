/* eslint-disable import/order -- Vitest needs the mocked modules declared before their imports. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockElectron } from '../../../mocks/electron';

vi.mock('electron', () => mockElectron());

const workspaces = new Map<string, unknown>();
const installedLocalAgents = vi.fn();
const localChatsUnsupported = vi.fn<() => string | null>(() => null);
const installedRemoteAgents = vi.fn();
const getHost = vi.fn((hostId: string) => ({ id: hostId, name: hostId }));

vi.mock('../../../../src/main/lib/shell', () => ({ buildTerminalEnv: () => ({}) }));
vi.mock('../../../../src/main/services/workspace.service', () => ({
  workspaceService: { get: (id: string) => workspaces.get(id) },
}));
vi.mock('../../../../src/main/services/ssh-workspace.service', () => ({
  sshWorkspaceService: { getHost: (id: string) => getHost(id) },
}));
vi.mock('../../../../src/main/services/agent-chat/agent-launch', () => ({
  installedLocalAgents: () => installedLocalAgents(),
  localChatsUnsupported: () => localChatsUnsupported(),
}));
vi.mock('../../../../src/main/services/agent-chat/remote-agent-launch', () => ({
  installedRemoteAgents: (host: unknown) => installedRemoteAgents(host),
}));

import {
  agentChatAvailability,
  resetAgentChatAvailability,
} from '../../../../src/main/services/agent-chat/agent-availability';

describe('agentChatAvailability', () => {
  beforeEach(() => {
    resetAgentChatAvailability();
    workspaces.clear();
    workspaces.set('local', { id: 'local' });
    workspaces.set('remote', {
      id: 'remote',
      backend: { kind: 'ssh', hostId: 'devbox', remoteDirectory: '/w' },
    });
    installedLocalAgents.mockReset();
    installedRemoteAgents.mockReset();
    localChatsUnsupported.mockReturnValue(null);
    getHost.mockClear();
  });

  it('lists the agents installed on this computer for a local workspace', async () => {
    installedLocalAgents.mockResolvedValue(['claude']);
    expect(await agentChatAvailability('local')).toEqual({ installed: ['claude'] });
  });

  it('lists the agents installed on the host for an SSH workspace', async () => {
    installedRemoteAgents.mockResolvedValue(['codex', 'antigravity']);
    expect(await agentChatAvailability('remote')).toEqual({ installed: ['codex', 'antigravity'] });
    expect(installedRemoteAgents).toHaveBeenCalledWith({ id: 'devbox', name: 'devbox' });
    expect(installedLocalAgents).not.toHaveBeenCalled();
  });

  it('doesn’t know when it finds none, or the lookup fails', async () => {
    installedLocalAgents.mockResolvedValue([]);
    expect(await agentChatAvailability('local')).toEqual({ installed: null });
    installedRemoteAgents.mockRejectedValue(new Error('ssh: connect timed out'));
    expect(await agentChatAvailability('remote')).toEqual({ installed: null });
  });

  it('doesn’t know when the SSH host is gone', async () => {
    getHost.mockImplementationOnce(() => {
      throw new Error('No such host');
    });
    expect(await agentChatAvailability('remote')).toEqual({ installed: null });
  });

  it('says why chats don’t run here under WSL, without looking', async () => {
    localChatsUnsupported.mockReturnValue('Agent chats run on Windows itself for now.');
    expect(await agentChatAvailability('local')).toEqual({
      installed: [],
      unsupported: 'Agent chats run on Windows itself for now.',
    });
    expect(installedLocalAgents).not.toHaveBeenCalled();
  });

  it('shares one lookup between menus opened together', async () => {
    installedLocalAgents.mockResolvedValue(['claude']);
    workspaces.set('local-2', { id: 'local-2' });
    await Promise.all([agentChatAvailability('local'), agentChatAvailability('local-2')]);
    await agentChatAvailability('local');
    expect(installedLocalAgents).toHaveBeenCalledTimes(1);
  });
});
