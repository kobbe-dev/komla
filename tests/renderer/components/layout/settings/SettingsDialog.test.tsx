/**
 * @vitest-environment jsdom
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const projectPageMounts = vi.hoisted(() => [] as string[]);

vi.hoisted(() => {
  (globalThis as unknown as { window: Window }).window.api = {
    platform: 'darwin',
    getAppVersion: () => Promise.resolve('1.2.3'),
    getRepoWebInfo: () => Promise.resolve({ webUrl: null }),
  } as unknown as typeof window.api;
});

type DirtyProps = { onDirtyChange?: (dirty: boolean) => void };

function stubPage(name: string) {
  return function StubPage({ onDirtyChange }: DirtyProps) {
    return (
      <div>
        <p>{`${name} page`}</p>
        <button type="button" onClick={() => onDirtyChange?.(true)}>
          {`Edit ${name}`}
        </button>
      </div>
    );
  };
}

vi.mock('../../../../../src/renderer/components/layout/settings/GeneralTab', () => ({
  GeneralTab: stubPage('General'),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/AgentTab', () => ({
  AgentTab: stubPage('Agents'),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/AgentPages', () => ({
  AgentConnectSections: () => <p>Agent integrations and launch defaults</p>,
  NotificationsTab: stubPage('Notifications'),
  AgentAccessTab: stubPage('Agent access'),
  PluginsTab: () => (
    <div>
      <p>Plugins page</p>
      <section id="settings-card-plugins">Plugins card</section>
      <input aria-label="Field that handles Escape" data-handles-escape />
    </div>
  ),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/ProjectsTab', () => ({
  ProjectsTab: ({
    adding,
    onAddProject,
    onShowList,
    onOpenProject,
  }: {
    adding: boolean;
    onAddProject: () => void;
    onShowList: () => void;
    onOpenProject: (projectId: string) => void;
  }) => (
    <div>
      <p>{adding ? 'Add project form' : 'Project list'}</p>
      <button type="button" onClick={onAddProject}>
        Add project
      </button>
      <button type="button" onClick={onShowList}>
        Cancel adding
      </button>
      <button type="button" onClick={() => onOpenProject('project-2')}>
        Open Docs from the list
      </button>
    </div>
  ),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/ProjectSettingsPage', () => ({
  ProjectSettingsPage: function StubProjectSettingsPage({
    project,
    section,
  }: {
    project: { id: string; name: string };
    section?: string;
  }) {
    React.useEffect(() => {
      projectPageMounts.push(project.id);
    }, [project.id]);
    return (
      <div>
        <p>{`Settings for ${project.name}`}</p>
        <p>{`Section ${section ?? 'none'}`}</p>
        <section id="settings-card-setup-steps">Setup steps card</section>
      </div>
    );
  },
}));
vi.mock('../../../../../src/renderer/components/layout/settings/ActionsTab', () => ({
  ActionsTab: stubPage('Actions'),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/SshTab', () => ({
  SshTab: stubPage('SSH'),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/AppearanceTab', () => ({
  AppearanceTab: stubPage('Appearance'),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/TerminalTab', () => ({
  TerminalTab: () => (
    <div>
      <p>Terminal page</p>
      <section id="settings-card-terminal-text">Terminal text card</section>
    </div>
  ),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/FilesTab', () => ({
  FilesTab: stubPage('Files'),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/VoiceTab', () => ({
  VoiceTab: stubPage('Voice'),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/ChangelogTab', () => ({
  ChangelogTab: stubPage('Changelog'),
}));
vi.mock('../../../../../src/renderer/components/layout/settings/RemoteTab', () => ({
  RemoteTab: stubPage('Remote'),
}));
vi.mock('../../../../../src/renderer/components/layout/ReleaseNotesDialog', () => ({
  ReleaseNotesDialog: () => null,
}));
vi.mock('../../../../../src/renderer/stores/ssh-hosts.store', () => ({
  useSshHostsStore: (selector: (state: { completePendingSetup: () => void }) => unknown) =>
    selector({ completePendingSetup: vi.fn() }),
}));
vi.mock('../../../../../src/renderer/stores/update.store', () => ({
  useUpdateStore: () => ({
    status: 'idle',
    version: null,
    releaseNotes: null,
    checkForUpdates: vi.fn(),
    installUpdate: vi.fn().mockResolvedValue(undefined),
  }),
}));

import { SettingsDialog } from '../../../../../src/renderer/components/layout/settings/SettingsDialog';
import { TooltipProvider } from '../../../../../src/renderer/components/ui/tooltip';
import { useConfigStore } from '../../../../../src/renderer/stores/config.store';
import { useProjectsStore } from '../../../../../src/renderer/stores/projects.store';
import { useShortcutsStore } from '../../../../../src/renderer/stores/shortcuts.store';

import type { Project } from '../../../../../src/shared/types';

function makeProject(id: string, name: string): Project {
  return {
    id,
    name,
    repositoryPath: `/tmp/${name}`,
    defaultBranchPrefix: 'agent/',
    createdAt: 0,
    order: 0,
    managed: false,
  };
}

function renderSettings(props: Partial<React.ComponentProps<typeof SettingsDialog>> = {}) {
  const onOpenChange = vi.fn();
  const view = render(
    <TooltipProvider>
      <SettingsDialog open onOpenChange={onOpenChange} {...props} />
    </TooltipProvider>
  );
  return { onOpenChange, ...view };
}

function navButton(name: RegExp | string) {
  return within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', {
    name,
  });
}

/** A section row listed under a project in the nav. */
function sectionButton(projectName: string, name: string) {
  return within(screen.getByRole('group', { name: `${projectName} settings` })).getByRole(
    'button',
    { name }
  );
}

describe('SettingsDialog', () => {
  let scrolledTo: Element[];

  beforeEach(() => {
    scrolledTo = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this);
    };
    useProjectsStore.setState({ projects: [] });
    useConfigStore.setState({ config: null });
  });

  describe('projects in the navigation', () => {
    beforeEach(() => {
      projectPageMounts.length = 0;
      useProjectsStore.setState({
        projects: [makeProject('project-1', 'Komla'), makeProject('project-2', 'Docs')],
      });
    });

    it('lists each project under Projects and opens its page', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'projects' });

      await user.click(navButton('Docs'));

      expect(screen.getByText('Settings for Docs')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'Docs' })).toBeInTheDocument();
      expect(sectionButton('Docs', 'General')).toHaveAttribute('aria-current', 'page');
      expect(navButton('Projects')).not.toHaveAttribute('aria-current');
      // Only the project shown lists its sections.
      expect(screen.queryByRole('group', { name: 'Komla settings' })).not.toBeInTheDocument();

      await user.click(navButton('Projects'));

      expect(screen.getByText('Project list')).toBeInTheDocument();
      expect(navButton('Projects')).toHaveAttribute('aria-current', 'page');
    });

    it('folds the projects away on other pages, and unfolds them on request', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'general' });

      expect(screen.queryByRole('button', { name: 'Docs' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Show projects' }));
      await user.click(navButton('Docs'));

      expect(screen.getByText('Settings for Docs')).toBeInTheDocument();

      // Folding them away while on a project marks Projects instead.
      await user.click(screen.getByRole('button', { name: 'Hide projects' }));
      expect(screen.queryByRole('button', { name: 'Docs' })).not.toBeInTheDocument();
      expect(navButton('Projects')).toHaveAttribute('aria-current', 'page');

      await user.click(navButton('Terminal'));
      expect(screen.queryByRole('button', { name: 'Docs' })).not.toBeInTheDocument();
    });

    it('folds and unfolds the projects with the arrow keys on Projects', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'general' });

      navButton('Projects').focus();
      await user.keyboard('{ArrowRight}');
      expect(navButton('Komla')).toBeInTheDocument();

      await user.keyboard('{ArrowLeft}');
      expect(screen.queryByRole('button', { name: 'Komla' })).not.toBeInTheDocument();
    });

    it('marks the project a link opened Settings for', () => {
      renderSettings({ initialTab: 'projects', initialEditProjectId: 'project-1' });

      expect(screen.getByText('Settings for Komla')).toBeInTheDocument();
      expect(sectionButton('Komla', 'General')).toHaveAttribute('aria-current', 'page');
    });

    it('shows the list for a link to a project that no longer exists', () => {
      renderSettings({ initialTab: 'projects', initialEditProjectId: 'deleted-project' });

      expect(screen.getByText('Project list')).toBeInTheDocument();
      expect(navButton('Projects')).toHaveAttribute('aria-current', 'page');
    });

    it('opens the list, not the last project, when Projects is reached another way', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'projects' });

      await user.click(navButton('Docs'));
      await user.click(navButton('Terminal'));
      await user.type(screen.getByRole('combobox', { name: 'Search settings' }), 'projects{Enter}');

      expect(screen.getByText('Project list')).toBeInTheDocument();
      // Clear the search to bring the navigation back.
      await user.keyboard('{Escape}');
      expect(navButton('Projects')).toHaveAttribute('aria-current', 'page');
    });

    it('leaves the add form when Projects is clicked', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'projects' });

      await user.click(screen.getByRole('button', { name: 'Add project' }));
      expect(screen.getByRole('heading', { level: 1, name: 'Add project' })).toBeInTheDocument();
      expect(navButton('Projects')).toHaveAttribute('aria-current', 'page');

      await user.click(navButton('Projects'));

      expect(screen.getByText('Project list')).toBeInTheDocument();
    });

    it('moves through the projects with the arrow keys', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'projects' });

      navButton('Projects').focus();
      await user.keyboard('{ArrowDown}');

      expect(screen.getByText('Settings for Komla')).toBeInTheDocument();
      expect(navButton('Komla')).toHaveFocus();

      // Through Komla's sections, then on to the next project.
      await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
      expect(sectionButton('Komla', 'Setup')).toHaveFocus();
      expect(screen.getByText('Section setup')).toBeInTheDocument();

      await user.keyboard('{ArrowDown}');
      expect(screen.getByText('Settings for Docs')).toBeInTheDocument();
      expect(navButton('Docs')).toHaveFocus();
    });

    it('leaves a project for another without asking, since the project page saves itself', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'projects', initialEditProjectId: 'project-1' });

      await user.click(navButton('Docs'));

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByText('Settings for Docs')).toBeInTheDocument();
      expect(projectPageMounts).toEqual(['project-1', 'project-2']);
    });

    it('keeps the project page when the project shown is asked for again', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'projects', initialEditProjectId: 'project-1' });

      await user.click(navButton('Komla'));

      expect(projectPageMounts).toEqual(['project-1']);
      expect(sectionButton('Komla', 'General')).toHaveAttribute('aria-current', 'page');
    });

    it('switches between a project’s sections in the nav, keeping its page', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'projects', initialEditProjectId: 'project-1' });
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Komla$/);

      await user.click(sectionButton('Komla', 'Git'));

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByText('Section git')).toBeInTheDocument();
      expect(sectionButton('Komla', 'Git')).toHaveAttribute('aria-current', 'page');
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Komla · Git$/);
      expect(projectPageMounts).toEqual(['project-1']);

      await user.click(sectionButton('Komla', 'Setup'));
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Komla · Setup$/);
      expect(screen.getByText('Section setup')).toBeInTheDocument();
    });

    it('picks a project’s sections only in the nav, not in tabs on its page', () => {
      renderSettings({ initialTab: 'projects', initialEditProjectId: 'project-1' });

      expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    });

    it('opens the section of a project card found in search', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'general' });

      await user.type(
        screen.getByRole('combobox', { name: 'Search settings' }),
        'trash cleanup{Enter}'
      );

      expect(screen.getByText('Section setup')).toBeInTheDocument();
    });

    it('lists no sections for a directory project', async () => {
      const user = userEvent.setup();
      useProjectsStore.setState({
        projects: [{ ...makeProject('project-3', 'Notes'), kind: 'directory' }],
      });
      renderSettings({ initialTab: 'projects' });

      await user.click(navButton('Notes'));

      expect(navButton('Notes')).toHaveAttribute('aria-current', 'page');
      expect(screen.queryByRole('group', { name: 'Notes settings' })).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Notes$/);
    });

    it('finds a project by name in search', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'general' });

      await user.type(screen.getByRole('combobox', { name: 'Search settings' }), 'docs{Enter}');

      expect(screen.getByText('Settings for Docs')).toBeInTheDocument();
    });

    it('opens the setup on a project page for a link to Workspace Setup', () => {
      renderSettings({ initialTab: 'workspace-setup', initialSetupProjectId: 'project-2' });

      expect(screen.getByText('Settings for Docs')).toBeInTheDocument();
      expect(scrolledTo).toContain(screen.getByText('Setup steps card'));
      expect(screen.getByText('Section setup')).toBeInTheDocument();
      expect(sectionButton('Docs', 'Setup')).toHaveAttribute('aria-current', 'page');
    });
  });

  it('lists the Remote page, marked Alpha, and opens it', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(navButton('Remote Alpha'));

    expect(await screen.findByText('Remote page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Remote Alpha' })).toBeInTheDocument();
  });

  it('groups the pages in the navigation', () => {
    renderSettings({ initialTab: 'general' });

    const nav = screen.getByRole('navigation', { name: 'Settings' });
    const groups = [...nav.firstElementChild!.children].map((group) => {
      const heading = group.firstElementChild;
      const label = heading?.tagName === 'DIV' ? heading.textContent : null;
      const pages = within(group as HTMLElement)
        .getAllByRole('button')
        .map((button) => button.textContent);
      return [label, pages];
    });
    expect(groups).toEqual([
      [null, ['General']],
      ['Agents', ['Agents', 'Notifications', 'Automations']],
      ['Projects', ['Projects', 'Git defaults', 'Quick Commands']],
      ['Machines', ['SSH Hosts', 'Remote Alpha']],
      ['Interface', ['Appearance', 'Terminal', 'Files & Diffs', 'Voice', 'Shortcuts']],
      ['Advanced', ['Agent access', 'Plugins', 'Labs']],
    ]);
  });

  it('describes only the pages that need it under their title', async () => {
    const user = userEvent.setup();
    renderSettings({ initialTab: 'general' });
    const header = () => screen.getByRole('heading', { level: 1 }).closest('header')!;

    expect(header().querySelector('p')).toBeNull();

    await user.click(navButton('Git defaults'));
    expect(header()).toHaveTextContent('A project can override these in its own Git settings.');

    await user.click(navButton('Agent access'));
    expect(header()).toHaveTextContent('What agents may do in Komla through the CLI and MCP.');
    expect(screen.getByText('Agent access page')).toBeInTheDocument();
  });

  it('shows agent integrations and launch defaults on the Agents page', async () => {
    const user = userEvent.setup();
    renderSettings({ initialTab: 'general' });

    await user.click(navButton('Agents'));

    expect(screen.getByText('Agents page')).toBeInTheDocument();
    expect(screen.getByText('Agent integrations and launch defaults')).toBeInTheDocument();
  });

  it('opens Notifications on its own page', async () => {
    const user = userEvent.setup();
    renderSettings({ initialTab: 'general' });

    await user.click(navButton('Notifications'));

    expect(screen.getByRole('heading', { level: 1, name: 'Notifications' })).toBeInTheDocument();
    expect(screen.getByText('Notifications page')).toBeInTheDocument();
  });

  describe('links to the old Integrations & MCP page', () => {
    it('opens the Plugins page for its Plugins card', () => {
      renderSettings({ initialTab: 'integrations', initialCard: 'Plugins' });

      expect(screen.getByText('Plugins page')).toBeInTheDocument();
      expect(navButton('Plugins')).toHaveAttribute('aria-current', 'page');
    });

    it.each([
      ['Notifications', 'Notifications page'],
      ['MCP and CLI access', 'Agent access page'],
      [undefined, 'Agent integrations and launch defaults'],
    ])('opens the page that now holds its %s card', (card, text) => {
      renderSettings({ initialTab: 'integrations', initialCard: card });

      expect(screen.getByText(text)).toBeInTheDocument();
    });

    it('opens the Terminal page for a link to Terminal text on Appearance', () => {
      renderSettings({ initialTab: 'appearance', initialCard: 'Terminal text' });

      expect(screen.getByText('Terminal page')).toBeInTheDocument();
    });
  });

  describe('leaving a page with unsaved changes', () => {
    it('asks before discarding, and clears the unsaved marker when the edits are discarded', async () => {
      const user = userEvent.setup();
      const { onOpenChange } = renderSettings({ initialTab: 'general' });

      await user.click(screen.getByRole('button', { name: 'Edit General' }));
      expect(navButton(/General.*unsaved changes/)).toBeInTheDocument();

      await user.click(navButton('Terminal'));

      const confirm = screen.getByRole('alertdialog', { name: 'Unsaved changes' });
      expect(confirm).toHaveTextContent('General');
      expect(screen.getByText('General page')).toBeInTheDocument();

      await user.click(within(confirm).getByRole('button', { name: 'Keep editing' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByText('General page')).toBeInTheDocument();
      expect(navButton(/General.*unsaved changes/)).toBeInTheDocument();

      await user.click(navButton('Terminal'));
      await user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard changes' })
      );

      expect(screen.getByText('Terminal page')).toBeInTheDocument();
      expect(screen.queryByText('General page')).not.toBeInTheDocument();
      expect(navButton('General')).not.toHaveAccessibleName(/unsaved/);

      // Nothing is left unsaved, so closing doesn't warn.
      await user.click(screen.getByRole('button', { name: 'Back to app' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it('switches without asking when the current page has no unsaved changes', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'general' });

      await user.click(navButton('Terminal'));

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByText('Terminal page')).toBeInTheDocument();
    });

    it('asks before following a link away from unsaved edits', async () => {
      const user = userEvent.setup();
      const { rerender } = renderSettings({ initialTab: 'general', openRequestId: 1 });

      await user.click(screen.getByRole('button', { name: 'Edit General' }));
      rerender(
        <TooltipProvider>
          <SettingsDialog open onOpenChange={vi.fn()} initialTab="actions" openRequestId={2} />
        </TooltipProvider>
      );

      const confirm = screen.getByRole('alertdialog', { name: 'Unsaved changes' });
      await user.click(within(confirm).getByRole('button', { name: 'Discard changes' }));

      expect(screen.getByText('Actions page')).toBeInTheDocument();
    });

    it('asks before closing on Escape', async () => {
      const user = userEvent.setup();
      const { onOpenChange } = renderSettings({ initialTab: 'general' });

      await user.click(screen.getByRole('button', { name: 'Edit General' }));
      await user.keyboard('{Escape}');

      expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toHaveTextContent(
        'close Settings'
      );
      expect(onOpenChange).not.toHaveBeenCalled();
    });
  });

  describe('Escape in a search field', () => {
    beforeEach(() => {
      useShortcutsStore.setState({
        config: { shortcuts: { 'pane.splitRight': 'Cmd+\\', 'pane.splitDown': 'Cmd+Shift+\\' } },
      });
    });

    it('clears the Shortcuts search first, then closes Settings on a second Escape', async () => {
      const user = userEvent.setup();
      const { onOpenChange } = renderSettings({ initialTab: 'shortcuts' });

      const search = screen.getByPlaceholderText('Search shortcuts...');
      await user.type(search, 'split');
      expect(search).toHaveValue('split');

      await user.keyboard('{Escape}');

      expect(search).toHaveValue('');
      expect(onOpenChange).not.toHaveBeenCalled();

      await user.keyboard('{Escape}');

      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('stays open on Escape in an empty field that handles Escape itself', async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderSettings({ initialTab: 'plugins' });

    await user.click(screen.getByRole('textbox', { name: 'Field that handles Escape' }));
    await user.keyboard('{Escape}');

    expect(onOpenChange).not.toHaveBeenCalled();
  });

  describe('search', () => {
    it('lists matching settings in place of the navigation, and opens one from the keyboard', async () => {
      const user = userEvent.setup();
      const { onOpenChange } = renderSettings({ initialTab: 'general' });

      const search = screen.getByRole('combobox', { name: 'Search settings' });
      await user.type(search, 'cursor');

      expect(screen.queryByRole('navigation', { name: 'Settings' })).not.toBeInTheDocument();
      const options = within(
        screen.getByRole('listbox', { name: 'Settings search results' })
      ).getAllByRole('option');
      expect(options.map((option) => option.textContent)).toEqual([
        'Terminal textTerminal',
        'Cursor styleTerminal › Terminal text',
        'Cursor blinkTerminal › Terminal text',
      ]);
      expect(options[0]).toHaveAttribute('aria-selected', 'true');

      await user.keyboard('{ArrowDown}');
      expect(options[1]).toHaveAttribute('aria-selected', 'true');
      expect(search).toHaveAttribute('aria-activedescendant', options[1].id);
      await user.keyboard('{ArrowUp}{ArrowUp}');
      expect(options[2]).toHaveAttribute('aria-selected', 'true');

      await user.keyboard('{Enter}');

      expect(screen.getByText('Terminal page')).toBeInTheDocument();
      const card = screen.getByText('Terminal text card');
      expect(scrolledTo).toContain(card);
      expect(card).toHaveAttribute('data-search-target');

      // Escape clears the search and brings the navigation back, without closing Settings.
      await user.keyboard('{Escape}');
      expect(search).toHaveValue('');
      expect(navButton('Terminal')).toHaveAttribute('aria-current', 'page');
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it('marks what matched and opens a result on click', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'general' });

      await user.type(screen.getByRole('combobox', { name: 'Search settings' }), 'blink');
      const option = screen.getByRole('option', { name: /Cursor blink/ });
      expect(within(option).getByText('blink').tagName).toBe('MARK');

      await user.click(option);

      expect(screen.getByText('Terminal page')).toBeInTheDocument();
    });

    it('says when nothing matches', async () => {
      const user = userEvent.setup();
      renderSettings();

      await user.type(screen.getByRole('combobox', { name: 'Search settings' }), 'zzzz');

      expect(screen.getByText('No matching settings')).toBeInTheDocument();
      expect(screen.queryAllByRole('option')).toHaveLength(0);
    });

    it('asks before leaving a page with unsaved edits', async () => {
      const user = userEvent.setup();
      renderSettings({ initialTab: 'general' });

      await user.click(screen.getByRole('button', { name: 'Edit General' }));
      await user.type(screen.getByRole('combobox', { name: 'Search settings' }), 'cursor{Enter}');

      const confirm = screen.getByRole('alertdialog', { name: 'Unsaved changes' });
      expect(screen.getByText('General page')).toBeInTheDocument();
      await user.click(within(confirm).getByRole('button', { name: 'Discard changes' }));

      expect(screen.getByText('Terminal page')).toBeInTheDocument();
      expect(scrolledTo).toContain(screen.getByText('Terminal text card'));
    });
  });

  it('offers an update check in an official build', () => {
    renderSettings({ initialTab: 'general' });

    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeInTheDocument();
    expect(screen.queryByText('Built from source')).not.toBeInTheDocument();
  });

  it('says it was built from source instead of offering an update check', () => {
    window.api.buildFromSource = true;
    try {
      renderSettings({ initialTab: 'general' });

      expect(screen.getByText('Built from source')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Check for updates' })).not.toBeInTheDocument();
    } finally {
      window.api.buildFromSource = false;
    }
  });

  it('shows voice input on its own page', async () => {
    const user = userEvent.setup();
    renderSettings({ initialTab: 'general' });

    await user.click(navButton('Voice'));

    expect(screen.getByRole('heading', { level: 1, name: 'Voice' })).toBeInTheDocument();
    expect(screen.getByText('Voice page')).toBeInTheDocument();
    expect(navButton('Voice')).toHaveAttribute('aria-current', 'page');
  });

  it('opens the Voice page for a link to the old voice section', () => {
    renderSettings({ initialGeneralSection: 'voice' });

    expect(screen.getByText('Voice page')).toBeInTheDocument();
  });

  it('follows a link to the page it last linked to after you have left it', async () => {
    const user = userEvent.setup();
    const { rerender } = renderSettings({ initialTab: 'shortcuts', openRequestId: 1 });
    await user.click(navButton('Voice'));
    expect(screen.getByText('Voice page')).toBeInTheDocument();

    rerender(
      <TooltipProvider>
        <SettingsDialog open onOpenChange={vi.fn()} initialTab="shortcuts" openRequestId={2} />
      </TooltipProvider>
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Shortcuts' })).toBeInTheDocument();
  });

  it('closes the dialog when Back to app is pressed', async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderSettings();

    await user.click(screen.getByRole('button', { name: 'Back to app' }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('puts focus in the search box when it opens', async () => {
    renderSettings();

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Search settings' })).toHaveFocus()
    );
  });

  it('shows the app version in the footer', async () => {
    renderSettings();
    await act(async () => {});
    expect(screen.getByText('v1.2.3')).toBeInTheDocument();
  });
});
