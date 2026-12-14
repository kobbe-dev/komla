// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWorkspace } from '../../factories';

vi.mock('../../../src/renderer/lib/terminal-renderer-runtime', () => ({
  disposeTerminalRenderers: vi.fn(),
  getTerminalRendererDimensions: vi.fn(() => undefined),
}));

vi.mock('../../../src/renderer/stores/window.store', () => ({
  useWindowStore: {
    getState: () => ({ windowId: 'window-1' }),
  },
}));

import { registerPaneCloseConfirm } from '../../../src/renderer/lib/pane-surfaces';
import { useAgentPresetsStore } from '../../../src/renderer/stores/agent-presets.store';
import { useSshHostsStore } from '../../../src/renderer/stores/ssh-hosts.store';
import { useWorkspacesStore } from '../../../src/renderer/stores/workspaces.store';

import type { AgentPreset, SshHostConfig } from '../../../src/renderer/types';

const presets: AgentPreset[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    openCommand: 'claude {{launchMode}}',
    continueCommand: 'claude --resume {{launchMode}}',
    promptCommand: 'claude {{prompt}}',
  },
  {
    id: 'codex',
    name: 'Codex',
    openCommand: 'codex {{launchMode}}',
    continueCommand: 'codex resume {{launchMode}}',
    promptCommand: 'codex {{prompt}}',
  },
  {
    id: 'agy',
    name: 'Antigravity CLI',
    openCommand: 'agy {{launchMode}}',
    continueCommand: 'agy --continue {{launchMode}}',
    promptCommand: 'agy -i {{prompt}}',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    openCommand: 'gemini {{launchMode}}',
    continueCommand: 'gemini --resume {{launchMode}}',
    promptCommand: 'gemini {{prompt}}',
  },
];

describe('moveWorkspace unsupported-session warning dialog', () => {
  let moveWorkspaceApi: ReturnType<typeof vi.fn>;
  let confirmMock: ReturnType<typeof vi.fn>;
  let unregisterConfirm: (() => void) | undefined;

  beforeEach(() => {
    useWorkspacesStore.setState(useWorkspacesStore.getInitialState(), true);
    useAgentPresetsStore.setState(
      {
        ...useAgentPresetsStore.getInitialState(),
        presets,
        activePreset: presets[0],
        activePresets: [{ presetId: 'claude', launchModeId: null }],
      },
      true
    );
    useSshHostsStore.setState(
      {
        ...useSshHostsStore.getInitialState(),
        hosts: [
          {
            id: 'host-1',
            name: 'Build Box',
            hostname: 'build.example.com',
          } as SshHostConfig,
        ],
      },
      true
    );
    moveWorkspaceApi = vi.fn().mockResolvedValue({ workspaceId: 'ws-new' });
    (window as unknown as { api: { moveWorkspace: typeof moveWorkspaceApi } }).api = {
      moveWorkspace: moveWorkspaceApi,
    };
    confirmMock = vi.fn().mockResolvedValue(true);
    unregisterConfirm = registerPaneCloseConfirm(confirmMock);
  });

  afterEach(() => {
    unregisterConfirm?.();
  });

  it('warns before moving an unsupported agent and cancels when the user declines', async () => {
    const ws = createWorkspace({ id: 'ws-1', presetId: 'gemini' });
    useWorkspacesStore.setState({ workspaces: [ws] });
    confirmMock.mockResolvedValueOnce(false);

    await useWorkspacesStore.getState().moveWorkspace('ws-1', { kind: 'ssh', hostId: 'host-1' });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Move Without Agent Session?',
        confirmLabel: 'Move Anyway',
        confirmVariant: 'default',
      })
    );
    expect(String(confirmMock.mock.calls[0][0].description)).toContain('Gemini CLI');
    expect(String(confirmMock.mock.calls[0][0].description)).toContain('Build Box');
    expect(String(confirmMock.mock.calls[0][0].description)).toContain(
      'Your branch and uncommitted changes'
    );
    expect(moveWorkspaceApi).not.toHaveBeenCalled();
  });

  it('proceeds with the move when the user confirms the warning dialog', async () => {
    const ws = createWorkspace({ id: 'ws-1', presetId: 'gemini', scratch: true });
    useWorkspacesStore.setState({ workspaces: [ws] });
    confirmMock.mockResolvedValueOnce(true);

    await useWorkspacesStore.getState().moveWorkspace('ws-1', { kind: 'local' });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(String(confirmMock.mock.calls[0][0].description)).toContain('this computer');
    expect(String(confirmMock.mock.calls[0][0].description)).toContain('Your files');
    expect(moveWorkspaceApi).toHaveBeenCalledWith('ws-1', { kind: 'local' });
  });

  it('warns for a custom agent command without a preset', async () => {
    const ws = createWorkspace({
      id: 'ws-1',
      presetId: undefined,
      agentCommand: ['aider', '--model', 'x'],
    });
    useWorkspacesStore.setState({ workspaces: [ws] });
    confirmMock.mockResolvedValueOnce(false);

    await useWorkspacesStore.getState().moveWorkspace('ws-1', { kind: 'ssh', hostId: 'host-1' });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(String(confirmMock.mock.calls[0][0].description)).toContain('aider');
    expect(moveWorkspaceApi).not.toHaveBeenCalled();
  });

  it.each(['claude', 'codex', 'agy'])(
    'does not warn when moving a supported agent (%s)',
    async (presetId) => {
      const ws = createWorkspace({ id: 'ws-1', presetId });
      useWorkspacesStore.setState({ workspaces: [ws] });

      await useWorkspacesStore.getState().moveWorkspace('ws-1', { kind: 'ssh', hostId: 'host-1' });

      expect(confirmMock).not.toHaveBeenCalled();
      expect(moveWorkspaceApi).toHaveBeenCalledWith('ws-1', { kind: 'ssh', hostId: 'host-1' });
    }
  );

  it('falls back to activePresets[0] when presetId is unset and ignores an empty agentCommand', async () => {
    useAgentPresetsStore.setState({
      activePresets: [{ presetId: 'gemini' }],
      activePreset: null,
    });
    const ws = createWorkspace({ id: 'ws-1', presetId: undefined, agentCommand: [] });
    useWorkspacesStore.setState({ workspaces: [ws] });
    confirmMock.mockResolvedValueOnce(false);

    await useWorkspacesStore.getState().moveWorkspace('ws-1', { kind: 'ssh', hostId: 'host-1' });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(String(confirmMock.mock.calls[0][0].description)).toContain('Gemini CLI');
    expect(moveWorkspaceApi).not.toHaveBeenCalled();
  });

  it('does not warn for a custom preset with leading env vars targeting a supported agent', async () => {
    useAgentPresetsStore.setState({
      presets: [
        ...useAgentPresetsStore.getState().presets,
        {
          id: 'custom-agy',
          name: 'Custom Antigravity',
          openCommand: 'ANTIGRAVITY_APP_DATA_DIR=/tmp/agy agy --mode plan',
          promptCommand: 'agy -p "{{prompt}}"',
          isBuiltIn: false,
        },
      ],
    });
    const ws = createWorkspace({ id: 'ws-1', presetId: 'custom-agy' });
    useWorkspacesStore.setState({ workspaces: [ws] });

    await useWorkspacesStore.getState().moveWorkspace('ws-1', { kind: 'ssh', hostId: 'host-1' });

    expect(confirmMock).not.toHaveBeenCalled();
    expect(moveWorkspaceApi).toHaveBeenCalledWith('ws-1', { kind: 'ssh', hostId: 'host-1' });
  });
});
