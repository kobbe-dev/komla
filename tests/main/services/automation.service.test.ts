import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../../../src/shared/constants/ipc-channels';

import type { Automation, HostAutomation } from '../../../src/shared/types/automation';

type LaunchLocal = (
  automation: Automation,
  request: { trigger: 'schedule' | 'manual'; startedAt: number }
) => Promise<{ workspaceId: string }>;

const { dependencies, create, broadcastWhenReady, chat } = vi.hoisted(() => ({
  dependencies: {} as { launchLocal?: unknown; compileForHost?: unknown },
  chat: { enabled: false },
  create: vi.fn(),
  broadcastWhenReady: vi.fn(),
}));

vi.mock('../../../src/main/services/automation/automation-service', () => ({
  AutomationService: class {
    constructor(given: { launchLocal: unknown; compileForHost: unknown }) {
      dependencies.launchLocal = given.launchLocal;
      dependencies.compileForHost = given.compileForHost;
    }
  },
}));
vi.mock('../../../src/main/services/automation/host-client', () => ({
  createAutomationHostClient: () => ({}),
}));
vi.mock('../../../src/main/services/automation/local-store', () => ({
  LocalAutomationStore: class {},
}));
vi.mock('../../../src/main/services/agent-preset.service', () => ({
  agentPresetService: {
    getPresetForWorkspace: () => ({
      id: 'codex',
      name: 'Codex',
      openInChat: chat.enabled,
      launchModes: [],
      promptCommand: 'codex {{prompt}}',
    }),
    resolvePresetCommand: () => 'codex prompt',
    resolvePosixPromptTemplate: () => ({
      promptCommand: 'codex {{prompt}}',
      openCommand: 'codex',
    }),
  },
}));
vi.mock('../../../src/main/services/config.service', () => ({
  configService: {
    get: () => ({ agentChatEnabled: chat.enabled }),
    getWorkspaceSyncDeviceId: () => 'device-1',
  },
}));
vi.mock('../../../src/main/services/git.service', () => ({ gitService: {} }));
vi.mock('../../../src/main/services/paths', () => ({ getKomlaBasePath: () => '/komla' }));
vi.mock('../../../src/main/services/project.service', () => ({
  projectService: { get: () => ({ id: 'p1', kind: 'git' }) },
}));
vi.mock('../../../src/main/services/remote-companion.service', () => ({
  remoteCompanionService: {},
}));
vi.mock('../../../src/main/services/ssh-host.service', () => ({ sshHostService: {} }));
vi.mock('../../../src/main/services/ssh-workspace.service', () => ({ sshWorkspaceService: {} }));
vi.mock('../../../src/main/services/window.service', () => ({
  windowService: { getMainWindowId: () => 'main-window', broadcastWhenReady },
}));
vi.mock('../../../src/main/services/workspace.service', () => ({
  workspaceService: { create },
}));

describe('an automation run on this computer', () => {
  const automation = {
    name: 'Nightly deps',
    projectId: 'p1',
    prompt: 'Update the dependencies.',
    schedule: { timeZone: 'Europe/Oslo' },
  } as Automation;
  const workspace = { id: 'ws-run', projectId: 'p1' };
  let launchLocal: LaunchLocal;

  beforeEach(async () => {
    chat.enabled = false;
    broadcastWhenReady.mockClear();
    create.mockReset().mockResolvedValue(workspace);
    await import('../../../src/main/services/automation.service');
    launchLocal = dependencies.launchLocal as LaunchLocal;
  });

  it('keeps the normal single-agent chat path but rejects chat in a team', async () => {
    chat.enabled = true;
    const { compileTeam } = await import('../../../src/main/services/automation.service');
    const single: Automation = {
      ...automation,
      scratch: true,
      projectId: undefined,
    };
    await launchLocal(single, { trigger: 'manual', startedAt: Date.now() });
    expect(create.mock.calls[0][0]).not.toHaveProperty('automationGroup');
    expect(create.mock.calls[0][0]).not.toHaveProperty('initialCommand');
    expect(() =>
      compileTeam({
        ...single,
        team: {
          primary: { name: 'First', id: 'a' },
          additional: [{ id: 'b', name: 'Second', prompt: 'Research' }],
        },
      })
    ).toThrow('terminal agent');
  });

  it.each([
    { presetId: 'deleted' },
    { launchModeId: 'gone' },
    { reasoningLevelId: 'gone' },
    { extraArguments: 'a\nb' },
  ])('preflights the entire group before workspace creation %o', async (stale) => {
    const { compileTeam } = await import('../../../src/main/services/automation.service');
    expect(() =>
      compileTeam({
        ...automation,
        team: {
          primary: { id: 'a', name: 'First' },
          additional: [{ id: 'b', name: 'Second', prompt: 'Research', ...stale }],
        },
      })
    ).toThrow('Second');
    expect(create).not.toHaveBeenCalled();
  });

  // Windows bring a workspace someone asked for into sight, and leave a scheduled one be.
  it.each([
    { trigger: 'schedule' as const, scheduled: true },
    { trigger: 'manual' as const, scheduled: false },
  ])('tells windows whether its schedule started it: $trigger', async ({ trigger, scheduled }) => {
    await launchLocal(automation, { trigger, startedAt: Date.UTC(2026, 9, 15, 7) });

    expect(broadcastWhenReady).toHaveBeenCalledWith(IPC.WORKSPACE_CREATED, workspace, {
      scheduled,
    });
  });
  it('starts each run of a scratch automation in a new Scratch workspace, outside any project', async () => {
    const scratch = { ...automation, projectId: undefined, scratch: true } as Automation;

    await launchLocal(scratch, { trigger: 'manual', startedAt: Date.UTC(2026, 9, 15, 7) });

    const params = create.mock.calls[0]?.[0];
    expect(params).toMatchObject({
      mode: 'directory',
      scratch: true,
      customName: 'Nightly deps',
      initialPrompt: 'Update the dependencies.',
      environment: { kind: 'local' },
    });
    expect(params).not.toHaveProperty('projectId');
    expect(params).not.toHaveProperty('branchName');
  });

  it('starts each run in the folder itself, as Open Folder opens it', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'komla-automation-folder-'));
    const inFolder = { ...automation, projectId: undefined, folder } as Automation;

    await launchLocal(inFolder, { trigger: 'manual', startedAt: Date.UTC(2026, 9, 15, 7) });

    const params = create.mock.calls[0]?.[0];
    expect(params).toMatchObject({ mode: 'directory', directoryPath: folder });
    expect(params).not.toHaveProperty('projectId');
    expect(params).not.toHaveProperty('scratch');
    expect(params).not.toHaveProperty('branchName');
  });

  it('fails a run while its folder is missing', async () => {
    const folder = join(tmpdir(), 'komla-automation-missing-folder');
    const inFolder = { ...automation, projectId: undefined, folder } as Automation;

    await expect(
      launchLocal(inFolder, { trigger: 'manual', startedAt: Date.UTC(2026, 9, 15, 7) })
    ).rejects.toThrow('isn’t a folder');
    expect(create).not.toHaveBeenCalled();
  });
});

describe('an automation run on an SSH host', () => {
  it('has the host start each run of a folder automation in that folder', async () => {
    await import('../../../src/main/services/automation.service');
    const compileForHost = dependencies.compileForHost as (
      automation: Automation
    ) => Promise<HostAutomation>;

    const compiled = await compileForHost({
      id: 'summary',
      name: 'Daily summary',
      prompt: 'Summarize yesterday.',
      folder: '~/notes',
      target: { kind: 'ssh', hostId: 'host-1' },
      presetId: 'codex',
      schedule: { cron: '0 9 * * *', timeZone: 'Europe/Oslo' },
      enabled: true,
      missedRunGraceMinutes: 720,
      createdAt: 1,
      updatedAt: 2,
    });

    expect(compiled).toMatchObject({ folder: '~/notes', desktop: { presetId: 'codex' } });
    expect(compiled).not.toHaveProperty('scratch');
    expect(compiled).not.toHaveProperty('project');
  });

  it('has the host start each run of a scratch automation in a Scratch workspace', async () => {
    await import('../../../src/main/services/automation.service');
    const compileForHost = dependencies.compileForHost as (
      automation: Automation
    ) => Promise<HostAutomation>;

    const compiled = await compileForHost({
      id: 'summary',
      name: 'Daily summary',
      prompt: 'Summarize yesterday.',
      scratch: true,
      target: { kind: 'ssh', hostId: 'host-1' },
      presetId: 'codex',
      schedule: { cron: '0 9 * * *', timeZone: 'Europe/Oslo' },
      enabled: true,
      missedRunGraceMinutes: 720,
      createdAt: 1,
      updatedAt: 2,
    });

    expect(compiled).toEqual({
      schema: 1,
      id: 'summary',
      name: 'Daily summary',
      prompt: 'Summarize yesterday.',
      enabled: true,
      schedule: { cron: '0 9 * * *', timeZone: 'Europe/Oslo' },
      missedRunGraceMinutes: 720,
      scratch: true,
      launch: { agentName: 'Codex', promptCommand: 'codex {{prompt}}', openCommand: 'codex' },
      desktop: { presetId: 'codex' },
      createdAt: 1,
      updatedAt: 2,
      writtenBy: 'device-1',
    });
  });
});
