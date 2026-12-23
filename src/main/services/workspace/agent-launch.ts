import { randomUUID } from 'crypto';
import { stat } from 'fs/promises';
import { basename } from 'path';

import {
  buildProjectSetupPrompt,
  isProjectSetupPrompt,
} from '../../../shared/constants/project-setup-prompt';
import { presetChatLaunch } from '../../../shared/lib/agent-chat-preset';
import { presetForCommand, promptSkillFamily } from '../../../shared/lib/agent-skills';
import { isSshWorkspace } from '../../../shared/types/workspace';
import { publishHookEvent } from '../../lib/hook-events';
import { createLogger } from '../../lib/logger';
import { templateExecutable } from '../agent-detection.service';
import { agentPresetService } from '../agent-preset.service';
import { configService } from '../config.service';
import { executionLocations } from '../execution-location';
import { workspaceFileService } from '../workspace-file.service';

import { typedCommandLine } from './command-line';

import type { AgentPreset, CreateWorkspaceParams, Workspace } from '../../../shared/types';
import type { AgentChatAgentId } from '../../../shared/types/agent-chat';
import type { AgentSettings, PresetCommandOptions } from '../agent-preset.service';

const logger = createLogger('WorkspaceService');

// How long workspace.created hooks wait for a new workspace's name before running without it.
const CREATED_HOOK_NAMING_WAIT_MS = 15_000;

export function resolvePreset(presetId?: string | null, workspace?: Workspace) {
  const id = presetId ?? workspace?.presetId;
  if (id) {
    const preset = agentPresetService.get?.(id);
    if (preset) return preset;
  }
  return agentPresetService.getFirstActive?.() ?? agentPresetService.getActive();
}

/**
 * The preset a new workspace's first agent starts with: none for a launch from a command no
 * preset runs (`agentCommand` without `presetId`), else `presetId`'s or the first active one.
 */
export function resolveLaunchPreset(params: CreateWorkspaceParams, workspace?: Workspace) {
  if (params.agentCommand && !params.presetId) return null;
  return resolvePreset(params.presetId, workspace);
}

/** The active agent preset that runs the same program as `command`, the workspace's first. */
export function activePresetForCommand(
  command: readonly string[],
  workspace?: Workspace
): AgentPreset | undefined {
  const activeIds = new Set(
    (agentPresetService.getActivePresets?.() ?? []).map((entry) => entry.presetId)
  );
  const presets = (agentPresetService.list?.() ?? []).filter((preset) => activeIds.has(preset.id));
  return presetForCommand(presets, command, [workspace?.presetId]);
}

/** The command line that starts an agent from a program and its arguments, as typed. */
export function agentCommandLine(command: readonly string[], workspace: Workspace): string {
  return typedCommandLine(command, executionLocations.resolve(workspace, 'workspace').shellFamily);
}

/**
 * The settings a launch of `preset` asked for, without ids the preset doesn't have, such as a
 * launch mode removed since: the launch still starts a usable agent.
 */
export function knownAgentSettings(
  preset: AgentPreset | null | undefined,
  { launchModeId, reasoningLevelId, modelId }: Partial<AgentSettings>
): { [Setting in keyof AgentSettings]: string | null } {
  const known = (id: string | null | undefined, options: { id: string }[] | undefined) =>
    id && options?.some((option) => option.id === id) ? id : null;
  return {
    launchModeId: known(launchModeId, preset?.launchModes),
    reasoningLevelId: known(reasoningLevelId, preset?.reasoningLevels),
    modelId: known(modelId, preset?.models),
  };
}

/** What a workspace records of the agent it starts with. */
export function launchedAgentFields(
  preset: AgentPreset | null | undefined,
  params: CreateWorkspaceParams
): Pick<Workspace, 'presetId' | keyof AgentSettings> {
  return { presetId: preset?.id ?? null, ...knownAgentSettings(preset, params) };
}

/**
 * The settings an agent starts with again in the workspace: those it last had there. An agent new
 * to the workspace gets none, as another agent's ids, such as `high`, can mean something else.
 * `launchModeId` is the mode asked for instead of the workspace's.
 */
export function workspaceAgentSettings(
  workspace: Workspace,
  preset: AgentPreset | null | undefined,
  launchModeId: string | null | undefined = workspace.launchModeId
): AgentSettings {
  const had = !preset
    ? undefined
    : preset.id === workspace.presetId
      ? workspace
      : workspace.otherAgentSettings?.[preset.id];
  return { launchModeId, reasoningLevelId: had?.reasoningLevelId, modelId: had?.modelId };
}

/**
 * Makes `preset` the workspace's agent, in the launch mode it started with. The effort and model
 * of the agent it replaces are kept for when that one comes back, as they are for its own agent
 * started again. An effort or model `settings` names replaces the one kept.
 * Returns how to undo it, or undefined when nothing changed.
 */
export function recordWorkspaceAgent(
  workspace: Workspace,
  preset: AgentPreset | null | undefined,
  settings: AgentSettings
): (() => void) | undefined {
  if (!preset) return undefined;
  const known = knownAgentSettings(preset, settings);
  const { presetId, launchModeId, reasoningLevelId, modelId, otherAgentSettings } = workspace;
  if (presetId !== preset.id) {
    const kept = workspaceAgentSettings(workspace, preset);
    const others = { ...otherAgentSettings };
    delete others[preset.id];
    if (presetId && (reasoningLevelId || modelId)) others[presetId] = { reasoningLevelId, modelId };
    Object.assign(workspace, {
      presetId: preset.id,
      launchModeId: known.launchModeId,
      reasoningLevelId: known.reasoningLevelId ?? kept.reasoningLevelId ?? null,
      modelId: known.modelId ?? kept.modelId ?? null,
      otherAgentSettings: Object.keys(others).length > 0 ? others : undefined,
    });
  } else if ((launchModeId ?? null) !== known.launchModeId) {
    workspace.launchModeId = known.launchModeId;
  } else {
    return undefined;
  }
  return () =>
    Object.assign(workspace, {
      presetId,
      launchModeId,
      reasoningLevelId,
      modelId,
      otherAgentSettings,
    });
}

/** The command that starts a new session of the agent, with `prompt` if there is one. */
export function resolveAgentCommand(
  preset: AgentPreset | null | undefined,
  settings: AgentSettings,
  { prompt, ...options }: PresetCommandOptions = {}
): string | null {
  if (!preset) return null;
  const open = () => agentPresetService.resolvePresetCommand(preset, 'open', settings, options);
  if (!prompt) return open() || null;
  // An agent that can't start with a prompt still opens.
  return (
    agentPresetService.resolvePresetCommand(preset, 'prompt', settings, { prompt, ...options }) ||
    open() ||
    null
  );
}

/** The programs the agent presets start, which Komla resumes from what they report (OSC 7577). */
export function agentPresetExecutables(): string[] {
  return (agentPresetService.list?.() ?? []).flatMap(
    (preset) => templateExecutable(preset.openCommand ?? '') ?? []
  );
}

/** The command that resumes the agent's last session; null when it has no continue command. */
export function resolveContinueCommand(
  preset: AgentPreset | null | undefined,
  settings: AgentSettings
): string | null {
  if (!preset?.continueCommand?.trim()) return null;
  return agentPresetService.resolvePresetCommand(preset, 'continue', settings);
}

/** The first agent's prompt, with its attachments' references after it. */
function initialAgentPrompt(
  params: CreateWorkspaceParams,
  workspace: Workspace,
  attachmentRefs: string[]
): string | undefined {
  const prompt =
    isSshWorkspace(workspace) && isProjectSetupPrompt(params.initialPrompt)
      ? buildProjectSetupPrompt()
      : params.initialPrompt;
  return attachmentRefs.length > 0
    ? [prompt?.trim(), attachmentRefs.join(' ')].filter(Boolean).join('\n\n')
    : prompt;
}

/**
 * Resolve the first terminal's command from initialCommand / preset /
 * launch mode / initialPrompt. initialCommand always wins; otherwise the
 * preset's launch mode (when matched) drives, falling back to the prompt
 * command, then the openCommand. Attachment references follow the prompt.
 */
export function resolveInitialCommand(
  params: CreateWorkspaceParams,
  activePreset: AgentPreset | null | undefined,
  workspace: Workspace,
  attachmentRefs: string[] = []
): string | null {
  if (params.initialCommand) return params.initialCommand;
  if (params.agentCommand) return agentCommandLine(params.agentCommand, workspace);
  if (!activePreset) return null;
  return resolveAgentCommand(
    activePreset,
    {
      launchModeId: params.launchModeId,
      reasoningLevelId: workspace.reasoningLevelId,
      modelId: workspace.modelId,
    },
    {
      prompt: initialAgentPrompt(params, workspace, attachmentRefs),
      shellFamily: isSshWorkspace(workspace) ? 'posix' : undefined,
      extraArguments: params.extraArguments,
    }
  );
}

/**
 * The agent the first agent opens a chat with, for a preset that opens in Agent Chat, instead of
 * starting in the first terminal; null when it starts there, as for a command given instead.
 */
export function resolveChatLaunchAgent(
  params: CreateWorkspaceParams,
  activePreset: AgentPreset | null | undefined
): AgentChatAgentId | null {
  if (params.chatSession) return params.chatSession.agent;
  if (params.initialCommand || params.agentCommand) return null;
  return configService.get().agentChatEnabled === true ? presetChatLaunch(activePreset) : null;
}

/**
 * Starts the workspace's first agent in a chat with the prompt, which the workspace's window
 * opens as a tab (`chatLaunch`). The workspace must be stored already.
 */
export function startChatLaunch(
  workspace: Workspace,
  agent: AgentChatAgentId,
  params: CreateWorkspaceParams,
  attachmentRefs: string[]
): void {
  const chatId = randomUUID();
  workspace.chatLaunch = { chatId, agent };
  const initialPrompt = initialAgentPrompt(params, workspace, attachmentRefs);
  // Loaded already, by its IPC handlers; imported here only when used, so the workspace services
  // don't take Electron's windows in with it.
  void import('../agent-chat/agent-chat.service')
    .then(({ agentChatService }) =>
      agentChatService.start({
        chatId,
        workspaceId: workspace.id,
        agent,
        initialPrompt,
        sessionId: params.chatSession?.sessionId,
      })
    )
    // Its pane, when the window opens it, starts the chat again and shows why it can't.
    .catch((error: unknown) => {
      logger.error(`Couldn't start the Agent Chat of workspace ${workspace.id}:`, error);
    });
}

/**
 * Whether the first agent starts working on a prompt and reports working without hooks of its
 * own, so its Terminal shows working from the launch: Claude Code or Codex, by the executable its
 * preset starts, whatever the preset is called. Another agent might never report, and its spinner
 * would only flicker on and off, as would one opened without the prompt.
 */
export function startsWorkingOnPrompt(
  params: CreateWorkspaceParams,
  activePreset: AgentPreset | null | undefined
): boolean {
  // Files pasted without words are a prompt of their own.
  if (
    params.initialCommand ||
    params.agentCommand ||
    (!params.initialPrompt?.trim() && !params.attachments?.length)
  ) {
    return false;
  }
  const family = promptSkillFamily(activePreset);
  return family === 'claude' || family === 'codex';
}

/**
 * Copies the files pasted into the new-workspace prompt into the workspace's
 * `.komla-files/`, on its SSH host for a remote one, and returns their `@path`
 * references. A file that can't be copied fails the launch rather than
 * starting the agent without it.
 */
export async function importPromptAttachments(
  workspace: Workspace,
  params: CreateWorkspaceParams,
  activePreset: AgentPreset | null | undefined
): Promise<string[]> {
  if (!activePreset || params.initialCommand || !params.attachments?.length) return [];
  return Promise.all(
    params.attachments.map(async (sourcePath) => {
      try {
        return `@${await workspaceFileService.importExternalFileInto(workspace, sourcePath)}`;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(`Couldn't attach ${basename(sourcePath)}: ${reason}`, { cause: err });
      }
    })
  );
}

/**
 * Fails a launch whose attachments have gone missing before anything is created,
 * so the dialog keeps them for a retry instead of leaving a half-made workspace.
 */
export async function assertPromptAttachmentsExist(params: CreateWorkspaceParams): Promise<void> {
  if (params.initialCommand || !params.attachments?.length) return;
  await Promise.all(
    params.attachments.map(async (sourcePath) => {
      let reason: string | undefined;
      try {
        if (!(await stat(sourcePath)).isFile()) reason = 'it isn’t a file';
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        reason = code === 'ENOENT' ? 'it no longer exists' : (err as Error).message;
      }
      if (reason) throw new Error(`Couldn't attach ${basename(sourcePath)}: ${reason}`);
    })
  );
}

/**
 * Tells hooks a workspace was created once its terminals have started and it has its name, so
 * they see the title the sidebar shows; naming that takes too long doesn't hold them back.
 */
export function publishCreated(workspace: Workspace, naming: Promise<void> | undefined): void {
  const publish = () => publishHookEvent({ event: 'workspace.created', workspaceId: workspace.id });
  if (!naming) {
    publish();
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  void Promise.race([
    naming,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CREATED_HOOK_NAMING_WAIT_MS);
    }),
  ]).then(() => {
    clearTimeout(timer);
    publish();
  });
}
