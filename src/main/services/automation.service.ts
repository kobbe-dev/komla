import { randomUUID } from 'crypto';
import { statSync } from 'fs';
import { join } from 'path';

import { IPC } from '../../shared/constants/ipc-channels';
import { presetChatLaunch } from '../../shared/lib/agent-chat-preset';
import { canStartWithPrompt, fitsPosixStartupPrompt } from '../../shared/lib/agent-preset-prompt';
import { resolveBranchPrefix } from '../../shared/lib/project-git-defaults';
import { shellQuotePosix } from '../../shared/lib/shell-quote';
import { normalizeSshTargetBranch } from '../../shared/lib/ssh-target-branch';
import {
  terminalScheduleResult,
  type TerminalScheduleRequest,
} from '../../shared/terminal-schedule';
import { automationAgents, automationExtraArgumentsError } from '../../shared/types/automation';
import { isSshWorkspace } from '../../shared/types/workspace';

import { agentPresetService } from './agent-preset.service';
import {
  AutomationService,
  type AutomationRunRequest,
  type SshAutomation,
} from './automation/automation-service';
import { createAutomationHostClient } from './automation/host-client';
import { LocalAutomationStore } from './automation/local-store';
import { configService } from './config.service';
import { gitService } from './git.service';
import { getKomlaBasePath } from './paths';
import { projectService } from './project.service';
import { remoteCompanionService } from './remote-companion.service';
import { sshHostService } from './ssh-host.service';
import { sshWorkspaceService } from './ssh-workspace.service';
import { windowService } from './window.service';
import { workspaceService } from './workspace.service';

import type { LaunchArguments } from './agent-preset.service';
import type {
  Automation,
  AutomationCommandPreview,
  AutomationCommandPreviewParams,
  AutomationTarget,
  HostAutomation,
} from '../../shared/types/automation';
import type { Project } from '../../shared/types/project';
import type { WorkspaceCreatedOrigin } from '../../shared/types/workspace';

export { AutomationService } from './automation/automation-service';

/** `nightly-deps-20261015-0900`: the automation's name and when the run is for, in its time zone. */
export function automationBranchName(name: string, instant: number, timeZone: string): string {
  const slug =
    name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .slice(0, 5)
      .join('-')
      .slice(0, 40)
      .replace(/-+$/, '') || 'automation';
  const { year, month, day, hour, minute } = zonedParts(instant, timeZone);
  return `${slug}-${year}${month}${day}-${hour}${minute}`;
}

/** `2026-10-15 09:00 Europe/Oslo`. */
export function automationRunTime(instant: number, timeZone: string): string {
  const { year, month, day, hour, minute } = zonedParts(instant, timeZone);
  return `${year}-${month}-${day} ${hour}:${minute} ${timeZone}`;
}

function zonedParts(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

function projectRepoPath(project: {
  managed: boolean;
  managedRepoPath?: string;
  repositoryPath: string;
}) {
  return project.managed && project.managedRepoPath
    ? project.managedRepoPath
    : project.repositoryPath;
}

export function compileTeam(automation: Automation) {
  return automationAgents(automation).map((row) => {
    const { prompt } = row;
    const fail = (reason: string): never => {
      throw new Error(`${row.name} — ${reason}`);
    };
    const preset = agentPresetService.getPresetForWorkspace(row.presetId);
    if (!preset || (row.presetId && preset.id !== row.presetId))
      return fail('Choose an available agent.');
    const chat = configService.get().agentChatEnabled && presetChatLaunch(preset);
    if (chat) return fail('Choose a terminal agent.');
    if (!preset.promptCommand?.includes('{{prompt}}'))
      return fail('Choose an agent with a prompt placeholder.');
    if (row.launchModeId && !preset.launchModes.some((m) => m.id === row.launchModeId))
      return fail('Choose an available launch mode.');
    if (row.reasoningLevelId && !preset.reasoningLevels?.some((l) => l.id === row.reasoningLevelId))
      return fail('Choose an available effort level.');
    const problem = automationExtraArgumentsError(row.extraArguments ?? '');
    if (problem) return fail(problem);
    if (
      !row.prompt.trim() ||
      row.prompt.includes('\0') ||
      row.prompt.length > 32000 ||
      (process.platform !== 'win32' && !fitsPosixStartupPrompt(prompt, process.platform))
    )
      return fail('Enter a shorter, nonempty prompt.');
    const command = agentPresetService.resolvePresetCommand(
      preset,
      'prompt',
      {
        launchModeId: row.launchModeId,
        reasoningLevelId: row.reasoningLevelId,
        modelId: undefined,
      },
      { prompt, extraArguments: row.extraArguments }
    );
    if (!command.trim()) return fail('Choose an agent that accepts prompts.');
    return { id: row.id, name: row.name, command, presetId: preset.id };
  });
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

async function launchLocal(
  automation: Automation,
  request: AutomationRunRequest
): Promise<{ workspaceId: string; branch?: string }> {
  const { folder } = automation;
  const project =
    !folder && automation.projectId ? projectService.get(automation.projectId) : undefined;
  if (folder && !isDirectory(folder)) throw new Error(`${folder} isn’t a folder on this computer.`);
  if (!folder && !automation.scratch && !project) {
    throw new Error('Its project is no longer in Komla.');
  }
  const instant = request.scheduledFor ?? request.startedAt;
  const { timeZone } = automation.schedule;
  const isFolder = project?.kind === 'directory';
  const commands = request.group ? compileTeam(automation) : undefined;
  const created = await workspaceService.create({
    mode: !project || isFolder ? 'directory' : 'worktree',
    // A folder opens as its folder project, as Open Folder opens it.
    ...(folder
      ? { directoryPath: folder }
      : project
        ? { projectId: project.id }
        : { scratch: true }),
    ...(!project || isFolder
      ? {}
      : {
          branchName: automationBranchName(automation.name, instant, timeZone),
          autoResolveBranchConflicts: true,
          // A branch of its own starts from origin's copy too, so each run sees what was pushed.
          ...(automation.startBranch
            ? { baseBranch: automation.startBranch, startFromOrigin: true }
            : {}),
        }),
    customName: automation.name,
    customDescription: `${request.trigger === 'schedule' ? 'Scheduled' : 'Manual'} run · ${automationRunTime(instant, timeZone)}`,
    initialPrompt: automation.prompt,
    ...(automation.presetId ? { presetId: automation.presetId } : {}),
    ...(automation.launchModeId ? { launchModeId: automation.launchModeId } : {}),
    ...(automation.reasoningLevelId ? { reasoningLevelId: automation.reasoningLevelId } : {}),
    ...(automation.extraArguments ? { extraArguments: automation.extraArguments } : {}),
    ...(commands && request.group
      ? {
          automationGroup: { ...request.group, commands },
          initialCommand: commands[0].command,
          presetId: commands[0].presetId,
        }
      : {}),
    windowId: windowService.getMainWindowId() ?? undefined,
    environment: { kind: 'local' },
    skipRecordUsage: true,
  });
  // A scheduled run leaves the sidebar as it is; one the user started shows up in it.
  const origin: WorkspaceCreatedOrigin = { scheduled: request.trigger === 'schedule' };
  windowService.broadcastWhenReady(IPC.WORKSPACE_CREATED, created, origin);
  return {
    workspaceId: created.id,
    ...(created.branchName ? { branch: created.branchName } : {}),
  };
}

/** Why the project's automations couldn't run on an SSH host, checked before saving one there. */
export async function automationHostProblem(project: Project): Promise<string | undefined> {
  if (project.kind === 'directory') return "Folder projects can't run on an SSH host.";
  const gitUrl = await gitService.getRemoteUrl(projectRepoPath(project)).catch(() => null);
  return gitUrl ? undefined : `Add a Git remote to ${project.name} to run it on an SSH host.`;
}

/** Why an automation's agent couldn't start with its prompt where it runs, checked before saving. */
export function automationAgentProblem(
  target: AutomationTarget,
  presetId?: string,
  launchModeId?: string,
  launchArguments: LaunchArguments = {}
): string | undefined {
  const preset = agentPresetService.getPresetForWorkspace(presetId);
  if (!preset) return 'Choose an agent.';
  if (target.kind === 'ssh') {
    return agentPresetService.resolvePosixPromptTemplate(preset, launchModeId, launchArguments)
      ? undefined
      : `${preset.name} can't start with a prompt on an SSH host.`;
  }
  return canStartWithPrompt(preset) ? undefined : `${preset.name} can't start with a prompt.`;
}

/**
 * The agent command an automation's runs start, `<prompt>` standing for the prompt, as the
 * editor shows it. An SSH host runs it in a POSIX shell, this computer in its own.
 */
export function previewAutomationCommand(
  params: AutomationCommandPreviewParams
): AutomationCommandPreview {
  const launchArguments = {
    reasoningLevelId: params.reasoningLevelId,
    extraArguments: params.extraArguments,
  };
  const problem = automationAgentProblem(
    params.target,
    params.presetId,
    params.launchModeId,
    launchArguments
  );
  const preset = agentPresetService.getPresetForWorkspace(params.presetId);
  const command =
    preset &&
    agentPresetService.previewPromptCommand(
      preset,
      params.launchModeId,
      launchArguments,
      params.target.kind === 'ssh' ? 'posix' : 'desktop'
    );
  if (problem || !command)
    return { problem: problem ?? `${preset?.name} can't start with a prompt.` };
  return { command };
}

/** What the host needs to start an automation's agent: its preset's POSIX commands. */
function compileLaunchForHost(automation: SshAutomation): HostAutomation['launch'] & {
  presetId: string;
} {
  const preset = agentPresetService.getPresetForWorkspace(automation.presetId);
  if (!preset) throw new Error('Choose an agent.');
  const template = agentPresetService.resolvePosixPromptTemplate(preset, automation.launchModeId, {
    reasoningLevelId: automation.reasoningLevelId,
    extraArguments: automation.extraArguments,
  });
  if (!template) {
    throw new Error(`${preset.name} can't start with a prompt on an SSH host.`);
  }
  return { agentName: preset.name, ...template, presetId: preset.id };
}

async function compileForHost(
  automation: SshAutomation,
  previous?: HostAutomation
): Promise<HostAutomation> {
  if (!automation.team) return compilePrimary(automation);
  const rows = automationAgents(automation);
  const old = previous?.schema === 2 ? automationAgents({ ...previous, ...previous.desktop }) : [];
  const templates = rows.map((row) => {
    const i = old.findIndex((r) => r.id === row.id);
    const saved = old[i];
    const template = i === 0 ? previous?.launch : previous?.additionalLaunches?.[i - 1];
    if (
      template &&
      saved &&
      saved.presetId === row.presetId &&
      saved.launchModeId === row.launchModeId &&
      saved.reasoningLevelId === row.reasoningLevelId &&
      saved.extraArguments === row.extraArguments
    )
      return template;
    const preset = agentPresetService.getPresetForWorkspace(row.presetId);
    if (
      !preset ||
      (row.presetId && row.presetId !== preset.id) ||
      (row.launchModeId && !preset.launchModes.some((m) => m.id === row.launchModeId)) ||
      (row.reasoningLevelId && !preset.reasoningLevels?.some((l) => l.id === row.reasoningLevelId))
    )
      throw new Error(`${row.name} — Choose an available preset, mode and effort.`);
    const { presetId: _presetId, ...launch } = compileLaunchForHost({ ...automation, ...row });
    return launch;
  });
  const primary = await compilePrimary(automation, {
    ...templates[0],
    presetId: automation.presetId,
  });
  return {
    ...primary,
    schema: 2,
    team: automation.team,
    revision: automation.revision ?? 0,
    additionalLaunches: templates.slice(1),
  };
}

async function compilePrimary(
  automation: SshAutomation,
  compiled?: HostAutomation['launch'] & { presetId?: string }
): Promise<HostAutomation> {
  if (automation.scratch || automation.folder) {
    const { presetId, ...launch } = compiled ?? compileLaunchForHost(automation);
    return {
      schema: 1,
      id: automation.id,
      name: automation.name,
      prompt: automation.prompt,
      enabled: automation.enabled,
      schedule: automation.schedule,
      missedRunGraceMinutes: automation.missedRunGraceMinutes,
      ...(automation.folder ? { folder: automation.folder } : { scratch: true }),
      launch,
      desktop: {
        presetId,
        ...(automation.launchModeId ? { launchModeId: automation.launchModeId } : {}),
        ...(automation.reasoningLevelId ? { reasoningLevelId: automation.reasoningLevelId } : {}),
        ...(automation.extraArguments ? { extraArguments: automation.extraArguments } : {}),
      },
      createdAt: automation.createdAt,
      updatedAt: automation.updatedAt,
      writtenBy: configService.getWorkspaceSyncDeviceId(),
    };
  }
  const project = automation.projectId ? projectService.get(automation.projectId) : undefined;
  if (!project) throw new Error('Choose a project.');
  if (project.kind === 'directory') {
    throw new Error("Folder projects can't run on an SSH host.");
  }
  const { hostId } = automation.target;
  const gitUrl = await gitService.getRemoteUrl(projectRepoPath(project)).catch(() => null);
  if (!gitUrl) {
    throw new Error(`Add a Git remote to ${project.name} to run it on an SSH host.`);
  }
  const { presetId, ...launch } = compiled ?? compileLaunchForHost(automation);
  const baseBranch = normalizeSshTargetBranch(project.baseBranch);
  const startBranch = normalizeSshTargetBranch(automation.startBranch);
  if (startBranch) {
    const branches = await gitService.listBranches(projectRepoPath(project), true);
    if (!branches.some((branch) => branch.remoteRef === `origin/${startBranch}`)) {
      throw new Error(`Push ${startBranch} first: the host starts runs from origin’s copy of it.`);
    }
  }
  const branchPrefix = resolveBranchPrefix(project, configService.get().gitDefaults);
  const { backend } = sshWorkspaceService.createWorkspacePlan({
    hostId,
    gitUrl,
    projectId: project.id,
    projectName: project.name,
    branchName: 'automation',
    baseBranch,
    resolvedBasePath: await sshWorkspaceService.resolveWorkspaceBasePath(hostId),
  });
  return {
    schema: 1,
    id: automation.id,
    name: automation.name,
    prompt: automation.prompt,
    enabled: automation.enabled,
    schedule: automation.schedule,
    missedRunGraceMinutes: automation.missedRunGraceMinutes,
    project: {
      remoteRepoPath: backend.remoteRepoPath,
      remoteProjectRoot: backend.remoteProjectRoot,
      gitUrl: backend.gitUrl,
      projectName: project.name,
      ...(baseBranch ? { baseBranch } : {}),
      ...(branchPrefix ? { branchPrefix } : {}),
    },
    ...(startBranch ? { startBranch } : {}),
    launch,
    desktop: {
      projectId: project.id,
      presetId,
      ...(automation.launchModeId ? { launchModeId: automation.launchModeId } : {}),
      ...(automation.reasoningLevelId ? { reasoningLevelId: automation.reasoningLevelId } : {}),
      ...(automation.extraArguments ? { extraArguments: automation.extraArguments } : {}),
    },
    createdAt: automation.createdAt,
    updatedAt: automation.updatedAt,
    writtenBy: configService.getWorkspaceSyncDeviceId(),
  };
}

/** Saves SSH automations again when the Git settings they have compiled in change here. */
export function retargetAutomationsOnGitSettingsChange(): void {
  projectService.onGitSettingsChange((projectId) => {
    void automationService.retargetProject(projectId);
  });
  configService.onChange((config, previous) => {
    if (config.gitDefaults?.branchPrefix === previous.gitDefaults?.branchPrefix) return;
    for (const project of projectService.list()) {
      if (!project.defaultBranchPrefix) void automationService.retargetProject(project.id);
    }
  });
}

export async function hostTerminalSchedule(
  hostId: string,
  id: string,
  request: TerminalScheduleRequest,
  shell: boolean
) {
  const host = sshWorkspaceService.getHost(hostId);
  const base = await sshWorkspaceService.resolveWorkspaceBasePath(hostId);
  const cli = await remoteCompanionService.ensureInstalled(host, base);
  const command = [cli, '__terminal-schedule', id].map(shellQuotePosix).join(' ');
  const output = await sshWorkspaceService.runWithInput(
    host,
    command,
    JSON.stringify({ request, shell }),
    { timeout: 20000 }
  );
  return terminalScheduleResult.parse(JSON.parse(output.trim().split('\n').at(-1) ?? ''));
}

export const automationService = new AutomationService({
  now: () => Date.now(),
  newId: () => randomUUID(),
  local: new LocalAutomationStore(join(getKomlaBasePath(), 'automations.json')),
  hosts: createAutomationHostClient({
    async run(hostId, args, { input, timeoutMs }) {
      const host = sshWorkspaceService.getHost(hostId);
      const basePath = await sshWorkspaceService.resolveWorkspaceBasePath(hostId);
      const executable = await remoteCompanionService.ensureInstalled(host, basePath);
      const command = [executable, ...args].map(shellQuotePosix).join(' ');
      return input === undefined
        ? sshWorkspaceService.run(host, command, {
            purpose: { kind: 'background' },
            timeout: timeoutMs,
          })
        : sshWorkspaceService.runWithInput(host, command, input, { timeout: timeoutMs });
    },
  }),
  hostIds: () =>
    sshHostService
      .list()
      .filter((host) => !host.setupPending)
      .map((host) => host.id),
  hostIdsInUse: () => [
    ...new Set(
      workspaceService
        .list()
        .flatMap((workspace) => (isSshWorkspace(workspace) ? [workspace.backend.hostId] : []))
    ),
  ],
  launchLocal,
  validateTeam: compileTeam,
  compileForHost,
  async resolveHostAutomations(hostId, automations) {
    const projectOf = await workspaceService.sshRepositoryProjectLookup();
    return automations.map((automation) => {
      const savedProjectId = automation.desktop?.projectId;
      const { project } = automation;
      // One whose runs start in Scratch workspaces has no project.
      const projectId = !project
        ? undefined
        : savedProjectId && projectService.get(savedProjectId)
          ? savedProjectId
          : projectOf({ hostId, remoteRepoPath: project.remoteRepoPath, gitUrl: project.gitUrl });
      const desktop = automation.desktop;
      const savedPresetId = desktop?.presetId;
      const presetId =
        savedPresetId && (automation.schema === 2 || agentPresetService.get(savedPresetId))
          ? savedPresetId
          : undefined;
      return {
        ...(projectId ? { projectId } : {}),
        ...(presetId ? { presetId } : {}),
        ...(presetId && desktop?.launchModeId ? { launchModeId: desktop.launchModeId } : {}),
        ...(presetId && desktop?.reasoningLevelId
          ? { reasoningLevelId: desktop.reasoningLevelId }
          : {}),
        // The host's command has them either way, so they show even without the agent here.
        ...(desktop?.extraArguments ? { extraArguments: desktop.extraArguments } : {}),
      };
    });
  },
  projectGitSettings(projectId) {
    const project = projectService.get(projectId);
    if (!project) return {};
    const baseBranch = normalizeSshTargetBranch(project.baseBranch);
    const branchPrefix = resolveBranchPrefix(project, configService.get().gitDefaults);
    return { ...(baseBranch ? { baseBranch } : {}), ...(branchPrefix ? { branchPrefix } : {}) };
  },
  changed: () => windowService.broadcastWhenReady(IPC.AUTOMATIONS_CHANGED),
});
