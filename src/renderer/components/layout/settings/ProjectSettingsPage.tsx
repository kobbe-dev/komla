import { Check, Warning } from '@phosphor-icons/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { BranchCleanupDialog } from '@/components/projects/BranchCleanupDialog';
import { ProjectIconPicker } from '@/components/projects/ProjectIconPicker';
import { WorkspaceCleanupDialog } from '@/components/projects/WorkspaceCleanupDialog';
import { BranchSelect } from '@/components/ui/branch-select';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ColorPicker } from '@/components/ui/color-picker';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Switch } from '@/components/ui/switch';
import { useDetectedMainBranch } from '@/hooks/useDetectedMainBranch';
import { useIconColors } from '@/hooks/useIconColors';
import { useProjectIconCandidates } from '@/hooks/useProjectIconCandidates';
import { getProjectColor, PROJECT_COLORS } from '@/lib/project-colors';
import { cn } from '@/lib/utils';
import { useActionsStore } from '@/stores/actions.store';
import { useAgentPresetsStore } from '@/stores/agent-presets.store';
import { useConfigStore } from '@/stores/config.store';
import { useProjectsStore } from '@/stores/projects.store';
import { useSshHostsStore } from '@/stores/ssh-hosts.store';
import { useToastStore } from '@/stores/toast.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';

import { projectRepoPath } from '../../../../shared/lib/project-repo-path';

import { FOLLOW_SETTINGS_PLACEMENT, PlacementPicker } from './AgentLaunchDefaultsCard';
import { CommitButtonsCard } from './CommitButtonsCard';
import { DangerZoneCard } from './DangerZoneCard';
import {
  draftToUpdates,
  isDraftChanged,
  projectToDraft,
  secretFileChanges,
  type ProjectDraft,
} from './project-settings-draft';
import { ProjectFoldersCard } from './ProjectFoldersCard';
import { ProjectSetupSkillButton } from './ProjectSetupSkillButton';
import { SettingsCard } from './SettingsCard';
import { SettingsRow } from './SettingsRow';
import { TrashCleanupCard } from './TrashCleanupCard';
import { WorkspaceSetupSection } from './WorkspaceSetupSection';

import type { ProjectSection } from './project-settings-sections';
import type {
  DesiredWorkspaceEnvironment,
  Project,
  SecretFilesStatus,
  SshWorkspaceMode,
} from '@/types';

function DeleteProjectWarning({ project }: { project: Project }) {
  const count = useWorkspacesStore(
    (s) => s.workspaces.filter((w) => w.projectId === project.id).length
  );

  if (count === 0) {
    return <>This project has no workspaces.</>;
  }
  if (project.kind === 'directory') {
    return (
      <>
        This will also delete {count} workspace{count !== 1 ? 's' : ''}. The folder on disk will not
        be deleted.
      </>
    );
  }
  return (
    <>
      This will also delete {count} workspace{count !== 1 ? 's' : ''} and their worktrees.
    </>
  );
}

const SSH_MODE_DESCRIPTIONS: Record<SshWorkspaceMode | 'inherit', string> = {
  inherit:
    'Komla asks the first time you run one in an SSH workspace, with Remote machine preselected.',
  remote:
    'They run on the remote machine. You can still open a local terminal when rsync is available on both machines.',
  'local-copy-actions':
    'Source syncs one way from each SSH workspace when Komla detects changes, and Terminal Commands run in a disposable local copy.',
};

/** Where agents on this computer start the project's workspaces, or Settings' choice. */
function AgentLaunchPlacementRow({
  environment,
  onChange,
}: {
  environment: DesiredWorkspaceEnvironment | undefined;
  onChange: (environment: DesiredWorkspaceEnvironment | undefined) => void;
}) {
  const hosts = useSshHostsStore((state) => state.hosts);
  const readyHosts = useMemo(() => hosts.filter((host) => !host.setupPending), [hosts]);
  const pinnedHostId = useConfigStore((s) => s.config?.agentLaunchDefaultSshHostId);
  // Launches refuse a pinned host that isn't set up, so it isn't named as where they go.
  const followed = pinnedHostId
    ? (readyHosts.find((host) => host.id === pinnedHostId)?.name ?? 'Unavailable')
    : 'This computer';
  const value = !environment
    ? FOLLOW_SETTINGS_PLACEMENT
    : environment.kind === 'ssh'
      ? `ssh:${environment.hostId}`
      : '';
  return (
    <SettingsRow
      label="Where agents here start workspaces"
      description="Agents on an SSH host stay on it"
    >
      {({ controlId }) => (
        <div className="w-56">
          <PlacementPicker
            id={controlId}
            hosts={readyHosts}
            value={value}
            followSettings={`Settings (${followed})`}
            onChange={(picked) =>
              onChange(
                picked === FOLLOW_SETTINGS_PLACEMENT
                  ? undefined
                  : picked.startsWith('ssh:')
                    ? { kind: 'ssh', hostId: picked.slice('ssh:'.length) }
                    : { kind: 'local' }
              )
            }
          />
        </div>
      )}
    </SettingsRow>
  );
}

function SshCommandsCard({
  mode,
  onChange,
  keepInSync,
  onKeepInSyncChange,
  agentLaunchEnvironment,
  onAgentLaunchEnvironmentChange,
}: {
  mode: SshWorkspaceMode | 'inherit';
  onChange: (mode: SshWorkspaceMode) => void;
  keepInSync: boolean;
  onKeepInSyncChange: (keepInSync: boolean) => void;
  agentLaunchEnvironment: DesiredWorkspaceEnvironment | undefined;
  onAgentLaunchEnvironmentChange: (environment: DesiredWorkspaceEnvironment | undefined) => void;
}) {
  return (
    <SettingsCard
      title="SSH workspaces"
      description="Remote suits web, backend, CLI and library work, with port forwarding from the Browser pane. This computer suits desktop, mobile and other apps you test by hand."
    >
      <AgentLaunchPlacementRow
        environment={agentLaunchEnvironment}
        onChange={onAgentLaunchEnvironmentChange}
      />
      <SettingsRow
        label="Run Terminal Commands on"
        description={`${SSH_MODE_DESCRIPTIONS[mode]} Agents and Git always run on the remote machine.`}
      >
        <SegmentedControl
          aria-label="Run Terminal Commands on"
          size="md"
          // An unset mode asks on first use with Remote machine preselected, so show that as selected.
          value={mode === 'inherit' ? 'remote' : mode}
          onValueChange={onChange}
          options={[
            { value: 'remote', label: 'Remote machine' },
            { value: 'local-copy-actions', label: 'This computer' },
          ]}
        />
      </SettingsRow>
      {mode === 'local-copy-actions' && (
        <div>
          <Callout tone="warning" className="leading-relaxed">
            Local copies require <code className="font-mono">rsync</code> on this computer and the
            SSH host. Native Windows is not currently supported.
          </Callout>
        </div>
      )}
      <SettingsRow
        label="Keep in sync"
        description="Follows changes other computers make to this project on its SSH hosts: a new icon or color at once, and other settings once you approve them."
      >
        <Switch
          aria-label="Keep in sync"
          checked={keepInSync}
          onCheckedChange={onKeepInSyncChange}
        />
      </SettingsRow>
    </SettingsCard>
  );
}

/**
 * The icon's colors, after a saved color from an icon, which stays first so it holds its place
 * while the icon is read and stays a choice once another icon is picked.
 */
function suggestedColors(savedColor: string, iconColors: string[]): string[] {
  return savedColor && !PROJECT_COLORS.includes(savedColor)
    ? [savedColor, ...iconColors.filter((color) => color !== savedColor)]
    : iconColors;
}

interface ProjectSettingsPageProps {
  project: Project;
  /** The part of a git project's settings to show; directory projects show everything. */
  section?: ProjectSection;
}

const CHOICE_SAVE_MS = 250;
/** How long typing pauses before it saves without leaving its field. */
const TYPING_PAUSE_MS = 1500;

/** Whether focus is in a field still being typed into, whose edits wait for it to lose focus. */
function typingIn(container: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (!container || !(active instanceof HTMLElement) || !container.contains(active)) return false;
  if (active.isContentEditable || active instanceof HTMLTextAreaElement) return true;
  return (
    active instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(active.type)
  );
}

/**
 * Everything about one project. Git projects split it into sections the Settings nav lists under
 * the project: General (name, color, SSH workspaces), Git (branches, commit buttons) and Setup
 * (setup steps, trash cleanup). Like the rest of Settings it saves itself: a choice at once, and
 * typing once its field loses focus, or when the page closes.
 */
export function ProjectSettingsPage({ project, section = 'general' }: ProjectSettingsPageProps) {
  const { updateProject, deleteProject } = useProjectsStore();
  const addToast = useToastStore((s) => s.addToast);
  const { actions } = useActionsStore();
  const { presets, loadPresets } = useAgentPresetsStore();
  const hasSshHosts = useSshHostsStore((state) => !state.hasLoaded || state.hosts.length > 0);
  const isDirectory = project.kind === 'directory';
  const detectedMainBranch = useDetectedMainBranch(project, !isDirectory);
  const appWidePrefix = useConfigStore((s) => s.config?.gitDefaults?.branchPrefix);

  const latest = useMemo(() => projectToDraft(project), [project]);
  // The saved values the edits started from, and the edits.
  const [saved, setSaved] = useState(latest);
  const [draft, setDraft] = useState(latest);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [blurs, setBlurs] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [branchCleanupOpen, setBranchCleanupOpen] = useState(false);
  const [workspaceCleanupOpen, setWorkspaceCleanupOpen] = useState(false);
  // What autosave saves: everything but Secret file contents, which save only when asked.
  const autosaveDirty = isDraftChanged({ ...draft, secretFiles: {} }, saved);
  // Take up changes made elsewhere, such as by an agent over MCP or this page's own saves, while
  // nothing autosave would send is edited and nothing is being typed. Unsaved Secret file contents
  // and an emptied name, which autosave holds back, stay.
  const nameHeld = !draft.name.trim();
  const heldBack = { ...draft, secretFiles: {}, name: nameHeld ? saved.name : draft.name };
  if (latest !== saved && !isDraftChanged(heldBack, saved) && !typingIn(containerRef.current)) {
    setSaved(latest);
    setDraft({
      ...latest,
      secretFiles: draft.secretFiles,
      name: nameHeld ? draft.name : latest.name,
    });
  }

  useEffect(() => {
    void loadPresets();
  }, [loadPresets]);

  // What this computer holds for each Secret file step, only the names its contents set, and
  // whether its keychain encrypts them.
  const [secretFiles, setSecretFiles] = useState<SecretFilesStatus>();
  const refreshSecretFiles = useCallback(() => {
    if (isDirectory) return;
    window.api
      .getSecretFilesStatus(project.id)
      .then(setSecretFiles)
      .catch(() => setSecretFiles(undefined));
  }, [isDirectory, project.id]);
  useEffect(refreshSecretFiles, [refreshSecretFiles, project]);

  const iconCandidates = useProjectIconCandidates({ projectId: project.id });
  // The saved icon stays a choice after its file moved or changed.
  const iconOptions =
    saved.icon && !iconCandidates.some((candidate) => candidate.dataUrl === saved.icon)
      ? [{ path: 'Current icon', dataUrl: saved.icon }, ...iconCandidates]
      : iconCandidates;
  const iconColors = useIconColors(draft.icon);

  const update = (changes: Partial<ProjectDraft>) => setDraft((prev) => ({ ...prev, ...changes }));

  // The latest values, for a save that runs after this render, such as when the page closes.
  const latestRef = useRef({ draft, saved, project, blurs });
  useLayoutEffect(() => {
    latestRef.current = { draft, saved, project, blurs };
  });
  const savingRef = useRef(false);
  // A save asked for while one runs, such as when the page closes: it runs once that one ends,
  // with the Secret files asked for meanwhile.
  const pendingRef = useRef<{ secretSteps: string[] }>(undefined);
  // The edits a save failed on: tried again only after another edit, not on a loop.
  const failedRef = useRef<ProjectDraft>(undefined);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saveRef = useRef<(secretSteps?: string[]) => Promise<void>>(async () => {});

  /** Saves the edits, and the new contents of the Secret file steps named. */
  const save = useCallback(
    async (secretSteps: string[] = []) => {
      if (savingRef.current) {
        pendingRef.current = {
          secretSteps: [...(pendingRef.current?.secretSteps ?? []), ...secretSteps],
        };
        return;
      }
      const { draft: edits, saved: from, project: current } = latestRef.current;
      if (!isDraftChanged(edits, from)) return;
      // A name can't be empty: everything else saves, and the name waits for one.
      const values = edits.name.trim() ? edits : { ...edits, name: from.name };
      const updates = draftToUpdates(values, from, current.kind);
      const secretFileSaves = secretFileChanges(values).filter(([stepId]) =>
        secretSteps.includes(stepId)
      );
      const savedSteps = new Set(secretFileSaves.map(([stepId]) => stepId));
      // Contents just saved leave the edits; contents not asked for stay there to save later.
      const withoutSaved = (d: ProjectDraft): ProjectDraft =>
        savedSteps.size === 0
          ? d
          : {
              ...d,
              secretFiles: Object.fromEntries(
                Object.entries(d.secretFiles).filter(
                  ([stepId, contents]) =>
                    !savedSteps.has(stepId) || contents !== values.secretFiles[stepId]
                )
              ),
            };
      if (Object.keys(updates).length === 0 && secretFileSaves.length === 0) return;
      savingRef.current = true;
      setSaveState('saving');
      try {
        if (Object.keys(updates).length > 0) await updateProject(current.id, updates);
        // After the steps, which must be saved to take contents.
        for (const [stepId, contents] of secretFileSaves) {
          await window.api.setSecretFile(current.id, stepId, contents);
        }
        if (secretFileSaves.length > 0) {
          refreshSecretFiles();
          setDraft(withoutSaved);
        }
        // The saved project then replaces these values, normalized. The ref takes them now too,
        // for a pending save after the page has closed, when no render updates it.
        const nowSaved = { ...values, secretFiles: {} };
        latestRef.current = {
          ...latestRef.current,
          saved: nowSaved,
          draft: withoutSaved(latestRef.current.draft),
        };
        setSaved(nowSaved);
        failedRef.current = undefined;
        setSaveState('saved');
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaveState('idle'), 1500);
      } catch (err) {
        addToast((err as Error).message, 'error');
        failedRef.current = edits;
        setSaveState('idle');
        // Contents that saved before the failure show as saved.
        if (secretFileSaves.length > 0) refreshSecretFiles();
      } finally {
        savingRef.current = false;
        const pending = pendingRef.current;
        if (pending) {
          pendingRef.current = undefined;
          void saveRef.current(pending.secretSteps);
        }
      }
    },
    [addToast, refreshSecretFiles, updateProject]
  );

  // Choices save at once; typing saves when its field loses focus, or after a pause.
  useEffect(() => {
    if (!autosaveDirty || failedRef.current === draft) return;
    const timer = setTimeout(
      () => void save(),
      typingIn(containerRef.current) ? TYPING_PAUSE_MS : CHOICE_SAVE_MS
    );
    return () => clearTimeout(timer);
  }, [draft, autosaveDirty, blurs, saveState, save]);

  // Leaving the page or closing Settings keeps what was typed.
  useLayoutEffect(() => {
    saveRef.current = save;
  });
  useEffect(
    () => () => {
      clearTimeout(savedTimer.current);
      // A project deleted while it has edits takes them along. Contents typed for a Secret file
      // save with the rest; removing them waits for its own Remove.
      const { project: current, draft: edits } = latestRef.current;
      if (!useProjectsStore.getState().projects.some((p) => p.id === current.id)) return;
      void saveRef.current(
        Object.entries(edits.secretFiles)
          .filter(([, contents]) => contents !== '')
          .map(([stepId]) => stepId)
      );
    },
    []
  );

  const handleDelete = async () => {
    await deleteProject(project.id);
    addToast('Project deleted', 'success');
    setDeleteDialogOpen(false);
  };

  const generalCard = (
    <SettingsCard
      title="General"
      description={
        isDirectory
          ? 'Directory projects group workspaces around this folder, without git worktrees, branches, or merge shortcuts.'
          : undefined
      }
    >
      <SettingsRow label="Name">
        <Input
          className="w-64"
          value={draft.name}
          onChange={(e) => update({ name: e.target.value })}
          placeholder="Project name"
        />
      </SettingsRow>
      <SettingsRow label="Color" description="Shown on this project's workspaces and terminals.">
        <ColorPicker
          value={draft.color}
          onChange={(color) => update({ color })}
          colors={PROJECT_COLORS}
          suggestedColors={suggestedColors(saved.color, iconColors)}
          suggestedLabel="Icon color"
          allowDeselect
        />
      </SettingsRow>
      <SettingsRow
        label="Icon"
        description="An image from the project's files, or one you upload, shown instead of the color dot."
      >
        <ProjectIconPicker
          value={draft.icon}
          onChange={(icon) =>
            // A color picked from the icon being replaced goes back to the saved one.
            update(
              iconColors.includes(draft.color) && draft.color !== saved.color
                ? { icon, color: saved.color }
                : { icon }
            )
          }
          candidates={iconOptions}
          color={draft.color || getProjectColor(project.name)}
        />
      </SettingsRow>
      <SettingsRow
        label="Finished workspaces"
        description={
          isDirectory
            ? "Move workspaces you haven't used in 30 days to the Trash."
            : "Move workspaces with no changes to lose, or that you haven't used in 30 days, to the Trash."
        }
      >
        <Button variant="outline" size="sm" onClick={() => setWorkspaceCleanupOpen(true)}>
          Clean up…
        </Button>
      </SettingsRow>
      <WorkspaceCleanupDialog
        projectId={project.id}
        isDirectory={isDirectory}
        open={workspaceCleanupOpen}
        onOpenChange={setWorkspaceCleanupOpen}
      />
    </SettingsCard>
  );

  const dangerZone = (
    <DangerZoneCard>
      <SettingsRow label="Delete project" description="Removes it and its workspaces from Komla">
        <Button variant="destructive" size="sm" onClick={() => setDeleteDialogOpen(true)}>
          Delete project
        </Button>
      </SettingsRow>
    </DangerZoneCard>
  );

  return (
    <div ref={containerRef} className="space-y-8" onBlur={() => setBlurs((count) => count + 1)}>
      {isDirectory ? (
        <>
          {generalCard}
          {dangerZone}
        </>
      ) : (
        // Hidden sections stay mounted, so their cards keep their state while another shows.
        <>
          <div hidden={section !== 'general'} className="space-y-8">
            {generalCard}
            <ProjectFoldersCard project={project} />
            {(hasSshHosts ||
              saved.sshWorkspaceMode !== 'inherit' ||
              saved.agentLaunchEnvironment ||
              saved.keepSshSettingsInSync) && (
              <SshCommandsCard
                mode={draft.sshWorkspaceMode}
                onChange={(sshWorkspaceMode) => update({ sshWorkspaceMode })}
                keepInSync={draft.keepSshSettingsInSync}
                onKeepInSyncChange={(keepSshSettingsInSync) => update({ keepSshSettingsInSync })}
                agentLaunchEnvironment={draft.agentLaunchEnvironment}
                onAgentLaunchEnvironmentChange={(agentLaunchEnvironment) =>
                  update({ agentLaunchEnvironment })
                }
              />
            )}
            {dangerZone}
          </div>

          <div hidden={section !== 'git'} className="space-y-8">
            <SettingsCard title="Branches">
              <SettingsRow
                label="Branch prefix"
                description="Starts the name of each new workspace branch. Empty uses the one in Settings → Git."
              >
                <Input
                  className="w-64"
                  value={draft.branchPrefix}
                  onChange={(e) => update({ branchPrefix: e.target.value })}
                  placeholder={appWidePrefix ? `${appWidePrefix} (default)` : 'e.g. komla/'}
                />
              </SettingsRow>
              <SettingsRow
                label="Target branch"
                description={`Used for diffs, PRs and the commit buttons, and as the default base for new workspaces.${project.managed ? ' All branches, including main, are available.' : ''}`}
              >
                <div className="w-64">
                  <BranchSelect
                    value={draft.baseBranch}
                    onChange={(baseBranch) => update({ baseBranch })}
                    repoPath={projectRepoPath(project)}
                    projectId={project.id}
                    placeholder={
                      detectedMainBranch ? `${detectedMainBranch} (default)` : 'Default branch'
                    }
                  />
                </div>
              </SettingsRow>
              <SettingsRow
                label="Leftover branches"
                description={
                  draft.baseBranch === saved.baseBranch
                    ? 'Branches no workspace uses'
                    : saveState === 'saving'
                      ? 'Saving the target branch…'
                      : 'Once the target branch saves'
                }
              >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={draft.baseBranch !== saved.baseBranch}
                  onClick={() => setBranchCleanupOpen(true)}
                >
                  Clean up…
                </Button>
              </SettingsRow>
            </SettingsCard>
            <BranchCleanupDialog
              projectId={project.id}
              open={branchCleanupOpen}
              onOpenChange={setBranchCleanupOpen}
            />

            <CommitButtonsCard projectId={project.id} draft={draft} onChange={update} />
          </div>

          <div hidden={section !== 'setup'} className="space-y-8">
            <WorkspaceSetupSection
              steps={draft.setupSteps}
              agentPlacement={draft.agentPlacement}
              agentLayoutOrder={draft.agentLayoutOrder}
              actions={actions}
              projectId={project.id}
              presets={presets}
              onStepsChange={(setupSteps) => update({ setupSteps })}
              secretFiles={secretFiles?.steps}
              keychain={secretFiles?.keychain}
              pendingSecretFiles={draft.secretFiles}
              onSecretFileChange={(stepId, contents) =>
                setDraft((prev) => {
                  const { [stepId]: _, ...rest } = prev.secretFiles;
                  return {
                    ...prev,
                    secretFiles: contents === undefined ? rest : { ...rest, [stepId]: contents },
                  };
                })
              }
              onSaveSecretFile={(stepId) => void save([stepId])}
              onAgentPlacementChange={(agentPlacement) => update({ agentPlacement })}
              onAgentLayoutOrderChange={(agentLayoutOrder) => update({ agentLayoutOrder })}
              action={
                <ProjectSetupSkillButton
                  projectId={project.id}
                  primary={!draft.setupSteps.length}
                />
              }
            />

            <TrashCleanupCard
              script={draft.trashCleanupScript}
              onScriptChange={(trashCleanupScript) => update({ trashCleanupScript })}
            />
          </div>
        </>
      )}

      <SaveStatus state={saveState} nameMissing={!draft.name.trim()} />

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Warning className="size-4 text-error" />
              Delete project
            </DialogTitle>
            <DialogDescription>
              Delete "{project.name}"? <DeleteProjectWarning project={project} />
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleDelete}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Says the page saved itself, and why a name hasn't. */
function SaveStatus({
  state,
  nameMissing,
}: {
  state: 'idle' | 'saving' | 'saved';
  nameMissing: boolean;
}) {
  const text = nameMissing
    ? 'A project needs a name; the rest is saved'
    : state === 'saving'
      ? 'Saving…'
      : state === 'saved'
        ? 'Saved'
        : '';
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'pointer-events-none sticky bottom-3 flex justify-end transition-opacity duration-300',
        text ? 'opacity-100' : 'opacity-0'
      )}
    >
      {text && (
        <span
          className={cn(
            'flex items-center gap-1.5 rounded-full border border-border/50 bg-popover px-2.5 py-1 text-ui shadow-xs',
            nameMissing ? 'text-warning' : 'text-muted-foreground'
          )}
        >
          {state === 'saved' && !nameMissing && <Check className="size-3 text-success" />}
          {text}
        </span>
      )}
    </div>
  );
}
