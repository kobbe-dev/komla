import { describe, expect, it, vi } from 'vitest';

import {
  checkCommands,
  type CommandCheckDependencies,
} from '../../../src/main/services/settings-command-checks';

import type { Workspace } from '../../../src/shared/types/workspace';

const local = (id: string, extra: Partial<Workspace> = {}) =>
  ({ id, name: id, status: 'active', ...extra }) as Workspace;
const onHost = (id: string, hostId: string, extra: Partial<Workspace> = {}) =>
  local(id, { backend: { kind: 'ssh', hostId } as Workspace['backend'], ...extra });

function deps(
  workspaces: Workspace[],
  overrides: Partial<CommandCheckDependencies> = {}
): CommandCheckDependencies & { run: ReturnType<typeof vi.fn> } {
  const run = vi.fn(async (_kind: string, workspaceId: string) =>
    workspaceId.startsWith('broken')
      ? [{ command: 'command' as const, error: 'sh: 1: jq: not found' }]
      : [{ command: 'command' as const }]
  );
  return {
    listWorkspaces: () => workspaces,
    canRun: (workspace) => workspace.id !== 'away',
    hostName: (hostId) => ({ h1: 'devbox', h2: 'buildbox' })[hostId],
    shows: () => true,
    run,
    ...overrides,
  } as CommandCheckDependencies & { run: ReturnType<typeof vi.fn> };
}

describe('checkCommands', () => {
  it('runs a workspace item once locally and once on each SSH host, naming where', async () => {
    const dependencies = deps([
      local('web'),
      local('web-2'),
      onHost('broken-api', 'h1', { customName: 'API' }),
      onHost('api-2', 'h1'),
    ]);

    const checks = await checkCommands([{ kind: 'status-item', id: 'tests' }], dependencies);

    expect(checks).toEqual({
      failed: 1,
      runs: [
        {
          kind: 'status-item',
          id: 'tests',
          command: 'command',
          ranOn: 'this computer',
          workspace: 'web',
        },
        {
          kind: 'status-item',
          id: 'tests',
          command: 'command',
          ranOn: 'devbox',
          workspace: 'API',
          error: 'sh: 1: jq: not found',
        },
      ],
    });
  });

  it("names the hosts that aren't connected, and doesn't run there", async () => {
    const dependencies = deps([onHost('away', 'h2'), onHost('api', 'h1')]);

    const checks = await checkCommands([{ kind: 'sidebar-panel', id: 'log' }], dependencies);

    expect(checks.runs.map(({ ranOn }) => ranOn)).toEqual(['devbox']);
    expect(checks.notConnected).toEqual(['buildbox']);
    expect(dependencies.run).not.toHaveBeenCalledWith('sidebar-panel', 'away', 'log');
  });

  it('runs one on this computer once, for a workspace when it runs for each', async () => {
    const dependencies = deps([onHost('api', 'h1'), local('web')]);

    const checks = await checkCommands(
      [
        { kind: 'status-item', id: 'usage', runOn: 'local' },
        { kind: 'status-item', id: 'pr', runOn: 'local-per-workspace' },
      ],
      dependencies
    );

    expect(dependencies.run.mock.calls).toEqual([
      ['status-item', '', 'usage'],
      ['status-item', 'api', 'pr'],
    ]);
    expect(checks.runs.map(({ ranOn, workspace }) => [ranOn, workspace])).toEqual([
      ['this computer', undefined],
      ['this computer', 'api'],
    ]);
  });

  it("leaves out the Trash and workspaces that don't show it", async () => {
    const dependencies = deps(
      [local('old', { status: 'trashed' }), local('other'), onHost('api', 'h1')],
      { shows: (_kind, workspaceId) => workspaceId !== 'other' }
    );

    await checkCommands([{ kind: 'status-item', id: 'tests' }], dependencies);

    expect(dependencies.run.mock.calls).toEqual([['status-item', 'api', 'tests']]);
  });

  it("leaves out workspaces whose folders aren't made yet, and says why one ran nowhere", async () => {
    const dependencies = deps(
      [local('new', { provisioning: true }), local('web'), onHost('api', 'h1')],
      {
        shows: (_kind, workspaceId, id) =>
          id === 'only-new' ? workspaceId === 'new' : id !== 'typo' && workspaceId !== 'api',
      }
    );

    const checks = await checkCommands(
      [
        { kind: 'status-item', id: 'tests' },
        { kind: 'status-item', id: 'typo' },
        { kind: 'sidebar-panel', id: 'usage', runOn: 'local' },
        { kind: 'status-item', id: 'pr', runOn: 'local-per-workspace' },
        { kind: 'status-item', id: 'only-new' },
      ],
      dependencies
    );

    expect(dependencies.run.mock.calls).toEqual([
      ['status-item', 'web', 'tests'],
      ['sidebar-panel', '', 'usage'],
      ['status-item', 'web', 'pr'],
    ]);
    expect(checks.notChecked).toEqual([
      { kind: 'status-item', id: 'typo', reason: 'no workspace shows it' },
      {
        kind: 'status-item',
        id: 'only-new',
        reason: "the workspaces that show it have no folder to run in yet, or one Komla can't use",
      },
    ]);
  });

  it("doesn't run one on this computer that no workspace shows", async () => {
    const dependencies = deps([local('web')], { shows: () => false });

    const checks = await checkCommands(
      [{ kind: 'status-item', id: 'clock', runOn: 'local' }],
      dependencies
    );

    expect(dependencies.run).not.toHaveBeenCalled();
    expect(checks.notChecked).toEqual([
      { kind: 'status-item', id: 'clock', reason: 'no workspace shows it' },
    ]);
  });

  it('names a host every target needed once, and no target as unchecked for it', async () => {
    const dependencies = deps([onHost('away', 'h2')]);

    const checks = await checkCommands(
      [
        { kind: 'status-item', id: 'one' },
        { kind: 'status-item', id: 'two' },
      ],
      dependencies
    );

    expect(checks).toEqual({ failed: 0, runs: [], notConnected: ['buildbox'] });
  });

  it("counts a run still going as not failed, and keeps the others' results", async () => {
    const dependencies = deps([local('web')], {
      run: vi.fn(async () => [
        { command: 'command' as const },
        { command: 'popoverCommand' as const, stillRunning: true as const },
      ]),
    });

    await expect(
      checkCommands([{ kind: 'status-item', id: 'slow' }], dependencies)
    ).resolves.toMatchObject({
      failed: 0,
      runs: [{ command: 'command' }, { command: 'popoverCommand', stillRunning: true }],
    });
  });

  it("says where one couldn't run when Komla tried, as when its host went away since", async () => {
    const dependencies = deps([local('web'), onHost('api', 'h1')], {
      run: vi.fn(async () => undefined),
    });

    await expect(
      checkCommands([{ kind: 'status-item', id: 'tests' }], dependencies)
    ).resolves.toEqual({
      failed: 0,
      runs: [],
      notConnected: ['devbox'],
      notChecked: [
        {
          kind: 'status-item',
          id: 'tests',
          reason: "it couldn't run when Komla tried, as when its workspace went away",
        },
      ],
    });
  });

  it('runs one on this computer while the workspaces that show it are still being made', async () => {
    const dependencies = deps([local('new', { provisioning: true })]);

    await checkCommands([{ kind: 'status-item', id: 'clock', runOn: 'local' }], dependencies);

    expect(dependencies.run.mock.calls).toEqual([['status-item', '', 'clock']]);
  });
});
