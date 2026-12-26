import {
  buildProjectSetupPrompt,
  isProjectSetupPrompt,
} from '../../../shared/constants/project-setup-prompt';
import { localCopyUnsupported } from '../../../shared/lib/local-copy-support';
import { secretFileProblem } from '../../../shared/lib/secret-file';
import { desktopPathVariableIn, setupLocation, setupRule } from '../../../shared/lib/setup-target';
import { isSshWorkspace } from '../../../shared/types/workspace';
import { createLogger } from '../../lib/logger';
import { substituteVariables } from '../../lib/workspace-launch-variables';

import type {
  SetupStep,
  SetupDestination,
  TerminalExecutionLocation,
  Workspace,
  Project,
  Action,
  AgentPreset,
} from '../../../shared/types';
import type { CommandKind } from '../../../shared/types/workspace';
import type { AgentSettings } from '../agent-preset.service';
import type { WorkspaceSetupDependencies } from '../workspace-setup.service';

const logger = createLogger('WorkspaceSetupService');

export type ResolvedSetupStep = SetupStep & {
  commandKind: CommandKind;
  destinationResolution?: SetupDestinationResolution;
  validationError?: string;
};

interface SetupDestinationResolution {
  destination: SetupDestination;
  cwd: string;
  executionLocation: TerminalExecutionLocation;
  shellFamily: 'desktop' | 'posix';
  prepare?: () => Promise<void>;
  unsupportedReason?: string;
}

function getSetupDestination(step: SetupStep): SetupDestination {
  return step.destination ?? 'workspace-repository';
}

/** A Secret file step, which Komla writes itself, in the background, running nothing. */
function resolveSecretFile(
  step: SetupStep,
  destinationResolution: SetupDestinationResolution,
  strict: boolean
): ResolvedSetupStep {
  const problem = secretFileProblem(step.file);
  if (problem && strict) throw new Error(problem);
  return {
    ...step,
    command: '',
    placement: 'background',
    commandKind: 'host',
    destinationResolution,
    ...(problem ? { validationError: problem } : {}),
  };
}

export class SetupStepResolver {
  constructor(private readonly dependencies: WorkspaceSetupDependencies) {}

  /**
   * `launchedAction` stands in for the step's saved Action with its launch values filled in, as
   * a terminal launch types it: Setup's variables aren't filled into it again.
   */
  resolve(
    step: SetupStep,
    workspace: Workspace,
    project: Project | undefined,
    strict = false,
    launchedAction?: Action
  ): ResolvedSetupStep | null {
    const reject = (message: string): null => {
      if (strict) throw new Error(message);
      logger.warn(`Setup step "${step.name}": ${message}`);
      return null;
    };
    let destinationResolution: SetupDestinationResolution | null;
    try {
      destinationResolution = this.resolveSetupDestination(step, workspace);
    } catch (error) {
      if (strict) throw error;
      return {
        ...step,
        commandKind: 'host',
        validationError: error instanceof Error ? error.message : String(error),
      };
    }
    if (!destinationResolution) return null;
    if (step.kind === 'secret-file') return resolveSecretFile(step, destinationResolution, strict);
    const action =
      launchedAction ?? (step.actionId ? this.dependencies.actions.get(step.actionId) : undefined);
    const resolved = this.resolveSetupStep(
      step,
      workspace,
      destinationResolution.shellFamily,
      action
    );
    if (!resolved) return null;

    const launchesAgent = Boolean(step.agent || (action && action.type !== 'command'));
    const runsOnDesktopForSsh = destinationResolution.executionLocation === 'local-copy';
    if (launchesAgent && setupRule(step.destination).target === 'desktop') {
      return reject('Agents and Saved Prompts must run in the Workspace repository');
    }
    const filled = launchedAction !== undefined;
    const desktopPathVariable = filled ? undefined : desktopPathVariableIn(resolved.command);
    if (destinationResolution.shellFamily === 'posix' && desktopPathVariable) {
      const message = `desktop-only {{${desktopPathVariable}}} cannot be used in an SSH command; use {{workspacePath}} or {{destinationPath}}`;
      if (strict) throw new Error(message);
      return {
        ...resolved,
        destinationResolution,
        validationError: message,
      };
    }

    const runsOnSshHost =
      isSshWorkspace(workspace) && destinationResolution.executionLocation === 'workspace';
    const forceHostCommand = runsOnDesktopForSsh || runsOnSshHost;
    const setupCommand = filled
      ? resolved.command
      : substituteVariables(
          resolved.command,
          this.getSetupVariables(workspace, project, destinationResolution),
          {
            shellEscape: true,
            shellFamily: destinationResolution.shellFamily,
          }
        );
    return {
      ...resolved,
      command:
        this.dependencies.locations
          .resolve(workspace, destinationResolution.executionLocation)
          .resolveLaunchVariables(setupCommand) ?? '',
      destinationResolution,
      ...(forceHostCommand ? { commandKind: 'host' as const } : {}),
    };
  }

  private resolveSetupDestination(
    step: SetupStep,
    workspace: Workspace
  ): SetupDestinationResolution | null {
    const destination = getSetupDestination(step);
    const ssh = isSshWorkspace(workspace);
    const location = setupLocation(destination, ssh);
    if (!location) return null;
    if (!ssh) {
      return {
        destination,
        cwd: workspace.workingDirectory,
        executionLocation: 'workspace',
        shellFamily: 'desktop',
      };
    }
    if (location === 'workspace') {
      return {
        destination,
        cwd: workspace.backend.remoteDirectory,
        executionLocation: 'workspace',
        shellFamily: 'posix',
      };
    }

    const unsupported = localCopyUnsupported(
      process.platform,
      this.dependencies.hosts.get(workspace.backend.hostId)?.capabilities?.localCopy
    );
    const unsupportedReason = 'SSH Local copy requires rsync on this computer and the SSH host';
    return {
      destination,
      cwd: this.dependencies.locations.resolve(workspace, 'local-copy').workingDirectory(),
      executionLocation: 'local-copy',
      shellFamily: 'desktop',
      prepare: unsupported
        ? () => Promise.reject(new Error(unsupportedReason))
        : () => this.dependencies.prepareLocalCopy(workspace.id).then(() => undefined),
      ...(unsupported ? { unsupportedReason } : {}),
    };
  }

  private getSetupVariables(
    workspace: Workspace,
    project: Project | undefined,
    destination: SetupDestinationResolution
  ): Record<string, string> {
    const ssh = isSshWorkspace(workspace);
    const workspacePath = ssh ? workspace.backend.remoteDirectory : workspace.workingDirectory;
    const sshTarget = ssh
      ? this.dependencies.ssh.getRsyncTransport(workspace.backend.hostId).remoteTarget
      : '';
    const sshPort = ssh
      ? String(this.dependencies.hosts.get(workspace.backend.hostId)?.port ?? 22)
      : '';
    return {
      destinationPath: destination.cwd,
      workspacePath,
      localProjectPath: project?.repositoryPath ?? '',
      remoteWorkspacePath: ssh ? workspacePath : '',
      sshTarget,
      sshPort,
      worktreePath: destination.cwd,
      projectPath: project?.repositoryPath ?? '',
      branchName: workspace.branchName || '',
      projectName: project?.name ?? '',
    };
  }

  /**
   * Resolve a single setup step into a ResolvedSetupStep, or null to skip.
   * Plain shell steps and command-type actions run as shell commands;
   * prompt-type actions resolve through the preset's launch mode + command.
   */
  private resolveSetupStep(
    step: SetupStep,
    workspace: Workspace,
    shellFamily: 'desktop' | 'posix',
    action: Action | undefined
  ): ResolvedSetupStep | null {
    if (step.agent) {
      const pinnedPresetId = step.agent.presetId;
      const pinnedPreset = pinnedPresetId
        ? this.dependencies.presets.get?.(pinnedPresetId)
        : undefined;
      const inheritsWorkspace = !pinnedPreset;
      if (pinnedPresetId && !pinnedPreset) {
        logger.warn(
          `Setup step "${step.name}" references deleted agent preset ${pinnedPresetId}, inheriting workspace agent`
        );
      }
      const preset = inheritsWorkspace
        ? this.dependencies.resolvePreset(null, workspace)
        : pinnedPreset;
      const settings = this.agentSettings(workspace, preset, inheritsWorkspace, step.agent);
      const command = this.dependencies.resolveAgentCommand(preset, settings) ?? '';
      return { ...step, command, commandKind: 'agent' };
    }

    if (!step.actionId) {
      return { ...step, commandKind: 'host' };
    }

    if (!action) {
      logger.warn(`Setup step "${step.name}" references deleted action ${step.actionId}, skipping`);
      return null;
    }

    if (action.type === 'command') {
      return { ...step, command: action.content, commandKind: 'host' };
    }

    const resolvedCommand = this.resolvePromptActionCommand(action, workspace, shellFamily);
    if (!resolvedCommand) {
      logger.warn(
        `Setup step "${step.name}": no agent found, or it can't start with a prompt; skipping`
      );
      return null;
    }
    return { ...step, command: resolvedCommand, commandKind: 'agent' };
  }

  // Resolve a prompt-type action through its pinned target, or inherit the
  // workspace target when the action is unpinned or its preset was deleted.
  // A launch mode whose id no longer exists silently falls through to promptCommand
  // — matching addAgentTab's behaviour for stale ids.
  private resolvePromptActionCommand(
    action: Action,
    workspace: Workspace,
    shellFamily: 'desktop' | 'posix'
  ): string | null {
    const actionContent =
      isSshWorkspace(workspace) && isProjectSetupPrompt(action.content)
        ? buildProjectSetupPrompt()
        : action.content;
    const pinnedPreset = action.presetId
      ? this.dependencies.presets.get?.(action.presetId)
      : undefined;
    const inheritsWorkspace = !pinnedPreset;
    if (action.presetId && !pinnedPreset) {
      logger.warn(
        `Prompt action "${action.title}" references deleted agent preset ${action.presetId}, inheriting workspace agent`
      );
    }
    const preset = inheritsWorkspace
      ? this.dependencies.resolvePreset(null, workspace)
      : pinnedPreset;
    if (!preset) return null;
    return this.dependencies.presets.resolvePresetCommand(
      preset,
      'prompt',
      this.agentSettings(workspace, preset, inheritsWorkspace, action),
      { prompt: actionContent, shellFamily }
    );
  }

  /** The workspace's settings for its own agent; a pinned agent has only its pinned launch mode. */
  private agentSettings(
    workspace: Workspace,
    preset: AgentPreset | undefined,
    inheritsWorkspace: boolean,
    pinned: { launchModeId?: string }
  ): AgentSettings {
    return inheritsWorkspace
      ? this.dependencies.workspaceAgentSettings(workspace, preset)
      : { launchModeId: pinned.launchModeId, reasoningLevelId: undefined, modelId: undefined };
  }
}
