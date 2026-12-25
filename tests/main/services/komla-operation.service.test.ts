import { resolve } from 'path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  TERMINAL_SEND_APPROVAL_MS,
  komlaCommandContext,
  KomlaOperationService,
  type KomlaOperationDependencies,
  type KomlaOperationWorkspace,
} from '../../../src/main/services/komla-operation/operation';
import { komlaOperationResultSchemas } from '../../../src/main/services/komla-operation/result-schema';
import {
  SecretAskError,
  type SecretAskOutcome,
} from '../../../src/main/services/secret-requests/secret-request-service';
import {
  type KomlaOperation,
  parseKomlaOperation,
} from '../../../src/main/services/komla-operation/schema';
import { IPC } from '../../../src/shared/constants/ipc-channels';
import {
  MAX_WORKSPACE_MARKERS,
  workspaceProgress,
} from '../../../src/shared/lib/workspace-markers';
import {
  DEFAULT_WORKSPACE_TAGS,
  MAX_WORKSPACE_TAGS,
  pullRequestTagUpdate,
  type WorkspaceTagDefinition,
} from '../../../src/shared/lib/workspace-tags';

import type { CommandRun } from '../../../src/shared/types/terminal';
import type { WorkspaceAttention } from '../../../src/shared/types/workspace';

/** The progress the workspace shows, as `komla progress` set it. */
function progressOf(workspace: KomlaOperationWorkspace) {
  const marker = workspaceProgress(workspace);
  if (!marker) return undefined;
  expect(marker.spinner).toBe(true);
  const { key: _key, spinner: _spinner, ...progress } = marker;
  return progress;
}

function createDependencies(
  overrides: Partial<KomlaOperationDependencies> = {}
): KomlaOperationDependencies {
  return {
    getConfig: () => ({}),
    listPresets: () => [],
    getActivePresets: () => [],
    listProjects: () => [],
    getWorkspace: () => undefined,
    listWorkspaces: () => [],
    workspaceTags: () => DEFAULT_WORKSPACE_TAGS,
    saveWorkspaceTags: () => {},
    findWorkspaceByTerminalId: () => undefined,
    getProject: () => undefined,
    getProjectRemoteUrl: async () => 'git@example/repository.git',
    resolveWorkspaceByCwd: () => ({}),
    resolveProjectByCwd: () => ({}),
    isSshHostReady: () => true,
    listSshHosts: () => [],
    getCheckedOutBranch: async (workspace) => workspace.branchName,
    isBranchOnOrigin: async () => true,
    createWorkspace: vi.fn(),
    addAgentTab: vi.fn(),
    updateWorkspace: vi.fn(),
    setStatusItem: vi.fn(() => true),
    clearStatusItems: vi.fn(() => 0),
    refreshStatusCommand: vi.fn(async () => undefined),
    publish: vi.fn(),
    getMainWindowId: () => undefined,
    getVncAppName: () => '',
    isWorkspaceShown: () => true,
    isAgentTurnActive: () => false,
    watchAgentTurnEnd: vi.fn(() => () => {}),
    requestTrash: vi.fn().mockResolvedValue(undefined),
    deleteTrashedWorkspace: vi.fn(async () => ({ branchDeleted: false })),
    requestOpenFolder: vi.fn(() => true),
    openInVncApp: vi.fn(),
    linkWorkspaces: vi.fn(async () => {}),
    unlinkWorkspace: vi.fn(async () => {}),
    readTerminalText: vi.fn(async () => ({ text: '', bracketedPaste: false })),
    submitToTerminal: vi.fn(async () => {}),
    approveTerminalSend: vi.fn(async () => 'apply' as const),
    allowTerminalSendAlways: vi.fn(),
    approveLaunchMode: vi.fn(async () => 'apply' as const),
    allowLaunchModeAnywhere: vi.fn(),
    askForSecret: vi.fn(async () => ({ outcome: 'saved' as const, kept: false })),
    isTerminalRunning: () => true,
    onWorkspaceUpdated: () => () => {},
    onAttentionRaised: () => () => {},
    onPromptSubmitted: () => () => {},
    onTerminalOutput: () => () => {},
    onTerminalExit: () => () => {},
    onTerminalReset: () => () => {},
    notify: vi.fn(async () => {}),
    ...overrides,
  };
}

// Every result an operation resolves to has the shape its schema gives it, and the SDK's types
// with it (ADR 0008).
const execute = KomlaOperationService.prototype.execute;
beforeEach(() => {
  vi.spyOn(KomlaOperationService.prototype, 'execute').mockImplementation(async function (
    this: KomlaOperationService,
    context,
    operation
  ) {
    const result = await execute.call(this, context, operation);
    const parsed = komlaOperationResultSchemas[operation.type].safeParse(result);
    if (!parsed.success) {
      throw new Error(
        `${operation.type} resolved to a result its schema doesn't allow: ${JSON.stringify(parsed.error.issues)}`
      );
    }
    return result;
  });
});

describe('komlaCommandContext', () => {
  const caller = {
    terminalId: 'terminal-1',
    workspaceId: 'workspace-1',
    cwd: '/repo',
    sshHostId: 'host-1',
    requestedAt: 5,
  };

  it('runs a command in its caller without --workspace', () => {
    expect(komlaCommandContext(caller)).toEqual(caller);
  });

  it('lets --workspace replace everything that says where the command acts', () => {
    expect(komlaCommandContext({ ...caller, targetWorkspaceId: 'workspace-2' })).toEqual({
      workspaceId: 'workspace-2',
      sshHostId: 'host-1',
      targeted: true,
      requestedAt: 5,
      // Only so `send` and `wait` refuse the terminal they run in.
      callerTerminalId: 'terminal-1',
    });
  });
});

describe('KomlaOperationService', () => {
  it('rejects direct workspace identities outside the trusted SSH host', async () => {
    const otherHostWorkspace = {
      id: 'workspace-other',
      workingDirectory: '/same/path',
      backend: { kind: 'ssh' as const, hostId: 'ssh-other' },
    };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => otherHostWorkspace,
        getWorkspace: () => otherHostWorkspace,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-other', sshHostId: 'ssh-trusted' },
        { type: 'workspace.title', title: 'Wrong host' }
      )
    ).rejects.toMatchObject({ code: 'WORKSPACE_CONTEXT_CONFLICT', statusCode: 403 });
    await expect(
      service.execute(
        { workspaceId: 'workspace-other', sshHostId: 'ssh-trusted' },
        { type: 'workspace.title', title: 'Wrong host' }
      )
    ).rejects.toMatchObject({ code: 'WORKSPACE_CONTEXT_CONFLICT', statusCode: 403 });
  });

  it('reports authoritative managed-terminal context', async () => {
    const workspace = {
      id: 'workspace-1',
      projectId: 'project-1',
      workingDirectory: '/repo',
      presetId: 'codex',
      launchModeId: 'plan',
      backend: { kind: 'local' as const },
    };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: (id) => (id === 'terminal-1' ? workspace : undefined),
        getProject: (id) =>
          id === 'project-1' ? { id: 'project-1', name: 'Komla', kind: 'git' } : undefined,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1', cwd: '/incorrect/fallback' },
        { type: 'context.get' }
      )
    ).resolves.toEqual({
      context: {
        connected: true,
        project: { id: 'project-1', name: 'Komla' },
        workspace: { id: 'workspace-1', path: '/repo', environment: { kind: 'local' } },
        terminalId: 'terminal-1',
        agent: { presetId: 'codex', modeId: 'plan' },
      },
    });
  });

  it('lists active presets with nested modes without exposing shell commands', async () => {
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => ({
          agentLaunchDefaultPresetId: 'codex',
          agentLaunchDefaultLaunchModeId: 'plan',
        }),
        listPresets: () => [
          {
            id: 'codex',
            name: 'Codex',
            openCommand: 'codex',
            continueCommand: 'codex resume',
            promptCommand: 'codex {{prompt}}',
            launchModes: [
              { id: 'plan', name: 'Plan', command: 'codex --sandbox read-only {{prompt}}' },
            ],
            isBuiltin: true,
          },
          {
            id: 'inactive',
            name: 'Inactive',
            openCommand: 'secret-agent',
            continueCommand: 'secret-agent resume',
            promptCommand: 'secret-agent {{prompt}}',
            launchModes: [],
            isBuiltin: false,
          },
        ],
        getActivePresets: () => [{ presetId: 'codex', lastUsedAt: 100, lastLaunchModeId: 'plan' }],
      })
    );

    // Through an SSH host's tunnel, launches start on that host.
    const result = await service.execute({ sshHostId: 'box' }, { type: 'agent.presets' });

    expect(result).toEqual({
      default: { presetId: 'codex', modeId: 'plan' },
      presets: [
        {
          id: 'codex',
          name: 'Codex',
          active: true,
          launchable: true,
          environment: { kind: 'ssh', hostId: 'box' },
          modes: [
            {
              id: 'plan',
              name: 'Plan',
              environment: { kind: 'ssh', hostId: 'box' },
              launchable: true,
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('command');
  });

  it("launches a tab with the workspace's agent in Default when no mode is named", async () => {
    const addAgentTab = vi.fn().mockResolvedValue({ id: 'terminal-2' });
    const publish = vi.fn();
    const workspace = {
      id: 'workspace-1',
      projectId: 'project-1',
      workingDirectory: '/repo',
      presetId: 'codex',
      launchModeId: 'plan',
      backend: { kind: 'local' as const },
    };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        listPresets: () => [
          {
            id: 'codex',
            name: 'Codex',
            openCommand: 'codex',
            continueCommand: 'codex resume',
            promptCommand: 'codex {{prompt}}',
            launchModes: [{ id: 'plan', name: 'Plan', command: 'codex plan' }],
            isBuiltin: true,
          },
        ],
        getActivePresets: () => [{ presetId: 'codex', lastUsedAt: 100 }],
        addAgentTab,
        publish,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', prompt: 'Review this' }
      )
    ).resolves.toEqual({
      state: 'started',
      destination: { kind: 'tab', workspaceId: 'workspace-1', terminalId: 'terminal-2' },
      agent: { preset: { id: 'codex', name: 'Codex' } },
    });
    // Without replacing the workspace's mode.
    expect(addAgentTab).toHaveBeenCalledWith('workspace-1', 'Review this', undefined, 'codex', {
      keepWorkspaceAgent: true,
    });
    expect(publish).toHaveBeenCalledOnce();
  });

  it("refuses a prompt the agent can't start with, but launches it without one", async () => {
    const addAgentTab = vi.fn().mockResolvedValue({ id: 'terminal-2' });
    const createWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-1',
          projectId: 'project-1',
          workingDirectory: '/repo',
          presetId: 'kimi',
          backend: { kind: 'local' as const },
        }),
        listPresets: () => [
          {
            id: 'kimi',
            name: 'Kimi Code',
            openCommand: 'kimi',
            continueCommand: 'kimi --continue',
            promptCommand: '',
            launchModes: [],
            isBuiltin: true,
          },
        ],
        getActivePresets: () => [{ presetId: 'kimi', lastUsedAt: 100 }],
        getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git' }),
        addAgentTab,
        createWorkspace,
      })
    );

    for (const destination of ['tab', 'workspace'] as const) {
      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination, prompt: 'Fix the tests' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_PRESET_PROMPT_UNSUPPORTED',
        statusCode: 409,
        message:
          "Kimi Code can't start with a prompt. Launch it without one, or pick another agent.",
      });
    }
    expect(addAgentTab).not.toHaveBeenCalled();
    expect(createWorkspace).not.toHaveBeenCalled();

    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'agent.launch', destination: 'tab' }
    );
    expect(addAgentTab).toHaveBeenCalledOnce();
  });

  describe('launch modes that skip permission prompts', () => {
    const claude = {
      id: 'claude',
      name: 'Claude Code',
      openCommand: 'claude',
      continueCommand: 'claude --continue',
      promptCommand: 'claude {{prompt}}',
      launchModes: [
        { id: 'plan', name: 'Plan', arguments: '--permission-mode plan' },
        {
          id: 'skip',
          name: 'Dangerously skip permissions',
          arguments: '--dangerously-skip-permissions',
        },
      ],
      isBuiltin: true,
    };
    const workspace = {
      id: 'workspace-1',
      projectId: 'project-1',
      workingDirectory: '/repo',
      presetId: 'claude',
      launchModeId: 'skip',
      backend: { kind: 'local' as const },
    };

    function launchService({
      getConfig = () => ({}),
      ...overrides
    }: Partial<KomlaOperationDependencies> = {}) {
      const addAgentTab = vi.fn().mockResolvedValue({ id: 'terminal-2' });
      const service = new KomlaOperationService(
        createDependencies({
          findWorkspaceByTerminalId: () => workspace,
          listPresets: () => [claude],
          getActivePresets: () => [
            { presetId: 'claude', lastUsedAt: 100, lastLaunchModeId: 'skip' },
          ],
          addAgentTab,
          getConfig,
          ...overrides,
        })
      );
      return { service, addAgentTab };
    }

    it('asks before starting one by name on this computer, and lets the user allow once or always', async () => {
      const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-2' });
      const approveLaunchMode = vi.fn(async () => 'apply' as const);
      const allowLaunchModeAnywhere = vi.fn();
      const { service, addAgentTab } = launchService({
        listProjects: () => [{ id: 'project-1', name: 'Komla', kind: 'git' }],
        createWorkspace,
        approveLaunchMode,
        allowLaunchModeAnywhere,
      });

      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', mode: 'dangerously skip permissions' }
      );
      expect(approveLaunchMode).toHaveBeenCalledWith(
        expect.objectContaining({
          destination: 'tab',
          preset: { id: 'claude', name: 'Claude Code' },
          mode: {
            id: 'skip',
            name: 'Dangerously skip permissions',
            arguments: '--dangerously-skip-permissions',
          },
          target: 'this computer',
          allowAlways: true,
          targetWorkspaceId: 'workspace-1',
          callerWorkspaceId: 'workspace-1',
          callerTerminalId: 'terminal-1',
        }),
        expect.any(AbortSignal)
      );
      expect(allowLaunchModeAnywhere).not.toHaveBeenCalled();
      expect(addAgentTab.mock.calls.map((call) => call[2])).toEqual(['skip']);

      approveLaunchMode.mockResolvedValueOnce('always');
      await service.execute(
        {},
        {
          type: 'agent.launch',
          destination: 'workspace',
          project: 'project-1',
          preset: 'claude',
          mode: 'skip',
        }
      );
      expect(allowLaunchModeAnywhere).toHaveBeenCalledWith('claude', 'skip');
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ presetId: 'claude', launchModeId: 'skip' })
      );
    });

    it('refuses when the user declines or does not answer the launch mode prompt', async () => {
      const createWorkspace = vi.fn();
      const approveLaunchMode = vi.fn(async () => 'cancel' as const);
      const allowLaunchModeAnywhere = vi.fn();
      const { service, addAgentTab } = launchService({
        listProjects: () => [{ id: 'project-1', name: 'Komla', kind: 'git' }],
        createWorkspace,
        approveLaunchMode,
        allowLaunchModeAnywhere,
      });

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', mode: 'dangerously skip permissions' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_MODE_DECLINED',
        statusCode: 403,
        details: { presetId: 'claude', modeId: 'skip', environment: { kind: 'local' } },
      });

      approveLaunchMode.mockResolvedValueOnce('unanswered');
      await expect(
        service.execute(
          {},
          {
            type: 'agent.launch',
            destination: 'workspace',
            project: 'project-1',
            preset: 'claude',
            mode: 'skip',
          }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_MODE_UNAPPROVED',
        statusCode: 403,
        details: { presetId: 'claude', modeId: 'skip', environment: { kind: 'local' } },
      });
      expect(allowLaunchModeAnywhere).not.toHaveBeenCalled();
      expect(addAgentTab).not.toHaveBeenCalled();
      expect(createWorkspace).not.toHaveBeenCalled();
    });

    it('starts one in a tab that runs on an isolated SSH host without asking', async () => {
      const approveLaunchMode = vi.fn(async () => 'cancel' as const);
      const { service, addAgentTab } = launchService({
        findWorkspaceByTerminalId: () => ({
          ...workspace,
          backend: { kind: 'ssh' as const, hostId: 'box' },
        }),
        listSshHosts: () => [{ id: 'box', name: 'Box', isolated: true }],
        approveLaunchMode,
      });

      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', mode: 'skip' }
      );
      expect(approveLaunchMode).not.toHaveBeenCalled();
      expect(addAgentTab.mock.calls.map((call) => call[2])).toEqual(['skip']);
    });

    it('asks on an SSH host not marked isolated', async () => {
      const approveLaunchMode = vi.fn(async () => 'cancel' as const);
      const { service } = launchService({
        findWorkspaceByTerminalId: () => ({
          ...workspace,
          backend: { kind: 'ssh' as const, hostId: 'box' },
        }),
        listSshHosts: () => [{ id: 'box', name: 'Box' }],
        approveLaunchMode,
      });

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', mode: 'skip' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_MODE_DECLINED',
        message:
          'The user declined to start Claude Code in "Dangerously skip permissions" mode on Box. Ask them before trying again.',
      });
      expect(approveLaunchMode).toHaveBeenCalledWith(
        expect.objectContaining({ target: 'Box' }),
        expect.any(AbortSignal)
      );
    });

    it('judges a new workspace by where it will start', async () => {
      const created = { id: 'workspace-2', provisioning: true };
      const cases = [
        // The pinned SSH host, marked isolated.
        { calling: workspace, config: { agentLaunchDefaultSshHostId: 'box' }, asks: false },
        // The calling workspace's isolated SSH host.
        {
          calling: { ...workspace, backend: { kind: 'ssh' as const, hostId: 'box' } },
          config: {},
          asks: false,
        },
        // This computer, even when New Workspace last started one on the isolated host.
        { calling: workspace, config: {}, asks: true },
      ];
      for (const { calling, config, asks } of cases) {
        const createWorkspace = vi.fn().mockResolvedValue(created);
        const approveLaunchMode = vi.fn(async () => 'cancel' as const);
        const { service } = launchService({
          findWorkspaceByTerminalId: () => calling,
          getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git' }),
          getConfig: () => config,
          listSshHosts: () => [{ id: 'box', name: 'Box', isolated: true }],
          createWorkspace,
          approveLaunchMode,
        });

        const launch = service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'workspace', mode: 'skip' }
        );
        if (!asks) {
          await launch;
          expect(approveLaunchMode).not.toHaveBeenCalled();
          expect(createWorkspace).toHaveBeenCalledWith(
            expect.objectContaining({ presetId: 'claude', launchModeId: 'skip' })
          );
        } else {
          await expect(launch).rejects.toMatchObject({ code: 'AGENT_MODE_DECLINED' });
          expect(approveLaunchMode).toHaveBeenCalledTimes(1);
        }
      }
    });

    it('does not inherit one from the calling workspace or the last launch', async () => {
      const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-2' });
      const { service, addAgentTab } = launchService({
        findWorkspaceByTerminalId: () => ({
          ...workspace,
          backend: { kind: 'ssh' as const, hostId: 'box' },
        }),
        listSshHosts: () => [{ id: 'box', name: 'Box', isolated: true }],
        getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git' }),
        createWorkspace,
      });

      // Not even where agents may start it.
      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'workspace' }
      );
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ presetId: 'claude', launchModeId: undefined })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', prompt: 'Review this' }
        )
      ).resolves.toMatchObject({ agent: { preset: { id: 'claude' } } });
      // Without replacing the mode the user picked for the workspace.
      expect(addAgentTab).toHaveBeenCalledWith('workspace-1', 'Review this', undefined, 'claude', {
        keepWorkspaceAgent: true,
      });
    });

    it('lets agents start the mode the user pinned as the agent launch default anywhere', async () => {
      const { service, addAgentTab } = launchService({
        getConfig: () => ({
          agentLaunchDefaultPresetId: 'claude',
          agentLaunchDefaultLaunchModeId: 'skip',
        }),
        listPresets: () => [
          {
            ...claude,
            launchModes: [
              claude.launchModes[0],
              { ...claude.launchModes[1], agentLaunch: 'never' as const },
            ],
          },
        ],
      });

      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', prompt: 'Review this' }
      );
      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', prompt: 'Again', mode: 'skip' }
      );
      expect(addAgentTab.mock.calls.map((call) => call[2])).toEqual(['skip', 'skip']);
    });

    it('starts the pinned agent in its pinned mode when an agent names only the agent', async () => {
      const { service, addAgentTab } = launchService({
        getConfig: () => ({
          agentLaunchDefaultPresetId: 'claude',
          agentLaunchDefaultLaunchModeId: 'plan',
        }),
        listPresets: () => [
          claude,
          { ...claude, id: 'codex', name: 'Codex', launchModes: claude.launchModes },
        ],
        getActivePresets: () => [
          { presetId: 'claude', lastUsedAt: 100 },
          { presetId: 'codex', lastUsedAt: 50, lastLaunchModeId: 'plan' },
        ],
      });

      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', preset: 'claude' }
      );
      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', preset: 'codex' }
      );
      expect(addAgentTab.mock.calls.map((call) => [call[3], call[2]])).toEqual([
        ['claude', 'plan'],
        ['codex', undefined],
      ]);
    });

    it('follows where the user lets agents start a mode', async () => {
      const approveLaunchMode = vi.fn(async () => 'apply' as const);
      const { service, addAgentTab } = launchService({
        approveLaunchMode,
        listPresets: () => [
          {
            ...claude,
            launchModes: [
              { ...claude.launchModes[0], agentLaunch: 'never' as const },
              { ...claude.launchModes[1], agentLaunch: 'always' as const },
            ],
          },
        ],
      });

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', mode: 'Plan' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_MODE_REQUIRES_USER',
        statusCode: 403,
        message:
          'Launch mode "Plan" can only be started by the user. To let agents start it, they can edit Claude Code in Settings → Agents, pick where agents may start it from the robot button beside the mode and save.',
      });
      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', mode: 'skip' }
      );
      expect(approveLaunchMode).not.toHaveBeenCalled();
      expect(addAgentTab.mock.calls.map((call) => call[2])).toEqual(['skip']);
    });

    it('re-checks the mode after waiting for approval so edits made while looking around apply', async () => {
      let currentModes = [...claude.launchModes];
      const allowLaunchModeAnywhere = vi.fn();
      const approveLaunchMode = vi.fn(async () => {
        currentModes = [
          claude.launchModes[0],
          { ...claude.launchModes[1], agentLaunch: 'never' as const },
        ];
        return 'always' as const;
      });
      const { service, addAgentTab } = launchService({
        listPresets: () => [{ ...claude, launchModes: currentModes }],
        approveLaunchMode,
        allowLaunchModeAnywhere,
      });

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', mode: 'skip' }
        )
      ).rejects.toMatchObject({ code: 'AGENT_MODE_REQUIRES_USER', statusCode: 403 });
      expect(allowLaunchModeAnywhere).not.toHaveBeenCalled();
      expect(addAgentTab).not.toHaveBeenCalled();
    });

    it.each(['tab', 'workspace'] as const)(
      'starts no %s once the user turned agent launches off while the prompt was open',
      async (destination) => {
        let config = {};
        const allowLaunchModeAnywhere = vi.fn();
        const createWorkspace = vi.fn();
        const { service, addAgentTab } = launchService({
          getConfig: () => config,
          createWorkspace,
          approveLaunchMode: vi.fn(async () => {
            config = { agentDisabledCapabilities: [`agent.launch.${destination}`] };
            return 'always' as const;
          }),
          allowLaunchModeAnywhere,
        });

        await expect(
          service.execute(
            { terminalId: 'terminal-1' },
            {
              type: 'agent.launch',
              destination,
              mode: 'skip',
              ...(destination === 'workspace' ? { scratch: true } : {}),
            }
          )
        ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED', statusCode: 403 });
        expect(allowLaunchModeAnywhere).not.toHaveBeenCalled();
        expect(addAgentTab).not.toHaveBeenCalled();
        expect(createWorkspace).not.toHaveBeenCalled();
      }
    );

    it('defers persisting cross-host Always allow until launch-mode approval also succeeds and forbids remote Always allow', async () => {
      const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-2' });
      const approveHostLaunch = vi.fn(async () => 'always' as const);
      const allowHostLaunchTarget = vi.fn();
      const approveLaunchMode = vi.fn(async () => 'cancel' as const);
      const allowLaunchModeAnywhere = vi.fn();
      const { service } = launchService({
        listProjects: () => [{ id: 'project-1', name: 'Komla', kind: 'git' }],
        listSshHosts: () => [{ id: 'box', name: 'Box', isolated: true }],
        createWorkspace,
        approveHostLaunch,
        allowHostLaunchTarget,
        approveLaunchMode,
        allowLaunchModeAnywhere,
      });

      await expect(
        service.execute(
          { sshHostId: 'box' },
          {
            type: 'agent.launch',
            destination: 'workspace',
            project: 'project-1',
            host: 'local',
            preset: 'claude',
            mode: 'skip',
          }
        )
      ).rejects.toMatchObject({ code: 'AGENT_MODE_DECLINED', statusCode: 403 });

      expect(approveHostLaunch).toHaveBeenCalledWith(
        expect.objectContaining({ agent: 'Claude Code (Dangerously skip permissions)' }),
        expect.any(AbortSignal)
      );
      expect(approveLaunchMode).toHaveBeenCalledWith(
        expect.objectContaining({
          fromHost: { id: 'box', name: 'Box' },
          target: 'this computer',
          allowAlways: false,
        }),
        expect.any(AbortSignal)
      );
      expect(allowHostLaunchTarget).not.toHaveBeenCalled();
      expect(allowLaunchModeAnywhere).not.toHaveBeenCalled();
      expect(createWorkspace).not.toHaveBeenCalled();
    });

    describe('drafts', () => {
      function draftService(overrides: Partial<KomlaOperationDependencies> = {}) {
        const createWorkspace = vi.fn();
        const publish = vi.fn();
        const { service, addAgentTab } = launchService({
          getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git' }),
          listProjects: () => [
            { id: 'project-1', name: 'Komla', kind: 'git' },
            { id: 'project-2', name: 'Docs', kind: 'git' },
          ],
          createWorkspace,
          publish,
          ...overrides,
        });
        return { service, createWorkspace, addAgentTab, publish };
      }

      it('opens New Workspace with the launch filled in, and starts nothing', async () => {
        const { service, createWorkspace, addAgentTab, publish } = draftService({
          listPresets: () => [
            {
              ...claude,
              launchModes: [
                claude.launchModes[0],
                { ...claude.launchModes[1], agentLaunch: 'never' as const },
              ],
            },
          ],
        });

        await expect(
          service.execute(
            { terminalId: 'terminal-1' },
            {
              type: 'agent.launch',
              destination: 'workspace',
              draft: true,
              prompt: 'Fix the flaky login test',
              preset: 'Claude Code',
              // The user starts it, so a mode agents may not start is theirs to pick.
              mode: 'Dangerously skip permissions',
            }
          )
        ).resolves.toEqual({
          state: 'drafted',
          destination: { kind: 'draft', projectId: 'project-1' },
          agent: {
            preset: { id: 'claude', name: 'Claude Code' },
            mode: { id: 'skip', name: 'Dangerously skip permissions' },
          },
        });
        expect(publish).toHaveBeenCalledWith(IPC.NEW_WORKSPACE_DRAFT, {
          workspaceId: 'workspace-1',
          prompt: 'Fix the flaky login test',
          projectId: 'project-1',
          presetId: 'claude',
          launchModeId: 'skip',
        });
        expect(createWorkspace).not.toHaveBeenCalled();
        expect(addAgentTab).not.toHaveBeenCalled();
      });

      it('fills in the calling workspace as where it starts from the current branch', async () => {
        const { service, publish } = draftService({
          findWorkspaceByTerminalId: () => ({ ...workspace, branchName: 'feature/search' }),
        });

        await expect(
          service.execute(
            { terminalId: 'terminal-1' },
            { type: 'agent.launch', destination: 'workspace', draft: true, fromCurrentBranch: true }
          )
        ).resolves.toMatchObject({
          destination: { kind: 'draft', branchedFrom: 'feature/search' },
        });
        expect(publish).toHaveBeenCalledWith(
          IPC.NEW_WORKSPACE_DRAFT,
          expect.objectContaining({
            baseBranch: 'feature/search',
            sourceWorkspaceId: 'workspace-1',
          })
        );
      });

      it('names another project, or none from outside every workspace', async () => {
        const { service, publish } = draftService({
          findWorkspaceByTerminalId: () => undefined,
        });

        await service.execute(
          {},
          { type: 'agent.launch', destination: 'workspace', draft: true, project: 'Docs' }
        );
        await expect(
          service.execute({}, { type: 'agent.launch', destination: 'workspace', draft: true })
        ).resolves.toEqual({ state: 'drafted', destination: { kind: 'draft' } });
        expect(publish.mock.calls).toEqual([
          [IPC.NEW_WORKSPACE_DRAFT, { projectId: 'project-2' }],
          [IPC.NEW_WORKSPACE_DRAFT, {}],
        ]);
      });

      it('refuses what New Workspace cannot fill in', async () => {
        const { service, publish } = draftService();

        for (const operation of [
          { type: 'agent.launch', destination: 'tab', draft: true },
          { type: 'agent.launch', destination: 'workspace', draft: true, name: 'Task' },
          {
            type: 'agent.launch',
            destination: 'workspace',
            draft: true,
            preset: 'claude',
            effort: 'high',
          },
        ] as const) {
          await expect(
            service.execute({ terminalId: 'terminal-1' }, operation)
          ).rejects.toMatchObject({ code: 'INVALID_DRAFT_OPTIONS', statusCode: 400 });
        }
        await expect(
          service.execute(
            { terminalId: 'terminal-1' },
            { type: 'agent.launch', destination: 'workspace', draft: true, mode: 'Plan' }
          )
        ).rejects.toMatchObject({ code: 'AGENT_PRESET_REQUIRED' });
        expect(publish).not.toHaveBeenCalled();
      });

      it('fills in the agent of a mode named by id', async () => {
        const { service } = draftService();

        await expect(
          service.execute(
            { terminalId: 'terminal-1' },
            { type: 'agent.launch', destination: 'workspace', draft: true, mode: 'plan' }
          )
        ).resolves.toMatchObject({
          agent: { preset: { id: 'claude' }, mode: { id: 'plan' } },
        });
      });

      it('reads draft from a request only as true', () => {
        expect(() =>
          parseKomlaOperation({ type: 'agent.launch', destination: 'workspace', draft: false })
        ).toThrow();
      });
    });

    it('marks the modes agents may start only isolated, and those they may not start', async () => {
      const { service } = launchService({
        listPresets: () => [
          {
            ...claude,
            launchModes: [
              ...claude.launchModes,
              { id: 'auto', name: 'Auto', arguments: '--auto', agentLaunch: 'never' as const },
            ],
          },
        ],
      });

      const result = (await service.execute({}, { type: 'agent.presets' })) as {
        presets: Array<{ modes: Array<{ id: string; launchable?: boolean }> }>;
      };
      expect(result.presets[0].modes).toEqual([
        { id: 'plan', name: 'Plan', environment: expect.anything(), launchable: true },
        {
          id: 'skip',
          name: 'Dangerously skip permissions',
          environment: expect.anything(),
          launchable: true,
          isolatedOnly: true,
        },
        {
          id: 'auto',
          name: 'Auto',
          environment: expect.anything(),
          launchable: false,
          unavailableReason:
            'Only the user can start this mode. To let agents start it, they can edit Claude Code in Settings → Agents, pick where agents may start it from the robot button beside the mode and save.',
        },
      ]);
    });

    it('names the pinned mode as the default and lists it as one agents may start', async () => {
      const { service } = launchService({
        getConfig: () => ({
          agentLaunchDefaultPresetId: 'claude',
          agentLaunchDefaultLaunchModeId: 'skip',
        }),
      });

      const result = (await service.execute({}, { type: 'agent.presets' })) as {
        default: object;
        presets: Array<{ modes: object[] }>;
      };
      expect(result.default).toEqual({ presetId: 'claude', modeId: 'skip' });
      expect(result.presets[0].modes[1]).toEqual({
        id: 'skip',
        name: 'Dangerously skip permissions',
        environment: expect.anything(),
        launchable: true,
      });
    });

    it('names no default mode unless one is pinned, whatever was last used', async () => {
      const { service } = launchService({
        getActivePresets: () => [{ presetId: 'claude', lastUsedAt: 100, lastLaunchModeId: 'plan' }],
      });

      const result = (await service.execute({}, { type: 'agent.presets' })) as {
        default?: { presetId: string; modeId?: string };
      };
      expect(result.default).toEqual({ presetId: 'claude' });
    });

    it('still allows other modes by name', async () => {
      const { service, addAgentTab } = launchService();

      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', mode: 'Plan' }
      );
      expect(addAgentTab.mock.calls[0][2]).toBe('plan');
      expect(addAgentTab.mock.calls[0][4]).toEqual({ keepWorkspaceAgent: true });
    });
  });

  it('launches an agent in a new workspace with an explicit preset and mode', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({
      id: 'workspace-2',
      workingDirectory: '/worktrees/cache',
      branchName: 'investigate-cache',
      provisioning: true,
    });
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-1',
          projectId: 'project-1',
          workingDirectory: '/repo',
          windowId: 'window-1',
          presetId: 'claude',
          backend: { kind: 'local' },
        }),
        getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git' }),
        listPresets: () => [
          {
            id: 'codex',
            name: 'Codex',
            openCommand: 'codex',
            continueCommand: 'codex resume',
            promptCommand: 'codex {{prompt}}',
            launchModes: [{ id: 'plan', name: 'Plan', command: 'codex plan' }],
            isBuiltin: true,
          },
        ],
        getActivePresets: () => [{ presetId: 'codex', lastUsedAt: 100 }],
        createWorkspace,
        publish,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        {
          type: 'agent.launch',
          destination: 'workspace',
          preset: 'Codex',
          mode: 'Plan',
          prompt: 'Investigate cache invalidation',
          name: 'Cache investigation',
          description: 'Trace stale reads.',
          branch: 'investigate-cache',
        }
      )
    ).resolves.toEqual({
      state: 'provisioning',
      destination: {
        kind: 'workspace',
        workspaceId: 'workspace-2',
        path: '/worktrees/cache',
        branch: 'investigate-cache',
      },
      agent: { preset: { id: 'codex', name: 'Codex' }, mode: { id: 'plan', name: 'Plan' } },
    });
    expect(createWorkspace).toHaveBeenCalledWith({
      mode: 'worktree',
      projectId: 'project-1',
      customName: 'Cache investigation',
      customDescription: 'Trace stale reads.',
      initialPrompt: 'Investigate cache invalidation',
      branchName: 'investigate-cache',
      windowId: 'window-1',
      environment: { kind: 'local' },
      presetId: 'codex',
      launchModeId: 'plan',
      deferBranchNaming: true,
      skipRecordUsage: true,
    });
    expect(publish).toHaveBeenCalledOnce();
  });

  describe('effort levels', () => {
    const codex = {
      id: 'codex',
      name: 'Codex',
      openCommand: 'codex',
      continueCommand: 'codex resume',
      promptCommand: 'codex {{prompt}}',
      launchModes: [],
      reasoningLevels: [
        { id: 'low', name: 'Low', arguments: '-c effort=low' },
        { id: 'high', name: 'High', arguments: '-c effort=high' },
      ],
      isBuiltin: true,
    };
    const workspace = {
      id: 'workspace-1',
      projectId: 'project-1',
      workingDirectory: '/repo',
      presetId: 'codex',
      backend: { kind: 'local' as const },
    };
    function effortService(presets = [codex], overrides: Partial<KomlaOperationDependencies> = {}) {
      const addAgentTab = vi.fn().mockResolvedValue({ id: 'terminal-2' });
      const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-2' });
      const service = new KomlaOperationService(
        createDependencies({
          findWorkspaceByTerminalId: () => workspace,
          getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git' }),
          listPresets: () => presets,
          getActivePresets: () => presets.map(({ id }) => ({ presetId: id, lastUsedAt: 100 })),
          addAgentTab,
          createWorkspace,
          ...overrides,
        })
      );
      return { service, addAgentTab, createWorkspace };
    }

    it('lists the levels an agent offers, under its picker title', async () => {
      const { service } = effortService([
        {
          ...codex,
          levelPicker: { title: 'Model' },
          reasoningLevels: [
            ...codex.reasoningLevels,
            { id: 'max', name: 'Max', arguments: '--dangerously-bypass-approvals-and-sandbox' },
          ],
        },
        { ...codex, id: 'hidden', name: 'Hidden', levelPicker: { hidden: true } },
      ]);

      const result = (await service.execute(
        {},
        { type: 'agent.presets', includeInactive: true }
      )) as { presets: Array<Record<string, unknown>> };

      expect(result.presets[0].effort).toEqual({
        title: 'Model',
        levels: [
          { id: 'low', name: 'Low' },
          { id: 'high', name: 'High' },
          { id: 'max', name: 'Max', isolatedOnly: true },
        ],
      });
      expect(result.presets[1]).not.toHaveProperty('effort');
    });

    it('starts a tab or a workspace at the level named by id or name', async () => {
      const { service, addAgentTab, createWorkspace } = effortService();

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', preset: 'codex', effort: 'high' }
        )
      ).resolves.toMatchObject({
        agent: { preset: { id: 'codex' }, effort: { id: 'high', name: 'High' } },
      });
      expect(addAgentTab.mock.calls[0][4]).toEqual({
        keepWorkspaceAgent: true,
        reasoningLevelId: 'high',
      });

      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'workspace', preset: 'Codex', effort: 'LOW' }
      );
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ presetId: 'codex', reasoningLevelId: 'low' })
      );
    });

    it('starts the agent a mode or level named by id belongs to, without --preset', async () => {
      const opus = {
        ...codex,
        id: 'opus',
        name: 'Opus',
        launchModes: [{ id: 'opus-plan', name: 'Plan', arguments: '--plan' }],
        reasoningLevels: [{ id: 'opus-high', name: 'High', arguments: '--effort high' }],
      };
      const { service, createWorkspace } = effortService([codex, opus]);

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'workspace', mode: 'opus-plan', effort: 'High' }
        )
      ).resolves.toMatchObject({
        agent: {
          preset: { id: 'opus' },
          mode: { id: 'opus-plan' },
          effort: { id: 'opus-high' },
        },
      });
      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'workspace', effort: 'opus-high' }
        )
      ).resolves.toMatchObject({ agent: { preset: { id: 'opus' } } });
      // A name stays on the default agent, which has a High of its own.
      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'workspace', effort: 'High' }
        )
      ).resolves.toMatchObject({ agent: { preset: { id: 'codex' }, effort: { id: 'high' } } });
      expect(createWorkspace.mock.calls.map(([params]) => params.presetId)).toEqual([
        'opus',
        'opus',
        'codex',
      ]);
    });

    it('picks the level on the default agent when no preset is named', async () => {
      const { service, createWorkspace } = effortService();

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'workspace', effort: 'High' }
        )
      ).resolves.toMatchObject({
        agent: { preset: { id: 'codex' }, effort: { id: 'high', name: 'High' } },
      });
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ presetId: 'codex', reasoningLevelId: 'high' })
      );
    });

    it("refuses a level or mode for a pinned agent that's gone, rather than dropping it", async () => {
      const { service, createWorkspace } = effortService([codex], {
        getConfig: () => ({
          agentLaunchDefaultPresetId: 'deleted',
          agentLaunchDefaultLaunchModeId: 'manual',
        }),
      });

      for (const selector of [{ effort: 'High' }, { mode: 'Plan' }]) {
        await expect(
          service.execute(
            { terminalId: 'terminal-1' },
            { type: 'agent.launch', destination: 'workspace', ...selector }
          )
        ).rejects.toMatchObject({ code: 'AGENT_PRESET_NOT_FOUND' });
      }
      expect(createWorkspace).not.toHaveBeenCalled();
    });

    it('refuses an id several other agents share, but not one the default agent has', async () => {
      const opus = {
        ...codex,
        id: 'opus',
        name: 'Opus',
        reasoningLevels: [{ id: 'shared-max', name: 'Max', arguments: '--effort max' }],
      };
      const twin = { ...opus, id: 'twin', name: 'Opus Work' };
      const { service, createWorkspace } = effortService([
        codex,
        opus,
        twin,
        { ...codex, id: 'copy', name: 'Codex Copy' },
      ]);

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'workspace', effort: 'shared-max' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_EFFORT_AMBIGUOUS',
        message:
          'Effort level id "shared-max" belongs to Opus, Opus Work. Name the agent with --preset.',
      });
      // The default agent shares "high" with its copy, and keeps it, as it keeps a name.
      for (const effort of ['high', 'High']) {
        await service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'workspace', effort }
        );
      }
      expect(createWorkspace.mock.calls.map(([params]) => params.presetId)).toEqual([
        'codex',
        'codex',
      ]);
    });

    it("names the workspace's agent when it's gone, rather than every agent", async () => {
      const { service } = effortService([codex], {
        findWorkspaceByTerminalId: () => ({ ...workspace, presetId: 'old-agent' }),
      });

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'workspace', effort: 'High' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_PRESET_NOT_FOUND',
        message: expect.stringContaining('"old-agent"'),
      });
    });

    it('starts a level that skips permission prompts only on an isolated SSH host', async () => {
      const { service, addAgentTab } = effortService([
        {
          ...codex,
          reasoningLevels: [
            ...codex.reasoningLevels,
            { id: 'max', name: 'Max', arguments: '--dangerously-bypass-approvals-and-sandbox' },
          ],
        },
      ]);

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', preset: 'codex', effort: 'max' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_EFFORT_REQUIRES_ISOLATION',
        statusCode: 403,
        details: { presetId: 'codex', effortId: 'max', environment: { kind: 'local' } },
      });
      expect(addAgentTab).not.toHaveBeenCalled();
    });

    it.each([
      ['starts', true, undefined],
      ['refuses', false, 'AGENT_EFFORT_REQUIRES_ISOLATION'],
    ])(
      '%s a level that skips prompts on an SSH host marked isolated: %s',
      async (_verb, isolated, code) => {
        const { service, addAgentTab } = effortService(
          [
            {
              ...codex,
              reasoningLevels: [
                { id: 'max', name: 'Max', arguments: '--dangerously-bypass-approvals-and-sandbox' },
              ],
            },
          ],
          {
            findWorkspaceByTerminalId: () => ({
              ...workspace,
              backend: { kind: 'ssh' as const, hostId: 'box' },
            }),
            listSshHosts: () => [{ id: 'box', name: 'Box', isolated }],
          }
        );
        const launch = service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', preset: 'codex', effort: 'max' }
        );

        if (code) {
          await expect(launch).rejects.toMatchObject({
            code,
            message: expect.stringContaining('mark the host isolated in Settings → SSH Hosts'),
          });
          expect(addAgentTab).not.toHaveBeenCalled();
        } else {
          await launch;
          expect(addAgentTab.mock.calls[0][4]).toMatchObject({ reasoningLevelId: 'max' });
        }
      }
    );

    it('starts at the agent default without a level', async () => {
      const { service, addAgentTab } = effortService();

      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'tab', preset: 'codex' }
      );

      expect(addAgentTab.mock.calls[0][4]).toEqual({ keepWorkspaceAgent: true });
    });

    it('refuses a level the agent doesn’t offer, listing those it does', async () => {
      const { service, addAgentTab } = effortService([
        codex,
        { ...codex, id: 'hidden', name: 'Hidden', levelPicker: { hidden: true } },
      ]);

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', preset: 'codex', effort: 'max' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_EFFORT_NOT_FOUND',
        statusCode: 404,
        message: 'No effort level on Codex matches "max". Levels: Low, High.',
        details: {
          presetId: 'codex',
          availableLevels: [
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
          ],
        },
      });
      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'agent.launch', destination: 'tab', preset: 'hidden', effort: 'low' }
        )
      ).rejects.toMatchObject({
        code: 'AGENT_EFFORT_NOT_FOUND',
        message: 'Hidden has no effort levels to choose from.',
      });
      expect(addAgentTab).not.toHaveBeenCalled();
    });
  });

  it('launches in an explicitly selected project without ambient workspace context', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({
      id: 'workspace-2',
      workingDirectory: '/worktrees/cache',
      branchName: 'cache-review',
    });
    const service = new KomlaOperationService(
      createDependencies({
        listProjects: () => [{ id: 'project-1', name: 'Komla', kind: 'git' }],
        createWorkspace,
      })
    );

    await expect(
      service.execute(
        {},
        {
          type: 'agent.launch',
          destination: 'workspace',
          project: 'Komla',
          branch: 'cache-review',
        }
      )
    ).resolves.toMatchObject({
      state: 'started',
      destination: { kind: 'workspace', workspaceId: 'workspace-2' },
    });
    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-1', branchName: 'cache-review' })
    );
  });

  it('numbers a branch an agent names when the SSH host has it, but opens it on this computer', async () => {
    const created = {
      id: 'workspace-2',
      branchName: 'fix-login',
      workingDirectory: 'ssh://ssh-1/srv/worktrees/fix-login',
      provisioning: true,
    };
    const createWorkspace = vi.fn().mockResolvedValue(created);
    const sshWorkspace = {
      id: 'workspace-ssh',
      projectId: 'project-1',
      backend: { kind: 'ssh' as const, hostId: 'ssh-1', gitUrl: 'git@example/komla.git' },
    };
    const service = (pinnedHostId?: string) =>
      new KomlaOperationService(
        createDependencies({
          getConfig: () => (pinnedHostId ? { agentLaunchDefaultSshHostId: pinnedHostId } : {}),
          listProjects: () => [{ id: 'project-1', name: 'Komla', kind: 'git' }],
          getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git' }),
          findWorkspaceByTerminalId: (id) => (id === 'terminal-ssh' ? sshWorkspace : undefined),
          createWorkspace,
        })
      );
    const launch = { type: 'agent.launch', destination: 'workspace', branch: 'fix-login' } as const;

    // The host only starts new branches, and finds the name taken after the launch answered,
    // whether the host is pinned, the launch came through its tunnel or from a workspace on it.
    for (const run of [
      () => service('ssh-1').execute({}, { ...launch, project: 'Komla' }),
      () =>
        service().execute(
          { cwd: '/home/dev', sshHostId: 'ssh-1' },
          { ...launch, project: 'Komla' }
        ),
      () => service().execute({ terminalId: 'terminal-ssh' }, launch),
    ]) {
      createWorkspace.mockClear();
      // The branch may yet get a number, so the answer doesn't name one it may not get.
      await expect(run()).resolves.toEqual({
        state: 'provisioning',
        destination: { kind: 'workspace', workspaceId: 'workspace-2' },
      });
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ branchName: 'fix-login', autoResolveBranchConflicts: true })
      );
    }

    // Here a branch of that name is opened, and one another workspace has open is refused.
    createWorkspace.mockResolvedValueOnce({ ...created, workingDirectory: '/worktrees/fix-login' });
    await expect(service().execute({}, { ...launch, project: 'Komla' })).resolves.toMatchObject({
      destination: { branch: 'fix-login', path: '/worktrees/fix-login' },
    });
    expect(createWorkspace).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ autoResolveBranchConflicts: expect.anything() })
    );
  });

  it('places agent-launched workspaces on the pinned SSH host', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-2' });
    const addAgentTab = vi.fn().mockResolvedValue({ id: 'terminal-2' });
    const workspace = {
      id: 'workspace-1',
      projectId: 'project-1',
      backend: { kind: 'local' as const },
    };
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => ({ agentLaunchDefaultSshHostId: 'ssh-1' }),
        listProjects: () => [{ id: 'project-1', name: 'Komla', kind: 'git' }],
        getWorkspace: () => workspace,
        createWorkspace,
        addAgentTab,
      })
    );

    await service.execute({}, { type: 'agent.launch', destination: 'workspace', project: 'Komla' });
    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ environment: { kind: 'ssh', hostId: 'ssh-1' } })
    );

    // A tab stays in its existing workspace, so the SSH pin does not apply.
    await service.execute(
      { workspaceId: 'workspace-1' },
      { type: 'agent.launch', destination: 'tab' }
    );
    expect(addAgentTab).toHaveBeenCalledWith('workspace-1', undefined, undefined, undefined, {
      keepWorkspaceAgent: true,
    });
  });

  it('ignores the SSH host pin where it cannot place the workspace', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const sourceBackend = { kind: 'ssh' as const, hostId: 'ssh-b', gitUrl: 'git@example/a.git' };
    let hostReady = true;
    let pinnedHostId = 'ssh-a';
    let source: { id: string; projectId: string | null; backend: typeof sourceBackend } | undefined;
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => ({ agentLaunchDefaultSshHostId: pinnedHostId }),
        listSshHosts: () => [{ id: 'ssh-a', name: 'Box' }],
        listProjects: () => [
          { id: 'git-project', name: 'Git', kind: 'git' },
          { id: 'dir-project', name: 'Dir', kind: 'directory' },
        ],
        getWorkspace: () => source,
        isSshHostReady: () => hostReady,
        createWorkspace,
      })
    );
    const lastParams = () => createWorkspace.mock.calls.at(-1)![0];

    // Directory projects cannot live on SSH hosts.
    await service.execute({}, { type: 'agent.launch', destination: 'workspace', project: 'Dir' });
    expect(lastParams()).toMatchObject({ mode: 'directory', environment: { kind: 'local' } });

    // A sibling of an SSH workspace stays on its source host.
    source = { id: 'source', projectId: null, backend: sourceBackend };
    await service.execute(
      { workspaceId: 'source' },
      { type: 'agent.launch', destination: 'workspace' }
    );
    expect(lastParams()).toMatchObject({
      location: { kind: 'ssh', hostId: 'ssh-b', gitUrl: 'git@example/a.git' },
    });
    expect(lastParams()).not.toHaveProperty('environment');

    // A pinned host still in setup refuses rather than starting the worktree on this computer.
    source = undefined;
    hostReady = false;
    createWorkspace.mockClear();
    await expect(
      service.execute({}, { type: 'agent.launch', destination: 'workspace', project: 'Git' })
    ).rejects.toMatchObject({
      code: 'SSH_HOST_NOT_READY',
      statusCode: 409,
      message:
        "Agents start new workspaces on Box, which isn't set up yet. Finish setting it up, or change Where agents here start workspaces in Settings → Agents.",
    });
    // A pin to a host this computer doesn't have can't be finished, only changed.
    pinnedHostId = 'gone';
    await expect(
      service.execute({}, { type: 'agent.launch', destination: 'workspace', project: 'Git' })
    ).rejects.toMatchObject({
      code: 'SSH_HOST_NOT_READY',
      message:
        "Agents start new workspaces on an SSH host that isn't in Komla any more. Change Where agents here start workspaces in Settings → Agents.",
    });
    expect(createWorkspace).not.toHaveBeenCalled();
  });

  it('names the SSH host beside its id where results say where a workspace is', async () => {
    const workspace = {
      id: 'workspace-a',
      name: 'A',
      projectId: 'project-a',
      backend: { kind: 'ssh' as const, hostId: 'ssh-dev', gitUrl: 'git@example/a.git' },
    };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        listWorkspaces: () => [workspace],
        getProject: (id) => ({ id, name: 'Project A', kind: 'git' }),
        listPresets: () => [
          {
            id: 'codex',
            name: 'Codex',
            openCommand: 'codex',
            continueCommand: '',
            promptCommand: '',
            launchModes: [],
            isBuiltin: true,
          },
        ],
        getActivePresets: () => [{ presetId: 'codex', lastUsedAt: 1 }],
        listSshHosts: () => [{ id: 'ssh-dev', name: 'devbox' }],
      })
    );
    const named = { kind: 'ssh', hostId: 'ssh-dev', hostName: 'devbox' };

    await expect(
      service.execute({ terminalId: 'terminal-a' }, { type: 'context.get' })
    ).resolves.toMatchObject({ context: { workspace: { environment: named } } });
    await expect(
      service.execute({ terminalId: 'terminal-a' }, { type: 'agent.presets' })
    ).resolves.toMatchObject({ presets: [{ environment: named }] });
    await expect(service.execute({}, { type: 'workspace.list' })).resolves.toMatchObject({
      workspaces: [{ environment: named }],
    });
  });

  it('places a different project from an SSH workspace on the same host', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-a',
          projectId: 'project-a',
          windowId: 'window-1',
          backend: { kind: 'ssh', hostId: 'ssh-dev', gitUrl: 'git@example/a.git' },
        }),
        listProjects: () => [{ id: 'project-b', name: 'Project B', kind: 'git' }],
        getProject: (id) =>
          id === 'project-a' ? { id, name: 'Project A', kind: 'git' } : undefined,
        createWorkspace,
      })
    );

    await service.execute(
      { terminalId: 'terminal-a', sshHostId: 'ssh-dev' },
      { type: 'agent.launch', destination: 'workspace', project: 'Project B' }
    );

    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'worktree',
        projectId: 'project-b',
        windowId: 'window-1',
        environment: { kind: 'ssh', hostId: 'ssh-dev' },
      })
    );
    // Project A's clone must not be reused for Project B.
    expect(createWorkspace.mock.calls[0][0]).not.toHaveProperty('location');
    expect(createWorkspace.mock.calls[0][0]).not.toHaveProperty('sourceWorkspaceId');
  });

  it('keeps workspace launches that arrive through an SSH tunnel on that host', async () => {
    const createWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: (id) =>
          id === 'terminal-a'
            ? {
                id: 'workspace-a',
                projectId: 'project-a',
                backend: { kind: 'ssh', hostId: 'ssh-dev', gitUrl: 'git@example/a.git' },
              }
            : undefined,
        listProjects: () => [
          { id: 'project-a', name: 'Project A', kind: 'git' },
          { id: 'folder', name: 'Folder', kind: 'directory' },
        ],
        createWorkspace,
      })
    );

    // Folder projects can't live on an SSH host.
    await expect(
      service.execute(
        { terminalId: 'terminal-a', sshHostId: 'ssh-dev' },
        { type: 'agent.launch', destination: 'workspace', project: 'Folder' }
      )
    ).rejects.toMatchObject({ code: 'SSH_HOST_PROJECT_UNSUPPORTED', statusCode: 400 });

    expect(createWorkspace).not.toHaveBeenCalled();
  });

  it('starts a named project on the SSH host a launch from outside its workspaces came from', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const service = new KomlaOperationService(
      createDependencies({
        listProjects: () => [{ id: 'project-a', name: 'Project A', kind: 'git' }],
        createWorkspace,
      })
    );

    await service.execute(
      { cwd: '/home/dev', sshHostId: 'ssh-dev' },
      { type: 'agent.launch', destination: 'workspace', project: 'project a' }
    );

    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project-a',
        environment: { kind: 'ssh', hostId: 'ssh-dev' },
      })
    );
    expect(createWorkspace.mock.calls[0][0]).not.toHaveProperty('sourceWorkspaceId');
  });

  it('starts a launch from outside every workspace on this computer unless an SSH host is pinned', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    let config: { agentLaunchDefaultSshHostId?: string } = {};
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => config,
        listProjects: () => [{ id: 'project-a', name: 'Project A', kind: 'git' }],
        createWorkspace,
      })
    );
    const launch = () =>
      service.execute(
        { cwd: '/home/dev' },
        { type: 'agent.launch', destination: 'workspace', project: 'Project A' }
      );

    await launch();
    expect(createWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: 'project-a', environment: { kind: 'local' } })
    );

    config = { agentLaunchDefaultSshHostId: 'ssh-pinned' };
    await launch();
    expect(createWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ environment: { kind: 'ssh', hostId: 'ssh-pinned' } })
    );
  });

  // Workspace creation used to fall back to wherever New Workspace last started one (issue #6).
  it('starts a launch from a workspace on this computer here, in any project', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const projects = [
      { id: 'project-a', name: 'Project A', kind: 'git' as const },
      { id: 'project-b', name: 'Project B', kind: 'git' as const },
    ];
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-a',
          projectId: 'project-a',
          workingDirectory: '/worktrees/a',
          backend: { kind: 'local' },
        }),
        listProjects: () => projects,
        getProject: (id) => projects.find((project) => project.id === id),
        listSshHosts: () => [{ id: 'box', name: 'Box' }],
        createWorkspace,
      })
    );

    for (const project of [undefined, 'Project B']) {
      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'workspace', project }
      );
      expect(createWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({ environment: { kind: 'local' } })
      );
    }
  });

  it("starts a launch from this computer where the project's settings say, over the pin", async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    let projectEnvironment: { kind: 'local' } | { kind: 'ssh'; hostId: string } | undefined;
    let ready = true;
    const project = () => ({
      id: 'project-a',
      name: 'Project A',
      kind: 'git' as const,
      ...(projectEnvironment ? { agentLaunchEnvironment: projectEnvironment } : {}),
    });
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => ({ agentLaunchDefaultSshHostId: 'pinned' }),
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-a',
          projectId: 'project-a',
          backend: { kind: 'local' },
        }),
        getProject: () => project(),
        listSshHosts: () => [{ id: 'web-box', name: 'Web box' }],
        isSshHostReady: () => ready,
        createWorkspace,
      })
    );
    const launch = () =>
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'workspace' }
      );
    const presetsEnvironment = async () =>
      (await service.execute({ terminalId: 'terminal-1' }, { type: 'agent.presets' })).presets[0]
        ?.environment;

    projectEnvironment = { kind: 'ssh', hostId: 'web-box' };
    await launch();
    expect(createWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ environment: { kind: 'ssh', hostId: 'web-box' } })
    );

    projectEnvironment = { kind: 'local' };
    await launch();
    expect(createWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ environment: { kind: 'local' } })
    );

    projectEnvironment = undefined;
    await launch();
    expect(createWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ environment: { kind: 'ssh', hostId: 'pinned' } })
    );

    // A host the project chose that isn't set up refuses, pointing at the project's settings.
    projectEnvironment = { kind: 'ssh', hostId: 'web-box' };
    ready = false;
    await expect(launch()).rejects.toMatchObject({
      code: 'SSH_HOST_NOT_READY',
      message:
        "Agents start new workspaces on Web box, which isn't set up yet. Finish setting it up, or change Where agents here start workspaces in Project A's settings.",
    });
    expect(createWorkspace).toHaveBeenCalledTimes(3);
  });

  it('lists presets with where a launch from the caller would start', async () => {
    let backend:
      | { kind: 'local' }
      | { kind: 'ssh'; hostId: string; gitUrl?: string; scratch?: boolean } = { kind: 'local' };
    let projectId: string | null = 'project-a';
    let kind: 'git' | 'directory' = 'git';
    let projectEnvironment: { kind: 'local' } | undefined;
    let config: { agentLaunchDefaultSshHostId?: string } = {};
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => config,
        getProject: (id) => ({
          id,
          name: 'Project A',
          kind,
          ...(projectEnvironment ? { agentLaunchEnvironment: projectEnvironment } : {}),
        }),
        findWorkspaceByTerminalId: () => ({ id: 'workspace-a', projectId, backend }),
        listPresets: () => [
          {
            id: 'codex',
            name: 'Codex',
            openCommand: 'codex',
            continueCommand: 'codex resume',
            promptCommand: 'codex {{prompt}}',
            launchModes: [],
            isBuiltin: true,
          },
        ],
        getActivePresets: () => [{ presetId: 'codex', lastUsedAt: 100 }],
      })
    );
    const environment = async () => {
      const result = await service.execute({ terminalId: 'terminal-1' }, { type: 'agent.presets' });
      return result.presets[0].environment;
    };

    expect(await environment()).toEqual({ kind: 'local' });
    config = { agentLaunchDefaultSshHostId: 'pinned' };
    expect(await environment()).toEqual({ kind: 'ssh', hostId: 'pinned' });
    // The pin applies only to worktrees.
    kind = 'directory';
    expect(await environment()).toEqual({ kind: 'local' });
    kind = 'git';
    backend = { kind: 'ssh', hostId: 'box' };
    expect(await environment()).toEqual({ kind: 'ssh', hostId: 'box' });
    // The project's own choice wins over the pin for agents on this computer.
    backend = { kind: 'local' };
    projectEnvironment = { kind: 'local' };
    expect(await environment()).toEqual({ kind: 'local' });
    projectEnvironment = undefined;
    // A Scratch workspace on an SSH host starts another Scratch workspace on that host.
    projectId = null;
    backend = { kind: 'ssh', hostId: 'box', gitUrl: 'git@example/a.git', scratch: true };
    expect(await environment()).toEqual({ kind: 'ssh', hostId: 'box' });
  });

  // As the launch does, from a project's folder outside every workspace.
  it("reports where a project's folder starts a launch", async () => {
    const project = {
      id: 'project-a',
      name: 'Project A',
      kind: 'git' as const,
      agentLaunchEnvironment: { kind: 'local' as const },
    };
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => ({ agentLaunchDefaultSshHostId: 'pinned' }),
        listProjects: () => [project],
        getProject: () => project,
        resolveProjectByCwd: () => ({ project }),
        listPresets: () => [
          {
            id: 'codex',
            name: 'Codex',
            openCommand: 'codex',
            continueCommand: 'codex resume',
            promptCommand: 'codex {{prompt}}',
            launchModes: [],
            isBuiltin: true,
          },
        ],
        getActivePresets: () => [{ presetId: 'codex', lastUsedAt: 100 }],
      })
    );

    const result = await service.execute({ cwd: '/repos/a' }, { type: 'agent.presets' });

    expect(result.presets[0].environment).toEqual({ kind: 'local' });
  });

  it('starts a launch from a cwd several synced copies share on this computer', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const project = { id: 'project-a', name: 'Project A', kind: 'git' as const };
    const service = new KomlaOperationService(
      createDependencies({
        getProject: () => project,
        resolveProjectByCwd: () => ({ project }),
        createWorkspace,
      })
    );

    await service.execute({ cwd: '/repos/a' }, { type: 'agent.launch', destination: 'workspace' });

    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-a' })
    );
    expect(createWorkspace.mock.calls[0][0]).toMatchObject({ environment: { kind: 'local' } });
  });

  it('starts a launch beside the one workspace of its project a shared cwd resolves to', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const project = { id: 'project-a', name: 'Project A', kind: 'git' as const };
    const sourceWorkspace = {
      id: 'workspace-a',
      projectId: 'project-a',
      windowId: 'window-2',
      presetId: 'codex',
    };
    const agent = (id: string, name: string) => ({
      id,
      name,
      openCommand: id,
      continueCommand: `${id} resume`,
      promptCommand: `${id} {{prompt}}`,
      launchModes: [],
      isBuiltin: true,
    });
    const service = new KomlaOperationService(
      createDependencies({
        getProject: () => project,
        resolveProjectByCwd: () => ({ project, sourceWorkspace }),
        listPresets: () => [agent('claude', 'Claude'), agent('codex', 'Codex')],
        getActivePresets: () => [
          { presetId: 'claude', lastUsedAt: 100 },
          { presetId: 'codex', lastUsedAt: 50 },
        ],
        createWorkspace,
      })
    );

    await service.execute({ cwd: '/repos/a' }, { type: 'agent.launch', destination: 'workspace' });

    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-a', windowId: 'window-2', presetId: 'codex' })
    );
  });

  it('says so when a cwd matches workspaces of different projects', async () => {
    const createWorkspace = vi.fn();
    const error =
      'Multiple projects match cwd: /repos/a. This workspace creation request cannot safely choose a project.';
    const service = new KomlaOperationService(
      createDependencies({
        listProjects: () => [{ id: 'project-a', name: 'Project A', kind: 'git' }],
        resolveProjectByCwd: () => ({ error }),
        createWorkspace,
      })
    );

    await expect(
      service.execute({ cwd: '/repos/a' }, { type: 'agent.launch', destination: 'workspace' })
    ).rejects.toMatchObject({
      code: 'PROJECT_AMBIGUOUS',
      statusCode: 409,
      message: `${error} Name the project with --project.`,
      details: { availableProjects: [{ id: 'project-a', name: 'Project A' }] },
    });
    expect(createWorkspace).not.toHaveBeenCalled();
  });

  it('lists the projects to pass to --project when a launch comes from outside any workspace', async () => {
    const createWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        listProjects: () => [
          { id: 'project-a', name: 'Project A', kind: 'git' },
          { id: 'folder', name: 'Notes', kind: 'directory' },
        ],
        createWorkspace,
      })
    );

    await expect(
      service.execute({ cwd: '/home/dev' }, { type: 'agent.launch', destination: 'workspace' })
    ).rejects.toMatchObject({
      code: 'PROJECT_REQUIRED',
      statusCode: 400,
      message:
        'This is not a Komla workspace, so name the project with --project, or use --scratch for a Scratch workspace. Projects: Project A, Notes.',
      details: {
        availableProjects: [
          { id: 'project-a', name: 'Project A' },
          { id: 'folder', name: 'Notes' },
        ],
      },
    });
    // Folder projects can't run on an SSH host, so a launch through its tunnel leaves them out.
    await expect(
      service.execute(
        { cwd: '/home/dev', sshHostId: 'ssh-dev' },
        { type: 'agent.launch', destination: 'workspace' }
      )
    ).rejects.toMatchObject({
      code: 'PROJECT_REQUIRED',
      message:
        'This is not a Komla workspace, so name the project with --project, or use --scratch for a Scratch workspace. Projects: Project A.',
      details: { availableProjects: [{ id: 'project-a', name: 'Project A' }] },
    });
    expect(createWorkspace).not.toHaveBeenCalled();
  });

  it('says to add a project when there is none to pass to --project', async () => {
    const service = new KomlaOperationService(
      createDependencies({
        listProjects: () => [{ id: 'folder', name: 'Notes', kind: 'directory' }],
      })
    );

    await expect(
      service.execute(
        { cwd: '/home/dev', sshHostId: 'ssh-dev' },
        { type: 'agent.launch', destination: 'workspace' }
      )
    ).rejects.toMatchObject({
      code: 'PROJECT_REQUIRED',
      message:
        'This is not a Komla workspace, and Komla has no Git projects to start one in. Use --scratch for a Scratch workspace, or add a project in Komla first.',
      details: { availableProjects: [] },
    });
  });

  it('explains when a project needs a Git remote to start on an SSH host', async () => {
    const createWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-a',
          projectId: 'project-a',
          backend: { kind: 'ssh', hostId: 'ssh-dev', gitUrl: 'git@example/a.git' },
        }),
        listProjects: () => [{ id: 'local-only', name: 'Local Only', kind: 'git' }],
        getProjectRemoteUrl: async () => null,
        createWorkspace,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-a', sshHostId: 'ssh-dev' },
        { type: 'agent.launch', destination: 'workspace', project: 'Local Only' }
      )
    ).rejects.toMatchObject({
      code: 'SSH_HOST_PROJECT_NEEDS_REMOTE',
      statusCode: 400,
      message: 'Add a Git remote to Local Only to start it on an SSH host.',
    });
    expect(createWorkspace).not.toHaveBeenCalled();
  });

  it('places a tunnel launch on the host when the project is known but no single workspace is', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const service = new KomlaOperationService(
      createDependencies({
        // Two synced copies share the path, so only the project resolves.
        resolveProjectByCwd: (_cwd, sshHostId) =>
          sshHostId === 'ssh-dev' ? { project: { id: 'project-a', name: 'A', kind: 'git' } } : {},
        createWorkspace,
      })
    );

    await service.execute(
      { cwd: '/srv/worktrees/a', sshHostId: 'ssh-dev' },
      { type: 'agent.launch', destination: 'workspace' }
    );

    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project-a',
        environment: { kind: 'ssh', hostId: 'ssh-dev' },
      })
    );
  });

  it('launches a sibling from a URL-only SSH workspace without requiring a project', async () => {
    const sourceBackend = {
      kind: 'ssh' as const,
      hostId: 'ssh-dev',
      gitUrl: 'git@example/repository.git',
    };
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-source',
          projectId: null,
          windowId: 'window-1',
          workingDirectory: '/srv/worktrees/source',
          backend: sourceBackend,
        }),
        createWorkspace,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-source', sshHostId: 'ssh-dev' },
        { type: 'agent.launch', destination: 'workspace', branch: 'agent/sibling' }
      )
    ).resolves.toMatchObject({
      state: 'started',
      destination: { kind: 'workspace', workspaceId: 'workspace-new' },
    });
    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'worktree',
        branchName: 'agent/sibling',
        windowId: 'window-1',
        sourceWorkspaceId: 'workspace-source',
        location: {
          kind: 'ssh',
          hostId: 'ssh-dev',
          gitUrl: 'git@example/repository.git',
          sourceBackend,
        },
      })
    );
    expect(createWorkspace.mock.calls[0][0]).not.toHaveProperty('projectId');
  });

  it('starts a new workspace from the branch checked out in the calling workspace', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({
      id: 'workspace-2',
      branchName: 'agent/follow-up',
    });
    const getCheckedOutBranch = vi.fn().mockResolvedValue('feature/search-v2');
    const isBranchOnOrigin = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-1',
          projectId: 'project-1',
          workingDirectory: '/worktrees/search',
          branchName: 'feature/search',
          backend: { kind: 'local' },
        }),
        getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git', baseBranch: 'main' }),
        getCheckedOutBranch,
        isBranchOnOrigin,
        createWorkspace,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'workspace', fromCurrentBranch: true }
      )
    ).resolves.toMatchObject({
      destination: {
        kind: 'workspace',
        branch: 'agent/follow-up',
        branchedFrom: 'feature/search-v2',
      },
    });
    // The agent may have switched branches since the workspace was created.
    expect(getCheckedOutBranch).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'workspace-1' })
    );
    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-1', baseBranch: 'feature/search-v2' })
    );
    // A local worktree shares the repository, so unpushed commits are available.
    expect(isBranchOnOrigin).not.toHaveBeenCalled();
  });

  it('starts from the current branch of an SSH workspace on the same host', async () => {
    const sourceBackend = { kind: 'ssh' as const, hostId: 'ssh-dev', gitUrl: 'git@example/a.git' };
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    const isBranchOnOrigin = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-a',
          projectId: 'project-a',
          branchName: 'feature/remote',
          backend: sourceBackend,
        }),
        getProject: () => ({ id: 'project-a', name: 'A', kind: 'git' }),
        isBranchOnOrigin,
        createWorkspace,
      })
    );

    await service.execute(
      { terminalId: 'terminal-a', sshHostId: 'ssh-dev' },
      { type: 'agent.launch', destination: 'workspace', fromCurrentBranch: true }
    );

    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({
        baseBranch: 'feature/remote',
        sourceWorkspaceId: 'workspace-a',
        location: expect.objectContaining({ kind: 'ssh', hostId: 'ssh-dev' }),
      })
    );
    // The new worktree comes from the same clone on the host.
    expect(isBranchOnOrigin).not.toHaveBeenCalled();
  });

  it('requires the current branch on origin before starting it on an SSH host', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({ id: 'workspace-new' });
    let onOrigin = false;
    const isBranchOnOrigin = vi.fn(async () => onOrigin);
    let config: { agentLaunchDefaultSshHostId?: string } = { agentLaunchDefaultSshHostId: 'ssh-1' };
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => config,
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-1',
          projectId: 'project-1',
          workingDirectory: '/worktrees/search',
          branchName: 'feature/search',
          backend: { kind: 'local' },
        }),
        getProject: () => ({ id: 'project-1', name: 'Komla', kind: 'git' }),
        isBranchOnOrigin,
        createWorkspace,
      })
    );
    const launch = () =>
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'agent.launch', destination: 'workspace', fromCurrentBranch: true }
      );

    // The agent launch defaults pin an SSH host.
    await expect(launch()).rejects.toMatchObject({
      code: 'CURRENT_BRANCH_NOT_PUSHED',
      statusCode: 400,
      message: expect.stringContaining('origin has every commit on feature/search'),
    });
    expect(isBranchOnOrigin).toHaveBeenCalledWith('project-1', 'feature/search');

    expect(createWorkspace).not.toHaveBeenCalled();

    onOrigin = true;
    await launch();
    expect(createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ baseBranch: 'feature/search' })
    );

    // On this computer the branch needn't be on origin.
    onOrigin = false;
    config = {};
    isBranchOnOrigin.mockClear();
    await launch();
    expect(isBranchOnOrigin).not.toHaveBeenCalled();
    expect(createWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ baseBranch: 'feature/search', environment: { kind: 'local' } })
    );
  });

  it('rejects starting from the current branch without a branch to start from', async () => {
    const createWorkspace = vi.fn();
    let checkedOutBranch: string | undefined = 'feature/search';
    let source:
      | { id: string; projectId: string; workingDirectory: string; backend: { kind: 'local' } }
      | undefined;
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => source,
        listProjects: () => [
          { id: 'project-1', name: 'Komla', kind: 'git' },
          { id: 'project-2', name: 'Other', kind: 'git' },
          { id: 'folder', name: 'Folder', kind: 'directory' },
        ],
        getProject: (id) =>
          [
            { id: 'project-1', name: 'Komla', kind: 'git' },
            { id: 'folder', name: 'Folder', kind: 'directory' },
          ].find((project) => project.id === id),
        getCheckedOutBranch: async () => checkedOutBranch,
        createWorkspace,
      })
    );
    const launch = (project?: string) =>
      service.execute(
        { terminalId: 'terminal-1' },
        {
          type: 'agent.launch',
          destination: 'workspace',
          fromCurrentBranch: true,
          ...(project ? { project } : {}),
        }
      );
    const unavailable = { code: 'CURRENT_BRANCH_UNAVAILABLE', statusCode: 400 };

    // No calling workspace.
    await expect(launch('Komla')).rejects.toMatchObject(unavailable);

    // The calling workspace belongs to another project.
    source = {
      id: 'workspace-1',
      projectId: 'project-1',
      workingDirectory: '/w',
      backend: { kind: 'local' },
    };
    await expect(launch('Other')).rejects.toMatchObject(unavailable);

    // A folder project has no worktree to branch.
    source = { ...source, projectId: 'folder' };
    await expect(launch()).rejects.toMatchObject(unavailable);

    // Detached HEAD.
    source = { ...source, projectId: 'project-1' };
    checkedOutBranch = undefined;
    await expect(launch()).rejects.toMatchObject({
      ...unavailable,
      message: expect.stringContaining('no branch checked out'),
    });

    // An SSH status snapshot reports a detached HEAD by name.
    checkedOutBranch = 'HEAD';
    await expect(launch()).rejects.toMatchObject(unavailable);

    expect(createWorkspace).not.toHaveBeenCalled();
  });

  it('updates the current workspace title through the operation interface', async () => {
    const updateWorkspace = vi.fn().mockReturnValue({ id: 'workspace-1' });
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
        publish,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        {
          type: 'workspace.title',
          title: 'Cache investigation',
          description: 'Trace stale cache reads.',
        }
      )
    ).resolves.toEqual({
      workspace: {
        id: 'workspace-1',
        title: 'Cache investigation',
        description: 'Trace stale cache reads.',
      },
    });
    expect(updateWorkspace).toHaveBeenCalledWith('workspace-1', {
      customName: 'Cache investigation',
      customDescription: 'Trace stale cache reads.',
    });
    expect(publish).toHaveBeenCalledOnce();
  });

  it('tags the current workspace and takes the tag off', async () => {
    const updateWorkspace = vi.fn((id: string, updates: Record<string, unknown>) => ({
      id,
      ...updates,
    }));
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
        publish,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.tag', tag: '  Waiting   for review ' }
      )
    ).resolves.toEqual({
      tag: { workspaceId: 'workspace-1', tag: 'Waiting for review', changed: true, added: true },
    });
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      tag: 'Waiting for review',
      tagSource: undefined,
      tagTooltip: undefined,
    });

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.tag' })
    ).resolves.toEqual({ tag: { workspaceId: 'workspace-1', tag: null, changed: true } });
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      tag: undefined,
      tagSource: undefined,
    });
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("adds a tag it doesn't have to the list with the look asked for, and keeps the user's", async () => {
    let tags: readonly WorkspaceTagDefinition[] = DEFAULT_WORKSPACE_TAGS;
    const saveWorkspaceTags = vi.fn((next: readonly WorkspaceTagDefinition[]) => {
      tags = next;
    });
    const updateWorkspace = vi.fn((id: string, updates: Record<string, unknown>) => ({
      id,
      ...updates,
    }));
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        workspaceTags: () => tags,
        saveWorkspaceTags,
        updateWorkspace,
      })
    );
    const icon = 'data:image/svg+xml;base64,PHN2Zy8+';

    await service.execute(
      { terminalId: 'terminal-1' },
      {
        type: 'workspace.tag',
        tag: 'CI running',
        tone: 'info',
        icon,
        tooltip: 'build 7 of 9',
      }
    );
    expect(tags.at(-1)).toEqual({ name: 'CI running', tone: 'info', icon });
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      tag: 'CI running',
      tagSource: undefined,
      tagTooltip: 'build 7 of 9',
    });

    // A tag in the list, in any case, keeps its name and the user's look.
    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.tag', tag: 'blocked', tone: 'success' }
      )
    ).resolves.toEqual({
      tag: { workspaceId: 'workspace-1', tag: 'Blocked', changed: true, added: false },
    });
    expect(saveWorkspaceTags).toHaveBeenCalledOnce();
    expect(tags.find((tag) => tag.name === 'Blocked')).toEqual({ name: 'Blocked', tone: 'error' });
  });

  it("shows a script's spinner as progress, leaving the tag and the tag list be", async () => {
    let tags: readonly WorkspaceTagDefinition[] = DEFAULT_WORKSPACE_TAGS;
    const saveWorkspaceTags = vi.fn((next: readonly WorkspaceTagDefinition[]) => {
      tags = next;
    });
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1', tag: 'Blocked' };
    const updateWorkspace = vi.fn((_id: string, updates: Record<string, unknown>) => {
      workspace = { ...workspace, ...updates };
      return workspace;
    });
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        workspaceTags: () => tags,
        saveWorkspaceTags,
        updateWorkspace,
      })
    );

    // As `komla tag --spinner` asked before progress had its own command.
    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        {
          type: 'workspace.tag',
          tag: 'CI running',
          spinner: true,
          tone: 'info',
          tooltip: 'build 7 of 9',
        }
      )
    ).resolves.toEqual({
      tag: { workspaceId: 'workspace-1', tag: 'Blocked', changed: false },
      progress: { workspaceId: 'workspace-1', label: 'CI running', changed: true },
    });
    expect(saveWorkspaceTags).not.toHaveBeenCalled();
    expect(workspace.tag).toBe('Blocked');
    expect(progressOf(workspace)).toEqual({
      label: 'CI running',
      tone: 'info',
      tooltip: 'build 7 of 9',
    });

    // `komla untag "CI running"` takes it off again, and the tag stays.
    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.tag', ifTag: 'ci running' })
    ).resolves.toEqual({
      tag: { workspaceId: 'workspace-1', tag: 'Blocked', changed: false },
      progress: { workspaceId: 'workspace-1', label: null, changed: true },
    });
    expect(progressOf(workspace)).toBeUndefined();
    expect(workspace.tag).toBe('Blocked');

    // `komla tag "In review" --if "CI running"` replaces the progress, as it did the spinning tag.
    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.tag', tag: 'CI running', spinner: true }
    );
    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.tag', tag: 'In review', ifTag: 'CI running' }
      )
    ).resolves.toEqual({
      tag: { workspaceId: 'workspace-1', tag: 'In review', changed: true, added: false },
      progress: { workspaceId: 'workspace-1', label: null, changed: true },
    });
    expect(workspace).toMatchObject({ tag: 'In review', markers: undefined });
  });

  it("leaves a workspace's pull request free to tag it while CI is under way", async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1' };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );

    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.tag', tag: 'CI running', spinner: true }
    );
    // The pull request goes into review while CI runs, then CI ends.
    workspace = {
      ...workspace,
      ...pullRequestTagUpdate(workspace, 'in-review', DEFAULT_WORKSPACE_TAGS),
    };
    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.tag', ifTag: 'CI running' }
    );

    expect(workspace).toMatchObject({ tag: 'In review', tagSource: 'pull-request' });
    expect(progressOf(workspace)).toBeUndefined();
  });

  it('lets a script from before progress replace its spinner as it did the spinning tag', async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1', tag: 'Blocked' };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );
    const run = (operation: KomlaOperation) =>
      service.execute({ terminalId: 'terminal-1' }, operation);

    // A tag put on without --if replaces it.
    await run({ type: 'workspace.tag', tag: 'CI running', spinner: true });
    await run({ type: 'workspace.tag', tag: 'CI passed' });
    expect(workspace).toMatchObject({ tag: 'CI passed', markers: undefined });

    // A bare untag takes it off, and the tag shows again.
    await run({ type: 'workspace.tag', tag: 'CI running', spinner: true });
    await expect(run({ type: 'workspace.tag' })).resolves.toEqual({
      tag: { workspaceId: 'workspace-1', tag: 'CI passed', changed: false },
      progress: { workspaceId: 'workspace-1', label: null, changed: true },
    });
    expect(workspace).toMatchObject({ tag: 'CI passed', markers: undefined });

    // Progress shown with its own command stays through another script's tags.
    await run({ type: 'workspace.progress', label: 'Deploying' });
    await run({ type: 'workspace.tag', tag: 'Blocked' });
    await run({ type: 'workspace.tag' });
    expect(workspace.tag).toBeUndefined();
    expect(progressOf(workspace)).toMatchObject({ label: 'Deploying' });
  });

  it("still replaces a spinner's progress after a tag the full list refused", async () => {
    const tags = Array.from({ length: MAX_WORKSPACE_TAGS }, (_, index) => ({
      name: `Tag ${index}`,
      tone: 'neutral' as const,
    }));
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1' };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        workspaceTags: () => tags,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );
    const run = (operation: KomlaOperation) =>
      service.execute({ terminalId: 'terminal-1' }, operation);

    await run({ type: 'workspace.tag', tag: 'CI running', spinner: true });
    await expect(run({ type: 'workspace.tag', tag: 'New' })).rejects.toMatchObject({
      code: 'TAG_LIST_FULL',
    });
    await run({ type: 'workspace.tag', tag: 'Tag 3' });

    expect(workspace).toMatchObject({ tag: 'Tag 3', markers: undefined });
  });

  it('takes off both a tag and progress that untag names', async () => {
    // A tag saved from a spinner before progress had its own field is a plain tag now.
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1', tag: 'CI running' };
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        publish,
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );

    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.tag', tag: 'CI running', spinner: true }
    );
    publish.mockClear();
    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.tag', ifTag: 'CI running' })
    ).resolves.toEqual({
      tag: { workspaceId: 'workspace-1', tag: null, changed: true },
      progress: { workspaceId: 'workspace-1', label: null, changed: true },
    });
    expect(workspace).toMatchObject({ tag: undefined, markers: undefined });
    // In one update, so the card never shows the tag in the progress's place.
    expect(publish).toHaveBeenCalledOnce();
  });

  it('refuses a tone or tooltip for progress without its label', async () => {
    let workspace: KomlaOperationWorkspace = {
      id: 'workspace-1',
      markers: [{ key: 'progress', label: 'CI running', tone: 'info', spinner: true }],
    };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.progress', tooltip: 'build 8 of 9' }
      )
    ).rejects.toMatchObject({ code: 'INVALID_PROGRESS', statusCode: 400 });
    expect(progressOf(workspace)).toEqual({ label: 'CI running', tone: 'info' });
  });

  it('shows progress on the current workspace and takes it off', async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1', tag: 'Blocked' };
    const updateWorkspace = vi.fn((_id: string, updates: Record<string, unknown>) => {
      workspace = { ...workspace, ...updates };
      return workspace;
    });
    const publish = vi.fn();
    const saveWorkspaceTags = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace,
        publish,
        saveWorkspaceTags,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.progress', label: '  CI   running ', tooltip: 'build 7 of 9' }
      )
    ).resolves.toEqual({
      progress: { workspaceId: 'workspace-1', label: 'CI running', changed: true },
    });
    expect(progressOf(workspace)).toEqual({
      label: 'CI running',
      tone: 'neutral',
      tooltip: 'build 7 of 9',
    });

    // A script that finished late leaves alone progress another one shows since.
    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.progress', label: 'Deploying', tone: 'info' }
    );
    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.progress', ifLabel: 'CI running' }
      )
    ).resolves.toEqual({
      progress: { workspaceId: 'workspace-1', label: 'Deploying', changed: false },
    });
    expect(progressOf(workspace)).toEqual({ label: 'Deploying', tone: 'info' });

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.progress', ifLabel: 'deploying' }
      )
    ).resolves.toEqual({ progress: { workspaceId: 'workspace-1', label: null, changed: true } });
    expect(progressOf(workspace)).toBeUndefined();
    expect(workspace.tag).toBe('Blocked');
    expect(saveWorkspaceTags).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(3);
  });

  it('says progress was cleared even when none showed, as it always did', async () => {
    const service = new KomlaOperationService(
      createDependencies({ findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }) })
    );
    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.progress' })
    ).resolves.toEqual({ progress: { workspaceId: 'workspace-1', label: null, changed: true } });
  });

  it('refuses progress when the user turned tagging off', async () => {
    const updateWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
        getConfig: () => ({ agentDisabledCapabilities: ['workspace.tag'] }),
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.progress', label: 'CI' })
    ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED', statusCode: 403 });
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  it('marks the workspace under each key, leaving its tag, the tag list and other keys be', async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1', tag: 'In review' };
    const publish = vi.fn();
    const saveWorkspaceTags = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        publish,
        saveWorkspaceTags,
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );
    const run = (operation: KomlaOperation) =>
      service.execute({ terminalId: 'terminal-1' }, operation);

    await expect(
      run({ type: 'workspace.mark', key: 'pr', label: ' PR  #12 ', tone: 'info', tooltip: 'Fix' })
    ).resolves.toEqual({
      marker: { workspaceId: 'workspace-1', key: 'pr', label: 'PR #12', changed: true },
    });
    await run({ type: 'workspace.mark', key: 'deploy', label: 'Staging' });
    // The same key replaces its marker in its place.
    await run({ type: 'workspace.mark', key: 'pr', label: 'PR #12 approved', tone: 'success' });
    expect(workspace.markers).toEqual([
      { key: 'pr', label: 'PR #12 approved', tone: 'success' },
      { key: 'deploy', label: 'Staging', tone: 'neutral' },
    ]);
    expect(workspace.tag).toBe('In review');
    expect(saveWorkspaceTags).not.toHaveBeenCalled();

    // A script that finished late leaves alone a marker another run put on since.
    await expect(run({ type: 'workspace.mark', key: 'pr', ifLabel: 'PR #12' })).resolves.toEqual({
      marker: { workspaceId: 'workspace-1', key: 'pr', label: 'PR #12 approved', changed: false },
    });
    await expect(
      run({ type: 'workspace.mark', key: 'pr', ifLabel: 'pr #12 APPROVED' })
    ).resolves.toEqual({
      marker: { workspaceId: 'workspace-1', key: 'pr', label: null, changed: true },
    });
    expect(workspace.markers).toEqual([{ key: 'deploy', label: 'Staging', tone: 'neutral' }]);

    // Taking off a marker the workspace lacks changes nothing, and says so.
    publish.mockClear();
    await expect(run({ type: 'workspace.mark', key: 'pr' })).resolves.toEqual({
      marker: { workspaceId: 'workspace-1', key: 'pr', label: null, changed: false },
    });
    expect(publish).not.toHaveBeenCalled();
    await run({ type: 'workspace.mark', key: 'deploy' });
    expect(workspace.markers).toBeUndefined();
  });

  it('saves a link on a marker, which only a web page may be', async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1' };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );
    const run = (operation: KomlaOperation) =>
      service.execute({ terminalId: 'terminal-1' }, operation);
    const link = 'https://github.com/org/repo/pull/12';

    await run({ type: 'workspace.mark', key: 'pr', label: 'PR #12', tone: 'info', link });
    expect(workspace.markers).toEqual([{ key: 'pr', label: 'PR #12', tone: 'info', link }]);
    // Marking the key again without one drops it, as it does the tooltip.
    await run({ type: 'workspace.mark', key: 'pr', label: 'PR #12 merged' });
    expect(workspace.markers).toEqual([{ key: 'pr', label: 'PR #12 merged', tone: 'neutral' }]);

    await expect(
      run({ type: 'workspace.mark', key: 'pr', label: 'PR', link: 'file:///etc/passwd' })
    ).rejects.toMatchObject({ code: 'INVALID_MARKER', statusCode: 400 });
    await expect(run({ type: 'workspace.mark', key: 'pr', link })).rejects.toMatchObject({
      code: 'INVALID_MARKER',
    });
    expect(workspace.markers).toEqual([{ key: 'pr', label: 'PR #12 merged', tone: 'neutral' }]);
  });

  it('shows progress as the progress marker, which `komla mark` sees as any other', async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1' };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );
    const run = (operation: KomlaOperation) =>
      service.execute({ terminalId: 'terminal-1' }, operation);

    await run({ type: 'workspace.mark', key: 'pr', label: 'PR #12' });
    await run({ type: 'workspace.progress', label: 'CI running', tone: 'info' });
    expect(workspace.markers).toEqual([
      { key: 'pr', label: 'PR #12', tone: 'neutral' },
      { key: 'progress', label: 'CI running', tone: 'info', spinner: true },
    ]);
    // `komla mark ci "Deploying" --spinner` is progress under its own key.
    await run({ type: 'workspace.mark', key: 'ci', label: 'Deploying', spinner: true });
    await run({ type: 'workspace.mark', key: 'progress', ifLabel: 'CI running' });
    expect(workspace.markers).toEqual([
      { key: 'pr', label: 'PR #12', tone: 'neutral' },
      { key: 'ci', label: 'Deploying', tone: 'neutral', spinner: true },
    ]);
  });

  it('takes every marker off with all, leaving the tag, and only when asked by name', async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1', tag: 'In review' };
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        publish,
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );
    const run = (operation: KomlaOperation) =>
      service.execute({ terminalId: 'terminal-1' }, operation);

    await run({ type: 'workspace.mark', key: 'pr', label: 'PR #12' });
    await run({ type: 'workspace.progress', label: 'CI running' });
    await expect(run({ type: 'workspace.mark', all: true })).resolves.toEqual({
      cleared: { workspaceId: 'workspace-1', keys: ['pr', 'progress'] },
    });
    expect(workspace.markers).toBeUndefined();
    expect(workspace.tag).toBe('In review');

    // None left: nothing to publish.
    publish.mockClear();
    await expect(run({ type: 'workspace.mark', all: true })).resolves.toEqual({
      cleared: { workspaceId: 'workspace-1', keys: [] },
    });
    expect(publish).not.toHaveBeenCalled();

    // A forgotten key never means every marker, and all takes nothing else.
    await run({ type: 'workspace.mark', key: 'pr', label: 'PR #12' });
    for (const operation of [
      { type: 'workspace.mark' },
      { type: 'workspace.mark', all: true, key: 'pr' },
      { type: 'workspace.mark', all: true, ifLabel: 'PR #12' },
      { type: 'workspace.mark', all: true, label: 'PR #13' },
    ] as const) {
      await expect(run(operation)).rejects.toMatchObject({ code: 'INVALID_MARKER' });
    }
    expect(workspace.markers).toHaveLength(1);
    expect(parseKomlaOperation({ type: 'workspace.mark', all: true })).toEqual({
      type: 'workspace.mark',
      all: true,
    });
    // A client that sends its defaults asks for no look.
    await expect(run({ type: 'workspace.mark', all: true, spinner: false })).resolves.toEqual({
      cleared: { workspaceId: 'workspace-1', keys: ['pr'] },
    });
  });

  it('forgets that `tag --spinner` showed progress once `komla mark` changes it', async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1' };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );
    const run = (operation: KomlaOperation) =>
      service.execute({ terminalId: 'terminal-1' }, operation);

    for (const clear of [
      { type: 'workspace.mark', all: true },
      { type: 'workspace.mark', key: 'progress' },
    ] as const) {
      await run({ type: 'workspace.tag', tag: 'CI running', spinner: true });
      await run(clear);
      // Progress the spinner never showed stays through a tag put on after.
      await run({ type: 'workspace.mark', key: 'progress', label: 'CI running', spinner: true });
      await run({ type: 'workspace.tag', tag: 'Done' });
      expect(progressOf(workspace)).toMatchObject({ label: 'CI running' });
      await run({ type: 'workspace.progress' });
    }
  });

  it('refuses a look for a marker without its label, and a marker past the limit', async () => {
    let workspace: KomlaOperationWorkspace = {
      id: 'workspace-1',
      markers: Array.from({ length: MAX_WORKSPACE_MARKERS }, (_, index) => ({
        key: `m${index}`,
        label: `Marker ${index}`,
        tone: 'neutral' as const,
      })),
    };
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace: (_id, updates) => (workspace = { ...workspace, ...updates }),
      })
    );
    const run = (operation: KomlaOperation) =>
      service.execute({ terminalId: 'terminal-1' }, operation);

    for (const operation of [
      { type: 'workspace.mark', key: 'm0', tone: 'info' },
      { type: 'workspace.mark', key: 'm0', tooltip: 'why' },
      { type: 'workspace.mark', key: 'm0', spinner: true },
      { type: 'workspace.mark', key: 'm0', label: '   ' },
      // The progress key is for work under way, which ends with Komla.
      { type: 'workspace.mark', key: 'progress', label: 'Deploy' },
      { type: 'workspace.mark', key: 'progress', label: 'Deploy', spinner: false },
    ] as const) {
      await expect(run(operation)).rejects.toMatchObject({
        code: 'INVALID_MARKER',
        statusCode: 400,
      });
    }
    await expect(run({ type: 'workspace.mark', key: 'pr', label: 'PR #12' })).rejects.toMatchObject(
      { code: 'MARKERS_FULL', statusCode: 409 }
    );
    // Progress has its own place, so scripts' markers never keep it off the card.
    await expect(run({ type: 'workspace.progress', label: 'CI' })).resolves.toMatchObject({
      progress: { label: 'CI', changed: true },
    });
    await run({ type: 'workspace.progress' });
    // A key the workspace has replaces its marker, full or not.
    await run({ type: 'workspace.mark', key: 'm4', label: 'Replaced' });
    expect(workspace.markers).toHaveLength(MAX_WORKSPACE_MARKERS);
    expect(workspace.markers?.at(-1)).toEqual({ key: 'm4', label: 'Replaced', tone: 'neutral' });
  });

  it('refuses a marker key outside the pattern, and markers when tagging is off', async () => {
    expect(() =>
      parseKomlaOperation({ type: 'workspace.mark', key: 'has space', label: 'x' })
    ).toThrow();
    expect(() => parseKomlaOperation({ type: 'workspace.mark', key: 'x'.repeat(41) })).toThrow();
    expect(parseKomlaOperation({ type: 'workspace.mark', key: 'pr.12_a-b' })).toEqual({
      type: 'workspace.mark',
      key: 'pr.12_a-b',
    });

    const updateWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
        getConfig: () => ({ agentDisabledCapabilities: ['workspace.tag'] }),
      })
    );
    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.mark', key: 'pr', label: 'PR #12' }
      )
    ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED', statusCode: 403 });
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  it('refuses a new tag once the list is full, but uses one it has', async () => {
    const tags = Array.from({ length: MAX_WORKSPACE_TAGS }, (_, index) => ({
      name: `Tag ${index}`,
      tone: 'neutral' as const,
    }));
    const updateWorkspace = vi.fn((id: string) => ({ id }));
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        workspaceTags: () => tags,
        updateWorkspace,
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.tag', tag: 'CI running' })
    ).rejects.toMatchObject({ code: 'TAG_LIST_FULL', statusCode: 409 });
    expect(updateWorkspace).not.toHaveBeenCalled();
    await service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.tag', tag: 'Tag 3' });
    expect(updateWorkspace).toHaveBeenCalledOnce();
  });

  it('changes only a workspace with the tag --if names, so a late script leaves a new one be', async () => {
    let workspace: KomlaOperationWorkspace = { id: 'workspace-1', tag: 'In review' };
    const updateWorkspace = vi.fn((_id: string, updates: Record<string, unknown>) => {
      workspace = { ...workspace, ...updates };
      return workspace;
    });
    const service = new KomlaOperationService(
      createDependencies({ findWorkspaceByTerminalId: () => workspace, updateWorkspace })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.tag', ifTag: 'CI running' })
    ).resolves.toEqual({ tag: { workspaceId: 'workspace-1', tag: 'In review', changed: false } });
    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.tag', tag: 'CI failed', ifTag: 'CI running' }
    );
    expect(updateWorkspace).not.toHaveBeenCalled();

    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.tag', tag: 'Blocked', ifTag: 'in review' }
    );
    expect(workspace.tag).toBe('Blocked');
    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.tag', ifTag: 'Blocked' }
    );
    expect(workspace.tag).toBeUndefined();
  });

  it('acts on the workspace --workspace names', async () => {
    const workspaces: Record<string, KomlaOperationWorkspace> = {
      'workspace-2': { id: 'workspace-2' },
      'ssh-workspace': { id: 'ssh-workspace', backend: { kind: 'ssh', hostId: 'host-1' } },
    };
    const updateWorkspace = vi.fn((id: string) => workspaces[id]);
    const service = new KomlaOperationService(
      createDependencies({ getWorkspace: (id) => workspaces[id], updateWorkspace })
    );

    await service.execute(
      { workspaceId: 'workspace-2', targeted: true },
      { type: 'workspace.tag', tag: 'Blocked' }
    );
    expect(updateWorkspace).toHaveBeenCalledWith('workspace-2', expect.anything());
    await expect(
      service.execute({ workspaceId: 'missing', targeted: true }, { type: 'workspace.tag' })
    ).rejects.toMatchObject({
      code: 'WORKSPACE_NOT_FOUND',
      message: expect.stringContaining('No workspace has the id missing'),
    });
    // Another workspace goes to the Trash in a moment: no turn of the caller's holds it.
    await expect(
      service.execute(
        { workspaceId: 'workspace-2', terminalId: 'caller', targeted: true },
        { type: 'workspace.trash' }
      )
    ).resolves.toEqual({ trash: { workspaceId: 'workspace-2', afterTurn: false, trashed: true } });
    // Naming its own workspace also skips turn detection, as plain `komla trash` does.
    workspaces['workspace-3'] = {
      id: 'workspace-3',
      terminals: [{ id: 'own', agentActive: true }],
    };
    const ownService = new KomlaOperationService(
      createDependencies({
        getWorkspace: (id) => workspaces[id],
        updateWorkspace,
        isAgentTurnActive: () => true,
      })
    );
    await expect(
      ownService.execute(
        { workspaceId: 'workspace-3', terminalId: 'own', targeted: true },
        { type: 'workspace.trash' }
      )
    ).resolves.toEqual({ trash: { workspaceId: 'workspace-3', afterTurn: false, trashed: true } });
    // An SSH host's tunnel still reaches only that host's workspaces.
    await expect(
      service.execute(
        { workspaceId: 'workspace-2', sshHostId: 'host-1', targeted: true },
        { type: 'workspace.tag' }
      )
    ).rejects.toMatchObject({ code: 'WORKSPACE_CONTEXT_CONFLICT' });
  });

  describe('workspace.delete', () => {
    const workspaces: Record<string, KomlaOperationWorkspace> = {
      trashed: { id: 'trashed', projectId: 'p1', status: 'trashed' },
      active: { id: 'active', projectId: 'p1', status: 'active' },
      'other-project': {
        id: 'other-project',
        projectId: 'p2',
        status: 'trashed',
      },
      'ssh-trashed': {
        id: 'ssh-trashed',
        status: 'trashed',
        backend: { kind: 'ssh', hostId: 'host-1' },
      },
    };
    const setup = (deleteTrashedWorkspace = vi.fn(async () => ({ branchDeleted: true }))) => ({
      deleteTrashedWorkspace,
      service: new KomlaOperationService(
        createDependencies({
          getConfig: () => ({ agentEnabledCapabilities: ['workspace.delete'] }),
          getWorkspace: (id) => workspaces[id],
          deleteTrashedWorkspace,
        })
      ),
    });

    it('deletes a workspace in the Trash that --workspace names', async () => {
      const { service, deleteTrashedWorkspace } = setup();
      await expect(
        service.execute({ workspaceId: 'trashed', targeted: true }, { type: 'workspace.delete' })
      ).resolves.toEqual({
        deleted: { workspaceId: 'trashed', branchDeleted: true },
      });
      expect(deleteTrashedWorkspace).toHaveBeenCalledExactlyOnceWith('trashed');
    });

    it('refuses the calling workspace and one out of the Trash', async () => {
      const { service, deleteTrashedWorkspace } = setup();
      await expect(
        service.execute({ workspaceId: 'trashed' }, { type: 'workspace.delete' })
      ).rejects.toMatchObject({
        code: 'WORKSPACE_TARGET_REQUIRED',
        statusCode: 400,
      });
      await expect(
        service.execute({ workspaceId: 'active', targeted: true }, { type: 'workspace.delete' })
      ).rejects.toMatchObject({
        code: 'WORKSPACE_NOT_TRASHED',
        statusCode: 409,
      });
      expect(deleteTrashedWorkspace).not.toHaveBeenCalled();
    });

    it('fails when the workspace leaves the Trash before it goes', async () => {
      const { service } = setup(vi.fn(async () => undefined));
      await expect(
        service.execute({ workspaceId: 'trashed', targeted: true }, { type: 'workspace.delete' })
      ).rejects.toMatchObject({ code: 'WORKSPACE_NOT_TRASHED' });
    });

    it('reaches only the workspaces the caller may see', async () => {
      const { service, deleteTrashedWorkspace } = setup();
      await expect(
        service.execute(
          {
            workspaceId: 'other-project',
            targeted: true,
            allowedProjectIds: ['p1'],
          },
          { type: 'workspace.delete' }
        )
      ).rejects.toMatchObject({ code: 'WORKSPACE_NOT_FOUND' });
      await expect(
        service.execute(
          { workspaceId: 'trashed', targeted: true, sshOnly: true },
          { type: 'workspace.delete' }
        )
      ).rejects.toMatchObject({ code: 'WORKSPACE_NOT_FOUND' });
      await expect(
        service.execute(
          { workspaceId: 'trashed', targeted: true, sshHostId: 'host-1' },
          { type: 'workspace.delete' }
        )
      ).rejects.toMatchObject({ code: 'WORKSPACE_CONTEXT_CONFLICT' });
      expect(deleteTrashedWorkspace).not.toHaveBeenCalled();
      await service.execute(
        { workspaceId: 'ssh-trashed', targeted: true, sshHostId: 'host-1' },
        { type: 'workspace.delete' }
      );
      expect(deleteTrashedWorkspace).toHaveBeenCalledExactlyOnceWith('ssh-trashed');
    });

    it('can be turned off', async () => {
      const deleteTrashedWorkspace = vi.fn();
      const service = new KomlaOperationService(
        createDependencies({
          getConfig: () => ({ agentDisabledCapabilities: ['workspace.delete'] }),
          getWorkspace: (id) => workspaces[id],
          deleteTrashedWorkspace,
        })
      );
      await expect(
        service.execute({ workspaceId: 'trashed', targeted: true }, { type: 'workspace.delete' })
      ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED' });
      expect(deleteTrashedWorkspace).not.toHaveBeenCalled();
    });
  });

  it('lists workspaces, leaving out the Trash and other SSH hosts', async () => {
    const service = new KomlaOperationService(
      createDependencies({
        getProject: (id) => (id === 'p1' ? { id: 'p1', name: 'App' } : undefined),
        listWorkspaces: () => [
          {
            id: 'w1',
            name: 'swift-otter',
            customName: 'Add search',
            projectId: 'p1',
            branchName: 'add-search',
            workingDirectory: '/w/add-search',
            agentActive: true,
            tag: 'In review',
            markers: [
              { key: 'pr', label: 'PR #12', tone: 'info', tooltip: 'Fix login' },
              { key: 'progress', label: 'CI running', tone: 'info', spinner: true },
            ],
            attention: { kind: 'turn-complete', source: 'claude-code', updatedAt: 0 },
          },
          { id: 'w2', name: 'trashed', status: 'trashed' },
          { id: 'w3', name: 'remote', backend: { kind: 'ssh', hostId: 'host-1' } },
        ],
      })
    );

    await expect(service.execute({}, { type: 'workspace.list' })).resolves.toEqual({
      workspaces: [
        {
          id: 'w1',
          name: 'Add search',
          project: { id: 'p1', name: 'App' },
          branch: 'add-search',
          path: '/w/add-search',
          environment: { kind: 'local' },
          agentActive: true,
          attention: 'turn-complete',
          tag: 'In review',
          markers: [
            { key: 'pr', label: 'PR #12', tone: 'info' },
            { key: 'progress', label: 'CI running', tone: 'info', spinner: true },
          ],
          progress: 'CI running',
        },
        {
          id: 'w3',
          name: 'remote',
          environment: { kind: 'ssh', hostId: 'host-1' },
          agentActive: false,
        },
      ],
    });
    const all = (await service.execute({}, { type: 'workspace.list', includeTrashed: true })) as {
      workspaces: { id: string; trashed?: boolean }[];
    };
    expect(all.workspaces.find((workspace) => workspace.id === 'w2')).toMatchObject({
      trashed: true,
    });
    const fromHost = (await service.execute(
      { sshHostId: 'host-1' },
      { type: 'workspace.list' }
    )) as { workspaces: { id: string }[] };
    expect(fromHost.workspaces.map((workspace) => workspace.id)).toEqual(['w3']);
  });

  it('filters workspace.list by project id or name and reports preset environment for a named project', async () => {
    const projectA = {
      id: 'p1',
      name: 'Alpha',
      agentLaunchEnvironment: { kind: 'ssh' as const, hostId: 'host-1' },
    };
    const projectB = { id: 'p2', name: 'Beta' };
    const service = new KomlaOperationService(
      createDependencies({
        listProjects: () => [projectA, projectB],
        getProject: (id) => [projectA, projectB].find((p) => p.id === id),
        isSshHostReady: (hostId) => hostId === 'host-1',
        listPresets: () => [
          {
            id: 'codex',
            name: 'Codex',
            openCommand: 'codex',
            promptCommand: 'codex {{prompt}}',
            launchModes: [{ id: 'default', name: 'Default', args: '' }],
          },
        ],
        getActivePresets: () => [{ presetId: 'codex' }],
        listWorkspaces: () => [
          { id: 'w1', name: 'alpha-1', projectId: 'p1', status: 'active' },
          { id: 'w2', name: 'beta-1', projectId: 'p2', status: 'active' },
        ],
      })
    );

    const filtered = (await service.execute({}, { type: 'workspace.list', project: 'alpha' })) as {
      workspaces: { id: string }[];
    };
    expect(filtered.workspaces.map((w) => w.id)).toEqual(['w1']);

    await expect(
      service.execute({}, { type: 'workspace.list', project: 'nope' })
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });

    const presetsForAlpha = (await service.execute(
      {},
      { type: 'agent.presets', project: 'Alpha' }
    )) as { presets: Array<{ environment: { kind: string; hostId?: string } }> };
    expect(presetsForAlpha.presets[0]?.environment).toMatchObject({
      kind: 'ssh',
      hostId: 'host-1',
    });

    const presetsForBeta = (await service.execute(
      {},
      { type: 'agent.presets', project: 'p2' }
    )) as { presets: Array<{ environment: { kind: string } }> };
    expect(presetsForBeta.presets[0]?.environment).toEqual({ kind: 'local' });

    const dirService = new KomlaOperationService(
      createDependencies({
        listProjects: () => [
          projectA,
          { id: 'dir-1', name: 'LocalDir', kind: 'directory' as const },
        ],
        getProject: (id) =>
          id === 'p1'
            ? projectA
            : id === 'dir-1'
              ? { id: 'dir-1', name: 'LocalDir', kind: 'directory' as const }
              : undefined,
        listWorkspaces: () => [],
      })
    );
    await expect(
      dirService.execute({ sshHostId: 'host-1' }, { type: 'workspace.list', project: 'LocalDir' })
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
  });

  it('lists the tags for komla tag, marking an icon in place of its image and hidden ones', async () => {
    const service = new KomlaOperationService(
      createDependencies({
        workspaceTags: () => [
          { name: 'In review', tone: 'info', pullRequestState: 'in-review' },
          { name: 'CI running', tone: 'info', icon: 'data:image/svg+xml;base64,PHN2Zy8+' },
          { name: 'Blocked', tone: 'error' },
        ],
        // Tags belong to the user, not to a workspace, so turning tagging off leaves them listed.
        getConfig: () => ({
          agentDisabledCapabilities: ['workspace.tag'],
          hiddenWorkspaceTags: ['blocked'],
        }),
      })
    );

    for (const context of [{}, { sshHostId: 'host-1' }]) {
      await expect(service.execute(context, { type: 'tag.list' })).resolves.toEqual({
        tags: [
          { name: 'In review', tone: 'info', pullRequestState: 'in-review' },
          { name: 'CI running', tone: 'info', hasIcon: true },
          { name: 'Blocked', tone: 'error', hidden: true },
        ],
      });
    }
  });

  it('refuses to tag when the user turned it off', async () => {
    const updateWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
        getConfig: () => ({ agentDisabledCapabilities: ['workspace.tag'] }),
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.tag', tag: 'Blocked' })
    ).rejects.toMatchObject({
      code: 'CAPABILITY_DISABLED',
      statusCode: 403,
      message:
        '`komla tag` is turned off in Komla. Ask the user to turn it on in Settings → Agent access.',
    });
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  it('snoozes the current workspace and wakes it', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 20, 15, 30));
    let workspace: { id: string; snoozedUntil?: number } = { id: 'workspace-1' };
    const updateWorkspace = vi.fn((_id: string, updates: Record<string, unknown>) => {
      workspace = { ...workspace, ...updates };
      return workspace;
    });
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        updateWorkspace,
        publish,
      })
    );
    const until = new Date(2026, 9, 20, 17, 30).getTime();

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.snooze', until: '2h' })
    ).resolves.toEqual({
      snooze: { workspaceId: 'workspace-1', until, untilText: expect.any(String) },
    });
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      snoozedUntil: until,
      unread: undefined,
    });
    expect(publish).toHaveBeenCalledTimes(1);

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.wake' })
    ).resolves.toEqual({ snooze: { workspaceId: 'workspace-1', woke: true } });
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      snoozedUntil: undefined,
      unread: { reason: 'snooze-ended', at: Date.now() },
    });
    expect(publish).toHaveBeenCalledTimes(2);

    // Waking a workspace that isn't snoozed changes nothing.
    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.wake' })
    ).resolves.toEqual({ snooze: { workspaceId: 'workspace-1', woke: false } });
    expect(updateWorkspace).toHaveBeenCalledTimes(2);
  });

  it('refuses to snooze when the user turned it off, but still wakes', async () => {
    const updateWorkspace = vi.fn((id: string, updates: Record<string, unknown>) => ({
      id,
      ...updates,
    }));
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1', snoozedUntil: Date.now() + 60_000 }),
        updateWorkspace,
        getConfig: () => ({ agentDisabledCapabilities: ['workspace.snooze'] }),
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.snooze', until: '2h' })
    ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED', statusCode: 403 });
    expect(updateWorkspace).not.toHaveBeenCalled();
    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.wake' })
    ).resolves.toEqual({ snooze: { workspaceId: 'workspace-1', woke: true } });
  });

  it('counts a snooze queued on an SSH host from when the agent asked', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 20, 17, 0));
    const updateWorkspace = vi.fn((id: string, updates: Record<string, unknown>) => ({
      id,
      ...updates,
    }));
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
      })
    );
    const snooze = (requestedAt: Date, until: string) =>
      service.execute(
        { terminalId: 'terminal-1', requestedAt: requestedAt.getTime() },
        { type: 'workspace.snooze', until }
      );

    await snooze(new Date(2026, 9, 20, 15, 30), '2h');
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      snoozedUntil: new Date(2026, 9, 20, 17, 30).getTime(),
      unread: undefined,
    });
    // A clock ahead of the desktop's counts from now.
    await snooze(new Date(2026, 9, 20, 18, 0), '1h');
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      snoozedUntil: new Date(2026, 9, 20, 18, 0).getTime(),
      unread: undefined,
    });
    await expect(snooze(new Date(2026, 9, 20, 14, 0), '30m')).rejects.toMatchObject({
      code: 'INVALID_SNOOZE_TIME',
    });
  });

  it('snoozes until the next notification, or a time if that comes first', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 20, 15, 30));
    const updateWorkspace = vi.fn((id: string, updates: Record<string, unknown>) => ({
      id,
      ...updates,
    }));
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.snooze', untilNotified: true }
      )
    ).resolves.toEqual({ snooze: { workspaceId: 'workspace-1', untilNotified: true } });
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      snoozedUntil: undefined,
      wakesOnNotification: true,
      unread: undefined,
    });

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'workspace.snooze', until: '2h', untilNotified: true }
      )
    ).resolves.toEqual({
      snooze: {
        workspaceId: 'workspace-1',
        until: new Date(2026, 9, 20, 17, 30).getTime(),
        untilText: expect.any(String),
        untilNotified: true,
      },
    });
    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      snoozedUntil: new Date(2026, 9, 20, 17, 30).getTime(),
      wakesOnNotification: true,
      unread: undefined,
    });

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.snooze' })
    ).rejects.toMatchObject({ code: 'INVALID_SNOOZE_TIME' });
  });

  it("keeps no turn of an agent's for its snooze until notified to wait out", async () => {
    const updateWorkspace = vi.fn((id: string, updates: Record<string, unknown>) => ({
      id,
      ...updates,
    }));
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-1',
          terminals: [{ id: 'terminal-1', agentActive: true }],
        }),
        updateWorkspace,
      })
    );

    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'workspace.snooze', untilNotified: true }
    );

    expect(updateWorkspace).toHaveBeenLastCalledWith('workspace-1', {
      snoozedUntil: undefined,
      wakesOnNotification: true,
      unread: undefined,
    });
  });

  it('wakes a workspace snoozed only until notified', async () => {
    const updateWorkspace = vi.fn((id: string, updates: Record<string, unknown>) => ({
      id,
      ...updates,
    }));
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1', wakesOnNotification: true }),
        updateWorkspace,
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.wake' })
    ).resolves.toEqual({ snooze: { workspaceId: 'workspace-1', woke: true } });
    expect(updateWorkspace).toHaveBeenLastCalledWith(
      'workspace-1',
      expect.objectContaining({ wakesOnNotification: undefined })
    );
  });

  it('refuses to snooze a workspace whose agent is waiting for input', async () => {
    const updateWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({
          id: 'workspace-1',
          attention: { kind: 'input-required', source: 'codex', updatedAt: 1 },
        }),
        updateWorkspace,
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.snooze', until: '2h' })
    ).rejects.toMatchObject({ code: 'WORKSPACE_NEEDS_ATTENTION', statusCode: 409 });
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  it('refuses a snooze it cannot read or that has already ended', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 20, 15, 30));
    const updateWorkspace = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
      })
    );
    const snooze = (until: string) =>
      service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.snooze', until });

    await expect(snooze('soon')).rejects.toMatchObject({
      code: 'INVALID_SNOOZE_TIME',
      statusCode: 400,
    });
    await expect(snooze('2026-10-19 09:00')).rejects.toMatchObject({
      code: 'INVALID_SNOOZE_TIME',
      message: expect.stringContaining('passed'),
    });
    for (const tooFar of ['999999999d', '366d', '2027-10-21 09:00']) {
      await expect(snooze(tooFar)).rejects.toMatchObject({
        code: 'INVALID_SNOOZE_TIME',
        message: expect.stringContaining('a year'),
      });
    }
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  describe('workspace.notify', () => {
    const workspace = { id: 'workspace-1', workingDirectory: '/repo' };

    it("shows the notification on the calling terminal's workspace, as `komla notify` does", async () => {
      const notify = vi.fn(async () => {});
      const service = new KomlaOperationService(
        createDependencies({
          findWorkspaceByTerminalId: (id) => (id === 'terminal-1' ? workspace : undefined),
          notify,
        })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1', cwd: '/repo/src' },
          {
            type: 'workspace.notify',
            title: 'CI failed',
            body: '3 tests failed.',
            kind: 'error',
            badge: 'CI',
            color: 'error',
            iconColor: 'foreground',
          }
        )
      ).resolves.toEqual({
        notification: { workspaceId: 'workspace-1', terminalId: 'terminal-1' },
      });
      expect(notify).toHaveBeenCalledWith(
        workspace,
        { terminalId: 'terminal-1', hasInvalidTerminalId: false },
        {
          cwd: '/repo/src',
          kind: 'error',
          source: 'agent',
          title: 'CI failed',
          body: '3 tests failed.',
          badge: 'CI',
          color: 'error',
          iconColor: 'foreground',
        }
      );
    });

    it("names no terminal, and stops no spinner, for a terminal that isn't the workspace's", async () => {
      const notify = vi.fn(async () => {});
      const service = new KomlaOperationService(
        createDependencies({
          // The terminal closed, so the workspace id the call also carries names the workspace.
          findWorkspaceByTerminalId: () => undefined,
          getWorkspace: (id) => (id === 'workspace-1' ? workspace : undefined),
          notify,
        })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-gone', workspaceId: 'workspace-1' },
          { type: 'workspace.notify', title: 'Done', kind: 'turn-complete' }
        )
      ).resolves.toEqual({ notification: { workspaceId: 'workspace-1' } });
      expect(notify).toHaveBeenCalledWith(
        workspace,
        { hasInvalidTerminalId: true },
        expect.objectContaining({ kind: 'turn-complete' })
      );
    });

    it('notifies a named workspace without naming the calling terminal', async () => {
      const notify = vi.fn(async () => {});
      const service = new KomlaOperationService(
        createDependencies({
          getWorkspace: (id) => (id === 'workspace-1' ? workspace : undefined),
          notify,
        })
      );

      await expect(
        service.execute(
          { workspaceId: 'workspace-1', targeted: true },
          { type: 'workspace.notify', title: 'Review ready', source: 'github-prs' }
        )
      ).resolves.toEqual({ notification: { workspaceId: 'workspace-1' } });
      expect(notify).toHaveBeenCalledWith(
        workspace,
        { hasInvalidTerminalId: false },
        {
          cwd: '/repo',
          kind: 'generic',
          source: 'github-prs',
          title: 'Review ready',
        }
      );
    });

    it('is refused while the user has turned the hooks endpoint off', async () => {
      const notify = vi.fn(async () => {});
      const service = new KomlaOperationService(
        createDependencies({
          getConfig: () => ({ disableNotificationEndpoint: true }),
          findWorkspaceByTerminalId: () => workspace,
          notify,
        })
      );

      await expect(
        service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.notify', title: 'x' })
      ).rejects.toMatchObject({ code: 'NOTIFICATIONS_DISABLED', statusCode: 403 });
      expect(notify).not.toHaveBeenCalled();
    });

    it('takes the notifications an integration sends, not agent lifecycle hooks', () => {
      expect(
        parseKomlaOperation({
          type: 'workspace.notify',
          title: ' Review ready ',
          icon: '<svg xmlns="http://www.w3.org/2000/svg"/>',
        })
      ).toMatchObject({
        title: 'Review ready',
        icon: expect.stringMatching(/^data:image\/svg\+xml;base64,/),
      });
      for (const invalid of [
        { type: 'workspace.notify' },
        { type: 'workspace.notify', title: '   ' },
        { type: 'workspace.notify', title: 'x', kind: 'activity' },
        { type: 'workspace.notify', title: 'x', kind: 'interrupted' },
        { type: 'workspace.notify', title: 'x', iconColor: 'blurple' },
        { type: 'workspace.notify', title: 'x', icon: 'not an image' },
        { type: 'workspace.notify', title: 'x', hookInput: { hook_event_name: 'Stop' } },
      ]) {
        expect(() => parseKomlaOperation(invalid), JSON.stringify(invalid)).toThrow(
          expect.objectContaining({ code: 'INVALID_OPERATION' })
        );
      }
    });
  });

  describe('workspace.trash', () => {
    function trashSetup() {
      const workspace: KomlaOperationWorkspace = {
        id: 'workspace-1',
        status: 'active',
        agentActive: true,
        terminals: [
          { id: 'terminal-1', agentActive: true },
          { id: 'terminal-2', agentActive: true },
          {
            id: 'terminal-3',
            attention: { kind: 'input-required', source: 'codex', updatedAt: 1 },
          },
        ],
      };
      const requestTrash = vi.fn().mockResolvedValue(undefined);
      const isAgentTurnActive = vi.fn(() => true);
      const watchAgentTurnEnd = vi.fn();
      const service = new KomlaOperationService(
        createDependencies({
          findWorkspaceByTerminalId: () => workspace,
          getWorkspace: () => workspace,
          isAgentTurnActive,
          watchAgentTurnEnd,
          requestTrash,
        })
      );
      return { workspace, service, requestTrash, isAgentTurnActive, watchAgentTurnEnd };
    }

    it('acknowledges SSH outbox delivery while a live retry waits for the actual move', async () => {
      const setup = trashSetup();
      let finish!: () => void;
      setup.requestTrash.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        })
      );
      const op = { type: 'workspace.trash' } as const;
      const context = { terminalId: 'terminal-1' };
      await expect(
        setup.service.execute({ ...context, requestedAt: Date.now() }, op)
      ).resolves.toEqual({ trash: { workspaceId: 'workspace-1', afterTurn: false } });
      const retry = setup.service.execute(context, op);
      expect(setup.requestTrash).toHaveBeenCalledOnce();
      finish();
      await expect(retry).resolves.toMatchObject({ trash: { trashed: true } });
    });

    it('shares one move without waiting for busy tabs', async () => {
      const setup = trashSetup();
      const trash = () =>
        setup.service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.trash' });
      const results = await Promise.all([trash(), trash()]);
      expect(results[0]).toEqual({
        trash: { workspaceId: 'workspace-1', afterTurn: false, trashed: true },
      });
      expect(results[1]).toEqual(results[0]);
      expect(setup.requestTrash).toHaveBeenCalledExactlyOnceWith('workspace-1');
      expect(setup.isAgentTurnActive).not.toHaveBeenCalled();
      expect(setup.watchAgentTurnEnd).not.toHaveBeenCalled();
    });

    it('includes trashed folders when only the calling directory identifies the workspace', async () => {
      const requestTrash = vi.fn();
      const service = new KomlaOperationService(
        createDependencies({
          resolveWorkspaceByCwd: (_cwd, _host, forTrash) => ({
            workspace: forTrash
              ? { id: 'child', status: 'trashed' }
              : { id: 'parent', status: 'active' },
          }),
          requestTrash,
        })
      );
      await expect(
        service.execute({ cwd: '/projects/app' }, { type: 'workspace.trash' })
      ).resolves.toEqual({
        trash: { workspaceId: 'child', afterTurn: false, trashed: true },
      });
      expect(requestTrash).not.toHaveBeenCalled();
    });

    it('succeeds without repeating cleanup if the workspace is already in the Trash', async () => {
      const setup = trashSetup();
      const trash = () =>
        setup.service.execute(
          { workspaceId: 'workspace-1', targeted: true },
          { type: 'workspace.trash' }
        );
      setup.requestTrash.mockRejectedValueOnce(new Error('Stop failed'));
      await expect(trash()).rejects.toThrow('Stop failed');
      await trash();
      setup.requestTrash.mockClear();
      setup.workspace.status = 'trashed';
      await expect(trash()).resolves.toEqual({
        trash: { workspaceId: 'workspace-1', afterTurn: false, trashed: true },
      });
      expect(setup.requestTrash).not.toHaveBeenCalled();
    });

    it('refuses when the user turned the capability off', async () => {
      const setup = trashSetup();
      const service = new KomlaOperationService(
        createDependencies({
          getConfig: () => ({ agentDisabledCapabilities: ['workspace.trash'] }),
          findWorkspaceByTerminalId: () => setup.workspace,
        })
      );

      await expect(
        service.execute({ terminalId: 'terminal-1' }, { type: 'workspace.trash' })
      ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED', statusCode: 403 });
    });
  });

  describe('workspace.link', () => {
    function linkSetup(others: Partial<KomlaOperationWorkspace>[] = []) {
      const workspaces = new Map<string, KomlaOperationWorkspace>(
        [
          { id: 'workspace-1' },
          { id: 'workspace-2' },
          { id: 'workspace-3' },
          { id: 'ssh-1', backend: { kind: 'ssh' as const, hostId: 'host-1' } },
          ...others,
        ].map((workspace) => [
          workspace.id!,
          {
            status: 'active' as const,
            workingDirectory: `/work/${workspace.id}`,
            backend: { kind: 'local' as const },
            ...workspace,
            id: workspace.id!,
          },
        ])
      );
      const link = (id: string, other: string) => {
        const workspace = workspaces.get(id);
        if (workspace)
          workspace.linkedWorkspaceIds = [
            ...new Set([...(workspace.linkedWorkspaceIds ?? []), other]),
          ];
      };
      const unlink = (id: string, other: string) => {
        const workspace = workspaces.get(id);
        if (workspace)
          workspace.linkedWorkspaceIds = workspace.linkedWorkspaceIds?.filter(
            (linked) => linked !== other
          );
      };
      const linkWorkspaces = vi.fn(async (originId: string, targetIds: string[]) => {
        for (const targetId of targetIds) {
          link(originId, targetId);
          link(targetId, originId);
        }
      });
      const unlinkWorkspace = vi.fn(async (originId: string, targetId: string) => {
        unlink(originId, targetId);
        unlink(targetId, originId);
      });
      const publish = vi.fn();
      const service = new KomlaOperationService(
        createDependencies({
          getWorkspace: (id) => workspaces.get(id),
          findWorkspaceByTerminalId: (id) =>
            id === 'terminal-ssh' ? workspaces.get('ssh-1') : workspaces.get('workspace-1'),
          linkWorkspaces,
          unlinkWorkspace,
          publish,
        })
      );
      return {
        service,
        linkWorkspaces,
        unlinkWorkspace,
        publish,
        run: (
          type: 'workspace.link' | 'workspace.unlink',
          workspaceIds: string[],
          terminalId = 'terminal-1'
        ) => service.execute({ terminalId }, { type, workspaceIds }),
      };
    }

    it('links the current workspace to others and has windows show it', async () => {
      const setup = linkSetup();

      await expect(
        setup.run('workspace.link', ['workspace-2', 'workspace-3', 'workspace-2'])
      ).resolves.toEqual({
        links: { workspaceId: 'workspace-1', linkedWorkspaceIds: ['workspace-2', 'workspace-3'] },
      });
      expect(setup.linkWorkspaces).toHaveBeenCalledExactlyOnceWith('workspace-1', [
        'workspace-2',
        'workspace-3',
      ]);
      expect(setup.publish).toHaveBeenCalledWith(IPC.WORKSPACES_CHANGED, undefined);
    });

    it('unlinks the workspaces it names, and keeps the rest', async () => {
      const setup = linkSetup();
      await setup.run('workspace.link', ['workspace-2', 'workspace-3']);

      // An SSH workspace linked on neither side is left alone.
      await expect(setup.run('workspace.unlink', ['workspace-2', 'ssh-1'])).resolves.toEqual({
        links: { workspaceId: 'workspace-1', linkedWorkspaceIds: ['workspace-3'] },
      });
      expect(setup.unlinkWorkspace).toHaveBeenCalledExactlyOnceWith('workspace-1', 'workspace-2');
    });

    it('unlinks a workspace that records the link on its side only', async () => {
      const setup = linkSetup([{ id: 'workspace-2', linkedWorkspaceIds: ['workspace-1'] }]);

      await setup.run('workspace.unlink', ['workspace-2']);

      expect(setup.unlinkWorkspace).toHaveBeenCalledExactlyOnceWith('workspace-1', 'workspace-2');
    });

    it('unlinks a local workspace linked on neither side, for symlinks left behind', async () => {
      const setup = linkSetup();

      await setup.run('workspace.unlink', ['workspace-2']);

      expect(setup.unlinkWorkspace).toHaveBeenCalledExactlyOnceWith('workspace-1', 'workspace-2');
    });

    it('unlinks a linked workspace that is gone', async () => {
      const setup = linkSetup([{ id: 'workspace-1', linkedWorkspaceIds: ['deleted'] }]);

      await setup.run('workspace.unlink', ['deleted']);

      expect(setup.unlinkWorkspace).toHaveBeenCalledExactlyOnceWith('workspace-1', 'deleted');
    });

    it.each([
      [['workspace-1'], 'INVALID_LINK', 400],
      [['missing'], 'WORKSPACE_NOT_FOUND', 404],
      [['trashed'], 'WORKSPACE_NOT_ACTIVE', 409],
      [['creating'], 'WORKSPACE_NOT_ACTIVE', 409],
      [['workspace-2', 'ssh-1'], 'WORKSPACE_LINK_UNSUPPORTED', 400],
      [['ssh-2'], 'WORKSPACE_LINK_UNSUPPORTED', 400],
    ])('refuses to link %j, linking none of them', async (ids, code, statusCode) => {
      const setup = linkSetup([
        { id: 'trashed', status: 'trashed' },
        { id: 'creating', provisioning: true },
        { id: 'ssh-2', backend: { kind: 'ssh', hostId: 'host-2' } },
      ]);
      const terminal = ids.includes('ssh-2') ? 'terminal-ssh' : 'terminal-1';

      await expect(setup.run('workspace.link', ids, terminal)).rejects.toMatchObject({
        code,
        statusCode,
      });
      expect(setup.linkWorkspaces).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', 'WORKSPACE_NOT_FOUND'],
      ['workspace-1', 'INVALID_LINK'],
    ])('refuses to unlink %s', async (id, code) => {
      // Even should the workspace record a link to itself.
      const setup = linkSetup([{ id: 'workspace-1', linkedWorkspaceIds: ['workspace-1'] }]);

      await expect(setup.run('workspace.unlink', [id])).rejects.toMatchObject({ code });
      expect(setup.unlinkWorkspace).not.toHaveBeenCalled();
    });

    it('reaches only workspaces on the SSH host it was called from', async () => {
      const setup = linkSetup([{ id: 'ssh-2', backend: { kind: 'ssh', hostId: 'host-1' } }]);
      const fromHost = (workspaceIds: string[]) =>
        setup.service.execute(
          { workspaceId: 'ssh-1', sshHostId: 'host-1' },
          { type: 'workspace.link', workspaceIds }
        );

      await expect(fromHost(['workspace-2'])).rejects.toMatchObject({
        code: 'WORKSPACE_NOT_FOUND',
      });
      await expect(fromHost(['ssh-2'])).resolves.toEqual({
        links: { workspaceId: 'ssh-1', linkedWorkspaceIds: ['ssh-2'] },
      });
    });

    it.each([
      ['Is the host reachable?', 'Is the host reachable? The workspace is linked to no others.'],
      ['', 'The workspace is linked to no others.'],
    ])('reads %j as a sentence before the links', async (reason, message) => {
      const setup = linkSetup();
      setup.linkWorkspaces.mockRejectedValueOnce(new Error(reason));

      await expect(setup.run('workspace.link', ['workspace-2'])).rejects.toMatchObject({ message });
    });

    it('says why linking failed and still has windows show what changed', async () => {
      const setup = linkSetup();
      const link = setup.linkWorkspaces.getMockImplementation()!;
      // As the service does, linking stops at the first workspace it can't link.
      setup.linkWorkspaces.mockImplementation(async (originId, targetIds) => {
        await link(originId, targetIds.slice(0, 1));
        throw new Error("EACCES: permission denied, symlink '/work/workspace-3'");
      });

      await expect(
        setup.run('workspace.link', ['workspace-2', 'workspace-3'])
      ).rejects.toMatchObject({
        code: 'WORKSPACE_LINK_FAILED',
        message:
          "EACCES: permission denied, symlink '/work/workspace-3'. The workspace is linked to workspace-2.",
        details: { workspaceId: 'workspace-1', linkedWorkspaceIds: ['workspace-2'] },
      });
      expect(setup.publish).toHaveBeenCalledWith(IPC.WORKSPACES_CHANGED, undefined);
    });

    it('is off when the user turned it off', async () => {
      const service = new KomlaOperationService(
        createDependencies({
          getConfig: () => ({ agentDisabledCapabilities: ['workspace.link'] }),
        })
      );

      await expect(
        service.execute({}, { type: 'workspace.unlink', workspaceIds: ['workspace-2'] })
      ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED' });
    });
  });

  describe('folder.open', () => {
    const open = (service: KomlaOperationService, context = {}, path = '/notes') =>
      service.execute(context, { type: 'folder.open', path });

    it("opens the folder in the calling workspace's window", async () => {
      const requestOpenFolder = vi.fn(() => true);
      const service = new KomlaOperationService(
        createDependencies({
          requestOpenFolder,
          findWorkspaceByTerminalId: () => ({ id: 'workspace-1', windowId: 'window-2' }),
        })
      );

      await expect(open(service, { terminalId: 'terminal-1' })).resolves.toEqual({
        folder: { path: resolve('/notes') },
      });
      expect(requestOpenFolder).toHaveBeenCalledExactlyOnceWith(resolve('/notes'), 'window-2');
    });

    it('opens it in any window from outside a workspace', async () => {
      const requestOpenFolder = vi.fn(() => true);
      const service = new KomlaOperationService(createDependencies({ requestOpenFolder }));

      await open(service);
      expect(requestOpenFolder).toHaveBeenCalledExactlyOnceWith(resolve('/notes'), undefined);
    });

    it.each([
      ['a folder on an SSH host', { sshHostId: 'ssh-1' }, '/notes', 'UNSUPPORTED_LOCATION', 400],
      ['a relative path', {}, 'notes', 'INVALID_PATH', 400],
    ])('refuses %s', async (_name, context, path, code, statusCode) => {
      const requestOpenFolder = vi.fn(() => true);
      const service = new KomlaOperationService(createDependencies({ requestOpenFolder }));

      await expect(open(service, context, path)).rejects.toMatchObject({ code, statusCode });
      expect(requestOpenFolder).not.toHaveBeenCalled();
    });

    it('says when the path is not a folder', async () => {
      const service = new KomlaOperationService(
        createDependencies({ requestOpenFolder: () => false })
      );

      await expect(open(service)).rejects.toMatchObject({
        code: 'FOLDER_NOT_FOUND',
        statusCode: 404,
      });
    });

    it('refuses when the user turned the capability off', async () => {
      const requestOpenFolder = vi.fn(() => true);
      const service = new KomlaOperationService(
        createDependencies({
          requestOpenFolder,
          getConfig: () => ({ agentDisabledCapabilities: ['folder.open'] }),
        })
      );

      await expect(open(service)).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED' });
      expect(requestOpenFolder).not.toHaveBeenCalled();
    });
  });

  describe('agent.launch scratch', () => {
    it('starts a Scratch workspace on an SSH host via --scratch or --project Scratch', async () => {
      const createWorkspace = vi.fn().mockResolvedValue({
        id: 'w-scratch',
        workingDirectory: 'ssh://ssh-hetzner/home/dev/.komla/scratch/swift-fox',
        backend: {
          kind: 'ssh',
          hostId: 'ssh-hetzner',
          remoteDirectory: '/home/dev/.komla/scratch/swift-fox',
          scratch: true,
        },
      });
      const service = new KomlaOperationService(
        createDependencies({
          listSshHosts: () => [{ id: 'ssh-hetzner', name: 'Hetzner' }],
          listProjects: () => [{ id: 'project-a', name: 'Project A', kind: 'git' }],
          createWorkspace,
        })
      );

      const viaFlag = await service.execute(
        { sshHostId: 'ssh-hetzner' },
        { type: 'agent.launch', destination: 'workspace', scratch: true, prompt: 'Try it' }
      );
      expect(viaFlag).toMatchObject({
        state: 'started',
        destination: {
          kind: 'workspace',
          workspaceId: 'w-scratch',
          path: 'ssh://ssh-hetzner/home/dev/.komla/scratch/swift-fox',
          host: 'Hetzner',
        },
      });
      expect(createWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mode: 'directory',
          scratch: true,
          environment: { kind: 'ssh', hostId: 'ssh-hetzner' },
          initialPrompt: 'Try it',
        })
      );
      expect(createWorkspace.mock.calls[0][0].projectId).toBeUndefined();

      await service.execute(
        { sshHostId: 'ssh-hetzner' },
        { type: 'agent.launch', destination: 'workspace', project: 'Scratch', prompt: 'Try again' }
      );
      expect(createWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mode: 'directory',
          scratch: true,
          environment: { kind: 'ssh', hostId: 'ssh-hetzner' },
          initialPrompt: 'Try again',
        })
      );
    });

    it('prefers a registered project named Scratch over a Scratch workspace for --project Scratch', async () => {
      const createWorkspace = vi.fn().mockResolvedValue({ id: 'w-1', branchName: 'main' });
      const scratchProject = { id: 'proj-scratch', name: 'Scratch', kind: 'git' as const };
      const service = new KomlaOperationService(
        createDependencies({
          listProjects: () => [scratchProject],
          getProject: (id) => (id === 'proj-scratch' ? scratchProject : undefined),
          createWorkspace,
        })
      );

      await service.execute(
        {},
        { type: 'agent.launch', destination: 'workspace', project: 'Scratch' }
      );
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'worktree', projectId: 'proj-scratch' })
      );
      expect(createWorkspace.mock.calls[0][0].scratch).toBeUndefined();
    });

    it('starts a Scratch workspace on an explicit --host or local computer', async () => {
      const createWorkspace = vi.fn().mockResolvedValue({ id: 'w-scratch' });
      const approveHostLaunch = vi.fn().mockResolvedValue('apply');
      const service = new KomlaOperationService(
        createDependencies({
          listSshHosts: () => [{ id: 'ssh-hetzner', name: 'Hetzner' }],
          createWorkspace,
          approveHostLaunch,
        })
      );

      // Local caller targeting an SSH host
      await service.execute(
        {},
        { type: 'agent.launch', destination: 'workspace', scratch: true, host: 'Hetzner' }
      );
      expect(createWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mode: 'directory',
          scratch: true,
          environment: { kind: 'ssh', hostId: 'ssh-hetzner' },
        })
      );

      // SSH host caller targeting local computer (requires host launch approval)
      await service.execute(
        { sshHostId: 'ssh-hetzner' },
        { type: 'agent.launch', destination: 'workspace', scratch: true, host: 'local' }
      );
      expect(approveHostLaunch).toHaveBeenCalledWith(
        expect.objectContaining({ scratch: true, target: 'this computer' }),
        expect.any(AbortSignal)
      );
      expect(createWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mode: 'directory',
          scratch: true,
          environment: { kind: 'local' },
        })
      );
    });

    it('starts a new Scratch workspace when launched from inside a Scratch workspace without --project', async () => {
      const createWorkspace = vi.fn().mockResolvedValue({ id: 'w-scratch-2' });
      const service = new KomlaOperationService(
        createDependencies({
          findWorkspaceByTerminalId: () => ({
            id: 'w-scratch-1',
            projectId: null,
            scratch: true,
            backend: { kind: 'ssh', hostId: 'ssh-hetzner', scratch: true },
          }),
          createWorkspace,
        })
      );

      await service.execute(
        { terminalId: 't-1', sshHostId: 'ssh-hetzner' },
        { type: 'agent.launch', destination: 'workspace', prompt: 'Next' }
      );
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'directory',
          scratch: true,
          environment: { kind: 'ssh', hostId: 'ssh-hetzner' },
        })
      );
    });

    it('drafts a Scratch workspace in New Workspace', async () => {
      const publish = vi.fn();
      const service = new KomlaOperationService(createDependencies({ publish }));

      const result = await service.execute(
        { sshHostId: 'ssh-hetzner' },
        {
          type: 'agent.launch',
          destination: 'workspace',
          scratch: true,
          draft: true,
          prompt: 'Explore',
        }
      );
      expect(result).toEqual({
        state: 'drafted',
        destination: { kind: 'draft', scratch: true },
      });
      expect(publish).toHaveBeenCalledWith(
        IPC.NEW_WORKSPACE_DRAFT,
        expect.objectContaining({ scratch: true, sshHostId: 'ssh-hetzner', prompt: 'Explore' })
      );
    });

    it('refuses invalid option combinations with Scratch and respects allowedProjectIds', async () => {
      const service = new KomlaOperationService(
        createDependencies({
          listProjects: () => [{ id: 'project-a', name: 'Project A', kind: 'git' }],
        })
      );

      await expect(
        service.execute({}, { type: 'agent.launch', destination: 'tab', scratch: true })
      ).rejects.toMatchObject({ code: 'INVALID_AGENT_DESTINATION_OPTIONS' });

      await expect(
        service.execute(
          {},
          { type: 'agent.launch', destination: 'workspace', scratch: true, project: 'Project A' }
        )
      ).rejects.toMatchObject({ code: 'INVALID_AGENT_DESTINATION_OPTIONS' });

      await expect(
        service.execute(
          {},
          { type: 'agent.launch', destination: 'workspace', scratch: true, branch: 'feat' }
        )
      ).rejects.toMatchObject({ code: 'INVALID_AGENT_DESTINATION_OPTIONS' });

      await expect(
        service.execute(
          {},
          { type: 'agent.launch', destination: 'workspace', project: 'Scratch', branch: 'feat' }
        )
      ).rejects.toMatchObject({ code: 'INVALID_AGENT_DESTINATION_OPTIONS' });

      await expect(
        service.execute(
          { allowedProjectIds: ['project-a'] },
          { type: 'agent.launch', destination: 'workspace', scratch: true }
        )
      ).rejects.toMatchObject({ code: 'PROJECT_NOT_ALLOWED' });

      await expect(
        service.execute(
          { allowedProjectIds: ['project-a'] },
          { type: 'agent.launch', destination: 'workspace', project: 'Scratch' }
        )
      ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });

      await expect(
        service.execute(
          { allowedProjectIds: ['project-a'] },
          { type: 'agent.launch', destination: 'workspace', scratch: true, draft: true }
        )
      ).rejects.toMatchObject({ code: 'PROJECT_NOT_ALLOWED' });

      await expect(
        service.execute(
          { allowedProjectIds: [] },
          { type: 'agent.launch', destination: 'workspace', scratch: true, draft: true }
        )
      ).rejects.toMatchObject({ code: 'PROJECT_NOT_ALLOWED' });
    });

    it('keeps local Scratch launches off an SSH Git workspace’s host and matches agent.presets placement', async () => {
      const sshGitWorkspace: KomlaOperationWorkspace = {
        id: 'ws-ssh-git',
        projectId: 'project-a',
        backend: { kind: 'ssh', hostId: 'ssh-hetzner' },
      };
      const sshScratchWorkspace: KomlaOperationWorkspace = {
        id: 'ws-ssh-scratch',
        scratch: true,
        backend: { kind: 'ssh', hostId: 'ssh-hetzner' },
      };
      const createWorkspace = vi.fn(async (params: CreateWorkspaceParams) => ({
        id: 'ws-created',
        scratch: true,
        backend:
          params.environment?.kind === 'ssh'
            ? { kind: 'ssh' as const, hostId: params.environment.hostId }
            : undefined,
      }));
      const publish = vi.fn();
      const service = new KomlaOperationService(
        createDependencies({
          listProjects: () => [{ id: 'project-a', name: 'Project A', kind: 'git' }],
          getProject: (id) =>
            id === 'project-a' ? { id: 'project-a', name: 'Project A', kind: 'git' } : undefined,
          listSshHosts: () => [{ id: 'ssh-hetzner', name: 'Hetzner', isolated: true }],
          isSshHostReady: () => true,
          getWorkspace: (id) =>
            id === sshGitWorkspace.id
              ? sshGitWorkspace
              : id === sshScratchWorkspace.id
                ? sshScratchWorkspace
                : undefined,
          createWorkspace,
          publish,
        })
      );

      // Local caller targeting an SSH Git workspace with --scratch launches locally (not on Hetzner).
      await service.execute(
        { workspaceId: sshGitWorkspace.id, targeted: true },
        { type: 'agent.launch', destination: 'workspace', scratch: true }
      );
      expect(createWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mode: 'directory',
          scratch: true,
          environment: { kind: 'local' },
        })
      );

      // Local caller drafting Scratch from an SSH Git workspace omits sshHostId.
      await service.execute(
        { workspaceId: sshGitWorkspace.id, targeted: true },
        { type: 'agent.launch', destination: 'workspace', project: 'Scratch', draft: true }
      );
      expect(publish).toHaveBeenLastCalledWith(
        IPC.NEW_WORKSPACE_DRAFT,
        expect.not.objectContaining({ sshHostId: 'ssh-hetzner' })
      );

      // Local caller drafting from an SSH Scratch workspace keeps sshHostId.
      await service.execute(
        { workspaceId: sshScratchWorkspace.id, targeted: true },
        { type: 'agent.launch', destination: 'workspace', draft: true }
      );
      expect(publish).toHaveBeenLastCalledWith(
        IPC.NEW_WORKSPACE_DRAFT,
        expect.objectContaining({ scratch: true, sshHostId: 'ssh-hetzner' })
      );

      // agent.presets matches launch placement: SSH Scratch workspace uses its SSH host;
      // --project Scratch from an SSH Git workspace on this computer uses local.
      const presetsFromSshScratch = await service.execute(
        { workspaceId: sshScratchWorkspace.id, targeted: true },
        { type: 'agent.presets', destination: 'workspace' }
      );
      expect(presetsFromSshScratch).toEqual(
        expect.objectContaining({ presets: expect.any(Array) })
      );

      const presetsForScratchProject = await service.execute(
        { workspaceId: sshGitWorkspace.id, targeted: true },
        { type: 'agent.presets', destination: 'workspace', project: 'Scratch' }
      );
      expect(presetsForScratchProject).toEqual(
        expect.objectContaining({ presets: expect.any(Array) })
      );
    });

    it('honors pinned SSH host, sshOnly, and passes scratch (not a fake project) to host approval', async () => {
      const createWorkspace = vi.fn(async (params: CreateWorkspaceParams) => ({
        id: 'ws-scratch-pinned',
        scratch: true,
        backend:
          params.environment?.kind === 'ssh'
            ? { kind: 'ssh' as const, hostId: params.environment.hostId }
            : undefined,
      }));
      const approveHostLaunch = vi.fn(async () => 'apply' as const);
      let ready = true;
      const service = new KomlaOperationService(
        createDependencies({
          getConfig: () => ({ agentLaunchDefaultSshHostId: 'ssh-hetzner' }),
          listSshHosts: () => [{ id: 'ssh-hetzner', name: 'Hetzner' }],
          isSshHostReady: () => ready,
          createWorkspace,
          approveHostLaunch,
        })
      );

      // Local Scratch launch uses the pinned SSH host when ready.
      await service.execute({}, { type: 'agent.launch', destination: 'workspace', scratch: true });
      expect(createWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mode: 'directory',
          scratch: true,
          environment: { kind: 'ssh', hostId: 'ssh-hetzner' },
        })
      );

      // Fails closed with SSH_HOST_NOT_READY when pinned host is not ready.
      ready = false;
      await expect(
        service.execute({}, { type: 'agent.launch', destination: 'workspace', scratch: true })
      ).rejects.toMatchObject({ code: 'SSH_HOST_NOT_READY' });

      // sshOnly rejects explicit local Scratch launch.
      ready = true;
      await expect(
        service.execute(
          { sshOnly: true },
          { type: 'agent.launch', destination: 'workspace', scratch: true, host: 'local' }
        )
      ).rejects.toMatchObject({ code: 'SSH_HOSTS_ONLY' });

      // Cross-host SSH Scratch launch passes scratch: true (and no synthetic project) to approval.
      await service.execute(
        { sshHostId: 'ssh-hetzner' },
        { type: 'agent.launch', destination: 'workspace', scratch: true, host: 'local' }
      );
      expect(approveHostLaunch).toHaveBeenCalledWith(
        expect.objectContaining({
          target: 'this computer',
          scratch: true,
        }),
        expect.any(AbortSignal)
      );
      expect(approveHostLaunch.mock.calls[0]?.[0]).not.toHaveProperty('project');
    });
  });

  it('sets and clears a status item for the calling workspace', async () => {
    const setStatusItem = vi.fn(() => true);
    const clearStatusItems = vi.fn(() => 1);
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        setStatusItem,
        clearStatusItems,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        {
          type: 'status.set',
          id: 'tests',
          text: '142/150 passing',
          tone: 'warning',
          color: 'warning',
          link: 'https://github.com/org/repo/pull/1',
          popoverMarkdown: '- 8 failing in auth',
        }
      )
    ).resolves.toEqual({
      status: {
        workspaceId: 'workspace-1',
        id: 'tests',
        text: '142/150 passing',
        tone: 'warning',
        color: 'warning',
        link: 'https://github.com/org/repo/pull/1',
        popoverMarkdown: '- 8 failing in auth',
      },
    });
    expect(setStatusItem).toHaveBeenCalledWith('workspace-1', 'tests', {
      text: '142/150 passing',
      tone: 'warning',
      color: 'warning',
      link: 'https://github.com/org/repo/pull/1',
      popoverMarkdown: '- 8 failing in auth',
    });

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'status.clear', id: 'tests' })
    ).resolves.toEqual({ status: { workspaceId: 'workspace-1', id: 'tests', cleared: 1 } });
    expect(clearStatusItems).toHaveBeenCalledWith('workspace-1', 'tests');
  });

  it('refreshes a status-items.json item for the calling workspace, saying how it went', async () => {
    const refreshStatusCommand = vi.fn(async (_workspaceId: string, id: string) =>
      id === 'ci'
        ? { content: { text: 'CI passing' } }
        : id === 'pr'
          ? { content: null, error: 'gh: not logged in' }
          : id === 'remote'
            ? ('unavailable' as const)
            : undefined
    );
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        refreshStatusCommand,
      })
    );
    const refresh = (id: string) =>
      service.execute({ terminalId: 'terminal-1' }, { type: 'status.refresh', id });

    await expect(refresh('ci')).resolves.toEqual({
      status: { workspaceId: 'workspace-1', id: 'ci', refreshed: true, text: 'CI passing' },
    });
    expect(refreshStatusCommand).toHaveBeenCalledWith('workspace-1', 'ci');
    await expect(refresh('pr')).resolves.toEqual({
      status: { workspaceId: 'workspace-1', id: 'pr', refreshed: true, error: 'gh: not logged in' },
    });
    await expect(refresh('tests')).rejects.toMatchObject({
      code: 'STATUS_ITEM_NOT_FOUND',
      statusCode: 404,
    });
    await expect(refresh('remote')).rejects.toMatchObject({
      code: 'WORKSPACE_UNAVAILABLE',
      message: expect.stringContaining("can't run commands right now"),
    });
  });

  it('refreshes status-items.json items while agents may not set status items', async () => {
    const refreshStatusCommand = vi.fn(async () => ({ content: { text: 'CI passing' } }));
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => ({ agentDisabledCapabilities: ['status.set'] }),
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        refreshStatusCommand,
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'status.refresh', id: 'ci' })
    ).resolves.toMatchObject({ status: { refreshed: true } });
  });

  it('colors parts of a status item by the terminal colors in its text or by segments', async () => {
    const setStatusItem = vi.fn(() => true);
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        setStatusItem,
      })
    );

    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'status.set', id: 'ci', text: '\u001b[32m\uf00c\u001b[0m CI' }
    );
    expect(setStatusItem).toHaveBeenLastCalledWith('workspace-1', 'ci', {
      text: '\uf00c CI',
      segments: [{ text: '\uf00c', color: 'success' }, { text: ' CI' }],
    });

    await service.execute(
      { terminalId: 'terminal-1' },
      {
        type: 'status.set',
        id: 'ci',
        segments: [{ text: '\uf071 2', color: 'warning', bold: true }, { text: ' lint' }],
      }
    );
    expect(setStatusItem).toHaveBeenLastCalledWith('workspace-1', 'ci', {
      text: '\uf071 2 lint',
      segments: [{ text: '\uf071 2', color: 'warning', bold: true }, { text: ' lint' }],
    });

    await service.execute(
      { terminalId: 'terminal-1' },
      {
        type: 'status.set',
        id: 'ci',
        style: 'pill',
        segments: [{ text: '\uf00c 4', color: 'success' }, { gap: true }, { text: '\uf00d 1' }],
      }
    );
    expect(setStatusItem).toHaveBeenLastCalledWith('workspace-1', 'ci', {
      text: '\uf00c 4 \uf00d 1',
      style: 'pill',
      segments: [{ text: '\uf00c 4', color: 'success' }, { gap: true }, { text: '\uf00d 1' }],
    });

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'status.set', id: 'ci' })
    ).rejects.toMatchObject({ code: 'INVALID_STATUS_TEXT', statusCode: 400 });
  });

  it('takes a pill style and gaps between segments, and nothing else of the kind', () => {
    expect(
      parseKomlaOperation({
        type: 'status.set',
        id: 'ci',
        style: 'pill',
        segments: [{ text: 'a' }, { gap: true }, { text: 'b' }],
      })
    ).toMatchObject({ style: 'pill', segments: [{ text: 'a' }, { gap: true }, { text: 'b' }] });
    // Space beside a gap, and a gap repeated, are counted as the bar shows them.
    expect(() =>
      parseKomlaOperation({
        type: 'status.set',
        id: 'ci',
        segments: [
          { text: `${'x'.repeat(30)} ` },
          { gap: true },
          { gap: true },
          { text: 'x'.repeat(29) },
        ],
      })
    ).not.toThrow();
    for (const invalid of [
      { type: 'status.set', id: 'ci', text: 'a', style: 'neon' },
      { type: 'status.set', id: 'ci', segments: [{ text: 'a' }, { gap: false }] },
      { type: 'status.set', id: 'ci', segments: [{ text: 'a' }, { gap: true, text: 'b' }] },
      { type: 'status.set', id: 'ci', segments: [{ gap: true }] },
      // A gap counts as a character of the text.
      {
        type: 'status.set',
        id: 'ci',
        segments: [{ text: 'x'.repeat(30) }, { gap: true }, { text: 'x'.repeat(30) }],
      },
    ]) {
      expect(() => parseKomlaOperation(invalid), JSON.stringify(invalid)).toThrow(
        expect.objectContaining({ code: 'INVALID_OPERATION' })
      );
    }
  });

  it('shows icons before the text or where segments put them', async () => {
    const setStatusItem = vi.fn(() => true);
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        setStatusItem,
      })
    );
    const svg = '<svg viewBox="0 0 1 1"/>';
    const svgUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

    await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'status.set', id: 'deploy', text: 'live', icon: svg, iconColor: 'foreground' }
    );
    expect(setStatusItem).toHaveBeenLastCalledWith('workspace-1', 'deploy', {
      text: 'live',
      segments: [{ icon: svgUrl, color: 'foreground' }, { text: ' ' }, { text: 'live' }],
    });

    await service.execute(
      { terminalId: 'terminal-1' },
      {
        type: 'status.set',
        id: 'deploy',
        segments: [{ text: 'live ' }, { icon: svg, color: 'success' }],
      }
    );
    expect(setStatusItem).toHaveBeenLastCalledWith('workspace-1', 'deploy', {
      text: 'live',
      segments: [{ text: 'live ' }, { icon: svgUrl, color: 'success' }],
    });

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'status.set', id: 'deploy', text: 'live', icon: 'https://example.com/a.svg' }
      )
    ).rejects.toMatchObject({ code: 'INVALID_STATUS_ICON', statusCode: 400 });

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        {
          type: 'status.set',
          id: 'deploy',
          icon: svg,
          segments: [...Array<{ icon: string }>(4).fill({ icon: svg }), { text: 'live' }],
        }
      )
    ).rejects.toMatchObject({ code: 'INVALID_STATUS_ICON', statusCode: 400 });
  });

  it('rejects a status item link that is not a web page', async () => {
    const setStatusItem = vi.fn(() => true);
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        setStatusItem,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'status.set', id: 'pr', text: 'PR', link: 'file:///etc/passwd' }
      )
    ).rejects.toMatchObject({ code: 'INVALID_STATUS_LINK' });
    expect(setStatusItem).not.toHaveBeenCalled();
  });

  it('sets an HTML popover in place of Markdown, but not both', async () => {
    const setStatusItem = vi.fn(() => true);
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        setStatusItem,
      })
    );
    const popover = '<style>b { color: var(--success) }</style><b>4/4</b>';

    const result = await service.execute(
      { terminalId: 'terminal-1' },
      { type: 'status.set', id: 'ci', text: 'CI', popover }
    );
    expect(setStatusItem).toHaveBeenCalledWith('workspace-1', 'ci', { text: 'CI', popover });
    // The caller has the page already.
    expect(result).toEqual({ status: { workspaceId: 'workspace-1', id: 'ci', text: 'CI' } });

    setStatusItem.mockClear();
    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'status.set', id: 'ci', text: 'CI', popover, popoverMarkdown: '**4/4**' }
      )
    ).rejects.toMatchObject({ code: 'INVALID_STATUS_POPOVER', statusCode: 400 });
    expect(setStatusItem).not.toHaveBeenCalled();
  });

  it('says how to make room when a workspace has too many status items', async () => {
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        setStatusItem: () => false,
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'status.set', id: 'x', text: 'x' })
    ).rejects.toMatchObject({ code: 'STATUS_ITEM_LIMIT', statusCode: 409 });
  });

  it('refuses status items when the capability is turned off', async () => {
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => ({ agentDisabledCapabilities: ['status.set'] }),
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'status.clear' })
    ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED' });
  });

  it('rejects preview URLs that are not web pages', async () => {
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        publish,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'preview.open', url: 'file:///etc/passwd' }
      )
    ).rejects.toMatchObject({ code: 'INVALID_PREVIEW_URL', statusCode: 400 });
    expect(publish).not.toHaveBeenCalled();
  });

  it("offers the page in the workspace's window, without opening or saving it", async () => {
    const updateWorkspace = vi.fn();
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
        updateWorkspace,
        publish,
      })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'preview.open', url: 'http://127.0.0.1:3000' }
      )
    ).resolves.toEqual({
      preview: { workspaceId: 'workspace-1', url: 'http://127.0.0.1:3000', opened: false },
    });
    expect(publish).toHaveBeenLastCalledWith('workspace:open-dev-preview', {
      workspaceId: 'workspace-1',
      url: 'http://127.0.0.1:3000',
      urlExecutionLocation: 'workspace',
      offer: true,
    });
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  it("opens the page in Komla's browser when asked to", async () => {
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({ findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }), publish })
    );

    await expect(
      service.execute(
        { terminalId: 'terminal-1' },
        { type: 'preview.open', url: 'http://127.0.0.1:3000', open: true }
      )
    ).resolves.toEqual({
      preview: { workspaceId: 'workspace-1', url: 'http://127.0.0.1:3000', opened: true },
    });
    expect(publish).toHaveBeenLastCalledWith('workspace:open-dev-preview', {
      workspaceId: 'workspace-1',
      url: 'http://127.0.0.1:3000',
      urlExecutionLocation: 'workspace',
    });

    await service.execute({ terminalId: 'terminal-1' }, { type: 'preview.open', open: true });

    expect(publish).toHaveBeenLastCalledWith('workspace:open-dev-preview', {
      workspaceId: 'workspace-1',
    });
  });

  it("refuses to offer Komla's browser without a page to offer", async () => {
    const publish = vi.fn();
    const service = new KomlaOperationService(
      createDependencies({ findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }), publish })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'preview.open' })
    ).rejects.toMatchObject({ code: 'PREVIEW_URL_REQUIRED', statusCode: 400 });
    expect(publish).not.toHaveBeenCalled();
  });

  describe('desktop.open', () => {
    const sshWorkspace = { id: 'workspace-1', backend: { kind: 'ssh' as const, hostId: 'host-1' } };
    const viewerUrl = 'http://127.0.0.1:6081/vnc.html?autoconnect=1&password=pa55word';
    /** Dependencies whose workspace updates succeed, as saving a desktop needs. */
    const desktopDependencies = (overrides: Partial<KomlaOperationDependencies> = {}) =>
      createDependencies({ updateWorkspace: vi.fn((id: string) => ({ id })), ...overrides });

    it('lists the desktop without opening it, and has the window say it started', async () => {
      const updated = { id: 'workspace-1' };
      const updateWorkspace = vi.fn().mockReturnValue(updated);
      const publish = vi.fn();
      const openInVncApp = vi.fn();
      const service = new KomlaOperationService(
        desktopDependencies({
          findWorkspaceByTerminalId: () => ({
            ...sshWorkspace,
            virtualDesktops: [
              { vncPort: 5903, app: 'gedit', shownAt: 1 },
              { vncPort: 5901, shownAt: 2 },
            ],
          }),
          getVncAppName: () => 'Screen Sharing',
          openInVncApp,
          updateWorkspace,
          publish,
        })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          {
            type: 'desktop.open',
            vncPort: 5901,
            url: viewerUrl,
            vncPassword: 'pa55word',
            vncPorts: [5901, 5903],
            app: 'xterm',
          }
        )
      ).resolves.toEqual({ desktop: { workspaceId: 'workspace-1', vncApp: 'Screen Sharing' } });

      const desktop = {
        vncPort: 5901,
        shownAt: expect.any(Number),
        vncPassword: 'pa55word',
        url: viewerUrl,
        app: 'xterm',
        vncApp: 'Screen Sharing',
      };
      expect(updateWorkspace).toHaveBeenCalledWith('workspace-1', {
        virtualDesktops: [desktop, { vncPort: 5903, app: 'gedit', shownAt: 1 }],
      });
      expect(publish).toHaveBeenCalledWith('workspace:updated', updated);
      expect(publish).toHaveBeenCalledWith('virtual-desktop:started', {
        workspaceId: 'workspace-1',
        desktop,
      });
      expect(publish).not.toHaveBeenCalledWith('workspace:open-dev-preview', expect.anything());
      expect(openInVncApp).not.toHaveBeenCalled();
    });

    it('lists a desktop it can show only in the VNC app, as on a host without noVNC', async () => {
      const publish = vi.fn();
      const service = new KomlaOperationService(
        desktopDependencies({
          findWorkspaceByTerminalId: () => sshWorkspace,
          getVncAppName: () => 'Screen Sharing',
          publish,
        })
      );

      await expect(
        service.execute({ terminalId: 'terminal-1' }, { type: 'desktop.open', vncPort: 5901 })
      ).resolves.toEqual({ desktop: { workspaceId: 'workspace-1', vncApp: 'Screen Sharing' } });
      expect(publish).toHaveBeenCalledWith('virtual-desktop:started', expect.anything());
    });

    it('opens the desktop in the VNC app right away for --app', async () => {
      const openInVncApp = vi.fn().mockResolvedValue(undefined);
      const publish = vi.fn();
      const updateWorkspace = vi.fn((id: string) => ({ id }));
      const service = new KomlaOperationService(
        desktopDependencies({
          findWorkspaceByTerminalId: () => sshWorkspace,
          getVncAppName: () => 'Screen Sharing',
          openInVncApp,
          publish,
          updateWorkspace,
        })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          {
            type: 'desktop.open',
            vncPort: 5901,
            url: viewerUrl,
            vncPassword: 'pa55word',
            vncPorts: [5901, 5903],
            viewer: 'vnc-app',
          }
        )
      ).resolves.toEqual({
        desktop: { workspaceId: 'workspace-1', viewer: 'vnc-app', vncApp: 'Screen Sharing' },
      });
      expect(openInVncApp).toHaveBeenCalledWith(sshWorkspace, 5901, 'pa55word', [5901, 5903]);
      expect(updateWorkspace).toHaveBeenCalledWith('workspace-1', {
        virtualDesktops: [expect.objectContaining({ vncPort: 5901, vncApp: 'Screen Sharing' })],
      });
      expect(publish).not.toHaveBeenCalledWith('virtual-desktop:started', expect.anything());
    });

    it('holds --app until a window shows the workspace, instead of opening the VNC app', async () => {
      const openInVncApp = vi.fn();
      const publish = vi.fn();
      const service = new KomlaOperationService(
        desktopDependencies({
          findWorkspaceByTerminalId: () => sshWorkspace,
          getVncAppName: () => 'Screen Sharing',
          isWorkspaceShown: () => false,
          openInVncApp,
          publish,
        })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'desktop.open', vncPort: 5901, url: viewerUrl, viewer: 'vnc-app' }
        )
      ).resolves.toEqual({
        desktop: {
          workspaceId: 'workspace-1',
          viewer: 'vnc-app',
          vncApp: 'Screen Sharing',
          opensWhenShown: true,
        },
      });
      expect(openInVncApp).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalledWith('virtual-desktop:started', {
        workspaceId: 'workspace-1',
        desktop: expect.objectContaining({ vncPort: 5901, vncApp: 'Screen Sharing' }),
        opensIn: 'vnc-app',
      });
    });

    it("opens the desktop in Komla's browser right away for --browser", async () => {
      const publish = vi.fn();
      const openInVncApp = vi.fn();
      const service = new KomlaOperationService(
        desktopDependencies({
          findWorkspaceByTerminalId: () => sshWorkspace,
          getVncAppName: () => 'Screen Sharing',
          openInVncApp,
          publish,
        })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'desktop.open', vncPort: 5901, url: viewerUrl, viewer: 'preview' }
        )
      ).resolves.toEqual({
        desktop: { workspaceId: 'workspace-1', viewer: 'preview', vncApp: 'Screen Sharing' },
      });
      expect(publish).toHaveBeenCalledWith('workspace:open-dev-preview', {
        workspaceId: 'workspace-1',
        url: viewerUrl,
        urlExecutionLocation: 'workspace',
      });
      expect(publish).not.toHaveBeenCalledWith('virtual-desktop:started', expect.anything());
      expect(openInVncApp).not.toHaveBeenCalled();
    });

    it("opens the desktop in Komla's browser for --app where this computer has no VNC app", async () => {
      const publish = vi.fn();
      const service = new KomlaOperationService(
        desktopDependencies({ findWorkspaceByTerminalId: () => sshWorkspace, publish })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'desktop.open', vncPort: 5901, url: viewerUrl, viewer: 'vnc-app' }
        )
      ).resolves.toEqual({ desktop: { workspaceId: 'workspace-1', viewer: 'preview' } });
      expect(publish).toHaveBeenCalledWith(
        'workspace:open-dev-preview',
        expect.objectContaining({ url: viewerUrl })
      );
    });

    it.each([
      ['for --app', 'vnc-app' as const, 'no app that opens vnc:// links'],
      ['without a flag', undefined, 'Install novnc and websockify'],
    ])(
      'explains what is missing when neither viewer can show the desktop, %s',
      async (_case, viewer, message) => {
        const updateWorkspace = vi.fn((id: string) => ({ id }));
        const service = new KomlaOperationService(
          desktopDependencies({ findWorkspaceByTerminalId: () => sshWorkspace, updateWorkspace })
        );

        await expect(
          service.execute(
            { terminalId: 'terminal-1' },
            { type: 'desktop.open', vncPort: 5901, ...(viewer ? { viewer } : {}) }
          )
        ).rejects.toMatchObject({
          code: 'DESKTOP_VIEWER_UNAVAILABLE',
          message: expect.stringContaining(message),
        });
        expect(updateWorkspace).not.toHaveBeenCalled();
      }
    );

    it('explains what to install for --browser on a host without noVNC', async () => {
      const service = new KomlaOperationService(
        desktopDependencies({
          findWorkspaceByTerminalId: () => sshWorkspace,
          getVncAppName: () => 'Screen Sharing',
        })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'desktop.open', vncPort: 5901, viewer: 'preview' }
        )
      ).rejects.toMatchObject({
        code: 'DESKTOP_VIEWER_UNAVAILABLE',
        message: expect.stringContaining('or use --app to show it in Screen Sharing'),
      });
    });

    it('keeps the desktop listed when the VNC app fails to open', async () => {
      const updateWorkspace = vi.fn((id: string) => ({ id }));
      const service = new KomlaOperationService(
        desktopDependencies({
          findWorkspaceByTerminalId: () => sshWorkspace,
          getVncAppName: () => 'Screen Sharing',
          openInVncApp: vi.fn().mockRejectedValue(new Error('no route')),
          updateWorkspace,
        })
      );

      await expect(
        service.execute(
          { terminalId: 'terminal-1' },
          { type: 'desktop.open', vncPort: 5901, viewer: 'vnc-app' }
        )
      ).rejects.toMatchObject({ code: 'DESKTOP_VIEWER_FAILED' });
      expect(updateWorkspace).toHaveBeenCalledWith('workspace-1', {
        virtualDesktops: [expect.objectContaining({ vncPort: 5901 })],
      });
    });

    it('forgets the desktops that stopped on that host, in every workspace there', async () => {
      const updateWorkspace = vi.fn((id: string) => ({ id }));
      const service = new KomlaOperationService(
        desktopDependencies({
          findWorkspaceByTerminalId: () => sshWorkspace,
          listWorkspaces: () => [
            sshWorkspace,
            // Its display now serves the new desktop.
            {
              id: 'same-host',
              backend: { kind: 'ssh', hostId: 'host-1' },
              virtualDesktops: [
                { vncPort: 5902, shownAt: 1 },
                { vncPort: 5903, shownAt: 1 },
                { vncPort: 5904, shownAt: 1 },
              ],
            },
            {
              id: 'other-host',
              backend: { kind: 'ssh', hostId: 'host-2' },
              virtualDesktops: [{ vncPort: 5902, shownAt: 1 }],
            },
            {
              id: 'local',
              backend: { kind: 'local' },
              virtualDesktops: [{ vncPort: 5902, shownAt: 1 }],
            },
          ],
          updateWorkspace,
        })
      );

      await service.execute(
        { terminalId: 'terminal-1' },
        { type: 'desktop.open', vncPort: 5902, url: viewerUrl, vncPorts: [5902, 5903] }
      );

      expect(updateWorkspace).toHaveBeenCalledWith('same-host', {
        virtualDesktops: [{ vncPort: 5903, shownAt: 1 }],
      });
      expect(updateWorkspace).toHaveBeenCalledWith('workspace-1', {
        virtualDesktops: [{ vncPort: 5902, shownAt: expect.any(Number), url: viewerUrl }],
      });
      expect(updateWorkspace).toHaveBeenCalledTimes(2);
    });
  });

  it('rejects disabled agent capabilities independently of MCP transport', async () => {
    const service = new KomlaOperationService(
      createDependencies({
        getConfig: () => ({ agentDisabledCapabilities: ['agent.launch.tab'] }),
        findWorkspaceByTerminalId: () => ({ id: 'workspace-1' }),
      })
    );

    await expect(
      service.execute({ terminalId: 'terminal-1' }, { type: 'agent.launch', destination: 'tab' })
    ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED', statusCode: 403 });
  });

  it('rejects workspace-only options for tab launches', async () => {
    const service = new KomlaOperationService(createDependencies());

    await expect(
      service.execute(
        { workspaceId: 'workspace-1' },
        { type: 'agent.launch', destination: 'tab', branch: 'not-valid-for-a-tab' }
      )
    ).rejects.toMatchObject({ code: 'INVALID_AGENT_DESTINATION_OPTIONS', statusCode: 400 });
    await expect(
      service.execute(
        { workspaceId: 'workspace-1' },
        { type: 'agent.launch', destination: 'tab', fromCurrentBranch: true }
      )
    ).rejects.toMatchObject({ code: 'INVALID_AGENT_DESTINATION_OPTIONS', statusCode: 400 });
  });

  it('includes inactive non-launchable presets only when requested', async () => {
    const service = new KomlaOperationService(
      createDependencies({
        listPresets: () => [
          {
            id: 'shell',
            name: 'Shell Only',
            openCommand: '',
            continueCommand: '',
            promptCommand: '',
            launchModes: [],
            isBuiltin: true,
          },
        ],
      })
    );

    await expect(service.execute({}, { type: 'agent.presets' })).resolves.toEqual({ presets: [] });
    await expect(
      service.execute({}, { type: 'agent.presets', includeInactive: true })
    ).resolves.toEqual({
      presets: [
        {
          id: 'shell',
          name: 'Shell Only',
          active: false,
          launchable: false,
          unavailableReason: 'This preset does not define an agent command.',
          environment: { kind: 'local' },
          modes: [],
        },
      ],
    });
  });
});

describe('KomlaOperationService terminals', () => {
  function workspaceWith(terminals: NonNullable<KomlaOperationWorkspace['terminals']>) {
    return { id: 'workspace-1', terminals } satisfies KomlaOperationWorkspace;
  }

  function serviceFor(
    workspace: KomlaOperationWorkspace,
    overrides: Partial<KomlaOperationDependencies> = {}
  ) {
    return new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        getWorkspace: () => workspace,
        ...overrides,
      })
    );
  }

  it('asks before scheduling input outside the calling conversation and honors a refusal', async () => {
    const approveTerminalSend = vi.fn(async () => 'cancel' as const);
    const service = serviceFor(workspaceWith([{ id: 'lead' }, { id: 'peer' }]), {
      approveTerminalSend,
    });
    await expect(
      service.execute(
        { terminalId: 'lead' },
        {
          type: 'terminal.schedule',
          terminal: 'peer',
          shell: true,
          request: { action: 'create', text: 'check', intervalMs: 60000 },
        }
      )
    ).rejects.toMatchObject({ code: 'TERMINAL_SEND_DECLINED' });
    expect(approveTerminalSend).toHaveBeenCalledWith(
      expect.objectContaining({
        allowAlways: false,
        text: 'check',
        schedule: expect.stringContaining('shell'),
      }),
      expect.anything()
    );
  });
  it('allows one-time reminders independently of recurring permission', async () => {
    const service = serviceFor(workspaceWith([{ id: 'lead' }]), {
      getConfig: () => ({ disableRecurringReminders: true }),
      bindReminder: () => ({ state: () => 'ready', send: async () => 'sent' }),
    });
    const op = { type: 'terminal.schedule', thread: 't' } as const;
    await expect(
      service.execute(
        { terminalId: 'lead' },
        { ...op, request: { action: 'create', text: 'test', intervalMs: 60000 } }
      )
    ).rejects.toMatchObject({ code: 'REMINDER_DISABLED' });
    const result = await service.execute(
      { terminalId: 'lead' },
      { ...op, request: { action: 'create', text: 'test', delayMs: 60000 } }
    );
    await service.execute(
      { terminalId: 'lead' },
      { ...op, request: { action: 'delete', id: result.reminders[0].id } }
    );
  });

  it.each(['deliver', 'cancel', 'expire', 'reset', 'busy', 'ended', 'question'])(
    'one-time Codex reminder: %s',
    async (scenario) => {
      vi.useFakeTimers();
      try {
        const send = vi.fn(async () => 'sent' as const);
        const workspace = workspaceWith([{ id: 'lead' }]);
        let reset: (id: string) => void = () => {};
        let state: 'busy' | 'ended' | 'ready' = 'busy';
        const service = serviceFor(workspace, {
          bindReminder: (id, thread) =>
            id === 'lead' && thread === 'thread' ? { state: () => state, send } : undefined,
          onTerminalReset: (listener) => {
            reset = listener;
            return () => {};
          },
        });
        const context = { terminalId: 'lead' };
        const operation = { type: 'terminal.schedule', thread: 'thread' } as const;
        const create = {
          ...operation,
          request: { action: 'create', delayMs: 60000, graceMs: 60000, text: 'check CI' },
        } as const;
        await expect(
          service.execute(context, { ...create, thread: 'wrong' })
        ).rejects.toMatchObject({ code: 'REMINDER_CONTEXT' });
        const { reminders } = await service.execute(context, create);
        expect(reminders).toHaveLength(1);
        if (scenario === 'cancel')
          await service.execute(context, {
            ...operation,
            request: { action: 'delete', id: reminders[0].id },
          });
        if (scenario === 'reset') reset('lead');
        if (scenario === 'question')
          workspace.terminals[0].attention = {
            kind: 'input-required',
            source: 'codex',
            updatedAt: 1,
          };
        state =
          scenario === 'ended'
            ? 'ended'
            : scenario === 'expire' || scenario === 'busy'
              ? 'busy'
              : 'ready';
        await vi.advanceTimersByTimeAsync(59999);
        expect(send).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        if (scenario === 'busy') {
          expect(send).not.toHaveBeenCalled();
          state = 'ready';
        }
        await vi.advanceTimersByTimeAsync(120000);
        expect(send).toHaveBeenCalledTimes(['deliver', 'busy'].includes(scenario) ? 1 : 0);
        await expect(
          service.execute(context, { ...operation, request: { action: 'list' } })
        ).resolves.toMatchObject({ reminders: [] });
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('lists the workspace’s terminals with what each agent is doing', async () => {
    const service = serviceFor(
      workspaceWith([
        { id: 'lead', name: 'Claude' },
        { id: 'review', name: 'Codex', agentActive: true },
        {
          id: 'fix',
          name: 'Pi',
          attention: {
            kind: 'input-required',
            source: 'pi',
            updatedAt: 1,
            message: 'approve Bash',
          },
        },
      ])
    );

    await expect(
      service.execute({ terminalId: 'lead' }, { type: 'terminal.list' })
    ).resolves.toEqual({
      terminals: [
        { id: 'lead', name: 'Claude', state: 'idle', current: true },
        { id: 'review', name: 'Codex', state: 'working' },
        { id: 'fix', name: 'Pi', state: 'blocked', message: 'approve Bash' },
      ],
    });
  });

  it('reads a terminal named by its tab, and refuses a name two tabs share', async () => {
    const readTerminalText = vi.fn(async () => ({
      text: 'screen',
      bracketedPaste: false,
    }));
    const service = serviceFor(
      workspaceWith([
        { id: 'lead', name: 'Claude' },
        { id: 'a', name: 'Shell' },
        { id: 'b', name: 'Shell' },
        { id: 'review', name: 'Codex' },
      ]),
      { readTerminalText }
    );

    await expect(
      service.execute({ terminalId: 'lead' }, { type: 'terminal.read', terminal: 'codex' })
    ).resolves.toEqual({
      terminal: { id: 'review', name: 'Codex', state: 'idle' },
      text: 'screen',
    });
    expect(readTerminalText).toHaveBeenCalledWith('review', 50);
    await expect(
      service.execute({ terminalId: 'lead' }, { type: 'terminal.read', terminal: 'Shell' })
    ).rejects.toMatchObject({
      code: 'TERMINAL_AMBIGUOUS',
      message: expect.stringContaining('(a, b)'),
      details: { candidates: ['a', 'b'] },
    });
    await expect(
      service.execute({ terminalId: 'lead' }, { type: 'terminal.read', terminal: 'elsewhere' })
    ).rejects.toMatchObject({ code: 'TERMINAL_NOT_FOUND', statusCode: 404 });
  });

  it('types a message as a paste when the agent asked for one', async () => {
    const submitToTerminal = vi.fn(async () => {});
    const service = serviceFor(
      workspaceWith([
        { id: 'lead', name: 'Claude' },
        { id: 'review', name: 'Codex' },
      ]),
      {
        readTerminalText: vi.fn(async () => ({
          text: '>',
          bracketedPaste: true,
        })),
        submitToTerminal,
      }
    );

    await expect(
      service.execute(
        { terminalId: 'lead' },
        {
          type: 'terminal.send',
          terminal: 'review',
          text: 'Check\nthe error path',
        }
      )
    ).resolves.toMatchObject({ sent: true, terminal: { id: 'review' } });
    expect(submitToTerminal).toHaveBeenCalledWith('review', 'Check\nthe error path', true);
  });

  it('types only lines and tabs, so the text can’t end the paste and press keys', async () => {
    const submitToTerminal = vi.fn(async () => {});
    const service = serviceFor(
      workspaceWith([
        { id: 'lead', name: 'Claude' },
        { id: 'review', name: 'Codex' },
      ]),
      {
        readTerminalText: vi.fn(async () => ({ text: '>', bracketedPaste: true })),
        submitToTerminal,
      }
    );

    await service.execute(
      { terminalId: 'lead' },
      { type: 'terminal.send', terminal: 'review', text: 'a\x1b[201~y\r\n\tb\x03\n\n' }
    );

    expect(submitToTerminal).toHaveBeenCalledWith('review', 'a[201~y\n\tb', true);
    await expect(
      service.execute(
        { terminalId: 'lead' },
        { type: 'terminal.send', terminal: 'review', text: '\x1b\x03' }
      )
    ).rejects.toMatchObject({ code: 'EMPTY_MESSAGE' });
    expect(submitToTerminal).toHaveBeenCalledOnce();
  });

  it('won’t answer an agent waiting for the user unless forced', async () => {
    const submitToTerminal = vi.fn(async () => {});
    const service = serviceFor(
      workspaceWith([
        { id: 'lead', name: 'Claude' },
        {
          id: 'review',
          name: 'Codex',
          attention: {
            kind: 'input-required',
            source: 'codex',
            updatedAt: 1,
            message: 'Run rm -rf?',
          },
        },
      ]),
      { submitToTerminal }
    );
    const send = {
      type: 'terminal.send' as const,
      terminal: 'review',
      text: 'yes',
    };

    await expect(service.execute({ terminalId: 'lead' }, send)).rejects.toMatchObject({
      code: 'TERMINAL_BLOCKED',
      statusCode: 409,
      message: expect.stringContaining('Run rm -rf?'),
    });
    expect(submitToTerminal).not.toHaveBeenCalled();
    await service.execute({ terminalId: 'lead' }, { ...send, force: true });
    expect(submitToTerminal).toHaveBeenCalledOnce();
  });

  describe('approving a message before it is typed', () => {
    const lead = { id: 'lead', name: 'Claude' };
    const send = { type: 'terminal.send' as const, terminal: 'review', text: 'rm -rf build' };

    function approvingService(
      decisions: Array<'apply' | 'always' | 'cancel' | 'unanswered'>,
      terminals: NonNullable<KomlaOperationWorkspace['terminals']> = [
        lead,
        { id: 'review', name: 'Codex' },
      ]
    ) {
      const submitToTerminal = vi.fn(async () => {});
      const approveTerminalSend = vi.fn(async () => decisions.shift() ?? 'cancel');
      const allowTerminalSendAlways = vi.fn();
      const service = serviceFor(workspaceWith(terminals), {
        submitToTerminal,
        approveTerminalSend,
        allowTerminalSendAlways,
      });
      return { service, submitToTerminal, approveTerminalSend, allowTerminalSendAlways };
    }

    it('asks the user first, naming the sender, the terminal and the text', async () => {
      const { service, submitToTerminal, approveTerminalSend } = approvingService(['apply']);

      await service.execute({ terminalId: 'lead' }, send);

      expect(approveTerminalSend).toHaveBeenCalledWith(
        {
          workspaceId: 'workspace-1',
          callerTerminalId: 'lead',
          callerWorkspaceId: 'workspace-1',
          terminal: { id: 'review', name: 'Codex', state: 'idle' },
          text: 'rm -rf build',
          forced: false,
          allowAlways: true,
        },
        expect.any(AbortSignal)
      );
      expect(submitToTerminal).toHaveBeenCalledOnce();
    });

    it('types nothing when the user declines, and says so', async () => {
      const { service, submitToTerminal } = approvingService(['cancel']);

      await expect(service.execute({ terminalId: 'lead' }, send)).rejects.toMatchObject({
        code: 'TERMINAL_SEND_DECLINED',
        statusCode: 403,
      });
      expect(submitToTerminal).not.toHaveBeenCalled();
    });

    it('types nothing when the prompt ends unanswered', async () => {
      const { service, submitToTerminal } = approvingService(['unanswered']);

      await expect(service.execute({ terminalId: 'lead' }, send)).rejects.toMatchObject({
        code: 'TERMINAL_SEND_UNAPPROVED',
        statusCode: 403,
      });
      expect(submitToTerminal).not.toHaveBeenCalled();
    });

    it('types nothing once the user turned `komla send` off while the prompt was open', async () => {
      let config = {};
      const submitToTerminal = vi.fn(async () => {});
      const allowTerminalSendAlways = vi.fn();
      const service = serviceFor(workspaceWith([lead, { id: 'review', name: 'Codex' }]), {
        getConfig: () => config,
        submitToTerminal,
        allowTerminalSendAlways,
        approveTerminalSend: vi.fn(async () => {
          config = { agentDisabledCapabilities: ['terminal.send'] };
          return 'always' as const;
        }),
      });

      await expect(service.execute({ terminalId: 'lead' }, send)).rejects.toMatchObject({
        code: 'CAPABILITY_DISABLED',
        statusCode: 403,
      });
      expect(submitToTerminal).not.toHaveBeenCalled();
      expect(allowTerminalSendAlways).not.toHaveBeenCalled();
    });

    it('asks once per sender and terminal, then lets later messages through', async () => {
      const { service, submitToTerminal, approveTerminalSend } = approvingService(['apply']);

      await service.execute({ terminalId: 'lead' }, send);
      await service.execute({ terminalId: 'lead' }, { ...send, text: 'again' });

      expect(approveTerminalSend).toHaveBeenCalledOnce();
      expect(submitToTerminal).toHaveBeenCalledTimes(2);
    });

    it('does not remember a declined message', async () => {
      const { service, approveTerminalSend } = approvingService(['cancel', 'apply']);

      await expect(service.execute({ terminalId: 'lead' }, send)).rejects.toMatchObject({
        code: 'TERMINAL_SEND_DECLINED',
      });
      await service.execute({ terminalId: 'lead' }, send);

      expect(approveTerminalSend).toHaveBeenCalledTimes(2);
    });

    it('asks again for another terminal, and for another sender', async () => {
      const { service, approveTerminalSend } = approvingService(
        ['apply', 'apply', 'apply'],
        [lead, { id: 'review', name: 'Codex' }, { id: 'fix', name: 'Pi' }, { id: 'other' }]
      );

      await service.execute({ terminalId: 'lead' }, send);
      await service.execute({ terminalId: 'lead' }, { ...send, terminal: 'fix' });
      await service.execute({ terminalId: 'other' }, send);

      expect(approveTerminalSend).toHaveBeenCalledTimes(3);
    });

    it('names the workspace the sender runs in, which `--workspace` can make another one', async () => {
      const callerWorkspace = { id: 'ws-caller', terminals: [lead] };
      const targetWorkspace = { id: 'ws-target', terminals: [{ id: 'review', name: 'Codex' }] };
      const approveTerminalSend = vi.fn(async () => 'apply' as const);
      const service = new KomlaOperationService(
        createDependencies({
          findWorkspaceByTerminalId: (id) => (id === 'lead' ? callerWorkspace : undefined),
          getWorkspace: (id) => (id === 'ws-target' ? targetWorkspace : callerWorkspace),
          approveTerminalSend,
        })
      );

      await service.execute(
        komlaCommandContext({ terminalId: 'lead', targetWorkspaceId: 'ws-target' }),
        send
      );

      expect(approveTerminalSend.mock.calls[0][0]).toMatchObject({
        workspaceId: 'ws-target',
        callerTerminalId: 'lead',
        callerWorkspaceId: 'ws-caller',
      });
    });

    it('asks about a sender outside any terminal, and remembers it as its own', async () => {
      const { service, approveTerminalSend } = approvingService(['apply']);

      await service.execute({ workspaceId: 'workspace-1' }, send);
      await service.execute({ workspaceId: 'workspace-1' }, send);

      expect(approveTerminalSend).toHaveBeenCalledOnce();
      expect(approveTerminalSend.mock.calls[0][0]).not.toHaveProperty('callerTerminalId');
      expect(approveTerminalSend.mock.calls[0][0]).not.toHaveProperty('callerWorkspaceId');
    });

    it('forgets an approval once either terminal exits', async () => {
      let exited: (terminalId: string) => void = () => {};
      const approveTerminalSend = vi.fn(async () => 'apply' as const);
      const service = serviceFor(workspaceWith([lead, { id: 'review', name: 'Codex' }]), {
        approveTerminalSend,
        onTerminalExit: (listener) => {
          exited = listener;
          return () => {};
        },
      });

      await service.execute({ terminalId: 'lead' }, send);
      exited('review');
      await service.execute({ terminalId: 'lead' }, send);
      expect(approveTerminalSend).toHaveBeenCalledTimes(2);
      exited('lead');
      await service.execute({ terminalId: 'lead' }, send);
      expect(approveTerminalSend).toHaveBeenCalledTimes(3);
    });

    it('forgets an approval once a terminal’s program is replaced under the same id', async () => {
      let reset: (terminalId: string) => void = () => {};
      const approveTerminalSend = vi.fn(async () => 'apply' as const);
      const service = serviceFor(workspaceWith([lead, { id: 'review', name: 'Codex' }]), {
        approveTerminalSend,
        onTerminalReset: (listener) => {
          reset = listener;
          return () => {};
        },
      });

      await service.execute({ terminalId: 'lead' }, send);
      reset('review');
      await service.execute({ terminalId: 'lead' }, send);
      expect(approveTerminalSend).toHaveBeenCalledTimes(2);
      reset('lead');
      await service.execute({ terminalId: 'lead' }, send);
      expect(approveTerminalSend).toHaveBeenCalledTimes(3);
    });

    it('asks every time when forced, naming the question it would answer', async () => {
      const waiting = {
        id: 'review',
        name: 'Codex',
        attention: {
          kind: 'input-required' as const,
          source: 'codex',
          updatedAt: 1,
          message: 'Run rm -rf?',
        },
      };
      const { service, submitToTerminal, approveTerminalSend } = approvingService(
        ['apply', 'apply'],
        [lead, waiting]
      );
      const forced = { ...send, text: 'yes', force: true };

      await service.execute({ terminalId: 'lead' }, forced);
      await service.execute({ terminalId: 'lead' }, forced);

      expect(approveTerminalSend).toHaveBeenCalledTimes(2);
      expect(approveTerminalSend.mock.calls[0][0]).toMatchObject({
        forced: true,
        terminal: { id: 'review', state: 'blocked', message: 'Run rm -rf?' },
      });
      expect(submitToTerminal).toHaveBeenCalledTimes(2);
    });

    it('does not remember a forced approval for later messages', async () => {
      const review: NonNullable<KomlaOperationWorkspace['terminals']>[number] = {
        id: 'review',
        name: 'Codex',
        attention: {
          kind: 'input-required',
          source: 'codex',
          updatedAt: 1,
          message: 'Run rm -rf?',
        },
      };
      const approveTerminalSend = vi.fn(async () => 'apply' as const);
      const service = serviceFor(workspaceWith([lead, review]), { approveTerminalSend });

      await service.execute({ terminalId: 'lead' }, { ...send, force: true });
      review.attention = undefined;
      await service.execute({ terminalId: 'lead' }, send);

      expect(approveTerminalSend).toHaveBeenCalledTimes(2);
    });

    it('treats --force on a terminal that is not waiting as an ordinary message', async () => {
      const { service, approveTerminalSend } = approvingService(['apply']);

      await service.execute({ terminalId: 'lead' }, { ...send, force: true });
      await service.execute({ terminalId: 'lead' }, { ...send, force: true });

      expect(approveTerminalSend).toHaveBeenCalledOnce();
      expect(approveTerminalSend.mock.calls[0][0]).toMatchObject({ forced: false });
    });

    it('refuses a message the terminal can’t take without asking the user', async () => {
      const { service, approveTerminalSend } = approvingService(['apply']);

      await expect(
        service.execute({ terminalId: 'lead' }, { ...send, terminal: 'lead' })
      ).rejects.toMatchObject({ code: 'TERMINAL_IS_CALLER' });
      await expect(
        service.execute({ terminalId: 'lead' }, { ...send, text: '\x03' })
      ).rejects.toMatchObject({ code: 'EMPTY_MESSAGE' });
      expect(approveTerminalSend).not.toHaveBeenCalled();
    });

    it('won’t answer a question the agent raised while the user was deciding', async () => {
      const review: NonNullable<KomlaOperationWorkspace['terminals']>[number] = {
        id: 'review',
        name: 'Codex',
      };
      const submitToTerminal = vi.fn(async () => {});
      const service = serviceFor(workspaceWith([lead, review]), {
        submitToTerminal,
        approveTerminalSend: vi.fn(async () => {
          review.attention = {
            kind: 'input-required',
            source: 'codex',
            updatedAt: 1,
            message: 'Run rm -rf?',
          };
          return 'apply' as const;
        }),
      });

      await expect(service.execute({ terminalId: 'lead' }, send)).rejects.toMatchObject({
        code: 'TERMINAL_BLOCKED',
      });
      expect(submitToTerminal).not.toHaveBeenCalled();
    });

    it('checks the terminal it asked about after the prompt, not whichever tab now has the name', async () => {
      const review: NonNullable<KomlaOperationWorkspace['terminals']>[number] = {
        id: 'review',
        name: 'Codex',
      };
      const other: NonNullable<KomlaOperationWorkspace['terminals']>[number] = {
        id: 'other',
        name: 'Pi',
      };
      const submitToTerminal = vi.fn(async () => {});
      const service = serviceFor(workspaceWith([lead, review, other]), {
        submitToTerminal,
        approveTerminalSend: vi.fn(async () => {
          // While the user decides, the tabs swap names and Codex asks a question.
          review.name = 'Old';
          other.name = 'Codex';
          review.attention = {
            kind: 'input-required',
            source: 'codex',
            updatedAt: 1,
            message: 'Run rm -rf?',
          };
          return 'apply' as const;
        }),
      });

      await expect(
        service.execute({ terminalId: 'lead' }, { ...send, terminal: 'Codex' })
      ).rejects.toMatchObject({ code: 'TERMINAL_BLOCKED' });
      expect(submitToTerminal).not.toHaveBeenCalled();
    });

    it.each([
      ['the terminal it goes to exits', 'exit', 'review'],
      ['the terminal it comes from exits', 'exit', 'lead'],
      ['the terminal it goes to starts another program', 'reset', 'review'],
      ['the terminal it comes from starts another program', 'reset', 'lead'],
    ] as const)(
      'types nothing, and remembers no approval, when %s while the user decides',
      async (_name, event, changed) => {
        const listeners = {
          exit: new Set<(id: string) => void>(),
          reset: new Set<(id: string) => void>(),
        };
        const submitToTerminal = vi.fn(async () => {});
        let decide: () => void = () => {};
        const approveTerminalSend = vi.fn(async () => {
          decide();
          return 'apply' as const;
        });
        const service = serviceFor(workspaceWith([lead, { id: 'review', name: 'Codex' }]), {
          submitToTerminal,
          approveTerminalSend,
          onTerminalExit: (listener) => {
            listeners.exit.add(listener);
            return () => listeners.exit.delete(listener);
          },
          onTerminalReset: (listener) => {
            listeners.reset.add(listener);
            return () => listeners.reset.delete(listener);
          },
        });
        decide = () => {
          for (const listener of listeners[event]) listener(changed);
        };

        await expect(service.execute({ terminalId: 'lead' }, send)).rejects.toMatchObject({
          code: 'TERMINAL_CHANGED',
          statusCode: 409,
        });
        expect(submitToTerminal).not.toHaveBeenCalled();

        decide = () => {};
        await service.execute({ terminalId: 'lead' }, send);
        expect(approveTerminalSend).toHaveBeenCalledTimes(2);
      }
    );

    it('won’t let a forced message answer a different question from the one the user saw', async () => {
      const review: NonNullable<KomlaOperationWorkspace['terminals']>[number] = {
        id: 'review',
        name: 'Codex',
        attention: {
          kind: 'input-required',
          source: 'codex',
          updatedAt: 1,
          message: 'Run ls?',
        },
      };
      const submitToTerminal = vi.fn(async () => {});
      const service = serviceFor(workspaceWith([lead, review]), {
        submitToTerminal,
        approveTerminalSend: vi.fn(async () => {
          review.attention = {
            kind: 'input-required',
            source: 'codex',
            updatedAt: 2,
            message: 'Run rm -rf?',
          };
          return 'apply' as const;
        }),
      });

      await expect(
        service.execute({ terminalId: 'lead' }, { ...send, text: 'yes', force: true })
      ).rejects.toMatchObject({ code: 'TERMINAL_CHANGED' });
      expect(submitToTerminal).not.toHaveBeenCalled();
    });

    it('does not ask again when the user has just agreed to it, nor count that as an allowance', async () => {
      const { service, submitToTerminal, approveTerminalSend } = approvingService(['apply']);

      await service.execute({ terminalId: 'lead', userConfirmed: true }, send);
      await service.execute(
        { terminalId: 'lead', userConfirmed: true },
        { ...send, text: 'yes', force: true }
      );
      expect(approveTerminalSend).not.toHaveBeenCalled();
      expect(submitToTerminal).toHaveBeenCalledTimes(2);

      await service.execute({ terminalId: 'lead' }, send);
      expect(approveTerminalSend).toHaveBeenCalledOnce();
    });

    it('persists Always allow when chosen, and skips future same-host non-forced prompts', async () => {
      const submitToTerminal = vi.fn(async () => {});
      const approveTerminalSend = vi.fn(async () => 'always' as const);
      let alwaysAllowTerminalSend = false;
      const allowTerminalSendAlways = vi.fn(() => {
        alwaysAllowTerminalSend = true;
      });
      const service = serviceFor(
        workspaceWith([lead, { id: 'helper', name: 'Claude' }, { id: 'review', name: 'Codex' }]),
        {
          getConfig: () => ({ alwaysAllowTerminalSend }),
          submitToTerminal,
          approveTerminalSend,
          allowTerminalSendAlways,
        }
      );

      await service.execute({ terminalId: 'lead' }, send);
      expect(allowTerminalSendAlways).toHaveBeenCalledOnce();
      expect(approveTerminalSend).toHaveBeenCalledOnce();

      // A different sender now goes through without asking.
      await service.execute({ terminalId: 'helper' }, { ...send, text: 'from helper' });
      expect(approveTerminalSend).toHaveBeenCalledOnce();
      expect(submitToTerminal).toHaveBeenCalledTimes(2);
    });

    it('still asks for --force and cross-host sends even when alwaysAllowTerminalSend is on', async () => {
      const submitToTerminal = vi.fn(async () => {});
      const approveTerminalSend = vi.fn(async () => 'always' as const);
      const allowTerminalSendAlways = vi.fn();
      const blockedReview = {
        id: 'review',
        name: 'Codex',
        attention: {
          kind: 'input-required' as const,
          source: 'codex',
          updatedAt: 1,
          message: 'Run rm -rf?',
        },
      };
      const localWorkspace = workspaceWith([lead, blockedReview]);
      const sshWorkspace: KomlaOperationWorkspace = {
        ...workspaceWith([
          { id: 'remote-term', name: 'Codex' },
          { id: 'remote-other', name: 'Claude' },
          { id: 'local-copy-term', name: 'Local shell', executionLocation: 'local-copy' },
        ]),
        id: 'workspace-ssh',
        backend: { kind: 'ssh', hostId: 'box' },
      };
      const service = new KomlaOperationService(
        createDependencies({
          getConfig: () => ({ alwaysAllowTerminalSend: true }),
          getWorkspace: (id) => (id === 'workspace-ssh' ? sshWorkspace : localWorkspace),
          listWorkspaces: () => [localWorkspace, sshWorkspace],
          findWorkspaceByTerminalId: (id) =>
            id === 'remote-term' || id === 'remote-other' || id === 'local-copy-term'
              ? sshWorkspace
              : localWorkspace,
          readTerminalText: vi.fn(async () => ({ text: '', bracketedPaste: false })),
          submitToTerminal,
          approveTerminalSend,
          allowTerminalSendAlways,
        })
      );

      // 1. --force on a blocked terminal still asks and does not offer Always allow.
      await service.execute(
        { workspaceId: localWorkspace.id, terminalId: 'lead' },
        { ...send, text: 'yes', force: true }
      );
      expect(approveTerminalSend).toHaveBeenCalledTimes(1);
      expect(approveTerminalSend.mock.calls[0][0]).toMatchObject({
        forced: true,
        allowAlways: false,
      });

      // 2. Local terminal -> SSH workspace is cross-host: still asks and does not offer Always allow.
      await service.execute(
        { workspaceId: sshWorkspace.id, callerTerminalId: 'lead', targeted: true },
        { type: 'terminal.send', terminal: 'remote-term', text: 'hi remote' }
      );
      expect(approveTerminalSend).toHaveBeenCalledTimes(2);
      expect(approveTerminalSend.mock.calls[1][0]).toMatchObject({
        forced: false,
        allowAlways: false,
      });

      // 3. Local caller spoofing a remote terminal ID as caller still counts as cross-host.
      await service.execute(
        { workspaceId: sshWorkspace.id, callerTerminalId: 'remote-other', targeted: true },
        { type: 'terminal.send', terminal: 'remote-term', text: 'spoofed' }
      );
      expect(approveTerminalSend).toHaveBeenCalledTimes(3);
      expect(approveTerminalSend.mock.calls[2][0]).toMatchObject({
        forced: false,
        allowAlways: false,
      });

      // 4. SSH host caller targeting a local-copy terminal in the same SSH workspace is cross-host.
      await service.execute(
        { workspaceId: sshWorkspace.id, sshHostId: 'box' },
        { type: 'terminal.send', terminal: 'local-copy-term', text: 'escape to local' }
      );
      expect(approveTerminalSend).toHaveBeenCalledTimes(4);
      expect(approveTerminalSend.mock.calls[3][0]).toMatchObject({
        forced: false,
        allowAlways: false,
      });

      // 5. Local caller targeting a local-copy terminal in an SSH workspace is same-host (both local).
      await service.execute(
        { workspaceId: sshWorkspace.id, callerTerminalId: 'lead', targeted: true },
        { type: 'terminal.send', terminal: 'local-copy-term', text: 'local to local-copy' }
      );
      expect(approveTerminalSend).toHaveBeenCalledTimes(4);

      // 6. Outside-agent (`sshOnly`) caller targeting a local terminal is treated as cross-host.
      await service.execute(
        { workspaceId: localWorkspace.id, sshOnly: true },
        { type: 'terminal.send', terminal: 'lead', text: 'from outside' }
      );
      expect(approveTerminalSend).toHaveBeenCalledTimes(5);
      expect(approveTerminalSend.mock.calls[4][0]).toMatchObject({
        forced: false,
        allowAlways: false,
      });
      expect(allowTerminalSendAlways).not.toHaveBeenCalled();

      // 7. Same SSH host -> same SSH host remote terminal skips the prompt when alwaysAllowTerminalSend is on.
      await service.execute(
        { workspaceId: sshWorkspace.id, sshHostId: 'box' },
        { type: 'terminal.send', terminal: 'remote-term', text: 'same host' }
      );
      expect(approveTerminalSend).toHaveBeenCalledTimes(5);
    });

    it('stops asking when the caller goes away, and when the user takes too long', async () => {
      vi.useFakeTimers();
      try {
        const signals: AbortSignal[] = [];
        const pending = () =>
          new Promise<'unanswered'>((resolve) => {
            const signal = signals.at(-1) as AbortSignal;
            signal.addEventListener('abort', () => resolve('unanswered'));
          });
        const service = serviceFor(workspaceWith([lead, { id: 'review', name: 'Codex' }]), {
          approveTerminalSend: vi.fn(async (_request, signal) => {
            signals.push(signal as AbortSignal);
            return pending();
          }),
        });

        const caller = new AbortController();
        const disconnected = service.execute({ terminalId: 'lead', signal: caller.signal }, send);
        const disconnectedResult = expect(disconnected).rejects.toMatchObject({
          code: 'TERMINAL_SEND_UNAPPROVED',
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(signals[0].aborted).toBe(false);
        caller.abort();
        await disconnectedResult;
        expect(signals[0].aborted).toBe(true);

        const slow = expect(service.execute({ terminalId: 'lead' }, send)).rejects.toMatchObject({
          code: 'TERMINAL_SEND_UNAPPROVED',
        });
        await vi.advanceTimersByTimeAsync(TERMINAL_SEND_APPROVAL_MS);
        await slow;
        expect(signals[1].aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('refuses to send to or wait on the terminal it runs in', async () => {
    const service = serviceFor(workspaceWith([{ id: 'lead', name: 'Claude' }]));

    await expect(
      service.execute(
        { terminalId: 'lead' },
        { type: 'terminal.send', terminal: 'lead', text: 'hi' }
      )
    ).rejects.toMatchObject({ code: 'TERMINAL_IS_CALLER' });
    await expect(
      service.execute({ terminalId: 'lead' }, { type: 'terminal.wait', terminal: 'lead' })
    ).rejects.toMatchObject({ code: 'TERMINAL_IS_CALLER' });
  });

  it('knows its own terminal when --workspace names where it acts', async () => {
    const service = serviceFor(
      workspaceWith([
        { id: 'lead', name: 'Claude' },
        { id: 'review', name: 'Codex' },
      ])
    );
    const context = { workspaceId: 'workspace-1', targeted: true, callerTerminalId: 'lead' };

    await expect(
      service.execute(context, { type: 'terminal.send', terminal: 'lead', text: 'hi' })
    ).rejects.toMatchObject({ code: 'TERMINAL_IS_CALLER' });
    await expect(service.execute(context, { type: 'terminal.list' })).resolves.toMatchObject({
      terminals: [{ id: 'lead', current: true }, { id: 'review' }],
    });
  });

  it('refuses a terminal that isn’t running here', async () => {
    const service = serviceFor(
      workspaceWith([
        { id: 'lead', name: 'Claude' },
        { id: 'review', name: 'Codex' },
      ]),
      {
        isTerminalRunning: (id) => id === 'lead',
        readTerminalText: vi.fn(async () => undefined),
      }
    );

    await expect(
      service.execute(
        { terminalId: 'lead' },
        { type: 'terminal.send', terminal: 'review', text: 'hi' }
      )
    ).rejects.toMatchObject({ code: 'TERMINAL_NOT_RUNNING' });
    await expect(
      service.execute({ terminalId: 'lead' }, { type: 'terminal.read', terminal: 'review' })
    ).rejects.toMatchObject({ code: 'TERMINAL_NOT_RUNNING' });
  });

  it('waits for a tab launch just opened, before its program starts', async () => {
    vi.useFakeTimers({ now: 100_000 });
    try {
      const review = {
        id: 'review',
        name: 'Codex',
        createdAt: 99_000,
        status: 'starting' as const,
      } as NonNullable<KomlaOperationWorkspace['terminals']>[number];
      const updates = new Set<(id: string) => void>();
      const service = serviceFor(workspaceWith([{ id: 'lead', name: 'Claude' }, review]), {
        isTerminalRunning: (id) => id === 'lead',
        onWorkspaceUpdated: (listener) => {
          updates.add(listener);
          return () => updates.delete(listener);
        },
      });

      let settled = false;
      const result = service
        .execute({ terminalId: 'lead' }, { type: 'terminal.wait', terminal: 'review' })
        .finally(() => (settled = true));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(settled).toBe(false);
      Object.assign(review, { agentActive: true });
      for (const listener of updates) listener('workspace-1');
      Object.assign(review, {
        agentActive: false,
        attention: {
          kind: 'turn-complete',
          source: 'codex',
          updatedAt: Date.now(),
        },
      });
      for (const listener of updates) listener('workspace-1');

      await expect(result).resolves.toMatchObject({ reason: 'done' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows the user’s switches for reading and sending', async () => {
    const service = serviceFor(
      workspaceWith([
        { id: 'lead', name: 'Claude' },
        { id: 'review', name: 'Codex' },
      ]),
      {
        getConfig: () => ({
          agentDisabledCapabilities: ['terminal.read', 'terminal.send'],
        }),
      }
    );

    for (const operation of [
      { type: 'terminal.list' as const },
      { type: 'terminal.read' as const, terminal: 'review' },
      { type: 'terminal.wait' as const, terminal: 'review' },
      { type: 'terminal.send' as const, terminal: 'review', text: 'hi' },
    ]) {
      await expect(service.execute({ terminalId: 'lead' }, operation)).rejects.toMatchObject({
        code: 'CAPABILITY_DISABLED',
        statusCode: 403,
      });
    }
  });

  it('sends and waits for the turn the message started', async () => {
    vi.useFakeTimers({ now: 10_000 });
    try {
      const review = {
        id: 'review',
        name: 'Codex',
        agentActive: false,
        attention: {
          kind: 'turn-complete' as const,
          source: 'codex',
          updatedAt: 1,
        },
      } as NonNullable<KomlaOperationWorkspace['terminals']>[number];
      const workspace = workspaceWith([{ id: 'lead', name: 'Claude' }, review]);
      const updates = new Set<(id: string) => void>();
      const update = (changes: Partial<typeof review>) => {
        Object.assign(review, changes);
        for (const listener of updates) listener('workspace-1');
      };
      const service = serviceFor(workspace, {
        onWorkspaceUpdated: (listener) => {
          updates.add(listener);
          return () => updates.delete(listener);
        },
        submitToTerminal: vi.fn(async () => {
          update({ agentActive: true, attention: undefined });
        }),
      });

      const result = service.execute(
        { terminalId: 'lead' },
        {
          type: 'terminal.send',
          terminal: 'review',
          text: 'Recheck',
          wait: true,
        }
      );
      await vi.advanceTimersByTimeAsync(30_000);
      update({
        agentActive: false,
        attention: {
          kind: 'turn-complete',
          source: 'codex',
          updatedAt: Date.now(),
          message: 'Fixed',
        },
      });

      await expect(result).resolves.toEqual({
        sent: true,
        reason: 'done',
        message: 'Fixed',
        terminal: {
          id: 'review',
          name: 'Codex',
          state: 'done',
          message: 'Fixed',
        },
      });
      expect(updates.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('running a command', () => {
    function runService(overrides: Partial<KomlaOperationDependencies> = {}) {
      const workspace = workspaceWith([{ id: 'lead', name: 'Claude' }]);
      const addCommandTerminal = vi.fn((_workspaceId: string, _command: readonly string[]) => {
        const terminal = { id: 'run-1', name: 'npm test', createdAt: Date.now() };
        workspace.terminals.push(terminal);
        return terminal;
      });
      const publish = vi.fn();
      const service = serviceFor(workspace, { addCommandTerminal, publish, ...overrides });
      return { service, workspace, addCommandTerminal, publish };
    }

    it('opens a pane beside the caller’s that runs it, named after it', async () => {
      const { service, addCommandTerminal, publish } = runService();

      await expect(
        service.execute(
          { terminalId: 'lead' },
          { type: 'terminal.run', command: ['npm', 'test'], split: 'below' }
        )
      ).resolves.toEqual({
        workspaceId: 'workspace-1',
        terminal: { id: 'run-1', name: 'npm test', state: 'idle' },
      });
      expect(addCommandTerminal).toHaveBeenCalledWith(
        'workspace-1',
        ['npm', 'test'],
        'npm test',
        'below'
      );
      expect(publish).toHaveBeenCalledWith(IPC.WORKSPACE_AGENT_TAB_ADDED, {
        workspaceId: 'workspace-1',
        terminalId: 'run-1',
        split: 'below',
        besideTerminalId: 'lead',
      });
    });

    it('refuses a command line it can’t run as a request error', () => {
      for (const command of [[], [null], ['  '], ['sh', 'a\0b'], ['sh', 1]]) {
        expect(
          () => parseKomlaOperation({ type: 'terminal.run', command }),
          String(command)
        ).toThrow(expect.objectContaining({ code: 'INVALID_OPERATION' }));
      }
    });

    it('opens a tab with the name given, or one cut from a long command', async () => {
      const { service, addCommandTerminal, publish } = runService();

      await service.execute(
        { terminalId: 'lead' },
        { type: 'terminal.run', command: ['make'], name: 'build' }
      );
      await service.execute(
        { terminalId: 'lead' },
        { type: 'terminal.run', command: ['sh', '-c', `echo ${'x'.repeat(60)}`] }
      );
      // Cut by character, not in the middle of an emoji.
      await service.execute(
        { terminalId: 'lead' },
        { type: 'terminal.run', command: ['echo', `${'x'.repeat(33)}👨‍👩‍👧${'x'.repeat(10)}`] }
      );

      expect(addCommandTerminal.mock.calls.map((call) => call[2])).toEqual([
        'build',
        `sh -c echo ${'x'.repeat(28)}…`,
        `echo ${'x'.repeat(33)}👨‍👩‍👧…`,
      ]);
      expect(publish).toHaveBeenCalledWith(IPC.WORKSPACE_AGENT_TAB_ADDED, {
        workspaceId: 'workspace-1',
        terminalId: 'run-1',
      });
    });

    it('waits for the command to end, with its exit code', async () => {
      vi.useFakeTimers({ now: 10_000 });
      try {
        const attention = new Set<(attention: WorkspaceAttention) => void>();
        const { service } = runService({
          onAttentionRaised: (listener) => {
            attention.add(listener);
            return () => attention.delete(listener);
          },
        });

        const result = service.execute(
          { terminalId: 'lead' },
          { type: 'terminal.run', command: ['npm', 'test'], wait: true }
        );
        await vi.advanceTimersByTimeAsync(5_000);
        for (const listener of attention) {
          listener({
            kind: 'error',
            source: 'command',
            updatedAt: Date.now(),
            terminalId: 'run-1',
            title: 'Failed',
            body: 'npm test failed with exit code 2 after 5s',
            message: '',
            exitCode: 2,
          });
        }

        await expect(result).resolves.toMatchObject({
          workspaceId: 'workspace-1',
          reason: 'error',
          exitCode: 2,
          message: 'npm test failed with exit code 2 after 5s',
          terminal: { id: 'run-1' },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('waits for a quiet command to end, which raises no attention, with its exit code', async () => {
      vi.useFakeTimers({ now: 10_000 });
      try {
        const updates = new Set<(workspaceId: string) => void>();
        const { service, workspace } = runService({
          onWorkspaceUpdated: (listener) => {
            updates.add(listener);
            return () => updates.delete(listener);
          },
        });
        const changed = (commandRun: CommandRun) => {
          Object.assign(
            workspace.terminals.find(({ id }) => id === 'run-1')!,
            { commandRun }
          );
          for (const listener of updates) listener('workspace-1');
        };

        const result = service.execute(
          { terminalId: 'lead' },
          { type: 'terminal.run', command: ['npm', 'run', 'dev'], wait: true }
        );
        await vi.advanceTimersByTimeAsync(1_000);
        changed({ running: true, startedAt: Date.now() });
        await vi.advanceTimersByTimeAsync(60_000);
        changed({
          running: false,
          startedAt: Date.now() - 60_000,
          endedAt: Date.now(),
          exitCode: 1,
          message: 'npm run dev failed with exit code 1 after 1m',
        });

        await expect(result).resolves.toMatchObject({
          reason: 'error',
          exitCode: 1,
          message: 'npm run dev failed with exit code 1 after 1m',
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('asks for the working spinner and notifications only with notify', async () => {
      const { service, addCommandTerminal } = runService();

      await service.execute(
        { terminalId: 'lead' },
        { type: 'terminal.run', command: ['make', 'release'], notify: true }
      );

      expect(addCommandTerminal).toHaveBeenLastCalledWith(
        'workspace-1',
        ['make', 'release'],
        'make release',
        undefined,
        { notify: true }
      );
    });

    it('counts a failure the command raised before the wait began', async () => {
      vi.useFakeTimers({ now: 10_000 });
      try {
        const workspace = workspaceWith([{ id: 'lead', name: 'Claude' }]);
        const service = serviceFor(workspace, {
          publish: vi.fn(),
          // As a program that isn't there fails while Komla still opens the terminal.
          addCommandTerminal: vi.fn(async () => {
            const terminal = {
              id: 'run-1',
              name: 'npmm test',
              createdAt: Date.now(),
              attention: {
                kind: 'error' as const,
                source: 'command',
                updatedAt: Date.now(),
                terminalId: 'run-1',
                body: 'could not run npmm: No such file or directory',
                message: '',
                exitCode: 127,
              },
            };
            workspace.terminals.push(terminal);
            vi.setSystemTime(Date.now() + 1_000);
            return terminal;
          }),
        });

        await expect(
          service.execute(
            { terminalId: 'lead' },
            { type: 'terminal.run', command: ['npmm', 'test'], wait: true }
          )
        ).resolves.toMatchObject({ reason: 'error', exitCode: 127 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('follows the user’s switch, and refuses a command with no program', async () => {
      const { service, addCommandTerminal } = runService({
        getConfig: () => ({ agentDisabledCapabilities: ['terminal.run'] }),
      });

      await expect(
        service.execute({ terminalId: 'lead' }, { type: 'terminal.run', command: ['make'] })
      ).rejects.toMatchObject({ code: 'CAPABILITY_DISABLED', statusCode: 403 });
      expect(addCommandTerminal).not.toHaveBeenCalled();
      for (const command of [[], [''], ['make', 'a\0b']]) {
        expect(() => parseKomlaOperation({ type: 'terminal.run', command })).toThrow();
      }
      expect(parseKomlaOperation({ type: 'terminal.run', command: ['make', ''] })).toEqual({
        type: 'terminal.run',
        command: ['make', ''],
      });
    });
  });
});

describe('asking the user for a value', () => {
  const workspace = {
    id: 'workspace-1',
    terminals: [{ id: 'lead', name: 'Claude' }],
  } satisfies KomlaOperationWorkspace;
  const ask = { type: 'secret.ask' as const, name: 'API_KEY', file: '.env' };

  function askingService(
    answer: (signal: AbortSignal) => Promise<SecretAskOutcome>,
    overrides: Partial<KomlaOperationDependencies> = {}
  ) {
    const askForSecret = vi.fn((_: unknown, signal: AbortSignal) => answer(signal));
    const service = new KomlaOperationService(
      createDependencies({
        findWorkspaceByTerminalId: () => workspace,
        getWorkspace: () => workspace,
        askForSecret,
        ...overrides,
      })
    );
    return { service, askForSecret };
  }

  it('asks in the caller’s workspace, naming its tab, and answers without the value', async () => {
    const { service, askForSecret } = askingService(async () => ({
      outcome: 'saved',
      kept: true,
    }));

    const result = await service.execute(
      { terminalId: 'lead' },
      { ...ask, reason: 'Run the webhook tests' }
    );

    expect(askForSecret).toHaveBeenCalledWith(
      {
        workspaceId: 'workspace-1',
        name: 'API_KEY',
        file: '.env',
        reason: 'Run the webhook tests',
        asker: 'Claude',
        terminalId: 'lead',
      },
      expect.any(AbortSignal)
    );
    expect(result).toEqual({
      secret: { workspaceId: 'workspace-1', file: '.env', name: 'API_KEY', kept: true },
    });
  });

  it.each([
    ['dismissed', 'SECRET_DISMISSED'],
    ['declined-not-ignored', 'SECRET_TARGET_NOT_IGNORED'],
    ['ended', 'SECRET_TIMEOUT'],
  ] as const)('fails with %s as %s', async (outcome, code) => {
    const { service } = askingService(async () => ({ outcome }));
    await expect(service.execute({ terminalId: 'lead' }, ask)).rejects.toMatchObject({ code });
  });

  it('refuses a name a dotenv file can’t set, without asking', async () => {
    const { service, askForSecret } = askingService(async () => ({ outcome: 'dismissed' }));
    await expect(
      service.execute({ terminalId: 'lead' }, { ...ask, name: 'API-KEY' })
    ).rejects.toMatchObject({ code: 'INVALID_SECRET_NAME', statusCode: 400 });
    expect(askForSecret).not.toHaveBeenCalled();
  });

  it('passes on why a file can’t be written', async () => {
    const { service } = askingService(async () => {
      throw new SecretAskError('INVALID_SECRET_FILE', 'The file must be inside the workspace');
    });
    await expect(
      service.execute({ terminalId: 'lead' }, { ...ask, file: '../.env' })
    ).rejects.toMatchObject({ code: 'INVALID_SECRET_FILE', statusCode: 400 });
  });

  it('gives up after the timeout, ending the request', async () => {
    vi.useFakeTimers();
    try {
      const { service } = askingService(
        (signal) =>
          new Promise((resolve) =>
            signal.addEventListener('abort', () => resolve({ outcome: 'ended' }))
          )
      );
      const asked = service.execute({ terminalId: 'lead' }, { ...ask, timeoutMs: 1000 });
      const failed = expect(asked).rejects.toMatchObject({
        code: 'SECRET_TIMEOUT',
        message: expect.stringMatching(/in time/),
      });
      await vi.advanceTimersByTimeAsync(1000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends the request once the caller stops waiting', async () => {
    let seen: AbortSignal | undefined;
    const { service } = askingService(
      (signal) =>
        new Promise((resolve) => {
          seen = signal;
          signal.addEventListener('abort', () => resolve({ outcome: 'ended' }));
        })
    );
    const caller = new AbortController();
    const asked = service.execute({ terminalId: 'lead', signal: caller.signal }, ask);
    await vi.waitFor(() => expect(seen).toBeDefined());
    caller.abort();
    await expect(asked).rejects.toMatchObject({ code: 'SECRET_TIMEOUT' });
    expect(seen?.aborted).toBe(true);
  });

  it('is refused while the user has it turned off', async () => {
    const { service, askForSecret } = askingService(async () => ({ outcome: 'dismissed' }), {
      getConfig: () => ({ agentDisabledCapabilities: ['secret.ask'] }),
    });
    await expect(service.execute({ terminalId: 'lead' }, ask)).rejects.toMatchObject({
      code: 'CAPABILITY_DISABLED',
    });
    expect(askForSecret).not.toHaveBeenCalled();
  });

  it('parses the CLI’s request, and refuses one without a file', () => {
    expect(
      parseKomlaOperation({ type: 'secret.ask', file: 'gcp.json', reason: 'Deploy', timeoutMs: 5 })
    ).toEqual({ type: 'secret.ask', file: 'gcp.json', reason: 'Deploy', timeoutMs: 5 });
    expect(() => parseKomlaOperation({ type: 'secret.ask', name: 'API_KEY' })).toThrow();
    expect(() =>
      parseKomlaOperation({ type: 'secret.ask', file: '.env', reason: 'x'.repeat(301) })
    ).toThrow();
  });
});
