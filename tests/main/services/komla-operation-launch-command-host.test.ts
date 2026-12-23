import { describe, expect, it, vi } from 'vitest';

import {
  HOST_LAUNCH_APPROVAL_MS,
  KomlaOperationService,
  parseHostAddress,
  type KomlaOperationDependencies,
  type KomlaOperationWorkspace,
} from '../../../src/main/services/komla-operation/operation';
import { komlaOperationResultSchemas } from '../../../src/main/services/komla-operation/result-schema';
import { parseKomlaOperation } from '../../../src/main/services/komla-operation/schema';
import { IPC } from '../../../src/shared/constants/ipc-channels';
import { DEFAULT_WORKSPACE_TAGS } from '../../../src/shared/lib/workspace-tags';

import type { AgentPreset } from '../../../src/shared/types/agent-preset';
import type { SshHost } from '../../../src/shared/types/ssh';

// `komla launch -- <command>` starts an agent from the caller's command, and `--host` picks the
// machine a new workspace starts on, which an agent on an SSH host may cross only with the user's
// say-so.

const claude: AgentPreset = {
  id: 'claude',
  name: 'Claude Code',
  openCommand: 'claude',
  continueCommand: 'claude --continue',
  promptCommand: 'claude {{prompt}}',
  launchModes: [],
  isBuiltin: true,
};
const codex: AgentPreset = {
  id: 'codex',
  name: 'Codex',
  openCommand: 'codex',
  continueCommand: 'codex resume --last',
  promptCommand: 'codex {{prompt}}',
  launchModes: [],
  isBuiltin: true,
};

type Host = Pick<
  SshHost,
  'id' | 'name' | 'isolated' | 'hostname' | 'user' | 'port' | 'launchesElsewhere' | 'launchTargets'
>;
const hosts: Host[] = [
  { id: 'box', name: 'Build box', hostname: 'box.example.com', user: 'dev' },
  { id: 'gpu', name: 'gpu', hostname: '10.0.0.7', port: 2222 },
];

const local: KomlaOperationWorkspace = {
  id: 'w-local',
  projectId: 'api',
  presetId: 'codex',
  branchName: 'feature',
  backend: { kind: 'local' },
  terminals: [{ id: 't-local' }],
};
const onBox: KomlaOperationWorkspace = {
  id: 'w-box',
  projectId: 'api',
  branchName: 'feature',
  backend: { kind: 'ssh', hostId: 'box', gitUrl: 'git@example/api.git' },
  terminals: [{ id: 't-box' }],
};

function createDependencies(
  overrides: Partial<KomlaOperationDependencies> = {}
): KomlaOperationDependencies {
  const workspaces = [local, onBox];
  return {
    getConfig: () => ({}),
    listPresets: () => [claude, codex],
    getActivePresets: () => [
      { presetId: 'codex', lastUsedAt: 2 },
      { presetId: 'claude', lastUsedAt: 1 },
    ],
    listProjects: () => [
      { id: 'api', name: 'API', kind: 'git' },
      { id: 'notes', name: 'Notes', kind: 'directory' },
    ],
    getWorkspace: (id) => workspaces.find((workspace) => workspace.id === id),
    listWorkspaces: () => workspaces,
    workspaceTags: () => DEFAULT_WORKSPACE_TAGS,
    saveWorkspaceTags: () => {},
    findWorkspaceByTerminalId: (id) =>
      workspaces.find((workspace) => workspace.terminals?.some((terminal) => terminal.id === id)),
    getProject: (id) =>
      id === 'api'
        ? { id: 'api', name: 'API', kind: 'git' }
        : id === 'notes'
          ? { id: 'notes', name: 'Notes', kind: 'directory' }
          : undefined,
    getProjectRemoteUrl: async () => 'git@example/api.git',
    resolveWorkspaceByCwd: () => ({}),
    resolveProjectByCwd: () => ({}),
    isSshHostReady: () => true,
    listSshHosts: () => hosts,
    getCheckedOutBranch: async (workspace) => workspace.branchName,
    isBranchOnOrigin: async () => true,
    createWorkspace: vi.fn(async (params) => ({
      id: 'w-new',
      ...(params.environment?.kind === 'ssh'
        ? {
            backend: {
              kind: 'ssh' as const,
              hostId: params.environment.hostId,
            },
          }
        : params.location?.kind === 'ssh'
          ? {
              backend: { kind: 'ssh' as const, hostId: params.location.hostId },
            }
          : { backend: { kind: 'local' as const } }),
    })),
    addAgentTab: vi.fn(async () => ({ id: 't-preset' })),
    addAgentCommandTab: vi.fn(async () => ({ id: 't-command' })),
    addCommandTerminal: vi.fn(async () => ({ id: 't-run' })),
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
    requestTrash: vi.fn(),
    requestOpenFolder: vi.fn(() => true),
    openInVncApp: vi.fn(),
    linkWorkspaces: vi.fn(async () => {}),
    unlinkWorkspace: vi.fn(async () => {}),
    readTerminalText: vi.fn(async () => ({ text: '', bracketedPaste: false })),
    submitToTerminal: vi.fn(async () => {}),
    approveTerminalSend: vi.fn(async () => 'apply' as const),
    allowTerminalSendAlways: vi.fn(),
    approveHostLaunch: vi.fn(async () => 'apply' as const),
    allowHostLaunchTarget: vi.fn(),
    approveLaunchMode: vi.fn(async () => 'apply' as const),
    allowLaunchModeAnywhere: vi.fn(),
    openAddSshHost: vi.fn(),
    askForSecret: vi.fn(async () => ({
      outcome: 'saved' as const,
      kept: false,
    })),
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

/** Runs the request as Komla parses it, and checks the result against its schema. */
async function launch(
  service: KomlaOperationService,
  context: Parameters<KomlaOperationService['execute']>[0],
  request: Record<string, unknown>
) {
  const operation = parseKomlaOperation({ type: 'agent.launch', ...request });
  const result = await service.execute(context, operation);
  expect(komlaOperationResultSchemas['agent.launch'].safeParse(result).success).toBe(true);
  return result;
}

describe('agent.launch from a command', () => {
  it('opens an agent tab from the command, as the preset that starts the same program', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);
    const command = ['claude', '--model', 'opus', 'fix {{branchName}}'];

    const result = await launch(
      service,
      { workspaceId: 'w-local' },
      { destination: 'tab', command }
    );

    expect(dependencies.addAgentCommandTab).toHaveBeenCalledWith('w-local', command, 'Claude Code');
    expect(dependencies.addAgentTab).not.toHaveBeenCalled();
    expect(dependencies.publish).toHaveBeenCalledWith(IPC.WORKSPACE_AGENT_TAB_ADDED, {
      workspaceId: 'w-local',
      terminalId: 't-command',
    });
    expect(result).toEqual({
      state: 'started',
      destination: {
        kind: 'tab',
        workspaceId: 'w-local',
        terminalId: 't-command',
      },
      agent: { preset: { id: 'claude', name: 'Claude Code' } },
    });
  });

  it('starts a new workspace from the command, naming no preset when none runs it', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);

    const matched = await launch(
      service,
      { workspaceId: 'w-local' },
      {
        destination: 'workspace',
        command: ['/usr/local/bin/codex', 'exec', 'Upgrade'],
      }
    );
    expect(dependencies.createWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({
        presetId: 'codex',
        agentCommand: ['/usr/local/bin/codex', 'exec', 'Upgrade'],
      })
    );
    expect(matched.agent).toEqual({ preset: { id: 'codex', name: 'Codex' } });

    const unmatched = await launch(
      service,
      { workspaceId: 'w-local' },
      { destination: 'workspace', command: ['aider', '--yes'] }
    );
    const params = vi.mocked(dependencies.createWorkspace).mock.lastCall![0];
    expect(params).toMatchObject({
      agentCommand: ['aider', '--yes'],
      presetId: undefined,
    });
    expect(params.initialPrompt).toBeUndefined();
    expect(unmatched).not.toHaveProperty('agent');
  });

  it('names a tab as asked, from a command or a preset', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);

    await launch(
      service,
      { workspaceId: 'w-local' },
      { destination: 'tab', name: 'fixer', command: ['claude', 'fix it'] }
    );
    await launch(service, { workspaceId: 'w-local' }, { destination: 'tab', name: 'reviewer' });

    expect(dependencies.addAgentCommandTab).toHaveBeenCalledWith(
      'w-local',
      ['claude', 'fix it'],
      'fixer'
    );
    expect(dependencies.addAgentTab).toHaveBeenCalledWith(
      'w-local',
      undefined,
      undefined,
      'codex',
      expect.objectContaining({ name: 'reviewer' })
    );
  });

  it('refuses the options that pick or prompt a preset beside a command', async () => {
    const service = new KomlaOperationService(createDependencies());
    for (const extra of [
      { preset: 'Codex' },
      { mode: 'plan' },
      { effort: 'high' },
      { prompt: 'Fix it' },
      { draft: true },
    ]) {
      await expect(
        launch(
          service,
          { workspaceId: 'w-local' },
          { destination: 'workspace', command: ['claude'], ...extra }
        )
      ).rejects.toMatchObject({ code: 'INVALID_AGENT_COMMAND_OPTIONS' });
    }
  });

  it('needs terminal.run on as well as the launch capability', async () => {
    const dependencies = createDependencies({
      getConfig: () => ({ agentDisabledCapabilities: ['terminal.run'] }),
    });
    const service = new KomlaOperationService(dependencies);

    await expect(
      launch(service, { workspaceId: 'w-local' }, { destination: 'tab', command: ['claude'] })
    ).rejects.toMatchObject({
      code: 'CAPABILITY_DISABLED',
      details: { capability: 'terminal.run' },
    });
    // A preset launch doesn't run a command of the caller's.
    await launch(service, { workspaceId: 'w-local' }, { destination: 'tab' });
    expect(dependencies.addAgentTab).toHaveBeenCalled();
  });
});

describe('agent.launch --host', () => {
  it('reads local, and an SSH host by id, name or address', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);
    for (const [host, environment] of [
      ['local', { kind: 'local' }],
      ['LOCAL', { kind: 'local' }],
      ['box', { kind: 'ssh', hostId: 'box' }],
      ['build box', { kind: 'ssh', hostId: 'box' }],
      ['dev@box.example.com', { kind: 'ssh', hostId: 'box' }],
      ['ssh://10.0.0.7:2222', { kind: 'ssh', hostId: 'gpu' }],
      // gpu sets no user, so it logs in as whoever ~/.ssh/config says.
      ['root@10.0.0.7:2222', { kind: 'ssh', hostId: 'gpu' }],
    ] as const) {
      await launch(service, {}, { destination: 'workspace', project: 'API', host });
      expect(dependencies.createWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({ environment })
      );
    }
  });

  it('starts a sibling of an SSH workspace on this computer, from the project rather than its clone', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);

    await launch(service, { workspaceId: 'w-box' }, { destination: 'workspace', host: 'local' });

    const params = vi.mocked(dependencies.createWorkspace).mock.lastCall![0];
    expect(params).toMatchObject({
      projectId: 'api',
      environment: { kind: 'local' },
    });
    expect(params).not.toHaveProperty('location');
    expect(params).not.toHaveProperty('sourceWorkspaceId');
  });

  it('shares the source workspace’s clone when the host is the one it runs on', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);

    const result = await launch(
      service,
      { workspaceId: 'w-box' },
      { destination: 'workspace', host: 'box' }
    );

    expect(dependencies.createWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sourceWorkspaceId: 'w-box',
        location: expect.objectContaining({ kind: 'ssh', hostId: 'box' }),
      })
    );
    expect(result.destination).toMatchObject({
      kind: 'workspace',
      host: 'Build box',
    });
  });

  it('needs the current branch on origin to start it on another machine', async () => {
    const isBranchOnOrigin = vi.fn(async () => false);
    const service = new KomlaOperationService(createDependencies({ isBranchOnOrigin }));

    await expect(
      launch(
        service,
        { workspaceId: 'w-local' },
        { destination: 'workspace', host: 'box', fromCurrentBranch: true }
      )
    ).rejects.toMatchObject({ code: 'CURRENT_BRANCH_NOT_PUSHED' });
    expect(isBranchOnOrigin).toHaveBeenCalledWith('api', 'feature');
  });

  it('starts from an SSH workspace’s current branch only on its host', async () => {
    // This computer's repository can't tell which of the host's commits origin has.
    const isBranchOnOrigin = vi.fn(async () => true);
    const dependencies = createDependencies({ isBranchOnOrigin });
    const service = new KomlaOperationService(dependencies);

    await expect(
      launch(
        service,
        { workspaceId: 'w-box' },
        { destination: 'workspace', host: 'local', fromCurrentBranch: true }
      )
    ).rejects.toMatchObject({ code: 'CURRENT_BRANCH_ON_ANOTHER_MACHINE' });
    expect(isBranchOnOrigin).not.toHaveBeenCalled();
    expect(dependencies.createWorkspace).not.toHaveBeenCalled();
  });

  it('refuses a tab, a draft, a folder project on a host, and a host not set up', async () => {
    const service = new KomlaOperationService(
      createDependencies({ isSshHostReady: (id) => id !== 'gpu' })
    );
    await expect(
      launch(service, { workspaceId: 'w-local' }, { destination: 'tab', host: 'local' })
    ).rejects.toMatchObject({ code: 'INVALID_AGENT_DESTINATION_OPTIONS' });
    await expect(
      launch(service, {}, { destination: 'workspace', project: 'API', draft: true, host: 'box' })
    ).rejects.toMatchObject({ code: 'INVALID_AGENT_DESTINATION_OPTIONS' });
    await expect(
      launch(service, {}, { destination: 'workspace', project: 'Notes', host: 'box' })
    ).rejects.toMatchObject({ code: 'SSH_HOST_PROJECT_UNSUPPORTED' });
    await expect(
      launch(service, {}, { destination: 'workspace', project: 'API', host: 'gpu' })
    ).rejects.toMatchObject({ code: 'SSH_HOST_NOT_READY' });
  });

  it('opens Add SSH Host for an unknown address from this computer, and never connects to it', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);

    await expect(
      launch(service, {}, { destination: 'workspace', project: 'API', host: 'me@new-box.lan' })
    ).rejects.toMatchObject({
      code: 'SSH_HOST_NOT_FOUND',
      message: expect.stringContaining('opened Add SSH Host'),
    });
    expect(dependencies.openAddSshHost).toHaveBeenCalledWith('me@new-box.lan');
    expect(dependencies.createWorkspace).not.toHaveBeenCalled();

    // A bare name is no address to fill in.
    await expect(
      launch(service, {}, { destination: 'workspace', project: 'API', host: 'nowhere' })
    ).rejects.toMatchObject({ code: 'SSH_HOST_NOT_FOUND' });
    expect(dependencies.openAddSshHost).toHaveBeenCalledTimes(1);
  });

  it('shows an SSH host’s agent neither a dialog nor the names of the other hosts', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);

    const failure = launch(
      service,
      { workspaceId: 'w-box', sshHostId: 'box' },
      { destination: 'workspace', host: 'me@new-box.lan' }
    );

    await expect(failure).rejects.toMatchObject({ code: 'SSH_HOST_NOT_FOUND' });
    await expect(failure).rejects.not.toMatchObject({
      message: expect.stringContaining('gpu'),
    });
    expect(dependencies.openAddSshHost).not.toHaveBeenCalled();
  });

  it('keeps remote control’s SSH-only callers off this computer', async () => {
    const service = new KomlaOperationService(createDependencies());
    await expect(
      launch(
        service,
        { sshOnly: true },
        { destination: 'workspace', project: 'API', host: 'local' }
      )
    ).rejects.toMatchObject({ code: 'SSH_HOSTS_ONLY' });
  });
});

describe('agent.launch --host from an SSH host', () => {
  const fromBox = {
    workspaceId: 'w-box',
    terminalId: 't-box',
    sshHostId: 'box',
  };

  it('starts on its own host without asking', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);

    await launch(service, fromBox, { destination: 'workspace', host: 'box' });

    expect(dependencies.approveHostLaunch).not.toHaveBeenCalled();
    expect(dependencies.createWorkspace).toHaveBeenCalled();
  });

  it('asks the user before starting on another machine, showing what would start', async () => {
    const dependencies = createDependencies();
    const service = new KomlaOperationService(dependencies);

    await launch(service, fromBox, {
      destination: 'workspace',
      host: 'local',
      name: 'Hotfix',
      command: ['claude', 'fix it'],
    });

    expect(dependencies.approveHostLaunch).toHaveBeenCalledWith(
      {
        fromHost: { id: 'box', name: 'Build box' },
        target: 'this computer',
        callerWorkspaceId: 'w-box',
        callerTerminalId: 't-box',
        project: 'API',
        name: 'Hotfix',
        agent: 'Claude Code',
        command: "claude 'fix it'",
      },
      expect.any(AbortSignal)
    );
    expect(dependencies.createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ environment: { kind: 'local' } })
    );
    expect(dependencies.allowHostLaunchTarget).not.toHaveBeenCalled();
  });

  it('remembers “always” only for that host and target, and still asks for other targets', async () => {
    const allowedTargets: Array<'local' | `ssh:${string}`> = [];
    const dependencies = createDependencies({
      listSshHosts: () =>
        hosts.map((host) =>
          host.id === 'box' && allowedTargets.length > 0
            ? { ...host, launchTargets: [...allowedTargets] }
            : host
        ),
      approveHostLaunch: vi.fn(async () => 'always' as const),
      allowHostLaunchTarget: vi.fn((_hostId, target) => {
        allowedTargets.push(target);
      }),
    });
    const service = new KomlaOperationService(dependencies);

    await launch(service, fromBox, { destination: 'workspace', host: 'gpu' });
    await launch(service, fromBox, { destination: 'workspace', host: 'gpu' });

    expect(dependencies.allowHostLaunchTarget).toHaveBeenCalledWith('box', 'ssh:gpu');
    expect(dependencies.approveHostLaunch).toHaveBeenCalledTimes(1);
    expect(dependencies.createWorkspace).toHaveBeenCalledTimes(2);

    // Allowing box -> gpu does not allow box -> local without asking.
    await launch(service, fromBox, { destination: 'workspace', host: 'local' });
    expect(dependencies.approveHostLaunch).toHaveBeenCalledTimes(2);
    expect(dependencies.allowHostLaunchTarget).toHaveBeenCalledWith('box', 'local');

    // A command runs whatever it names, so it still asks even on an allowed target.
    await launch(service, fromBox, { destination: 'workspace', host: 'gpu', command: ['sh'] });
    expect(dependencies.approveHostLaunch).toHaveBeenCalledTimes(3);
  });

  it('keeps its agents out of this computer’s folder projects, and other hosts’ names', async () => {
    const dependencies = createDependencies({ isSshHostReady: (id) => id !== 'gpu' });
    const service = new KomlaOperationService(dependencies);

    await expect(
      launch(service, fromBox, { destination: 'workspace', project: 'Notes', host: 'local' })
    ).rejects.toMatchObject({ code: 'SSH_HOST_PROJECT_UNSUPPORTED' });
    const notReady = launch(service, fromBox, { destination: 'workspace', host: '10.0.0.7:2222' });
    // As for a host Komla doesn't have, so the answer doesn't tell which hosts there are.
    const unknown = launch(service, fromBox, { destination: 'workspace', host: '10.9.9.9' });
    await expect(notReady).rejects.toMatchObject({ code: 'SSH_HOST_NOT_FOUND' });
    const [notReadyError, unknownError] = await Promise.all([
      notReady.catch((error: Error) => error.message),
      unknown.catch((error: Error) => error.message),
    ]);
    expect(notReadyError).toBe(unknownError);
    expect(dependencies.approveHostLaunch).not.toHaveBeenCalled();
  });

  it('starts nothing when the user declines or doesn’t answer', async () => {
    for (const [decision, code] of [
      ['cancel', 'HOST_LAUNCH_DECLINED'],
      ['unanswered', 'HOST_LAUNCH_UNAPPROVED'],
    ] as const) {
      const dependencies = createDependencies({
        approveHostLaunch: vi.fn(async () => decision),
      });
      const service = new KomlaOperationService(dependencies);

      await expect(
        launch(service, fromBox, { destination: 'workspace', host: 'local' })
      ).rejects.toMatchObject({ code });
      expect(dependencies.createWorkspace).not.toHaveBeenCalled();
    }
  });

  it('starts the agent the user approved, whichever is the default by then', async () => {
    let lastUsed = 'codex';
    const dependencies = createDependencies({
      getActivePresets: () => [{ presetId: lastUsed, lastUsedAt: 1 }],
      approveHostLaunch: vi.fn(async () => {
        lastUsed = 'claude';
        return 'always' as const;
      }),
    });

    await launch(new KomlaOperationService(dependencies), fromBox, {
      destination: 'workspace',
      host: 'local',
    });

    expect(dependencies.approveHostLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'Codex' }),
      expect.any(AbortSignal)
    );
    expect(dependencies.createWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ presetId: 'codex' })
    );
    expect(dependencies.allowHostLaunchTarget).toHaveBeenCalledWith('box', 'local');
  });

  it('starts nothing when the user keeps agents from the approved mode while deciding', async () => {
    const withMode = (agentLaunch: 'always' | 'never'): AgentPreset => ({
      ...codex,
      launchModes: [{ id: 'plan', name: 'Plan', arguments: '--plan', agentLaunch }],
    });
    let current = withMode('always');
    const dependencies = createDependencies({
      listPresets: () => [claude, current],
      approveHostLaunch: vi.fn(async () => {
        current = withMode('never');
        return 'always' as const;
      }),
    });

    await expect(
      launch(new KomlaOperationService(dependencies), fromBox, {
        destination: 'workspace',
        host: 'local',
        mode: 'plan',
      })
    ).rejects.toMatchObject({ code: 'AGENT_MODE_REQUIRES_USER' });
    expect(dependencies.createWorkspace).not.toHaveBeenCalled();
    expect(dependencies.allowHostLaunchTarget).not.toHaveBeenCalled();
  });

  it('starts nothing when the agent was turned off, or first appeared, while deciding', async () => {
    for (const [before, after, request] of [
      [['codex'], [], { preset: 'codex' }],
      [[], ['claude'], {}],
    ] as const) {
      let active: readonly string[] = before;
      const dependencies = createDependencies({
        getActivePresets: () => active.map((presetId) => ({ presetId, lastUsedAt: 1 })),
        approveHostLaunch: vi.fn(async () => {
          active = after;
          return 'apply' as const;
        }),
      });

      await expect(
        launch(new KomlaOperationService(dependencies), fromBox, {
          destination: 'workspace',
          host: 'local',
          ...request,
        })
      ).rejects.toThrow();
      expect(dependencies.approveHostLaunch).toHaveBeenCalledTimes(1);
      expect(dependencies.createWorkspace).not.toHaveBeenCalled();
    }
  });

  it('stops asking once the wait runs out', async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      const dependencies = createDependencies({
        approveHostLaunch: vi.fn(
          (_request, signal: AbortSignal) =>
            new Promise<'unanswered'>((resolve) => {
              signal.addEventListener('abort', () => {
                aborted = true;
                resolve('unanswered');
              });
            })
        ),
      });
      const service = new KomlaOperationService(dependencies);

      const result = launch(service, fromBox, {
        destination: 'workspace',
        host: 'local',
      });
      const failure = expect(result).rejects.toMatchObject({
        code: 'HOST_LAUNCH_UNAPPROVED',
      });
      await vi.advanceTimersByTimeAsync(HOST_LAUNCH_APPROVAL_MS);
      await failure;
      expect(aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('parseHostAddress', () => {
  it('reads user@host[:port] and ssh:// forms, but not a bare name', () => {
    expect(parseHostAddress('dev@box')).toEqual({
      user: 'dev',
      hostname: 'box',
    });
    expect(parseHostAddress('box.example.com:2200')).toEqual({
      hostname: 'box.example.com',
      port: 2200,
    });
    expect(parseHostAddress('ssh://dev@[::1]:22')).toEqual({
      user: 'dev',
      hostname: '::1',
      port: 22,
    });
    expect(parseHostAddress('build-box')).toBeUndefined();
    expect(parseHostAddress('box:99999')).toBeUndefined();
    expect(parseHostAddress('a b')).toBeUndefined();
  });
});

describe('workspace.move', () => {
  function moving(overrides: Partial<KomlaOperationDependencies> = {}) {
    vi.useFakeTimers();
    const dependencies = createDependencies({
      moveBlocker: () => undefined,
      isMovingWorkspace: () => false,
      moveWorkspace: vi.fn(async () => {}),
      ...overrides,
    });
    return { dependencies, service: new KomlaOperationService(dependencies) };
  }
  const move = (
    service: KomlaOperationService,
    context: Parameters<KomlaOperationService['execute']>[0],
    host: string
  ) => service.execute(context, parseKomlaOperation({ type: 'workspace.move', host }));

  it('moves after the turn, telling the agent to carry on only if it asked mid-turn', async () => {
    const { dependencies, service } = moving({ isAgentTurnActive: () => false });
    const result = await move(service, { workspaceId: 'w-local', terminalId: 't-local' }, 'box');
    expect(result).toEqual({
      move: { workspaceId: 'w-local', host: 'Build box', afterTurn: false },
    });
    await vi.runAllTimersAsync();
    expect(dependencies.moveWorkspace).toHaveBeenCalledWith(
      'w-local',
      { kind: 'ssh', hostId: 'box' },
      false,
      undefined
    );
    vi.useRealTimers();
  });

  it('refuses a second move while one waits or runs, naming where the first goes', async () => {
    const { service } = moving({ isAgentTurnActive: () => true });
    await move(service, { workspaceId: 'w-local', terminalId: 't-local' }, 'box');
    await expect(
      move(service, { workspaceId: 'w-local', terminalId: 't-local' }, 'gpu')
    ).rejects.toMatchObject({
      code: 'WORKSPACE_MOVE_IN_PROGRESS',
      message: expect.stringContaining('Build box'),
    });

    const running = moving({ isMovingWorkspace: () => true });
    await expect(
      move(running.service, { workspaceId: 'w-local', terminalId: 't-local' }, 'box')
    ).rejects.toMatchObject({ code: 'WORKSPACE_MOVE_IN_PROGRESS' });
    vi.useRealTimers();
  });

  it('keeps the workspace where it is when the user stops the turn', async () => {
    let endTurn: (end: 'done' | 'stopped') => void = () => {};
    const { dependencies, service } = moving({
      isAgentTurnActive: () => true,
      watchAgentTurnEnd: vi.fn((_workspaceId, _terminalId, onEnd) => {
        endTurn = onEnd as typeof endTurn;
        return () => {};
      }),
    });
    await move(service, { workspaceId: 'w-local', terminalId: 't-local' }, 'box');
    endTurn('stopped');
    expect(dependencies.moveWorkspace).toHaveBeenCalledWith(
      'w-local',
      { kind: 'ssh', hostId: 'box' },
      true,
      'Its turn was interrupted before it finished.'
    );
    vi.useRealTimers();
  });

  it('refuses while another tab works, which the move would stop', async () => {
    const busy = { ...local, terminals: [{ id: 't-local' }, { id: 't-other', agentActive: true }] };
    const { service } = moving({
      getWorkspace: (id) => (id === 'w-local' ? busy : undefined),
      findWorkspaceByTerminalId: () => busy,
      listWorkspaces: () => [busy],
    });
    await expect(
      move(service, { workspaceId: 'w-local', terminalId: 't-local' }, 'box')
    ).rejects.toMatchObject({
      code: 'WORKSPACE_BUSY',
      message: expect.stringContaining('the move'),
    });
    vi.useRealTimers();
  });

  it("tells an agent on an SSH host nothing of the user's other hosts", async () => {
    const elsewhere = hosts.map((host) =>
      host.id === 'box' ? { ...host, launchesElsewhere: true } : host
    );
    const { service } = moving({
      listSshHosts: () => elsewhere,
      isSshHostReady: (id) => id !== 'gpu',
    });
    const fromBox = { workspaceId: 'w-box', terminalId: 't-box', sshHostId: 'box' };
    const error = await move(service, fromBox, 'gpu').catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'SSH_HOST_NOT_FOUND' });
    expect((error as Error).message).not.toContain('gpu');

    const result = await move(service, fromBox, 'local');
    expect(result).toMatchObject({ move: { host: 'local' } });
    vi.useRealTimers();
  });

  it('asks the user before an agent on an SSH host moves its workspace elsewhere', async () => {
    const approveHostLaunch = vi
      .fn()
      .mockResolvedValueOnce('cancel')
      .mockResolvedValueOnce('unanswered')
      .mockResolvedValueOnce('apply')
      .mockResolvedValueOnce('always');
    const allowHostLaunchTarget = vi.fn();
    const { dependencies, service } = moving({
      approveHostLaunch,
      allowHostLaunchTarget,
      isAgentTurnActive: () => false,
    });
    const fromBox = { workspaceId: 'w-box', terminalId: 't-box', sshHostId: 'box' };

    await expect(move(service, fromBox, 'local')).rejects.toMatchObject({
      code: 'HOST_MOVE_DECLINED',
    });
    await expect(move(service, fromBox, 'local')).rejects.toMatchObject({
      code: 'HOST_MOVE_UNAPPROVED',
    });
    expect(approveHostLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'move',
        fromHost: { id: 'box', name: 'Build box' },
        target: 'this computer',
        callerWorkspaceId: 'w-box',
      }),
      expect.any(AbortSignal)
    );

    const once = await move(service, fromBox, 'local');
    expect(once).toMatchObject({ move: { workspaceId: 'w-box', host: 'local', afterTurn: false } });
    expect(allowHostLaunchTarget).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(dependencies.moveWorkspace).toHaveBeenCalledWith(
      'w-box',
      { kind: 'local' },
      false,
      undefined
    );

    await move(service, fromBox, 'gpu');
    expect(allowHostLaunchTarget).toHaveBeenCalledWith('box', 'ssh:gpu');
    vi.useRealTimers();
  });

  it('stops a deferred turn-end move when the target is revoked before the turn ends', async () => {
    let launchTargets: Array<'local' | `ssh:${string}`> | undefined = ['local'];
    let endTurn: ((end: 'done' | 'interrupted') => void) | undefined;
    const { dependencies, service } = moving({
      listSshHosts: () =>
        hosts.map((host) => (host.id === 'box' ? { ...host, launchTargets } : host)),
      isAgentTurnActive: () => true,
      watchAgentTurnEnd: vi.fn((_workspaceId, _terminalId, onEnd) => {
        endTurn = onEnd;
        return () => {};
      }),
    });
    const fromBox = { workspaceId: 'w-box', terminalId: 't-box', sshHostId: 'box' };

    await move(service, fromBox, 'local');
    launchTargets = ['ssh:gpu'];
    endTurn?.('done');

    expect(dependencies.moveWorkspace).toHaveBeenCalledWith(
      'w-box',
      { kind: 'local' },
      true,
      'Agents on Build box are no longer allowed to move workspaces to this computer.'
    );
    vi.useRealTimers();
  });

  it('refuses moving an isolated-only launch mode or custom command onto this computer', async () => {
    const isolatedHosts = hosts.map((host) =>
      host.id === 'box' ? { ...host, isolated: true, launchesElsewhere: true } : host
    );
    const claudeWithYolo: AgentPreset = {
      ...claude,
      launchModes: [
        {
          id: 'yolo',
          name: 'YOLO',
          arguments: '--dangerously-skip-permissions',
          agentLaunch: 'isolated',
        },
      ],
    };
    const yoloOnBox: KomlaOperationWorkspace = {
      ...onBox,
      presetId: 'claude',
      launchModeId: 'yolo',
    };
    const { service } = moving({
      listSshHosts: () => isolatedHosts,
      listPresets: () => [claudeWithYolo, codex],
      getWorkspace: (id) => (id === 'w-box' ? yoloOnBox : undefined),
      findWorkspaceByTerminalId: () => yoloOnBox,
      listWorkspaces: () => [yoloOnBox],
    });
    const fromBox = { workspaceId: 'w-box', terminalId: 't-box', sshHostId: 'box' };
    await expect(move(service, fromBox, 'local')).rejects.toMatchObject({
      code: 'AGENT_MODE_REQUIRES_ISOLATION',
    });

    const customCmd: KomlaOperationWorkspace = {
      ...local,
      presetId: null,
      agentCommand: ['my-agent', '--unsafe'],
    };
    const customService = moving({
      getWorkspace: (id) => (id === 'w-local' ? customCmd : undefined),
      findWorkspaceByTerminalId: () => customCmd,
      listWorkspaces: () => [customCmd],
    }).service;
    await expect(
      move(customService, { workspaceId: 'w-local', terminalId: 't-local' }, 'box')
    ).rejects.toMatchObject({ code: 'AGENT_MODE_REQUIRES_USER' });
    vi.useRealTimers();
  });

  it('stays quiet when a user-initiated move starts before a pending agent turn ends', async () => {
    let endTurn: (end: 'done' | 'stopped') => void = () => {};
    let movingNow = false;
    const { dependencies, service } = moving({
      isAgentTurnActive: () => true,
      isMovingWorkspace: () => movingNow,
      watchAgentTurnEnd: vi.fn((_workspaceId, _terminalId, onEnd) => {
        endTurn = onEnd as typeof endTurn;
        return () => {};
      }),
    });
    await move(service, { workspaceId: 'w-local', terminalId: 't-local' }, 'box');
    movingNow = true;
    endTurn('stopped');
    expect(dependencies.moveWorkspace).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
