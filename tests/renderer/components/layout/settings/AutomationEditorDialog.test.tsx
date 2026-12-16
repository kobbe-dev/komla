/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AutomationEditorDialog } from '../../../../../src/renderer/components/layout/settings/AutomationEditorDialog';
import { TooltipProvider } from '../../../../../src/renderer/components/ui/tooltip';
import { AUTOMATION_TEMPLATES } from '../../../../../src/renderer/lib/automation-templates';

import type { AutomationSavePlan } from '../../../../../src/renderer/lib/automation-routines';
import type { AgentPreset, Project, SshHost } from '../../../../../src/shared/types';
import type { Automation } from '../../../../../src/shared/types/automation';

const projects = [
  { id: 'alpha', name: 'Alpha', repositoryPath: '/alpha' } as Project,
  { id: 'beta', name: 'Beta', repositoryPath: '/beta' } as Project,
];

const presets: AgentPreset[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    openCommand: 'claude',
    continueCommand: 'claude --continue',
    promptCommand: 'claude {{prompt}}',
    launchModes: [{ id: 'auto', name: 'Auto', command: 'claude --auto {{prompt}}' }],
    reasoningLevels: [
      { id: 'low', name: 'Low', arguments: '--effort low' },
      { id: 'high', name: 'High', arguments: '--effort high' },
    ],
    isBuiltin: true,
  },
];

const previewAutomationCommand = vi.fn();

const hosts = [{ id: 'h1', name: 'devbox' } as SshHost];

const automation: Automation = {
  id: 'triage',
  name: 'Morning triage',
  prompt: 'Label new issues',
  projectId: 'beta',
  target: { kind: 'ssh', hostId: 'h1' },
  presetId: 'claude',
  schedule: { cron: '30 8 * * 1-5', timeZone: 'Europe/Oslo' },
  enabled: false,
  missedRunGraceMinutes: 180,
  createdAt: 1,
  updatedAt: 1,
};

const dependencyTemplate = AUTOMATION_TEMPLATES.find(
  (template) => template.id === 'dependency-updates'
)!;

function renderEditor(
  overrides: Partial<React.ComponentProps<typeof AutomationEditorDialog>> = {}
) {
  // Called with each automation a save writes, so one automation's save reads as its params.
  const onSave = vi.fn();
  const onPlan = vi.fn((plan: AutomationSavePlan) => onSave(...plan.saves));
  const props = {
    automation: null,
    projects,
    presets,
    activePresets: [],
    hosts,
    defaultTarget: { kind: 'local' as const },
    isSaving: false,
    onSave: onPlan,
    onClose: vi.fn(),
    ...overrides,
  };
  return {
    ...render(
      <TooltipProvider>
        <AutomationEditorDialog {...props} />
      </TooltipProvider>
    ),
    props: { ...props, onSave, onPlan },
  };
}

describe('AutomationEditorDialog', () => {
  beforeEach(() => {
    previewAutomationCommand.mockReset();
    previewAutomationCommand.mockResolvedValue({ command: 'claude <prompt>' });
    Object.assign(window, { api: { previewAutomationCommand } });
  });

  it('moves the prompt, identity and launch arguments together and allows returning to one agent', async () => {
    const user = userEvent.setup();
    const team = {
      primary: { id: 'a', name: 'Activation' },
      additional: [
        {
          id: 'b',
          name: 'Demand',
          prompt: 'Find gaps',
          presetId: 'claude',
          extraArguments: '--model fast',
        },
      ],
    };
    const { props } = renderEditor({
      automation: { ...automation, target: { kind: 'local' }, team },
    });
    expect(await screen.findAllByTestId('automation-command-preview')).toHaveLength(2);
    await user.click(screen.getAllByRole('button', { name: 'Move up' })[1]!);
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(props.onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: 'Find gaps',
        extraArguments: '--model fast',
        team: {
          primary: { name: 'Demand', id: 'b' },
          additional: [
            expect.objectContaining({ name: 'Activation', id: 'a', prompt: automation.prompt }),
          ],
        },
      })
    );
    await user.click(screen.getAllByRole('button', { name: 'Remove' })[1]!);
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(props.onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ team: null, prompt: 'Find gaps' })
    );
  });

  it('runs with the chosen effort and extra arguments, showing the command first', async () => {
    const user = userEvent.setup();
    const { props } = renderEditor({ automation });
    previewAutomationCommand.mockImplementation(async ({ reasoningLevelId, extraArguments }) => ({
      command: ['claude', reasoningLevelId && `--effort ${reasoningLevelId}`, extraArguments]
        .filter(Boolean)
        .concat('<prompt>')
        .join(' '),
    }));

    expect(await screen.findByTestId('automation-command-preview')).toHaveTextContent(
      'claude <prompt>'
    );
    await user.selectOptions(screen.getByLabelText('Effort'), 'High');
    await user.type(screen.getByLabelText('Extra arguments'), '--model opus ');

    await vi.waitFor(() =>
      expect(screen.getByTestId('automation-command-preview')).toHaveTextContent(
        'claude --effort high --model opus <prompt>'
      )
    );
    expect(previewAutomationCommand).toHaveBeenLastCalledWith({
      target: { kind: 'ssh', hostId: 'h1' },
      presetId: 'claude',
      reasoningLevelId: 'high',
      extraArguments: '--model opus',
    });
    expect(screen.getByText('Each run starts on the host')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(props.onSave).toHaveBeenCalledWith(
      expect.objectContaining({ reasoningLevelId: 'high', extraArguments: '--model opus' })
    );
  });

  it('shows why the agent can’t start instead of a command', async () => {
    previewAutomationCommand.mockResolvedValue({
      problem: "Claude Code can't start with a prompt on an SSH host.",
    });
    renderEditor({ automation });

    expect(
      await screen.findByText("Claude Code can't start with a prompt on an SSH host.")
    ).toBeInTheDocument();
    expect(screen.queryByTestId('automation-command-preview')).not.toBeInTheDocument();
  });

  it('warns that runs may wait only when the command would ask for permission', async () => {
    previewAutomationCommand.mockImplementation(async ({ launchModeId }) => ({
      command: launchModeId ? 'claude --dangerously-skip-permissions <prompt>' : 'claude <prompt>',
    }));
    const user = userEvent.setup();
    renderEditor({ automation });

    const warning = 'If this agent asks for permission, runs wait for you.';
    expect(await screen.findByText(warning)).toBeInTheDocument();

    await user.click(screen.getByLabelText('Agent'));
    await user.click(await screen.findByRole('menuitem', { name: 'Claude Code, Auto' }));
    await vi.waitFor(() =>
      expect(screen.getByTestId('automation-command-preview')).toHaveTextContent(
        'claude --dangerously-skip-permissions <prompt>'
      )
    );
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
  });

  it('asks for an agent in the picker only when none is chosen or turned on', async () => {
    previewAutomationCommand.mockResolvedValue({ problem: 'Choose an agent.' });
    const user = userEvent.setup();
    const { unmount } = renderEditor();

    expect(screen.getByLabelText('Agent')).toHaveTextContent('Choose an agent');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(previewAutomationCommand).not.toHaveBeenCalled();
    expect(screen.queryByText('Choose an agent.')).not.toBeInTheDocument();
    unmount();

    renderEditor({ activePresets: [{ presetId: 'claude', lastUsedAt: 1 }] });
    await user.click(screen.getByLabelText('Agent'));
    await user.click(await screen.findByRole('menuitem', { name: 'Active preset (default)' }));
    expect(screen.getByLabelText('Agent')).toHaveTextContent('Active preset (default)');
  });

  it('forgets the effort when another agent is chosen, and offers none for the active preset', async () => {
    const user = userEvent.setup();
    const { props } = renderEditor({ automation: { ...automation, reasoningLevelId: 'low' } });

    expect(screen.getByLabelText('Effort')).toHaveValue('low');
    await user.click(screen.getByLabelText('Agent'));
    await user.click(await screen.findByRole('menuitem', { name: 'Active preset (default)' }));

    expect(screen.queryByLabelText('Effort')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(props.onSave).toHaveBeenCalledWith(
      expect.not.objectContaining({ reasoningLevelId: expect.anything() })
    );
  });

  it('names the level picker as the agent does, and leaves out a hidden one', () => {
    const { unmount } = renderEditor({
      automation,
      presets: [{ ...presets[0], levelPicker: { title: 'Model' } }],
    });
    expect(screen.getByLabelText('Model')).toBeInTheDocument();
    unmount();

    renderEditor({ automation, presets: [{ ...presets[0], levelPicker: { hidden: true } }] });
    expect(screen.queryByLabelText('Effort')).not.toBeInTheDocument();
  });

  it('won’t save extra arguments on more than one line', async () => {
    const user = userEvent.setup();
    const { props } = renderEditor({ automation: { ...automation, extraArguments: '-v' } });

    fireEvent.change(screen.getByLabelText('Extra arguments'), {
      target: { value: '-v\trm -rf ~' },
    });
    expect(screen.getByText('Put the extra arguments on one line.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it('starts from a template, so only the project is left to choose', async () => {
    const user = userEvent.setup();
    const { props } = renderEditor({ template: dependencyTemplate });

    expect(screen.getByRole('heading', { name: 'New automation' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Dependency updates');
    expect(screen.getByLabelText('Name')).toHaveFocus();
    expect(screen.getByLabelText('Prompt')).toHaveValue(dependencyTemplate.prompt);
    expect(screen.getByRole('radio', { name: 'Weekly' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Mon' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Time')).toHaveValue('07:00');

    await user.click(screen.getByRole('button', { name: /^Create/ }));
    expect(props.onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Add a project to save this automation.')).toBeInTheDocument();

    await user.click(screen.getByLabelText('Project'));
    await user.click(await screen.findByRole('menuitem', { name: 'Alpha' }));
    expect(screen.getByLabelText('Project')).toHaveTextContent('Alpha');
    await user.click(screen.getByRole('button', { name: /^Create/ }));

    expect(props.onSave).toHaveBeenCalledWith({
      name: 'Dependency updates',
      prompt: dependencyTemplate.prompt,
      projectId: 'alpha',
      target: { kind: 'local' },
      schedule: { cron: '0 7 * * 1', timeZone: expect.any(String) },
      enabled: true,
      missedRunGraceMinutes: 1440,
    });
  });

  it('replaces the name, prompt, and schedule with a template from the menu', async () => {
    const user = userEvent.setup();
    renderEditor();

    await user.type(screen.getByLabelText('Name'), 'Draft');
    await user.click(screen.getByRole('button', { name: /Use a template/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Flaky test hunt/ }));

    expect(screen.getByLabelText('Name')).toHaveValue('Flaky test hunt');
    expect(screen.getByLabelText('Prompt')).toHaveValue(
      AUTOMATION_TEMPLATES.find((template) => template.id === 'flaky-tests')!.prompt
    );
    expect(screen.getByRole('radio', { name: 'Daily' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('Time')).toHaveValue('02:00');
  });

  it('lists what is missing instead of saving an empty automation', async () => {
    const user = userEvent.setup();
    const { props } = renderEditor();

    await user.click(screen.getByRole('button', { name: /^Create/ }));

    expect(props.onSave).not.toHaveBeenCalled();
    expect(
      screen.getByText('Add a name, a prompt and a project to save this automation.')
    ).toBeInTheDocument();
  });

  it('edits an automation in place and saves it with the keyboard shortcut', async () => {
    const user = userEvent.setup();
    const onRequestDelete = vi.fn();
    const { props } = renderEditor({ automation, onRequestDelete });

    expect(screen.getByRole('heading', { name: 'Edit automation' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Use a template/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Run on')).toHaveTextContent('devbox');
    expect(screen.getByRole('radio', { name: 'Weekdays' })).toHaveAttribute('aria-checked', 'true');

    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Issue triage');
    await user.click(screen.getByLabelText('Agent'));
    await user.click(await screen.findByRole('menuitem', { name: 'Claude Code, Auto' }));
    expect(screen.getByLabelText('Agent')).toHaveTextContent('Claude CodeAuto');
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter', ctrlKey: true });

    expect(props.onSave).toHaveBeenCalledWith({
      id: 'triage',
      previousTarget: { kind: 'ssh', hostId: 'h1' },
      name: 'Issue triage',
      prompt: 'Label new issues',
      projectId: 'beta',
      target: { kind: 'ssh', hostId: 'h1' },
      presetId: 'claude',
      launchModeId: 'auto',
      schedule: { cron: '30 8 * * 1-5', timeZone: 'Europe/Oslo' },
      enabled: false,
      missedRunGraceMinutes: 180,
    });

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onRequestDelete).toHaveBeenCalled();
  });

  it('starts a new automation with the agent used last, and runs it on the chosen host', async () => {
    const user = userEvent.setup();
    const codex: AgentPreset = {
      id: 'codex',
      name: 'Codex',
      openCommand: 'codex',
      continueCommand: 'codex resume --last',
      promptCommand: 'codex {{prompt}}',
      launchModes: [{ id: 'full-auto', name: 'Full auto', command: 'codex --full-auto' }],
      isBuiltin: true,
    };
    const { props } = renderEditor({
      template: dependencyTemplate,
      presets: [...presets, codex],
      activePresets: [
        { presetId: 'claude', lastUsedAt: 1 },
        { presetId: 'codex', lastUsedAt: 2, lastLaunchModeId: 'full-auto' },
      ],
    });

    expect(screen.getByLabelText('Agent')).toHaveTextContent('CodexFull auto');

    await user.click(screen.getByLabelText('Run on'));
    expect(await screen.findByRole('menuitem', { name: 'This computer' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'devbox' }));
    await user.click(screen.getByLabelText('Project'));
    await user.click(await screen.findByRole('menuitem', { name: 'Beta' }));
    await user.click(screen.getByRole('button', { name: /^Create/ }));

    expect(props.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'beta',
        target: { kind: 'ssh', hostId: 'h1' },
        presetId: 'codex',
        launchModeId: 'full-auto',
      })
    );
  });

  it('starts with the default launch mode when the agent has no last-used one', () => {
    renderEditor({
      template: dependencyTemplate,
      activePresets: [{ presetId: 'claude', lastUsedAt: 1 }],
      defaultLaunchModeId: 'auto',
    });

    expect(screen.getByLabelText('Agent')).toHaveTextContent('Claude CodeAuto');
  });

  it('goes back to following the active preset', async () => {
    const user = userEvent.setup();
    const { props } = renderEditor({ automation });

    await user.click(screen.getByLabelText('Agent'));
    await user.click(await screen.findByRole('menuitem', { name: 'Active preset (default)' }));
    await user.click(screen.getByRole('button', { name: /Save/ }));

    expect(props.onSave).toHaveBeenCalledWith(
      expect.not.objectContaining({ presetId: expect.anything() })
    );
  });

  it('keeps the missed-run choice under Advanced', async () => {
    const user = userEvent.setup();
    renderEditor({ automation });

    expect(screen.queryByLabelText('When a run is missed')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Missed runs start up to 3 hours late/ }));
    expect(screen.getByLabelText('When a run is missed')).toHaveValue('180');
  });

  it('asks before closing with unsaved changes', async () => {
    const user = userEvent.setup();
    const { props } = renderEditor({ automation });

    await user.type(screen.getByLabelText('Prompt'), ' and close duplicates');
    await user.keyboard('{Escape}');

    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByText('Discard your changes to this automation?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(props.onClose).toHaveBeenCalled();
  });

  it('closes without asking when nothing changed', async () => {
    const user = userEvent.setup();
    const { props } = renderEditor({ automation });

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(props.onClose).toHaveBeenCalled();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  describe('routines', () => {
    const member = (overrides: Partial<Automation>): Automation => ({
      ...automation,
      target: { kind: 'local' },
      enabled: true,
      routineId: 'seo',
      name: 'Daily SEO',
      schedule: { cron: '0 7 * * *', timeZone: 'Europe/Oslo' },
      ...overrides,
    });

    it('runs a new automation in several projects, spaced apart, as one routine', async () => {
      const user = userEvent.setup();
      const { props } = renderEditor();

      await user.type(screen.getByLabelText('Name'), 'Daily SEO');
      await user.type(screen.getByLabelText('Prompt'), 'Fix SEO issues');
      await user.click(screen.getByLabelText('Project'));
      await user.click(await screen.findByRole('menuitem', { name: 'Alpha' }));
      await user.click(screen.getByRole('button', { name: 'Add project' }));
      await user.click(screen.getByLabelText('Project 2'));
      expect(screen.queryByRole('menuitem', { name: 'Scratch workspace' })).not.toBeInTheDocument();
      await user.click(await screen.findByRole('menuitem', { name: 'Beta' }));
      await user.selectOptions(screen.getByLabelText('Between projects'), '30 minutes apart');
      expect(screen.getByText(/Weekdays at 09:30/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /^Create/ }));

      const plan = props.onPlan.mock.calls[0]![0];
      expect(plan.deletes).toEqual([]);
      expect(plan.saves).toEqual([
        expect.objectContaining({
          projectId: 'alpha',
          prompt: 'Fix SEO issues',
          schedule: { cron: '0 9 * * 1-5', timeZone: expect.any(String) },
          routineId: expect.any(String),
        }),
        expect.objectContaining({
          projectId: 'beta',
          prompt: 'Fix SEO issues',
          schedule: { cron: '30 9 * * 1-5', timeZone: expect.any(String) },
          routineId: plan.saves[0]!.routineId,
        }),
      ]);
      expect(plan.saves[0]).not.toHaveProperty('id');
    });

    it('keeps each project’s own prompt and time unless they are changed', async () => {
      const user = userEvent.setup();
      const routine = [
        member({ id: 'a', projectId: 'alpha', prompt: 'SEO for Alpha', startBranch: 'site' }),
        member({
          id: 'b',
          projectId: 'beta',
          prompt: 'SEO for Beta',
          schedule: { cron: '45 8 * * *', timeZone: 'Europe/Oslo' },
        }),
      ];
      const { props } = renderEditor({ automation: routine[0]!, routine });

      expect(screen.getByRole('heading', { name: 'Edit routine' })).toBeInTheDocument();
      expect(screen.getByLabelText('Between projects')).toHaveValue('own');
      expect(screen.getByText(/The projects have different prompts or agents/)).toBeInTheDocument();
      await user.clear(screen.getByLabelText('Name'));
      await user.type(screen.getByLabelText('Name'), 'SEO pass');
      await user.click(screen.getByRole('button', { name: /Save/ }));

      expect(props.onPlan.mock.calls[0]![0].saves).toEqual([
        expect.objectContaining({
          id: 'a',
          name: 'SEO pass',
          prompt: 'SEO for Alpha',
          startBranch: 'site',
          schedule: { cron: '0 7 * * *', timeZone: 'Europe/Oslo' },
          routineId: 'seo',
        }),
        expect.objectContaining({
          id: 'b',
          name: 'SEO pass',
          prompt: 'SEO for Beta',
          schedule: { cron: '45 8 * * *', timeZone: 'Europe/Oslo' },
          routineId: 'seo',
        }),
      ]);
    });

    it('gives every project a changed prompt, and leaves the routine when one project is left', async () => {
      const user = userEvent.setup();
      const routine = [
        member({ id: 'a', projectId: 'alpha', prompt: 'Old' }),
        member({
          id: 'b',
          projectId: 'beta',
          prompt: 'Old',
          schedule: { cron: '30 7 * * *', timeZone: 'Europe/Oslo' },
        }),
      ];
      const { props } = renderEditor({ automation: routine[0]!, routine });

      expect(screen.getByLabelText('Between projects')).toHaveValue('30');
      await user.clear(screen.getByLabelText('Prompt'));
      await user.type(screen.getByLabelText('Prompt'), 'New');
      await user.click(screen.getByRole('button', { name: /Save/ }));
      expect(props.onPlan.mock.calls[0]![0].saves.map((save) => save.prompt)).toEqual([
        'New',
        'New',
      ]);

      await user.click(screen.getByRole('button', { name: 'Remove Beta' }));
      await user.click(screen.getByRole('button', { name: /Save/ }));
      const plan = props.onPlan.mock.calls[1]![0];
      expect(plan.saves).toEqual([expect.objectContaining({ id: 'a', routineId: null })]);
      expect(plan.deletes).toEqual([routine[1]]);
    });

    it('spaces the projects again when one is removed and another added', async () => {
      const user = userEvent.setup();
      const routine = [
        member({ id: 'a', projectId: 'alpha' }),
        member({
          id: 'b',
          projectId: 'beta',
          schedule: { cron: '30 7 * * *', timeZone: 'Europe/Oslo' },
        }),
      ];
      const { props } = renderEditor({ automation: routine[0]!, routine });

      await user.click(screen.getByRole('button', { name: 'Remove Alpha' }));
      await user.click(screen.getByRole('button', { name: 'Add project' }));
      await user.click(screen.getByLabelText('Project 2'));
      await user.click(await screen.findByRole('menuitem', { name: 'Alpha' }));
      await user.click(screen.getByRole('button', { name: /Save/ }));

      const plan = props.onPlan.mock.calls[0]![0];
      expect(plan.saves.map((save) => [save.projectId, save.schedule.cron])).toEqual([
        ['beta', '0 7 * * *'],
        ['alpha', '30 7 * * *'],
      ]);
      expect(plan.deletes).toEqual([routine[0]]);
    });

    it('drops the start branch of a removed first project', async () => {
      const user = userEvent.setup();
      const { props } = renderEditor({
        automation: { ...automation, target: { kind: 'local' }, startBranch: 'develop' },
      });

      await user.click(screen.getByRole('button', { name: 'Add project' }));
      await user.click(screen.getByLabelText('Project 2'));
      await user.click(await screen.findByRole('menuitem', { name: 'Alpha' }));
      await user.click(screen.getByRole('button', { name: 'Remove Beta' }));
      await user.click(screen.getByRole('button', { name: /Save/ }));

      const [save] = props.onPlan.mock.calls[0]![0].saves;
      expect(save).toEqual(expect.objectContaining({ id: 'triage', projectId: 'alpha' }));
      expect(save).not.toHaveProperty('startBranch');
    });

    it('keeps one project of a routine, opened on its own, to its name and place', async () => {
      const user = userEvent.setup();
      const { props } = renderEditor({
        automation: member({ id: 'a', projectId: 'alpha', prompt: 'Old' }),
        routineProject: true,
      });

      expect(screen.getByLabelText('Name')).toHaveAttribute('readonly');
      expect(screen.queryByLabelText('Project')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Run on')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add project' })).not.toBeInTheDocument();
      expect(screen.getByText(/One project of the Daily SEO routine/)).toBeInTheDocument();
      await user.clear(screen.getByLabelText('Prompt'));
      await user.type(screen.getByLabelText('Prompt'), 'New');
      await user.click(screen.getByRole('button', { name: /Save/ }));

      expect(props.onPlan.mock.calls[0]![0].saves).toEqual([
        expect.objectContaining({
          id: 'a',
          name: 'Daily SEO',
          prompt: 'New',
          projectId: 'alpha',
          target: { kind: 'local' },
        }),
      ]);
      expect(props.onPlan.mock.calls[0]![0].saves[0]).not.toHaveProperty('routineId');
    });

    it('refuses a spacing that runs a project past midnight', async () => {
      const user = userEvent.setup();
      const routine = [
        member({
          id: 'a',
          projectId: 'alpha',
          schedule: { cron: '30 23 * * 1-5', timeZone: 'UTC' },
        }),
        member({
          id: 'b',
          projectId: 'beta',
          schedule: { cron: '30 23 * * 1-5', timeZone: 'UTC' },
        }),
      ];
      const { props } = renderEditor({ automation: routine[0]!, routine });

      await user.selectOptions(screen.getByLabelText('Between projects'), '1 hour apart');
      await user.click(screen.getByRole('button', { name: /Save/ }));
      expect(props.onPlan).not.toHaveBeenCalled();
      expect(screen.getByText(/runs the last project past midnight/)).toBeInTheDocument();
    });
  });
});
