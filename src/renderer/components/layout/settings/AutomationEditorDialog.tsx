import { CaretDown, Plus, Sparkle, X } from '@phosphor-icons/react';
import { useCallback, useId, useRef, useState } from 'react';

import { EditorDialogFooter } from '@/components/actions/ActionEditorDialog';
import { BranchSelect } from '@/components/ui/branch-select';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { resolveLaunchModeForPreset } from '@/lib/agent-launch';
import {
  type AutomationSavePlan,
  automationSaveParams,
  detectSpacing,
  ROUTINE_SPACING_MINUTES,
  spacedSchedules,
} from '@/lib/automation-routines';
import {
  cronToDraft,
  DEFAULT_SCHEDULE_DRAFT,
  describeSchedule,
  draftToCron,
  localTimeZone,
  type ScheduleDraft,
} from '@/lib/automation-schedule-draft';
import { AUTOMATION_TEMPLATES, type AutomationTemplate } from '@/lib/automation-templates';
import { cn } from '@/lib/utils';
import { useActionsStore } from '@/stores/actions.store';

import { automationScheduleError } from '../../../../shared/lib/automation-schedule';
import { levelPickerOf, shownReasoningLevels } from '../../../../shared/lib/level-picker';
import { projectRepoPath } from '../../../../shared/lib/project-repo-path';
import { shouldRunSetupStep } from '../../../../shared/lib/setup-target';
import {
  AUTOMATION_MISSED_RUN_GRACE_MINUTES,
  automationExtraArgumentsError,
  automationFolderError,
  automationAgents,
  type AutomationAgent,
  DEFAULT_AUTOMATION_MISSED_RUN_GRACE_MINUTES,
  MAX_AUTOMATION_EXTRA_ARGUMENTS_LENGTH,
  type Automation,
  type AutomationTarget,
  type SaveAutomationParams,
} from '../../../../shared/types/automation';

import {
  AutomationCommandPreviewLine,
  previewMayAskPermission,
  useCommandPreview,
} from './AutomationCommandPreview';
import {
  AgentPicker,
  agentPickerPresets,
  LOCAL_TARGET_VALUE,
  ProjectPicker,
  recentAutomationPresets,
  TargetPicker,
} from './AutomationPickers';
import { AutomationPlace } from './AutomationPlace';
import { WorkspaceScheduleSection } from './AutomationScheduleFields';

import type { ActivePresetEntry, AgentPreset, Project, ReasoningLevel, SshHost } from '@/types';

function targetValue(target: AutomationTarget): string {
  return target.kind === 'local' ? LOCAL_TARGET_VALUE : `ssh:${target.hostId}`;
}

function targetFromValue(value: string): AutomationTarget {
  return value.startsWith('ssh:')
    ? { kind: 'ssh', hostId: value.slice('ssh:'.length) }
    : { kind: 'local' };
}

function graceDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

function graceLabel(minutes: number): string {
  return minutes === 0 ? 'Skip it' : `Start it if it’s up to ${graceDuration(minutes)} late`;
}

function graceSummary(minutes: number): string {
  return minutes === 0
    ? 'Missed runs are skipped'
    : `Missed runs start up to ${graceDuration(minutes)} late`;
}

/** One project an automation or routine runs in, and the automation that runs there, if saved. */
interface Place {
  key: string;
  projectId: string;
  member?: Automation;
}

function spacingLabel(minutes: number | null): string {
  if (minutes === null) return 'Each project keeps its own time';
  if (minutes === 0) return 'At the same time';
  return minutes < 60 ? `${minutes} minutes apart` : `${minutes / 60} hour apart`;
}

/** Copies an object without the keys whose value is undefined, as saved params leave them out. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

interface AutomationEditorDialogProps {
  /** The automation to edit; null creates a new one. With `routine`, its first member. */
  automation: Automation | null;
  /** Every automation of the routine being edited, in the order they run. */
  routine?: Automation[];
  /**
   * One project of a routine opened on its own, because another of its projects is set up only on
   * another device. It stays one project.
   */
  routineProject?: boolean;
  /** What a new automation starts from. */
  template?: AutomationTemplate;
  projects: Project[];
  presets: AgentPreset[];
  /** The agents the user turned on, which the agent picker offers. */
  activePresets: ActivePresetEntry[];
  /** The launch mode an agent starts in when it has no last-used mode. */
  defaultLaunchModeId?: string | null;
  /** SSH hosts that are set up. */
  hosts: SshHost[];
  defaultTarget: AutomationTarget;
  isSaving: boolean;
  onSave: (plan: AutomationSavePlan) => void;
  onClose: () => void;
  onRequestDelete?: () => void;
}

/**
 * Creates or edits one automation, or a routine: the same automation in several projects. Rendered
 * while open, so every open starts from the saved values. Closing with unsaved edits asks first.
 */
export function AutomationEditorDialog({
  automation,
  routine,
  routineProject = false,
  template,
  projects,
  presets,
  activePresets,
  defaultLaunchModeId,
  hosts,
  defaultTarget,
  isSaving,
  onSave,
  onClose,
  onRequestDelete,
}: AutomationEditorDialogProps) {
  const isCreateMode = automation === null;
  const fieldId = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const focusBeforePromptRef = useRef<HTMLElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  // Seeded once; a change elsewhere while this is open doesn't replace what's being typed.
  const [initial] = useState(() =>
    initialValues({
      automation,
      template,
      projects,
      defaultTarget,
      agent: recentAgent(presets, activePresets, defaultLaunchModeId),
    })
  );
  const [name, setName] = useState(initial.name);
  const [initialRows] = useState(() => automationAgents(automation ?? initial));
  const [rows, setRows] = useState(initialRows);
  const primary = rows[0];
  const {
    prompt,
    presetId = '',
    launchModeId = '',
    reasoningLevelId = '',
    extraArguments = '',
  } = primary;
  const multiple = rows.length > 1;
  const updateRow = (index: number, patch: Partial<AutomationAgent>) =>
    setRows((old) => old.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const actions = useActionsStore((state) => state.actions);
  const members = routine && routine.length > 1 ? routine : undefined;
  const [initialPlaces] = useState<Place[]>(() =>
    members
      ? members.map((member) => ({ key: member.id, projectId: member.projectId ?? '', member }))
      : [{ key: 'first', projectId: initial.projectId, member: automation ?? undefined }]
  );
  const [places, setPlaces] = useState(initialPlaces);
  const projectId = places[0]?.projectId ?? '';
  const isRoutine = places.length > 1;
  const updatePlace = (index: number, nextProjectId: string) =>
    setPlaces((old) =>
      old.map((place, i) => (i === index ? { ...place, projectId: nextProjectId } : place))
    );
  // Null while a routine's projects keep schedules that no one spacing gives.
  const [initialSpacing] = useState<number | null>(() =>
    members ? (detectSpacing(members)?.spacing ?? null) : 0
  );
  const [spacing, setSpacing] = useState(initialSpacing);
  // A routine's projects may differ; each keeps its own value unless it's changed here.
  const [mixed] = useState(() => {
    const [first, ...rest] = members ?? [];
    if (!first) return { agents: false, grace: false };
    const agents = JSON.stringify(automationAgents(first));
    return {
      agents: rest.some((member) => JSON.stringify(automationAgents(member)) !== agents),
      grace: rest.some((member) => member.missedRunGraceMinutes !== first.missedRunGraceMinutes),
    };
  });
  const [scratch, setScratch] = useState(initial.scratch);
  // The folder runs start in, empty until it's chosen; null while they start elsewhere.
  const [folder, setFolder] = useState<string | null>(initial.folder);
  const [target, setTarget] = useState(initial.target);
  const [startBranch, setStartBranch] = useState(initial.startBranch);
  const [draft, setDraft] = useState<ScheduleDraft>(initial.draft);
  const [timeZone, setTimeZone] = useState(initial.timeZone);
  const [grace, setGrace] = useState(initial.grace);
  const [showMissing, setShowMissing] = useState(false);
  const [discardPromptOpen, setDiscardPromptOpen] = useState(false);

  const cron = draftToCron(draft);
  const current = {
    name,
    prompt,
    scratch,
    folder,
    target,
    presetId,
    launchModeId,
    reasoningLevelId,
    extraArguments,
    startBranch,
    timeZone,
    grace,
  };
  const isDirty =
    rows !== initialRows ||
    places !== initialPlaces ||
    spacing !== initialSpacing ||
    cron !== draftToCron(initial.draft) ||
    Object.entries(current).some(([key, value]) => initial[key as keyof typeof current] !== value);

  const runsOnHost = target !== LOCAL_TARGET_VALUE;
  const eligibleProjects = runsOnHost
    ? projects.filter((project) => project.kind !== 'directory')
    : projects;

  const project =
    scratch || folder !== null
      ? undefined
      : projects.find((candidate) => candidate.id === projectId);
  const gitProject = project?.kind === 'directory' ? undefined : project;

  const setupPrompts = runsOnHost
    ? 0
    : (gitProject?.setupSteps?.filter(
        (step) =>
          shouldRunSetupStep(step, 'create') &&
          (step.agent || actions.some((a) => a.id === step.actionId && a.type !== 'command'))
      ).length ?? 0);
  const spacedCrons = spacing === null ? undefined : spacedSchedules(draft, spacing, places.length);
  const scheduleError =
    draftScheduleError(draft, { cron, timeZone }) ??
    (isRoutine && spacing !== null && !spacedCrons
      ? draft.frequency === 'custom'
        ? 'A custom schedule can’t be spaced out. Run the projects at the same time.'
        : draft.frequency === 'hourly'
          ? 'That spacing runs the last project past the hour. Space them closer.'
          : 'That spacing runs the last project past midnight. Start earlier or space them closer.'
      : undefined);
  const extraArgumentsError = rows.some((r) =>
    automationExtraArgumentsError(r.extraArguments?.trim() ?? '')
  );
  const folderError = folder?.trim()
    ? automationFolderError(folder.trim(), targetFromValue(target))
    : undefined;
  const missingFields = [
    !name.trim() && 'a name',
    rows.some((r) => !r.prompt.trim()) && (multiple ? 'a prompt for each agent' : 'a prompt'),
    multiple &&
      (rows.some((r) => !r.name.trim()) ||
        new Set(rows.map((r) => r.name.trim().toLowerCase())).size !== rows.length) &&
      'a unique name for each agent',
    folder !== null && !folder.trim() && 'a folder',
    !scratch &&
      folder === null &&
      places.some((place) => !place.projectId) &&
      (isRoutine ? 'each project' : 'a project'),
    places.some(
      (place, index) =>
        place.projectId && places.findIndex((p) => p.projectId === place.projectId) !== index
    ) && 'each project only once',
  ].filter(Boolean);

  const handleSave = () => {
    if (isSaving) return;
    if (missingFields.length > 0 || scheduleError || extraArgumentsError || folderError) {
      setShowMissing(true);
      return;
    }
    const params = toSaveParams(automation, {
      ...current,
      projectId,
      reasoningLevelId:
        multiple ||
        shownReasoningLevelsForRow(primary, presets).some((l) => l.id === reasoningLevelId)
          ? reasoningLevelId
          : '',
      startBranch: gitProject ? startBranch : '',
      cron,
    });
    if (automation?.revision) params.revision = automation.revision;
    if (multiple) {
      params.team = {
        primary: { id: primary.id, name: primary.name.trim() },
        additional: rows.slice(1).map((row) => ({
          id: row.id,
          name: row.name.trim(),
          prompt: row.prompt.trim(),
          presetId: row.presetId || undefined,
          launchModeId: row.launchModeId || undefined,
          reasoningLevelId: row.reasoningLevelId || undefined,
          extraArguments: row.extraArguments?.trim() || undefined,
        })),
      };
    } else if (automation?.team) params.team = null;
    if (!members && !isRoutine) {
      onSave({ saves: [params], deletes: [] });
      return;
    }
    onSave(routinePlan(params));
  };

  /** Saves for each project of the routine, from the editor's values in `params`. */
  const routinePlan = (params: SaveAutomationParams): AutomationSavePlan => {
    const routineId = isRoutine ? (automation?.routineId ?? crypto.randomUUID()) : null;
    const agentsChanged = rows !== initialRows;
    // Adding, removing or changing a project moves the later projects' places in the spacing.
    const scheduleChanged =
      (spacing !== null && places !== initialPlaces) ||
      spacing !== initialSpacing ||
      cron !== draftToCron(initial.draft) ||
      timeZone !== initial.timeZone;
    const agentFields = (member: Automation | undefined) =>
      defined({
        prompt: params.prompt,
        presetId: params.presetId,
        launchModeId: params.launchModeId,
        reasoningLevelId: params.reasoningLevelId,
        extraArguments: params.extraArguments,
        team: multiple ? params.team : member?.team ? null : undefined,
      });
    const saves = places.map((place, index): SaveAutomationParams => {
      const member = place.member;
      const own = member ? automationSaveParams(member) : undefined;
      const schedule = spacedCrons
        ? { cron: spacedCrons[index], timeZone }
        : (own?.schedule ?? params.schedule);
      if (!own) {
        // A project added here: a new automation like the others.
        const { id: _id, previousTarget: _previous, revision: _revision, ...fresh } = params;
        return defined({
          ...fresh,
          ...agentFields(undefined),
          projectId: place.projectId,
          startBranch: undefined,
          schedule,
          enabled: params.enabled,
          routineId: routineId ?? undefined,
        });
      }
      const {
        prompt: _p,
        presetId: _pr,
        launchModeId: _l,
        reasoningLevelId: _r,
        extraArguments: _e,
        ...kept
      } = own;
      const keepAgents = mixed.agents && !agentsChanged;
      const keepGrace = mixed.grace && grace === initial.grace;
      return defined({
        ...kept,
        ...(keepAgents
          ? defined({
              prompt: own.prompt,
              presetId: own.presetId,
              launchModeId: own.launchModeId,
              reasoningLevelId: own.reasoningLevelId,
              extraArguments: own.extraArguments,
            })
          : agentFields(member)),
        name: params.name,
        target: params.target,
        projectId: place.projectId,
        // Another project's branches differ, so it starts from its own target branch again.
        startBranch:
          place.projectId === member?.projectId
            ? members
              ? own.startBranch
              : params.startBranch
            : undefined,
        schedule: scheduleChanged || !members ? schedule : own.schedule,
        enabled:
          scheduleChanged && own.schedule.cron.startsWith('@once ') ? params.enabled : own.enabled,
        missedRunGraceMinutes: keepGrace ? own.missedRunGraceMinutes : params.missedRunGraceMinutes,
        routineId,
      });
    });
    const kept = new Set(places.map((place) => place.member?.id).filter(Boolean));
    return {
      saves,
      deletes: (members ?? []).filter((member) => !kept.has(member.id)),
    };
  };

  const requestClose = () => {
    if (isDirty) {
      focusBeforePromptRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setDiscardPromptOpen(true);
      return;
    }
    onClose();
  };

  const applyTemplate = (chosen: AutomationTemplate) => {
    setName(chosen.label);
    updateRow(0, { prompt: chosen.prompt });
    setDraft(cronToDraft(chosen.cron));
    setGrace(chosen.missedRunGraceMinutes);
  };

  const updateDraft = useCallback(
    (changes: Partial<ScheduleDraft>) => setDraft((current) => ({ ...current, ...changes })),
    []
  );

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && requestClose()}>
        <DialogContent
          className="max-w-2xl"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            openerRef.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
            nameInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            // Radix returns focus to a DialogTrigger; go back to whatever opened the editor.
            event.preventDefault();
            openerRef.current?.focus();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              handleSave();
            }
          }}
        >
          <DialogHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="min-w-0 space-y-1.5">
              <DialogTitle className="text-base">
                {members ? 'Edit routine' : isCreateMode ? 'New automation' : 'Edit automation'}
              </DialogTitle>
              <DialogDescription className="text-[13px]">
                {isRoutine && `Runs in ${places.length} projects, each in its own new workspace. `}
                {multiple
                  ? `${rows.length} agents in 1 workspace`
                  : !isRoutine && 'Each run starts an agent in a new workspace.'}
                {setupPrompts > 0 &&
                  ` + ${setupPrompts} project setup prompt${setupPrompts === 1 ? '' : 's'}`}
              </DialogDescription>
            </div>
            {isCreateMode && <TemplateMenu onSelect={applyTemplate} />}
          </DialogHeader>

          {/* What runs, where, with which agent, and when: each under a hairline. */}
          <DialogBody className="space-y-5 [mask-image:linear-gradient(to_bottom,black_calc(100%-14px),transparent)] pb-4 [&>*+*:not([data-no-divider])]:border-t [&>*+*:not([data-no-divider])]:border-border/50 [&>*+*:not([data-no-divider])]:pt-5">
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <label htmlFor={`${fieldId}-name`} className="text-[13px] font-medium">
                  Name
                </label>
                <Input
                  id={`${fieldId}-name`}
                  ref={nameInputRef}
                  value={name}
                  maxLength={200}
                  // The routine's projects share one name.
                  readOnly={routineProject}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="e.g., Nightly dependency check"
                  className="h-9"
                />
              </div>
            </div>

            <div className="grid gap-4">
              {mixed.agents && rows === initialRows && (
                <p className="text-xs text-muted-foreground">
                  The projects have different prompts or agents. Each keeps its own unless you
                  change them here, which gives every project these.
                </p>
              )}
              {multiple && (
                <p className="text-xs text-muted-foreground">
                  Agents start together. The first gets focus.{' '}
                  {project?.kind === 'directory' || folder !== null
                    ? 'Every run edits the same folder.'
                    : gitProject
                      ? 'Agents share files and the Git index.'
                      : 'Use separate output paths to avoid overwriting work.'}
                </p>
              )}
              {rows.map((row, index) => {
                const {
                  prompt,
                  presetId = '',
                  launchModeId = '',
                  reasoningLevelId = '',
                  extraArguments = '',
                } = row;
                const fieldId = `agent-${row.id}`;
                const pickerPresets = agentPickerPresets(presets, activePresets, presetId);
                const extraArgumentsError = automationExtraArgumentsError(extraArguments.trim());
                // The active preset is only known when a run starts, so its levels can't be offered. A level
                // the agent no longer offers, e.g. after its picker was hidden, isn't shown or kept.
                const chosenPreset = presets.find((candidate) => candidate.id === presetId);
                const levels = chosenPreset ? shownReasoningLevels(chosenPreset) : [];
                const offeredReasoningLevelId = levels.some(
                  (level) => level.id === reasoningLevelId
                )
                  ? reasoningLevelId
                  : '';

                // With no agent chosen, a run starts the active preset, the agent used last. With none turned
                // on, the picker asks for an agent in place of the preview's "Choose an agent." under Extra
                // arguments. Saving stays allowed: an agent turned on before the first run starts it.
                const noAgent =
                  !presetId &&
                  !activePresets.some((entry) =>
                    presets.some((candidate) => candidate.id === entry.presetId)
                  );

                return (
                  <div
                    key={row.id}
                    className={cn('grid gap-3', multiple && 'rounded-lg border border-border p-3')}
                  >
                    {multiple && (
                      <div className="flex items-center gap-2">
                        <Input
                          aria-label={`Agent ${index + 1} name`}
                          maxLength={100}
                          value={row.name}
                          onChange={(event) => updateRow(index, { name: event.target.value })}
                          className="h-8 font-medium"
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!index}
                          onClick={() => {
                            const next = [...rows];
                            next.splice(index, 1);
                            next.splice(index - 1, 0, row);
                            setRows(next);
                          }}
                        >
                          Move up
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setRows(rows.filter((r) => r.id !== row.id))}
                        >
                          Remove
                        </Button>
                      </div>
                    )}
                    <div className="grid gap-1.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <label htmlFor={`${fieldId}-prompt`} className="text-[13px] font-medium">
                          Prompt
                        </label>
                        <span className="text-xs text-muted-foreground">
                          Sent to the agent when each run starts
                        </span>
                      </div>
                      <Textarea
                        id={`${fieldId}-prompt`}
                        value={prompt}
                        maxLength={32_000}
                        onChange={(event) => updateRow(index, { prompt: event.target.value })}
                        placeholder="e.g., Check for outdated dependencies, update the safe ones, run the tests, and commit the updates on this branch."
                        rows={multiple ? 3 : 6}
                        className="max-h-[40vh] min-h-28 resize-y py-2.5 leading-relaxed"
                      />
                    </div>
                    <AgentFields
                      fieldId={fieldId}
                      presets={pickerPresets}
                      presetId={presetId}
                      launchModeId={launchModeId}
                      noAgent={noAgent}
                      levels={levels}
                      levelTitle={chosenPreset ? levelPickerOf(chosenPreset).title : ''}
                      reasoningLevelId={offeredReasoningLevelId}
                      extraArguments={extraArguments}
                      extraArgumentsError={extraArgumentsError}
                      target={targetFromValue(target)}
                      getPreferredLaunchModeId={(preset) =>
                        resolveLaunchModeForPreset(preset, activePresets, defaultLaunchModeId)
                      }
                      otherDeviceAgentName={!presetId ? automation?.agentName : undefined}
                      onChange={(nextPresetId, nextLaunchModeId) => {
                        updateRow(index, {
                          presetId: nextPresetId,
                          launchModeId: nextLaunchModeId,
                          reasoningLevelId: nextPresetId === presetId ? reasoningLevelId : '',
                        });
                      }}
                      onReasoningLevelChange={(value) =>
                        updateRow(index, { reasoningLevelId: value })
                      }
                      onExtraArgumentsChange={(value) =>
                        updateRow(index, { extraArguments: value })
                      }
                    />
                  </div>
                );
              })}
              <div className="flex items-center gap-3">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={rows.length >= 256}
                  onClick={() => {
                    let number = rows.length + 1;
                    while (rows.some((row) => row.name === `Agent ${number}`)) number++;
                    setRows([
                      ...rows,
                      {
                        id: crypto.randomUUID(),
                        name: `Agent ${number}`,
                        prompt: '',
                        ...recentAgent(presets, activePresets, defaultLaunchModeId),
                      },
                    ]);
                  }}
                >
                  Add agent
                </Button>
                {runsOnHost ? (
                  <span className="text-xs text-muted-foreground">
                    SSH teams require an updated host. Project setup steps run only on this
                    computer.
                  </span>
                ) : (
                  multiple && (
                    <span className="text-xs text-muted-foreground">
                      Saving upgrades local automations. Older Komla versions won’t run them.
                    </span>
                  )
                )}
              </div>
            </div>
            <div className="grid gap-4">
              <fieldset disabled={spacing === null} className="contents">
                <WorkspaceScheduleSection
                  fieldId={fieldId}
                  draft={draft}
                  cron={cron}
                  timeZone={timeZone}
                  scheduleError={scheduleError}
                  onDraftChange={updateDraft}
                  onTimeZoneChange={setTimeZone}
                />
              </fieldset>
              {isRoutine && (
                <RoutineSpacingField
                  fieldId={fieldId}
                  spacing={spacing}
                  offerOwnTimes={initialSpacing === null}
                  onChange={setSpacing}
                  preview={
                    spacedCrons && spacing
                      ? places.map((place, index) => ({
                          key: place.key,
                          project:
                            projects.find((candidate) => candidate.id === place.projectId)?.name ??
                            place.member?.projectName ??
                            'Choose a project',
                          when: describeSchedule(spacedCrons[index]),
                        }))
                      : undefined
                  }
                />
              )}
            </div>

            {routineProject && automation ? (
              <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span className="shrink-0">One project of the {automation.name} routine:</span>
                <AutomationPlace automation={automation} projects={projects} />
                <span className="min-w-0 truncate">
                  {target === LOCAL_TARGET_VALUE
                    ? 'on this computer.'
                    : `on ${hosts.find((host) => `ssh:${host.id}` === target)?.name ?? 'an SSH host'}.`}
                </span>
              </p>
            ) : (
              <ProjectTargetFields
                fieldId={fieldId}
                projects={eligibleProjects}
                projectIds={places.map((place) => place.projectId)}
                placeKeys={places.map((place) => place.key)}
                scratch={scratch}
                folder={folder}
                folderError={folderError}
                hosts={hosts}
                target={target}
                otherDeviceProjectName={
                  !projectId && !scratch && folder === null ? automation?.projectName : undefined
                }
                onProjectChange={(index, nextProjectId) => {
                  // Another project's branches differ, so it starts from its own target again.
                  // Matching the project another device saved keeps the branch it chose.
                  if (index === 0 && projectId && nextProjectId !== projectId) setStartBranch('');
                  updatePlace(index, nextProjectId);
                  if (index === 0) {
                    setScratch(false);
                    setFolder(null);
                  }
                }}
                onScratchChange={() => {
                  // A scratch folder isn't a repository, so it has no branch to start from.
                  setStartBranch('');
                  updatePlace(0, '');
                  setScratch(true);
                  setFolder(null);
                }}
                onFolderChange={
                  members
                    ? undefined
                    : (next) => {
                        // Runs start in the folder itself, on whatever branch it has checked out.
                        setStartBranch('');
                        updatePlace(0, '');
                        setScratch(false);
                        setFolder(next);
                      }
                }
                onAddProject={() =>
                  setPlaces((old) => [...old, { key: crypto.randomUUID(), projectId: '' }])
                }
                onRemoveProject={(index) => {
                  // The first project's branch was chosen for it, not for the next one.
                  if (index === 0) setStartBranch('');
                  setPlaces((old) => old.filter((_, i) => i !== index));
                }}
                onTargetChange={setTarget}
              />
            )}

            <AdvancedFields
              fieldId={fieldId}
              project={isRoutine ? undefined : gitProject}
              startBranch={startBranch}
              grace={grace}
              runsOnHost={runsOnHost}
              onStartBranchChange={setStartBranch}
              onGraceChange={setGrace}
            />

            {showMissing && missingFields.length > 0 && (
              <Callout tone="error" size="sm" data-no-divider="">
                Add {missingFields.join(', ').replace(/, ([^,]*)$/, ' and $1')} to save this
                automation.
              </Callout>
            )}
          </DialogBody>

          <EditorDialogFooter
            isCreateMode={isCreateMode}
            isSaving={isSaving}
            saveDisabled={isSaving}
            onSave={handleSave}
            onCancel={requestClose}
            onRequestDelete={onRequestDelete}
          />
        </DialogContent>
      </Dialog>

      <DiscardChangesDialog
        open={discardPromptOpen}
        onOpenChange={setDiscardPromptOpen}
        onDiscard={onClose}
        onClosed={() => (focusBeforePromptRef.current ?? nameInputRef.current)?.focus()}
      />
    </>
  );
}

function shownReasoningLevelsForRow(row: AutomationAgent, presets: AgentPreset[]) {
  const preset = presets.find((p) => p.id === row.presetId);
  return preset ? shownReasoningLevels(preset) : [];
}

function draftScheduleError(
  draft: ScheduleDraft,
  schedule: { cron: string; timeZone: string }
): string | undefined {
  if (draft.frequency === 'weekly' && draft.days.length === 0) return 'Choose at least one day.';
  return automationScheduleError(schedule);
}

function toSaveParams(
  automation: Automation | null,
  values: Omit<ReturnType<typeof initialValues>, 'draft'> & { cron: string }
): SaveAutomationParams {
  return {
    ...(automation ? { id: automation.id, previousTarget: automation.target } : {}),
    name: values.name.trim(),
    prompt: values.prompt.trim(),
    ...(values.scratch
      ? { scratch: true }
      : values.folder !== null
        ? { folder: values.folder.trim() }
        : { projectId: values.projectId }),
    target: targetFromValue(values.target),
    ...(values.presetId ? { presetId: values.presetId } : {}),
    ...(values.presetId && values.launchModeId ? { launchModeId: values.launchModeId } : {}),
    ...(values.presetId && values.reasoningLevelId
      ? { reasoningLevelId: values.reasoningLevelId }
      : {}),
    ...(values.extraArguments.trim() ? { extraArguments: values.extraArguments.trim() } : {}),
    ...(values.startBranch ? { startBranch: values.startBranch } : {}),
    schedule: { cron: values.cron, timeZone: values.timeZone },
    enabled:
      automation?.schedule.cron.startsWith('@once ') && automation.schedule.cron !== values.cron
        ? true
        : (automation?.enabled ?? true),
    missedRunGraceMinutes: values.grace,
  };
}

/** The agent a new automation starts with: the one used last, as in the new workspace dialog. */
function recentAgent(
  presets: AgentPreset[],
  activePresets: ActivePresetEntry[],
  defaultLaunchModeId: string | null | undefined
): { presetId: string; launchModeId: string } | undefined {
  const preset = recentAutomationPresets(presets, activePresets)[0];
  return preset
    ? {
        presetId: preset.id,
        launchModeId: resolveLaunchModeForPreset(preset, activePresets, defaultLaunchModeId) ?? '',
      }
    : undefined;
}

/** What the editor starts from: the saved automation, else the template, else defaults. */
function initialValues({
  automation,
  template,
  projects,
  defaultTarget,
  agent,
}: {
  automation: Automation | null;
  template: AutomationTemplate | undefined;
  projects: Project[];
  defaultTarget: AutomationTarget;
  /** The agent a new automation starts with. */
  agent: { presetId: string; launchModeId: string } | undefined;
}) {
  const cron = automation?.schedule.cron ?? template?.cron;
  const onlyProjectId = projects.length === 1 ? (projects[0]?.id ?? '') : '';
  return {
    name: automation?.name ?? template?.label ?? '',
    prompt: automation?.prompt ?? template?.prompt ?? '',
    projectId:
      automation?.projectId ??
      (automation?.scratch || automation?.folder !== undefined ? '' : onlyProjectId),
    scratch: automation?.scratch === true,
    folder: automation?.folder ?? null,
    target: targetValue(automation?.target ?? defaultTarget),
    presetId: automation ? (automation.presetId ?? '') : (agent?.presetId ?? ''),
    launchModeId: automation ? (automation.launchModeId ?? '') : (agent?.launchModeId ?? ''),
    reasoningLevelId: automation?.reasoningLevelId ?? '',
    extraArguments: automation?.extraArguments ?? '',
    startBranch: automation?.startBranch ?? '',
    draft: cron ? cronToDraft(cron) : DEFAULT_SCHEDULE_DRAFT,
    timeZone: automation?.schedule.timeZone ?? localTimeZone(),
    grace:
      automation?.missedRunGraceMinutes ??
      template?.missedRunGraceMinutes ??
      DEFAULT_AUTOMATION_MISSED_RUN_GRACE_MINUTES,
  };
}

function DiscardChangesDialog({
  open,
  onOpenChange,
  onDiscard,
  onClosed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDiscard: () => void;
  /** Where focus goes when the prompt closes and the editor stays. */
  onClosed: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        role="alertdialog"
        className="max-w-sm !gap-0 !p-0"
        onCloseAutoFocus={(event) => {
          // Radix returns focus to a DialogTrigger, and there is none here.
          event.preventDefault();
          onClosed();
        }}
      >
        <div className="space-y-2 px-5 pt-5 pb-4">
          <DialogTitle className="text-sm font-semibold">Unsaved changes</DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
            Discard your changes to this automation?
          </DialogDescription>
        </div>
        <div className="flex justify-end gap-2 border-t border-border/30 px-5 py-3">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Keep editing
          </Button>
          <Button variant="destructive" size="sm" onClick={onDiscard}>
            Discard changes
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TemplateMenu({ onSelect }: { onSelect: (template: AutomationTemplate) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="shrink-0">
          <Sparkle className="mr-1.5 size-3.5" />
          Use a template
          <CaretDown className="ml-1.5 size-3 opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel>Replaces the name, prompt, and schedule</DropdownMenuLabel>
        {AUTOMATION_TEMPLATES.map((template) => (
          <DropdownMenuItem
            key={template.id}
            className="flex-col items-start gap-0.5"
            onSelect={() => onSelect(template)}
          >
            <span>{template.label}</span>
            <span className="text-xs text-muted-foreground">{template.description}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface AgentFieldsProps {
  fieldId: string;
  presets: AgentPreset[];
  presetId: string;
  launchModeId: string;
  /** No agent is chosen and none is turned on to start instead. */
  noAgent: boolean;
  /** The chosen agent's levels, shown under its picker's title. */
  levels: ReasoningLevel[];
  levelTitle: string;
  /** One of `levels`; empty for the agent's default. */
  reasoningLevelId: string;
  extraArguments: string;
  extraArgumentsError: string | undefined;
  target: AutomationTarget;
  getPreferredLaunchModeId: (preset: AgentPreset) => string | null;
  /** The agent another device saved, when it isn't set up here. */
  otherDeviceAgentName: string | undefined;
  onChange: (presetId: string, launchModeId: string) => void;
  onReasoningLevelChange: (reasoningLevelId: string) => void;
  onExtraArgumentsChange: (extraArguments: string) => void;
}

function AgentFields({
  fieldId,
  presets,
  presetId,
  launchModeId,
  noAgent,
  levels,
  levelTitle,
  reasoningLevelId,
  extraArguments,
  extraArgumentsError,
  target,
  getPreferredLaunchModeId,
  otherDeviceAgentName,
  onChange,
  onReasoningLevelChange,
  onExtraArgumentsChange,
}: AgentFieldsProps) {
  const trimmedArguments = extraArguments.trim();
  const preview = useCommandPreview(
    extraArgumentsError || noAgent
      ? undefined
      : {
          target,
          ...(presetId ? { presetId } : {}),
          ...(presetId && launchModeId ? { launchModeId } : {}),
          ...(reasoningLevelId ? { reasoningLevelId } : {}),
          ...(trimmedArguments ? { extraArguments: trimmedArguments } : {}),
        }
  );
  return (
    <div className="grid gap-3">
      <div className={cn('grid gap-3', levels.length > 0 && 'sm:grid-cols-[1fr_12rem]')}>
        <div className="grid min-w-0 content-start gap-1.5">
          <label htmlFor={`${fieldId}-preset`} className="text-[13px] font-medium">
            Agent
          </label>
          <AgentPicker
            id={`${fieldId}-preset`}
            presets={presets}
            presetId={presetId}
            launchModeId={launchModeId}
            noAgent={noAgent}
            getPreferredLaunchModeId={getPreferredLaunchModeId}
            onChange={onChange}
          />
        </div>
        {levels.length > 0 && (
          <div className="grid content-start gap-1.5">
            <label htmlFor={`${fieldId}-level`} className="text-[13px] font-medium">
              {levelTitle}
            </label>
            <Select
              id={`${fieldId}-level`}
              value={reasoningLevelId}
              className="h-9"
              onChange={(event) => onReasoningLevelChange(event.target.value)}
            >
              <option value="">Default</option>
              {levels.map((level) => (
                <option key={level.id} value={level.id}>
                  {level.name}
                </option>
              ))}
            </Select>
          </div>
        )}
      </div>
      {otherDeviceAgentName && (
        <p className="-mt-1.5 text-xs text-muted-foreground">
          Saved on another device with {otherDeviceAgentName}.
        </p>
      )}
      <div className="grid gap-1.5">
        <label htmlFor={`${fieldId}-arguments`} className="text-[13px] font-medium">
          Extra arguments
        </label>
        <Input
          id={`${fieldId}-arguments`}
          value={extraArguments}
          maxLength={MAX_AUTOMATION_EXTRA_ARGUMENTS_LENGTH}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => onExtraArgumentsChange(event.target.value)}
          placeholder="e.g., --model opus"
          aria-invalid={!!extraArgumentsError}
          className="h-9 font-mono text-[13px]"
        />
        {extraArgumentsError ? (
          <p className="text-xs text-error">{extraArgumentsError}</p>
        ) : (
          <AutomationCommandPreviewLine target={target} preview={preview} />
        )}
      </div>
      {previewMayAskPermission(preview) && (
        <p className="text-xs text-muted-foreground">
          If this agent asks for permission, runs wait for you.
        </p>
      )}
    </div>
  );
}

interface ProjectTargetFieldsProps {
  fieldId: string;
  projects: Project[];
  /** One per project the runs start in; several make a routine. */
  projectIds: string[];
  /** A stable key for each of `projectIds`. */
  placeKeys: string[];
  scratch: boolean;
  /** The folder runs start in, empty until it's chosen; null while they start elsewhere. */
  folder: string | null;
  /** Why the folder can't be saved. */
  folderError: string | undefined;
  hosts: SshHost[];
  target: string;
  /** The project another device saved, when it isn't set up here. */
  otherDeviceProjectName: string | undefined;
  onProjectChange: (index: number, projectId: string) => void;
  onScratchChange: () => void;
  /** Absent while editing a routine, which runs in each of its projects, never in a folder. */
  onFolderChange: ((folder: string) => void) | undefined;
  onAddProject: () => void;
  onRemoveProject: (index: number) => void;
  onTargetChange: (target: string) => void;
}

function ProjectTargetFields({
  fieldId,
  projects,
  projectIds,
  placeKeys,
  scratch,
  folder,
  folderError,
  hosts,
  target,
  otherDeviceProjectName,
  onProjectChange,
  onScratchChange,
  onFolderChange,
  onAddProject,
  onRemoveProject,
  onTargetChange,
}: ProjectTargetFieldsProps) {
  const several = projectIds.length > 1;
  const local = target === LOCAL_TARGET_VALUE;
  // On this computer the system's picker chooses it; an SSH host's folder is typed.
  const browse = async () => {
    const picked = await window.api.selectAnyDirectory();
    if (picked) onFolderChange?.(picked);
  };
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="grid content-start gap-1.5">
        <label htmlFor={`${fieldId}-project`} className="text-[13px] font-medium">
          {several ? 'Projects' : 'Project'}
        </label>
        {projectIds.map((projectId, index) => (
          <div key={placeKeys[index]} className="flex min-w-0 items-center gap-1">
            {index > 0 && (
              <label htmlFor={`${fieldId}-project-${index}`} className="sr-only">
                Project {index + 1}
              </label>
            )}
            <div className="min-w-0 flex-1">
              <ProjectPicker
                id={index === 0 ? `${fieldId}-project` : `${fieldId}-project-${index}`}
                projects={projects}
                projectId={projectId}
                scratch={index === 0 && scratch}
                folder={index === 0 ? folder : null}
                onChange={(next) => onProjectChange(index, next)}
                onScratchChange={several ? undefined : onScratchChange}
                onFolderChange={
                  several || !onFolderChange
                    ? undefined
                    : () => {
                        onFolderChange(folder ?? '');
                        if (local) void browse();
                      }
                }
              />
            </div>
            {several && (
              <IconButton
                size="xs"
                label={`Remove ${projects.find((p) => p.id === projectId)?.name ?? 'this project'}`}
                onClick={() => onRemoveProject(index)}
              >
                <X className="size-3.5" />
              </IconButton>
            )}
          </div>
        ))}
        {otherDeviceProjectName && (
          <p className="text-xs text-muted-foreground">
            Saved for {otherDeviceProjectName} on another device.
          </p>
        )}
        {folder !== null && (
          <div className="grid gap-1">
            <div className="flex min-w-0 items-center gap-1">
              {/* Named here, not by an sr-only label: absolutely placed, one escapes the scroller. */}
              <Input
                id={`${fieldId}-folder`}
                aria-label="Folder path"
                value={folder}
                placeholder={local ? 'Choose a folder' : '~/code/notes'}
                spellCheck={false}
                aria-invalid={folderError ? true : undefined}
                className="h-8 min-w-0 flex-1 font-mono text-xs"
                onChange={(event) => onFolderChange?.(event.target.value)}
              />
              {local && (
                <Button variant="outline" size="sm" onClick={() => void browse()}>
                  Browse…
                </Button>
              )}
            </div>
            <p
              className={cn('text-xs', folderError ? 'text-destructive' : 'text-muted-foreground')}
            >
              {folderError ??
                (local
                  ? 'Each run starts in this folder itself, with no branch of its own.'
                  : 'A folder on the host. Each run starts in it, with no branch of its own.')}
            </p>
          </div>
        )}
        {!scratch && folder === null && (
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 justify-self-start text-muted-foreground"
            onClick={onAddProject}
          >
            <Plus className="mr-1.5 size-3.5" />
            Add project
          </Button>
        )}
      </div>
      <div className="grid content-start gap-1.5">
        <label htmlFor={`${fieldId}-target`} className="text-[13px] font-medium">
          Run on
        </label>
        <TargetPicker
          id={`${fieldId}-target`}
          hosts={hosts}
          target={target}
          onChange={onTargetChange}
        />
      </div>
      <p className="text-xs text-muted-foreground sm:col-span-2">
        {several && 'Each project gets its own run and workspace, and you edit them as one. '}
        {target === LOCAL_TARGET_VALUE
          ? 'Runs only while Komla is open and awake here.'
          : 'The host runs it, even while this computer is off.'}
        {!scratch &&
        folder === null &&
        projectIds.some((id) => projects.find((p) => p.id === id)?.setupSteps?.length) &&
        target !== LOCAL_TARGET_VALUE
          ? ' SSH automations skip Workspace Setup, including Secret files.'
          : ''}
      </p>
    </div>
  );
}

/** How far apart a routine's projects start, with when each one runs. */
function RoutineSpacingField({
  fieldId,
  spacing,
  offerOwnTimes,
  preview,
  onChange,
}: {
  fieldId: string;
  spacing: number | null;
  /** The projects were saved with schedules no spacing gives, which they can keep. */
  offerOwnTimes: boolean;
  preview: { key: string; project: string; when: string }[] | undefined;
  onChange: (spacing: number | null) => void;
}) {
  const choices: (number | null)[] = [...(offerOwnTimes ? [null] : []), ...ROUTINE_SPACING_MINUTES];
  return (
    <div className="grid gap-1.5">
      <label htmlFor={`${fieldId}-spacing`} className="text-[13px] font-medium">
        Between projects
      </label>
      <div className="sm:w-72">
        <Select
          id={`${fieldId}-spacing`}
          value={spacing === null ? 'own' : String(spacing)}
          className="h-9"
          onChange={(event) =>
            onChange(event.target.value === 'own' ? null : Number(event.target.value))
          }
        >
          {choices.map((choice) => (
            <option key={choice ?? 'own'} value={choice === null ? 'own' : choice}>
              {spacingLabel(choice)}
            </option>
          ))}
        </Select>
      </div>
      {spacing === null ? (
        <p className="text-xs text-muted-foreground">
          Choose a spacing to give the projects one schedule.
        </p>
      ) : (
        preview && (
          <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {preview.map((entry) => (
              <li key={entry.key}>
                <span className="text-foreground">{entry.project}</span> · {entry.when}
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
}

/** The branch runs start from and the missed-run grace period, folded under Advanced. */
function AdvancedFields({
  fieldId,
  project,
  startBranch,
  grace,
  runsOnHost,
  onStartBranchChange,
  onGraceChange,
}: {
  fieldId: string;
  /** The chosen project when it is a Git one, whose branches runs can start from. */
  project: Project | undefined;
  startBranch: string;
  grace: number;
  runsOnHost: boolean;
  onStartBranchChange: (branch: string) => void;
  onGraceChange: (grace: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const summary = [project && startBranch && `Starts from ${startBranch}`, graceSummary(grace)]
    .filter(Boolean)
    .join(' · ');
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="-ml-2 flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-foreground hover:bg-accent"
      >
        <span className="shrink-0">Advanced</span>
        {!open && (
          <span className="min-w-0 truncate font-normal text-muted-foreground">· {summary}</span>
        )}
        <CaretDown className={cn('size-3 shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && project && (
        <div className="mt-2 grid gap-1.5">
          <span className="text-[13px] font-medium">Start from</span>
          <BranchSelect
            value={startBranch}
            onChange={(branch) => onStartBranchChange(branch)}
            repoPath={projectRepoPath(project)}
            projectId={project.id}
            placeholder={
              project.baseBranch ? `${project.baseBranch} (target branch)` : 'Default branch'
            }
            description={
              project.baseBranch
                ? 'Empty follows the project’s target branch.'
                : 'Empty starts from the default branch.'
            }
          />
        </div>
      )}
      {open && (
        <div className="mt-4 grid gap-1.5">
          <label htmlFor={`${fieldId}-grace`} className="text-[13px] font-medium">
            When a run is missed
          </label>
          <Select
            id={`${fieldId}-grace`}
            value={String(grace)}
            className="h-9"
            onChange={(event) => onGraceChange(Number(event.target.value))}
          >
            {AUTOMATION_MISSED_RUN_GRACE_MINUTES.map((minutes) => (
              <option key={minutes} value={minutes}>
                {graceLabel(minutes)}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted-foreground">
            {runsOnHost
              ? 'If the host was off. Only the latest one starts.'
              : 'If Komla was closed or asleep. Only the latest one starts.'}
          </p>
        </div>
      )}
    </div>
  );
}
