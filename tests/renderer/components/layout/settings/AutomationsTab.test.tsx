/**
 * @vitest-environment jsdom
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AutomationsTab } from '../../../../../src/renderer/components/layout/settings/AutomationsTab';
import { TooltipProvider } from '../../../../../src/renderer/components/ui/tooltip';

import type {
  Automation,
  AutomationTargetSnapshot,
} from '../../../../../src/shared/types/automation';
import type { ActivePresetEntry, AgentPreset } from '../../../../../src/renderer/types';

vi.mock('../../../../../src/renderer/components/layout/settings/AutomationEditorDialog', () => ({
  AutomationEditorDialog: ({
    automation,
    routine,
    template,
  }: {
    automation: Automation | null;
    routine?: Automation[];
    template?: { label: string };
  }) => (
    <div data-editing={routine ? routine.map((member) => member.id).join() : automation?.id}>
      Automation editor for {automation?.name ?? template?.label ?? 'a new automation'}
    </div>
  ),
}));

const store = {
  snapshots: [] as AutomationTargetSnapshot[],
  hasLoaded: true,
  loadAutomations: vi.fn(),
  subscribeToChanges: vi.fn(() => () => {}),
  saveAutomation: vi.fn(),
  setAutomationEnabled: vi.fn(),
  deleteAutomation: vi.fn(),
  runAutomationNow: vi.fn(),
};
vi.mock('../../../../../src/renderer/stores/automations.store', () => ({
  useAutomationsStore: () => store,
}));

vi.mock('../../../../../src/renderer/stores/projects.store', () => ({
  useProjectsStore: (selector: (state: { projects: unknown[] }) => unknown) =>
    selector({ projects: [{ id: 'p1', name: 'web-app' }] }),
}));

const claudePreset: AgentPreset = {
  id: 'claude',
  name: 'Claude Code',
  openCommand: 'claude',
  promptCommand: 'claude "{{prompt}}"',
  launchModes: [
    { id: 'auto', name: 'Auto', arguments: '--dangerously-skip-permissions', color: 'amber' },
  ],
  isBuiltIn: true,
  isDefault: true,
  order: 0,
};

const codexPreset: AgentPreset = {
  id: 'codex',
  name: 'Codex',
  openCommand: 'codex',
  promptCommand: 'codex "{{prompt}}"',
  launchModes: [{ id: 'full-auto', name: 'Full auto', arguments: '--full-auto', color: 'emerald' }],
  isBuiltIn: true,
  isDefault: false,
  order: 1,
};

const agentPresetsStore = {
  presets: [claudePreset, codexPreset] as AgentPreset[],
  activePresets: [
    { presetId: 'claude', lastUsedAt: 200 },
    { presetId: 'codex', lastUsedAt: 100 },
  ] as ActivePresetEntry[],
  loadPresets: vi.fn(),
};

vi.mock('../../../../../src/renderer/stores/agent-presets.store', () => ({
  useAgentPresetsStore: () => agentPresetsStore,
}));

vi.mock('../../../../../src/renderer/stores/ssh-hosts.store', () => ({
  useSshHostsStore: () => ({ hosts: [{ id: 'h1', name: 'devbox' }], loadHosts: vi.fn() }),
}));

const selectWorkspace = vi.fn();
vi.mock('../../../../../src/renderer/stores/workspaces.store', () => ({
  useWorkspacesStore: (selector: (state: unknown) => unknown) =>
    selector({ workspaces: [{ id: 'ws-1' }], selectWorkspace }),
}));

const addToast = vi.fn();
vi.mock('../../../../../src/renderer/stores/toast.store', () => ({
  useToastStore: (selector: (state: { addToast: typeof addToast }) => unknown) =>
    selector({ addToast }),
}));

const automation: Automation = {
  id: 'triage',
  name: 'Morning triage',
  prompt: 'Label new issues',
  projectId: 'p1',
  target: { kind: 'ssh', hostId: 'h1' },
  agentName: 'Codex',
  schedule: { cron: '30 8 * * 1-5', timeZone: 'Europe/Oslo' },
  enabled: true,
  missedRunGraceMinutes: 720,
  createdAt: 1,
  updatedAt: 1,
};

function renderTab(onClose = vi.fn()) {
  render(
    <TooltipProvider>
      <AutomationsTab onClose={onClose} />
    </TooltipProvider>
  );
}

describe('AutomationsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.snapshots = [];
  });

  it('opens a new automation from the empty state', async () => {
    const user = userEvent.setup();
    store.snapshots = [
      { target: { kind: 'local' }, automations: [], runs: {}, scheduler: { available: true } },
    ];
    renderTab();

    expect(screen.getByText('No automations yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New automation' }));

    expect(screen.getByText('Automation editor for a new automation')).toBeInTheDocument();
  });

  it('opens a template in the editor from the empty state', async () => {
    const user = userEvent.setup();
    store.snapshots = [
      { target: { kind: 'local' }, automations: [], runs: {}, scheduler: { available: true } },
    ];
    renderTab();

    expect(screen.getByText('Start from a template')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Morning issue triage/ }));

    expect(screen.getByText('Automation editor for Morning issue triage')).toBeInTheDocument();
  });

  it('marks where each automation runs: its project, one gone from here, or Scratch', () => {
    store.snapshots = [
      {
        target: { kind: 'local' },
        automations: [
          automation,
          { ...automation, id: 'gone', projectId: 'p-gone', projectName: 'old-site' },
          { ...automation, id: 'scratch', projectId: undefined, scratch: true },
        ],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    expect(screen.getByTitle('Runs in web-app')).toHaveTextContent('web-app');
    expect(screen.getByTitle('Runs in old-site')).toHaveTextContent('old-site');
    expect(screen.getByTitle('Runs in a new Scratch workspace')).toHaveTextContent('Scratch');
  });

  it('says why this computer’s automations couldn’t be read', () => {
    store.snapshots = [
      {
        target: { kind: 'local' },
        automations: [],
        runs: {},
        scheduler: { available: true },
        error: 'A newer version of Komla saved the automations on this computer.',
      },
    ];
    renderTab();

    expect(
      screen.getByText('A newer version of Komla saved the automations on this computer.')
    ).toBeInTheDocument();
  });

  it('shows a host’s automations with their schedule, last run, and a link to its workspace', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    store.snapshots = [
      { target: { kind: 'local' }, automations: [], runs: {}, scheduler: { available: true } },
      {
        target: { kind: 'ssh', hostId: 'h1' },
        automations: [automation],
        runs: {
          triage: [
            {
              id: 'r1',
              automationId: 'triage',
              trigger: 'schedule',
              startedAt: Date.now() - 60_000,
              status: 'started',
              workspaceId: 'ws-1',
            },
          ],
        },
        scheduler: { available: false, message: 'cron isn’t installed on this host.' },
      },
    ];
    renderTab(onClose);

    const hostCard = screen.getByText('devbox').closest('section')!;
    expect(within(hostCard).getByText('Weekdays at 08:30')).toBeInTheDocument();
    expect(
      within(hostCard).getByRole('button', { name: 'Switch agent for Morning triage (Codex)' })
    ).toHaveTextContent('Codex');
    expect(within(hostCard).getByTitle('Runs in web-app')).toHaveTextContent('web-app');
    expect(screen.getByText(/cron isn’t installed on this host/)).toBeInTheDocument();
    expect(screen.getByText(/Last run started/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(selectWorkspace).toHaveBeenCalledWith('ws-1');
    expect(onClose).toHaveBeenCalled();
  });

  it('runs, turns off, and edits an automation on its target', async () => {
    const user = userEvent.setup();
    store.runAutomationNow.mockResolvedValue({
      status: 'failed',
      message: 'Start one workspace for this project on this host first.',
    });
    store.snapshots = [
      {
        target: { kind: 'ssh', hostId: 'h1' },
        automations: [automation],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    await user.click(screen.getByRole('button', { name: 'Run Morning triage now' }));
    expect(store.runAutomationNow).toHaveBeenCalledWith({ kind: 'ssh', hostId: 'h1' }, 'triage');
    expect(addToast).toHaveBeenCalledWith(
      'Start one workspace for this project on this host first.',
      'error'
    );

    await user.click(screen.getByRole('switch', { name: 'Turn off Morning triage' }));
    expect(store.setAutomationEnabled).toHaveBeenCalledWith(
      { kind: 'ssh', hostId: 'h1' },
      'triage',
      false
    );

    await user.click(screen.getByRole('button', { name: 'Edit Morning triage' }));
    expect(screen.getByText('Automation editor for Morning triage')).toBeInTheDocument();
  });

  it('keeps the templates once there are automations', async () => {
    const user = userEvent.setup();
    store.snapshots = [
      {
        target: { kind: 'local' },
        automations: [automation],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    expect(screen.getByText('Start from a template')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Flaky test hunt/ }));
    expect(screen.getByText('Automation editor for Flaky test hunt')).toBeInTheDocument();
  });

  it('switches an automation’s agent preset inline without opening the editor', async () => {
    const user = userEvent.setup();
    store.saveAutomation.mockResolvedValue({});
    const localAutomation: Automation = {
      ...automation,
      id: 'local-1',
      target: { kind: 'local' },
      presetId: 'claude',
      launchModeId: 'auto',
      reasoningLevelId: 'high',
      extraArguments: '--verbose',
      startBranch: 'main',
      agentName: undefined,
    };
    store.snapshots = [
      {
        target: { kind: 'local' },
        automations: [localAutomation],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    const trigger = screen.getByRole('button', {
      name: 'Switch agent for Morning triage (Claude Code, Auto)',
    });
    expect(trigger).toHaveTextContent('Claude Code');
    expect(trigger).toHaveTextContent('Auto');

    await user.click(trigger);
    await user.click(screen.getByRole('menuitem', { name: /Show Codex launch modes/ }));

    expect(store.saveAutomation).toHaveBeenCalledWith({
      id: 'local-1',
      previousTarget: { kind: 'local' },
      name: 'Morning triage',
      prompt: 'Label new issues',
      projectId: 'p1',
      target: { kind: 'local' },
      presetId: 'codex',
      extraArguments: '--verbose',
      startBranch: 'main',
      schedule: { cron: '30 8 * * 1-5', timeZone: 'Europe/Oslo' },
      enabled: true,
      missedRunGraceMinutes: 720,
    });
  });

  it('keeps reasoning level when switching launch mode on the same preset', async () => {
    const user = userEvent.setup();
    store.saveAutomation.mockResolvedValue({});
    const localAutomation: Automation = {
      ...automation,
      id: 'local-1',
      target: { kind: 'local' },
      presetId: 'claude',
      reasoningLevelId: 'high',
      agentName: undefined,
    };
    store.snapshots = [
      {
        target: { kind: 'local' },
        automations: [localAutomation],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    await user.click(
      screen.getByRole('button', { name: 'Switch agent for Morning triage (Claude Code)' })
    );
    await user.click(screen.getByRole('menuitem', { name: 'Claude Code, Auto' }));

    expect(store.saveAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'local-1',
        presetId: 'claude',
        launchModeId: 'auto',
        reasoningLevelId: 'high',
      })
    );
  });

  it('disables inline switching when an automation’s project isn’t on this computer', () => {
    store.snapshots = [
      {
        target: { kind: 'ssh', hostId: 'h1' },
        automations: [
          { ...automation, id: 'remote-only', projectId: undefined, projectName: 'other-repo' },
        ],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    expect(
      screen.getByRole('button', { name: 'Switch agent for Morning triage (Codex)' })
    ).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Switch all agents' })).not.toBeInTheDocument();
  });

  it('switches an SSH automation from another device’s agent to Active preset', async () => {
    const user = userEvent.setup();
    store.saveAutomation.mockResolvedValue({});
    const remoteAgentAutomation: Automation = {
      ...automation,
      id: 'ssh-1',
      presetId: undefined,
      agentName: 'Codex',
    };
    store.snapshots = [
      {
        target: { kind: 'ssh', hostId: 'h1' },
        automations: [remoteAgentAutomation],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    await user.click(
      screen.getByRole('button', { name: 'Switch agent for Morning triage (Codex)' })
    );
    await user.click(screen.getByRole('menuitem', { name: 'Active preset (default)' }));

    expect(store.saveAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'ssh-1',
        target: { kind: 'ssh', hostId: 'h1' },
      })
    );
    expect(store.saveAutomation.mock.calls[0][0]).not.toHaveProperty('presetId');
  });

  it('skips saving when the already-selected agent is chosen and reports bulk partial failures', async () => {
    const user = userEvent.setup();
    store.saveAutomation
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('Host unreachable'));
    const first: Automation = {
      ...automation,
      id: 'a1',
      name: 'First',
      target: { kind: 'local' },
      presetId: 'claude',
      agentName: undefined,
    };
    const second: Automation = {
      ...automation,
      id: 'a2',
      name: 'Second',
      target: { kind: 'ssh', hostId: 'h1' },
      presetId: undefined,
      agentName: 'Codex',
    };
    const remoteOnly: Automation = {
      ...automation,
      id: 'a3',
      name: 'Remote only',
      projectId: undefined,
      projectName: 'other-repo',
      target: { kind: 'ssh', hostId: 'h1' },
    };
    store.snapshots = [
      {
        target: { kind: 'local' },
        automations: [first],
        runs: {},
        scheduler: { available: true },
      },
      {
        target: { kind: 'ssh', hostId: 'h1' },
        automations: [second, remoteOnly],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    // Selecting the already-active choice inline is a no-op.
    await user.click(screen.getByRole('button', { name: 'Switch agent for First (Claude Code)' }));
    await user.click(screen.getByRole('menuitem', { name: /Show Claude Code launch modes/ }));
    expect(store.saveAutomation).not.toHaveBeenCalled();

    // Bulk switching to Active preset updates both switchable automations (including remote agentName)
    // and skips the remote-only automation whose project isn't on this computer.
    await user.click(screen.getByRole('button', { name: 'Switch all agents' }));
    await user.click(screen.getByRole('menuitem', { name: 'Active preset (default)' }));

    expect(store.saveAutomation).toHaveBeenCalledTimes(2);
    expect(addToast).toHaveBeenCalledWith('Switched 1 of 2 automations: Host unreachable', 'error');
  });

  it('switches all switchable automations at once from the header menu', async () => {
    const user = userEvent.setup();
    store.saveAutomation.mockResolvedValue({});
    const first: Automation = {
      ...automation,
      id: 'a1',
      name: 'First',
      target: { kind: 'local' },
      presetId: 'claude',
      agentName: undefined,
    };
    const second: Automation = {
      ...automation,
      id: 'a2',
      name: 'Second',
      projectId: undefined,
      scratch: true,
      target: { kind: 'local' },
      presetId: 'codex',
      agentName: undefined,
    };
    const third: Automation = {
      ...automation,
      id: 'a3',
      name: 'Third',
      projectId: undefined,
      scratch: true,
      target: { kind: 'local' },
      presetId: undefined,
      agentName: undefined,
    };
    store.snapshots = [
      {
        target: { kind: 'local' },
        automations: [first, second, third],
        runs: {},
        scheduler: { available: true },
      },
    ];
    renderTab();

    await user.click(screen.getByRole('button', { name: 'Switch all agents' }));
    await user.click(screen.getByRole('menuitem', { name: /Show Codex launch modes/ }));

    expect(store.saveAutomation).toHaveBeenCalledTimes(2);
    expect(store.saveAutomation).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ id: 'a1', presetId: 'codex' })
    );
    expect(store.saveAutomation).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ id: 'a3', presetId: 'codex' })
    );
    expect(addToast).toHaveBeenCalledWith('Switched 2 automations to Codex', 'success');
  });

  describe('routines', () => {
    const seo = (overrides: Partial<Automation>): Automation => ({
      ...automation,
      target: { kind: 'local' },
      agentName: undefined,
      presetId: 'claude',
      name: 'Daily SEO',
      prompt: 'Fix SEO',
      schedule: { cron: '0 7 * * *', timeZone: 'Europe/Oslo' },
      ...overrides,
    });
    const local = (automations: Automation[]): AutomationTargetSnapshot[] => [
      { target: { kind: 'local' }, automations, runs: {}, scheduler: { available: true } },
    ];

    it('shows a routine as one row that opens to each project', async () => {
      const user = userEvent.setup();
      store.snapshots = local([
        seo({ id: 'b', projectId: 'p2', projectName: 'shop', routineId: 'r' }),
        seo({
          id: 'a',
          projectId: 'p1',
          routineId: 'r',
          schedule: { cron: '30 6 * * *', timeZone: 'Europe/Oslo' },
        }),
      ]);
      renderTab();

      const row = screen.getByRole('button', { name: /Daily SEO\s*2 projects/ });
      expect(row).toHaveTextContent('Every day at 06:30 → 07:00');
      expect(screen.queryByTitle('Runs in web-app')).not.toBeInTheDocument();
      await user.click(row);
      expect(row).toHaveAttribute('aria-expanded', 'true');
      const titles = screen.getAllByTitle(/^Runs in /).map((place) => place.textContent);
      expect(titles).toEqual(['web-app', 'shop']);

      await user.click(screen.getByRole('button', { name: 'Edit Daily SEO' }));
      expect(screen.getByText('Automation editor for Daily SEO')).toHaveAttribute(
        'data-editing',
        'a,b'
      );
    });

    it('edits a routine one project at a time when a project is set up only on another device', async () => {
      const user = userEvent.setup();
      store.snapshots = local([
        seo({ id: 'a', projectId: 'p1', routineId: 'r' }),
        seo({ id: 'b', projectId: undefined, projectName: 'shop', routineId: 'r' }),
      ]);
      renderTab();

      await user.click(screen.getByRole('button', { name: 'Edit Daily SEO' }));
      expect(addToast).toHaveBeenCalledWith(
        expect.stringMatching(/set up only on another device/),
        'info'
      );
      expect(screen.queryByText(/Automation editor for/)).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /Daily SEO\s*2 projects/ }));
      await user.click(screen.getByRole('button', { name: 'Edit Daily SEO in web-app' }));
      expect(screen.getByText('Automation editor for Daily SEO')).toHaveAttribute(
        'data-editing',
        'a'
      );

      await user.click(screen.getByRole('button', { name: 'Edit Daily SEO in shop' }));
      expect(addToast).toHaveBeenLastCalledWith(expect.stringMatching(/Edit it there/), 'info');
    });

    it('turns, runs and deletes a routine in every project', async () => {
      const user = userEvent.setup();
      const members = [
        seo({ id: 'a', projectId: 'p1', routineId: 'r' }),
        seo({ id: 'b', projectId: 'p2', routineId: 'r', enabled: false }),
      ];
      store.snapshots = local(members);
      store.runAutomationNow.mockResolvedValue({ status: 'started' });
      renderTab();

      await user.click(screen.getByRole('switch', { name: 'Turn off Daily SEO in every project' }));
      expect(store.setAutomationEnabled).toHaveBeenCalledTimes(1);
      expect(store.setAutomationEnabled).toHaveBeenCalledWith({ kind: 'local' }, 'a', false);

      await user.click(screen.getByRole('button', { name: 'Run Daily SEO in every project now' }));
      expect(store.runAutomationNow.mock.calls.map((call) => call[1])).toEqual(['a', 'b']);
      expect(addToast).toHaveBeenCalledWith('Daily SEO started in 2 projects', 'success');

      await user.click(screen.getByRole('button', { name: 'Delete Daily SEO' }));
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText(/in all 2 projects/)).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
      expect(store.deleteAutomation.mock.calls.map((call) => call[1])).toEqual(['a', 'b']);
    });

    it('offers to combine same-named automations into one routine', async () => {
      const user = userEvent.setup();
      store.snapshots = local([
        seo({ id: 'a', projectId: 'p1', startBranch: 'site' }),
        seo({ id: 'b', projectId: 'p2', prompt: 'Other prompt' }),
      ]);
      renderTab();

      expect(screen.getByText(/2 automations are named “Daily SEO”/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Combine' }));

      const saved = store.saveAutomation.mock.calls.map((call) => call[0]);
      expect(saved).toEqual([
        expect.objectContaining({ id: 'a', prompt: 'Fix SEO', startBranch: 'site' }),
        expect.objectContaining({ id: 'b', prompt: 'Other prompt' }),
      ]);
      expect(saved[0].routineId).toEqual(expect.any(String));
      expect(saved[1].routineId).toBe(saved[0].routineId);
    });
  });
});
