/**
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectSettingsPage } from '../../../../../src/renderer/components/layout/settings/ProjectSettingsPage';
import { PROJECT_COLORS } from '../../../../../src/renderer/lib/project-colors';
import { useConfigStore } from '../../../../../src/renderer/stores/config.store';
import { useSshHostsStore } from '../../../../../src/renderer/stores/ssh-hosts.store';

import type { Project } from '../../../../../src/shared/types';

const mocks = vi.hoisted(() => ({
  updateProject: vi.fn(),
  deleteProject: vi.fn(),
  addToast: vi.fn(),
  iconColors: {} as Record<string, string[]>,
  // The projects the store holds: every project shown, unless a test deletes one.
  projects: [] as Array<{ id: string }>,
}));

vi.mock('../../../../../src/renderer/lib/icon-colors', () => ({
  readIconColors: async (dataUrl: string) => mocks.iconColors[dataUrl] ?? [],
}));

vi.mock('../../../../../src/renderer/components/ui/branch-select', () => ({
  BranchSelect: ({
    placeholder,
    onChange,
  }: {
    placeholder?: string;
    onChange: (branch: string) => void;
  }) => (
    <>
      <span data-testid="target-branch">{placeholder}</span>
      <button type="button" onClick={() => onChange('develop')}>
        Pick develop
      </button>
    </>
  ),
}));

vi.mock('../../../../../src/renderer/components/layout/settings/ProjectSetupSkillButton', () => ({
  ProjectSetupSkillButton: () => <button type="button">Run setup skill</button>,
}));

vi.mock('../../../../../src/renderer/components/layout/settings/WorkspaceSetupSection', () => ({
  WorkspaceSetupSection: ({
    onStepsChange,
    onSecretFileChange,
    onSaveSecretFile,
  }: {
    onStepsChange: (steps: Array<Record<string, unknown>>) => void;
    onSecretFileChange: (stepId: string, contents: string | undefined) => void;
    onSaveSecretFile: (stepId: string) => void;
  }) => (
    <div>
      Setup controls
      <button
        type="button"
        onClick={() => {
          onStepsChange([
            {
              id: 'secret-step',
              name: 'Secret .env',
              command: '',
              placement: 'background',
              kind: 'secret-file',
              file: '.env',
            },
          ]);
          onSecretFileChange('secret-step', 'API_KEY=1');
          // Contents for a step the draft doesn't have aren't saved.
          onSecretFileChange('gone-step', 'TOKEN=2');
        }}
      >
        Add test secret file
      </button>
      <button type="button" onClick={() => onSaveSecretFile('secret-step')}>
        Save test secret file
      </button>
      <button type="button" onClick={() => onSaveSecretFile('gone-step')}>
        Save gone secret file
      </button>
      <button
        type="button"
        onClick={() =>
          onStepsChange([
            {
              id: 'agent-step',
              name: 'Agent',
              command: '',
              placement: 'split-right',
              agent: {},
            },
          ])
        }
      >
        Add test agent
      </button>
    </div>
  ),
}));

vi.mock('../../../../../src/renderer/stores/projects.store', () => ({
  useProjectsStore: Object.assign(
    () => ({ updateProject: mocks.updateProject, deleteProject: mocks.deleteProject }),
    { getState: () => ({ projects: mocks.projects }) }
  ),
}));

vi.mock('../../../../../src/renderer/stores/agent-presets.store', () => ({
  useAgentPresetsStore: () => ({ presets: [], loadPresets: vi.fn() }),
}));

vi.mock('../../../../../src/renderer/stores/actions.store', () => ({
  useActionsStore: () => ({ actions: [] }),
}));

vi.mock('../../../../../src/renderer/stores/workspaces.store', () => ({
  useWorkspacesStore: Object.assign(
    (selector: (state: { workspaces: [] }) => unknown) => selector({ workspaces: [] }),
    { getState: () => ({ workspaces: [] }) }
  ),
}));

vi.mock('../../../../../src/renderer/stores/toast.store', () => ({
  useToastStore: (selector?: (state: { addToast: typeof mocks.addToast }) => unknown) => {
    const state = { addToast: mocks.addToast };
    return selector ? selector(state) : state;
  },
}));

const project: Project = {
  id: 'project-1',
  name: 'Komla',
  repositoryPath: '/tmp/komla',
  defaultBranchPrefix: 'agent/',
  createdAt: 0,
  order: 0,
  managed: false,
};

type PageProps = ComponentProps<typeof ProjectSettingsPage>;
let pageProps: PageProps;
let rerenderPage: (props: PageProps) => void;

function renderPage(pageProject: Project = project) {
  mocks.projects = [pageProject];
  pageProps = { project: pageProject };
  const view = render(<ProjectSettingsPage {...pageProps} />);
  rerenderPage = (props) => {
    pageProps = props;
    view.rerender(<ProjectSettingsPage {...props} />);
  };
  return {
    unmount: view.unmount,
    showProject: (next: Project) => {
      mocks.projects = [next];
      rerenderPage({ ...pageProps, project: next });
    },
  };
}

/** What the page saved once it saves itself, all its saves taken together. */
async function savedUpdates(expected?: Record<string, unknown>): Promise<Record<string, unknown>> {
  return waitFor(() => {
    expect(mocks.updateProject).toHaveBeenCalled();
    const saved = Object.assign(
      {},
      ...mocks.updateProject.mock.calls.map(([, updates]) => updates as Record<string, unknown>)
    );
    if (expected) expect(saved).toMatchObject(expected);
    return saved;
  });
}

/** Leaves the field being typed in, as clicking elsewhere does. */
async function leaveField(user: ReturnType<typeof userEvent.setup>) {
  await user.click(document.body);
}

/** Opens the folded danger zone, which holds Delete project. */
async function openDangerZone(user: ReturnType<typeof userEvent.setup>) {
  const toggle = screen.getByRole('button', { name: 'Danger zone' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await user.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/** Shows a section, as picking it in the Settings nav does. */
function showSection(section: NonNullable<PageProps['section']>) {
  rerenderPage({ ...pageProps, section });
}

describe('ProjectSettingsPage', () => {
  beforeEach(() => {
    mocks.updateProject.mockReset().mockResolvedValue(undefined);
    mocks.deleteProject.mockReset().mockResolvedValue(undefined);
    mocks.addToast.mockReset();
    mocks.iconColors = {};
    useSshHostsStore.setState({ hasLoaded: false, hosts: [] });
    useConfigStore.setState({ config: null });
    window.api = {
      findProjectIcons: vi.fn().mockResolvedValue([]),
      getProjectFolders: vi.fn().mockResolvedValue(null),
      getMainBranch: vi.fn().mockResolvedValue('main'),
      getSecretFilesStatus: vi.fn().mockResolvedValue({ keychain: true, steps: {} }),
      setSecretFile: vi.fn().mockResolvedValue({ names: ['API_KEY'], storage: 'keychain' }),
    } as never;
  });

  it("saves a Secret file's contents only when asked, after its step, and only for its steps", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    vi.mocked(window.api.setSecretFile).mockImplementation(async (_projectId, stepId) => {
      order.push(`contents of ${stepId}`);
      return { names: ['API_KEY'], storage: 'keychain' };
    });
    const { showProject } = renderPage();
    // The store then holds the saved project, as it does after a save.
    mocks.updateProject.mockImplementation(async (_id, updates) => {
      order.push('steps');
      showProject({ ...project, ...(updates as Partial<Project>) });
    });
    showSection('setup');

    await user.click(screen.getByRole('button', { name: 'Add test secret file' }));
    // Autosave saves the step, never the contents.
    await waitFor(() => expect(order).toEqual(['steps']));
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(window.api.setSecretFile).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Save gone secret file' }));
    await user.click(screen.getByRole('button', { name: 'Save test secret file' }));
    await waitFor(() => expect(order).toHaveLength(2));
    expect(order).toEqual(['steps', 'contents of secret-step']);
    expect(window.api.setSecretFile).toHaveBeenCalledWith(project.id, 'secret-step', 'API_KEY=1');
    expect(mocks.updateProject.mock.calls[0][1]).not.toHaveProperty('secretFiles');
    expect(JSON.stringify(mocks.updateProject.mock.calls)).not.toContain('API_KEY=1');
  });

  it('picks where SSH Terminal Commands run from a radio group', async () => {
    const user = userEvent.setup();
    renderPage();

    const group = screen.getByRole('radiogroup', { name: 'Run Terminal Commands on' });
    const remote = within(group).getByRole('radio', { name: 'Remote machine' });
    const local = within(group).getByRole('radio', { name: 'This computer' });
    // Unset falls back to Remote machine.
    expect(remote).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText(/Local copies require/)).not.toBeInTheDocument();

    await user.click(local);

    expect(local).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/Local copies require/)).toBeInTheDocument();
    await savedUpdates();
    expect(mocks.updateProject).toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({ sshWorkspaceMode: 'local-copy-actions' })
    );
  });

  it('saves Remote machine explicitly when it is clicked while unset', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('radio', { name: 'Remote machine' }));
    await savedUpdates();

    expect(mocks.updateProject).toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({ sshWorkspaceMode: 'remote' })
    );
  });

  it('turns keeping the project in sync with its SSH hosts on and off', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('switch', { name: 'Keep in sync' }));
    await savedUpdates();

    expect(mocks.updateProject).toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({ keepSshSettingsInSync: true })
    );
  });

  it("picks where agents on this computer start the project's workspaces, over Settings", async () => {
    const user = userEvent.setup();
    useSshHostsStore.setState({
      hasLoaded: true,
      hosts: [
        { id: 'pinned', name: 'Pinned box' },
        { id: 'web', name: 'Web box' },
        { id: 'new', name: 'New box', setupPending: true },
      ] as never,
    });
    useConfigStore.setState({ config: { agentLaunchDefaultSshHostId: 'pinned' } as never });
    renderPage();

    const picker = screen.getByRole('button', { name: 'Where agents here start workspaces' });
    expect(picker).toHaveTextContent('Settings (Pinned box)');
    picker.focus();
    await user.keyboard('{Enter}');
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'Settings (Pinned box)',
      'This computer',
      'Pinned box',
      'Web box',
    ]);
    await user.click(screen.getByRole('menuitem', { name: 'Web box' }));
    await savedUpdates();

    expect(mocks.updateProject).toHaveBeenCalledWith(
      project.id,
      expect.objectContaining({ agentLaunchEnvironment: { kind: 'ssh', hostId: 'web' } })
    );
  });

  // A host deleted while the page has edits clears the project's choice; saving keeps it cleared.
  it("saves other changes without writing back where agents start the project's workspaces", async () => {
    const user = userEvent.setup();
    useSshHostsStore.setState({
      hasLoaded: true,
      hosts: [{ id: 'web', name: 'Web box' }] as never,
    });
    renderPage({ ...project, agentLaunchEnvironment: { kind: 'ssh', hostId: 'web' } });

    await user.click(screen.getByRole('switch', { name: 'Keep in sync' }));
    await savedUpdates();

    const updates = mocks.updateProject.mock.calls[0][1];
    expect(updates).toHaveProperty('keepSshSettingsInSync', true);
    expect(updates).not.toHaveProperty('agentLaunchEnvironment');
  });

  it('says a pinned host still being set up is unavailable, not where agents start', () => {
    useSshHostsStore.setState({
      hasLoaded: true,
      hosts: [
        { id: 'new', name: 'New box', setupPending: true },
        { id: 'web', name: 'Web box' },
      ] as never,
    });
    useConfigStore.setState({ config: { agentLaunchDefaultSshHostId: 'new' } as never });
    renderPage();

    expect(
      screen.getByRole('button', { name: 'Where agents here start workspaces' })
    ).toHaveTextContent('Settings (Unavailable)');
  });

  it("goes back to following Settings, clearing the project's own choice", async () => {
    const user = userEvent.setup();
    useSshHostsStore.setState({
      hasLoaded: true,
      hosts: [{ id: 'web', name: 'Web box' }] as never,
    });
    renderPage({ ...project, agentLaunchEnvironment: { kind: 'local' } });

    const picker = screen.getByRole('button', { name: 'Where agents here start workspaces' });
    expect(picker).toHaveTextContent('This computer');
    picker.focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Settings (This computer)' }));
    await savedUpdates();

    const updates = mocks.updateProject.mock.calls[0][1];
    expect(updates).toHaveProperty('agentLaunchEnvironment', undefined);
  });

  it('leaves out the SSH settings when there are no SSH hosts', () => {
    useSshHostsStore.setState({ hasLoaded: true, hosts: [] });
    renderPage();

    expect(screen.queryByRole('radiogroup', { name: 'Run Terminal Commands on' })).toBeNull();
  });

  it('saves the trash cleanup command once its field loses focus, not while it is typed', async () => {
    const user = userEvent.setup();
    renderPage();
    showSection('setup');

    await user.type(screen.getByRole('textbox', { name: 'Trash cleanup command' }), 'rm -rf dist');
    // Longer than a choice waits before it saves.
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(mocks.updateProject).not.toHaveBeenCalled();

    await leaveField(user);

    expect(await savedUpdates()).toMatchObject({ trashCleanupScript: 'rm -rf dist' });
    expect(mocks.updateProject).toHaveBeenCalledTimes(1);
  });

  it('saves an edit still being typed when the page closes', async () => {
    const user = userEvent.setup();
    const { unmount } = renderPage();

    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' app');
    expect(mocks.updateProject).not.toHaveBeenCalled();
    unmount();

    expect(mocks.updateProject).toHaveBeenCalledWith(project.id, { name: 'Komla app' });
  });

  it('tries a failed save again only after another edit, not on a loop', async () => {
    const user = userEvent.setup();
    // Fails after a moment, as a round trip to the main process does.
    mocks.updateProject.mockImplementation(
      () =>
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('A project named "B" already exists')), 20)
        )
    );
    renderPage();

    await user.click(screen.getByRole('switch', { name: 'Keep in sync' }));
    await waitFor(() => expect(mocks.addToast).toHaveBeenCalledTimes(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    expect(mocks.updateProject).toHaveBeenCalledTimes(1);
    expect(mocks.addToast).toHaveBeenCalledTimes(1);

    mocks.updateProject.mockReset().mockResolvedValue(undefined);
    await user.click(screen.getByRole('switch', { name: 'Keep in sync' }));
    await user.click(screen.getByRole('switch', { name: 'Keep in sync' }));
    expect(await savedUpdates()).toMatchObject({ keepSshSettingsInSync: true });
  });

  it('saves an edit made during a save even when the page closes before that save ends', async () => {
    const user = userEvent.setup();
    let finish = () => {};
    mocks.updateProject.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    const { unmount } = renderPage();

    await user.click(screen.getByRole('switch', { name: 'Keep in sync' }));
    await waitFor(() => expect(mocks.updateProject).toHaveBeenCalledTimes(1));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' app');
    unmount();
    await act(async () => finish());

    await waitFor(() => expect(mocks.updateProject).toHaveBeenCalledTimes(2));
    expect(mocks.updateProject).toHaveBeenLastCalledWith(project.id, { name: 'Komla app' });
  });

  it('keeps a space being typed when a pause saves the name, which saves trimmed', async () => {
    const user = userEvent.setup();
    const { showProject } = renderPage();
    mocks.updateProject.mockImplementation(async (_id, updates) => {
      showProject({ ...project, ...(updates as Partial<Project>) });
    });
    const name = screen.getByRole('textbox', { name: 'Name' });

    await user.type(name, ' new ');
    await waitFor(() => expect(mocks.updateProject).toHaveBeenCalled(), { timeout: 3000 });
    expect(mocks.updateProject).toHaveBeenLastCalledWith(project.id, { name: 'Komla new' });
    expect(name).toHaveValue('Komla new ');
    await user.type(name, 'app');
    expect(name).toHaveValue('Komla new app');
  });

  it('does not save into a project deleted while it had edits', async () => {
    const user = userEvent.setup();
    const { unmount } = renderPage();

    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' app');
    mocks.projects = [];
    unmount();

    expect(mocks.updateProject).not.toHaveBeenCalled();
  });

  it('saves contents typed for a Secret file when the page closes', async () => {
    const user = userEvent.setup();
    const { unmount, showProject } = renderPage();
    mocks.updateProject.mockImplementation(async (_id, updates) => {
      showProject({ ...project, ...(updates as Partial<Project>) });
    });
    showSection('setup');

    await user.click(screen.getByRole('button', { name: 'Add test secret file' }));
    await waitFor(() => expect(mocks.updateProject).toHaveBeenCalledTimes(1));
    unmount();

    await waitFor(() =>
      expect(window.api.setSecretFile).toHaveBeenCalledWith(project.id, 'secret-step', 'API_KEY=1')
    );
  });

  it('saves the rest but not an empty name, and says so', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.clear(screen.getByRole('textbox', { name: 'Name' }));
    await user.click(screen.getByRole('switch', { name: 'Keep in sync' }));

    const updates = await savedUpdates();
    expect(updates).toHaveProperty('keepSshSettingsInSync', true);
    expect(updates).not.toHaveProperty('name');
    expect(screen.getByRole('status')).toHaveTextContent(
      'A project needs a name; the rest is saved'
    );
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('');
  });

  it('says it is saving, then that it saved', async () => {
    const user = userEvent.setup();
    let finish = () => {};
    mocks.updateProject.mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('');
    await user.click(screen.getByRole('switch', { name: 'Keep in sync' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saving…'));
    act(() => finish());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
  });

  it('saves only the groups of settings that changed', async () => {
    const user = userEvent.setup();
    renderPage({ ...project, aheadTargetAction: 'unconfigured' });
    showSection('setup');

    await user.type(screen.getByRole('textbox', { name: 'Trash cleanup command' }), 'rm -rf dist');
    await leaveField(user);
    await savedUpdates();

    const updates = mocks.updateProject.mock.calls[0][1];
    expect(updates).toMatchObject({ trashCleanupScript: 'rm -rf dist', setupSteps: [] });
    // The commits-ahead button stays unconfigured, so it still asks on first use.
    expect(updates).not.toHaveProperty('aheadTargetAction');
    expect(updates).not.toHaveProperty('name');
  });

  it('keeps an unconfigured commits-ahead button unconfigured when the branch prefix changes', async () => {
    const user = userEvent.setup();
    renderPage({ ...project, aheadTargetAction: 'unconfigured' });
    showSection('git');

    await user.type(screen.getByRole('textbox', { name: 'Branch prefix' }), 'x');
    await leaveField(user);
    await savedUpdates();

    const updates = mocks.updateProject.mock.calls[0][1];
    expect(updates).toMatchObject({ defaultBranchPrefix: 'agent/x' });
    expect(updates).not.toHaveProperty('aheadTargetAction');
  });

  it('shows a single commits-ahead action as the choice for both kinds of branch', () => {
    renderPage({ ...project, aheadTargetAction: 'pr' });
    showSection('git');

    expect(
      screen.getByRole('combobox', { name: 'Commits ahead (↑N), default branch' })
    ).toHaveValue('pr');
    expect(
      screen.getByRole('combobox', { name: 'Commits ahead (↑N), other branches' })
    ).toHaveValue('pr');
  });

  it.each([
    ['pr', 'merge', { aheadTargetAction: 'auto-default', autoMainBranchAction: undefined }],
    ['merge', 'merge', { aheadTargetAction: 'merge', autoOtherBranchAction: undefined }],
    ['disabled', 'disabled', { aheadTargetAction: 'disabled' }],
    [
      'pr',
      'pr',
      {
        aheadTargetAction: 'pr',
        autoMainBranchAction: undefined,
        autoOtherBranchAction: undefined,
      },
    ],
    [
      'merge',
      'pr',
      { aheadTargetAction: 'auto', autoMainBranchAction: 'merge', autoOtherBranchAction: 'pr' },
    ],
  ] as const)(
    'saves %s for the default branch and %s for others as the setting they match',
    async (main, other, expected) => {
      const user = userEvent.setup();
      renderPage({
        ...project,
        aheadTargetAction: 'auto',
        autoMainBranchAction: 'disabled',
        autoOtherBranchAction: 'agent-prompt',
      });
      showSection('git');

      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Commits ahead (↑N), default branch' }),
        main
      );
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Commits ahead (↑N), other branches' }),
        other
      );
      await savedUpdates(expected);
    }
  );

  it('asks for the action to run when Run quick command is picked', async () => {
    const user = userEvent.setup();
    renderPage();
    showSection('git');

    expect(screen.queryByText('Quick command to run for the default branch')).toBeNull();
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Commits ahead (↑N), default branch' }),
      'agent-prompt'
    );

    expect(screen.getByText('Quick command to run for the default branch')).toBeInTheDocument();
    // Other branches still fast-forward by default, so the push choice stays.
    expect(
      screen.getByRole('combobox', { name: 'Push target branch after fast-forward' })
    ).toBeInTheDocument();
  });

  it('shows what Default means from the app-wide git settings', () => {
    useConfigStore.setState({
      config: {
        gitDefaults: {
          branchPrefix: 'me/',
          aheadMainAction: 'merge',
          aheadOtherAction: 'merge',
          autoPushAfterMerge: false,
          behindTargetAction: 'rebase',
        },
      } as never,
    });
    renderPage({ ...project, defaultBranchPrefix: '' });
    showSection('git');

    expect(screen.getByRole('textbox', { name: 'Branch prefix' })).toHaveAttribute(
      'placeholder',
      'me/ (default)'
    );
    const main = screen.getByRole('combobox', { name: 'Commits ahead (↑N), default branch' });
    expect(main).toHaveValue('default');
    expect(
      within(main).getByRole('option', { name: 'Default (Fast-forward target branch)' })
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole('combobox', { name: 'Push target branch after fast-forward' })
      ).getByRole('option', { name: "Default (don't push)" })
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('combobox', { name: 'Commits behind (↓N)' })).getByRole('option', {
        name: 'Default (Always rebase)',
      })
    ).toBeInTheDocument();
  });

  it('asks on first click only while both ↑N choices are Default', async () => {
    const user = userEvent.setup();
    renderPage();
    showSection('git');
    const main = screen.getByRole('combobox', { name: 'Commits ahead (↑N), default branch' });
    expect(
      within(main).getByRole('option', { name: 'Default (ask on first click)' })
    ).toBeInTheDocument();

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Commits ahead (↑N), other branches' }),
      'disabled'
    );

    expect(within(main).getByRole('option', { name: 'Default (Create PR)' })).toBeInTheDocument();
    expect(screen.queryByText(/Asks what to do on the first click/)).not.toBeInTheDocument();
  });

  it('goes back to the app-wide git settings when Default is picked', async () => {
    const user = userEvent.setup();
    renderPage({
      ...project,
      aheadTargetAction: 'merge',
      autoPushAfterMerge: false,
      behindTargetAction: 'rebase',
    });
    showSection('git');

    for (const name of [
      'Commits ahead (↑N), default branch',
      'Commits ahead (↑N), other branches',
    ]) {
      await user.selectOptions(screen.getByRole('combobox', { name }), 'default');
    }
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Push target branch after fast-forward' }),
      'default'
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Commits behind (↓N)' }),
      'default'
    );
    await savedUpdates({
      aheadTargetAction: undefined,
      autoPushAfterMerge: undefined,
      behindTargetAction: undefined,
    });
  });

  it('saves one per-branch choice and leaves the other to the app-wide setting', async () => {
    const user = userEvent.setup();
    renderPage();
    showSection('git');

    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Commits ahead (↑N), other branches' }),
      'disabled'
    );
    await savedUpdates();

    expect(mocks.updateProject.mock.calls[0][1]).toMatchObject({
      aheadTargetAction: 'auto',
      autoMainBranchAction: undefined,
      autoOtherBranchAction: 'disabled',
    });
  });

  it('stays on the page after saving and shows the saved values', async () => {
    const user = userEvent.setup();
    const { showProject } = renderPage();

    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, ' Komla app ');
    await leaveField(user);
    await savedUpdates();
    expect(mocks.updateProject).toHaveBeenCalledWith(project.id, { name: 'Komla app' });
    showProject({ ...project, name: 'Komla app' });

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Komla app');
    expect(mocks.updateProject).toHaveBeenCalledTimes(1);
  });

  it('takes up changes made elsewhere while nothing is edited, and keeps edits otherwise', async () => {
    const user = userEvent.setup();
    const { showProject } = renderPage();

    showProject({ ...project, defaultBranchPrefix: 'bot/' });
    showSection('git');
    expect(screen.getByRole('textbox', { name: 'Branch prefix' })).toHaveValue('bot/');

    showSection('general');
    await user.type(screen.getByRole('textbox', { name: 'Name' }), '!');
    showProject({ ...project, defaultBranchPrefix: 'other/' });

    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Komla!');
    showSection('git');
    expect(screen.getByRole('textbox', { name: 'Branch prefix' })).toHaveValue('bot/');
  });

  it('saves agent setup steps without reading the project back', async () => {
    const user = userEvent.setup();
    const getProject = vi.fn();
    Object.assign(window.api, { getProject });
    renderPage();
    showSection('setup');

    await user.click(screen.getByRole('button', { name: 'Add test agent' }));
    expect((await savedUpdates()).setupSteps).toHaveLength(1);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
    expect(getProject).not.toHaveBeenCalled();
  });

  it('names the detected default branch while no target branch is set', async () => {
    vi.mocked(window.api.getMainBranch).mockResolvedValue('develop');
    renderPage();

    await waitFor(() =>
      expect(screen.getByTestId('target-branch')).toHaveTextContent('develop (default)')
    );
    expect(window.api.getMainBranch).toHaveBeenCalledWith('/tmp/komla');
  });

  it('opens the branch cleanup for this project', async () => {
    const user = userEvent.setup();
    window.api.listLeftoverBranches = vi.fn().mockResolvedValue({
      targetBranch: 'main',
      branches: [],
    }) as never;
    renderPage();
    showSection('git');

    await user.click(screen.getByRole('button', { name: 'Clean up…' }));

    const dialog = screen.getByRole('dialog', { name: 'Clean up branches' });
    expect(await within(dialog).findByText('No leftover branches.')).toBeInTheDocument();
    expect(window.api.listLeftoverBranches).toHaveBeenCalledWith(project.id, null);
  });

  it('holds back the branch cleanup while a new target branch is unsaved', async () => {
    const user = userEvent.setup();
    renderPage();
    showSection('git');

    expect(screen.getByText('Branches no workspace uses')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pick develop' }));

    expect(screen.getByRole('button', { name: 'Clean up…' })).toBeDisabled();
    expect(
      screen.getByText(/^(Once the target branch saves|Saving the target branch…)$/)
    ).toBeInTheDocument();

    expect(await savedUpdates()).toMatchObject({ baseBranch: 'develop' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Clean up…' })).toBeEnabled());
    expect(screen.getByText('Branches no workspace uses')).toBeInTheDocument();
  });

  it('shows only the general settings, workspace cleanup and delete for a directory project', async () => {
    const user = userEvent.setup();
    renderPage({ ...project, kind: 'directory' });

    expect(screen.getByRole('textbox', { name: 'Name' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Branch prefix' })).not.toBeInTheDocument();
    expect(screen.queryByText('Setup controls')).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByText('Leftover branches')).not.toBeInTheDocument();
    expect(screen.getByText('Finished workspaces')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Clean up…' })).toHaveLength(1);
    await openDangerZone(user);
    expect(screen.getByRole('button', { name: 'Delete project' })).toBeInTheDocument();
  });

  it('opens the workspace cleanup for this project', async () => {
    const user = userEvent.setup();
    window.api.checkWorkspacesForCleanup = vi.fn().mockResolvedValue([]) as never;
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Clean up…' }));

    const dialog = screen.getByRole('dialog', { name: 'Clean up workspaces' });
    expect(await within(dialog).findByText('No workspaces to clean up.')).toBeInTheDocument();
    expect(window.api.checkWorkspacesForCleanup).toHaveBeenCalledWith(project.id, null);
  });

  it('shows only the section picked in the nav', () => {
    renderPage();

    expect(screen.getByRole('textbox', { name: 'Name' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Danger zone' })).toBeVisible();
    expect(screen.getByText('Setup controls')).not.toBeVisible();

    showSection('setup');

    expect(screen.getByText('Setup controls')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Trash cleanup command' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Branch prefix' })).not.toBeInTheDocument();
  });

  it('keeps edits across sections and saves them together', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByRole('textbox', { name: 'Name' }), '!');
    showSection('setup');
    await user.type(screen.getByRole('textbox', { name: 'Trash cleanup command' }), 'make clean');
    showSection('general');

    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Komla!');
    expect(mocks.updateProject).not.toHaveBeenCalled();
    await leaveField(user);
    await savedUpdates();
    expect(mocks.updateProject).toHaveBeenCalledTimes(1);
    expect(mocks.updateProject.mock.calls[0][1]).toMatchObject({
      name: 'Komla!',
      trashCleanupScript: 'make clean',
    });
  });

  it('deletes the project once confirmed', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(screen.queryByRole('button', { name: 'Delete project' })).not.toBeInTheDocument();
    await openDangerZone(user);
    await user.click(screen.getByRole('button', { name: 'Delete project' }));
    const confirm = screen.getByRole('dialog', { name: 'Delete project' });
    expect(confirm).toHaveTextContent('This project has no workspaces.');
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    expect(mocks.deleteProject).toHaveBeenCalledWith(project.id);
  });

  describe('icon', () => {
    const favicon = { path: 'public/favicon.svg', dataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' };
    const saved = 'data:image/png;base64,iVBORw0KGgo=';

    it("offers the icons found in the project's files", async () => {
      const user = userEvent.setup();
      vi.mocked(window.api.findProjectIcons).mockResolvedValue([favicon]);
      renderPage();

      await user.click(await screen.findByRole('button', { name: favicon.path }));
      await savedUpdates();
      expect(window.api.findProjectIcons).toHaveBeenCalledWith({ projectId: project.id });
      expect(mocks.updateProject).toHaveBeenCalledWith(
        project.id,
        expect.objectContaining({ icon: favicon.dataUrl })
      );
    });

    it('keeps the saved icon a choice after picking the color dot', async () => {
      const user = userEvent.setup();
      renderPage({ ...project, icon: saved });

      const current = await screen.findByRole('button', { name: 'Current icon' });
      expect(current).toHaveAttribute('aria-pressed', 'true');
      await user.click(screen.getByRole('button', { name: 'Color dot' }));
      expect(screen.getByRole('button', { name: 'Current icon' })).toBeInTheDocument();
      await savedUpdates();
      expect(mocks.updateProject.mock.calls[0][1]).toMatchObject({ icon: undefined });
    });

    it("offers the picked icon's colors without changing the color", async () => {
      const user = userEvent.setup();
      mocks.iconColors = { [favicon.dataUrl]: ['#61dafb'] };
      vi.mocked(window.api.findProjectIcons).mockResolvedValue([favicon]);
      const { showProject } = renderPage();
      // Keep the icon selected if it autosaves before the color click.
      mocks.updateProject.mockImplementation(async (_id, updates) => {
        showProject({ ...project, ...(updates as Partial<Project>) });
      });

      await user.click(await screen.findByRole('button', { name: favicon.path }));
      const suggested = await screen.findByRole('button', { name: 'Icon color #61dafb' });
      expect(suggested).toHaveAttribute('aria-pressed', 'false');
      await user.click(suggested);
      await waitFor(() =>
        expect(mocks.updateProject).toHaveBeenCalledWith(
          project.id,
          expect.objectContaining({ icon: favicon.dataUrl, color: '#61dafb' })
        )
      );
    });

    it('keeps a saved icon color first, and a choice after the icon changes', async () => {
      const user = userEvent.setup();
      mocks.iconColors = { [saved]: ['#e11d48', '#61dafb'] };
      renderPage({ ...project, icon: saved, color: '#61dafb' });

      const suggested = () =>
        screen
          .getAllByRole('button', { name: /^Icon color/ })
          .map((b) => b.getAttribute('aria-label'));
      await waitFor(() =>
        expect(suggested()).toEqual(['Icon color #61dafb', 'Icon color #e11d48'])
      );
      await user.click(screen.getByRole('button', { name: 'Color dot' }));
      expect(suggested()).toEqual(['Icon color #61dafb']);
      expect(screen.getByRole('button', { name: 'Icon color #61dafb' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
    });

    it('drops an unsaved icon color when another icon is picked before autosave', async () => {
      const logo = { path: 'logo.svg', dataUrl: 'data:image/svg+xml;base64,PGcvPg==' };
      mocks.iconColors = { [favicon.dataUrl]: ['#61dafb'] };
      vi.mocked(window.api.findProjectIcons).mockResolvedValue([favicon, logo]);
      renderPage({ ...project, color: PROJECT_COLORS[2] });

      const firstIcon = await screen.findByRole('button', { name: favicon.path });
      // Keep all three choices inside one autosave interval, even on a busy runner.
      vi.useFakeTimers();
      try {
        await act(async () => {
          fireEvent.click(firstIcon);
        });
        fireEvent.click(screen.getByRole('button', { name: 'Icon color #61dafb' }));
        fireEvent.click(screen.getByRole('button', { name: logo.path }));
        expect(mocks.updateProject).not.toHaveBeenCalled();
        await act(async () => {
          await vi.runOnlyPendingTimersAsync();
        });
        expect(mocks.updateProject).toHaveBeenCalledExactlyOnceWith(
          project.id,
          expect.objectContaining({ icon: logo.dataUrl, color: PROJECT_COLORS[2] })
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('saves an uploaded icon when the files have none', async () => {
      const user = userEvent.setup();
      const uploaded = { path: 'brand.png', dataUrl: saved };
      window.api.chooseProjectIconFile = vi.fn().mockResolvedValue(uploaded);
      renderPage();
      await waitFor(() => expect(window.api.findProjectIcons).toHaveBeenCalled());

      await user.click(screen.getByRole('button', { name: 'Upload icon…' }));
      expect(await screen.findByRole('button', { name: 'brand.png' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await savedUpdates();
      expect(mocks.updateProject).toHaveBeenCalledWith(
        project.id,
        expect.objectContaining({ icon: saved })
      );
    });
  });
});
