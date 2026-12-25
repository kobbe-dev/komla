import { presetForCommand } from '../../../shared/lib/agent-skills';
import { templateExecutable } from '../agent-detection.service';
import { agentPresetService } from '../agent-preset.service';
import { executionLocations } from '../execution-location';

import { typedCommandLine } from './command-line';

import type { AgentPreset, Workspace } from '../../../shared/types';
import type { AgentSettings, PresetCommandOptions } from '../agent-preset.service';

export function resolvePreset(presetId?: string | null, workspace?: Workspace) {
  const id = presetId ?? workspace?.presetId;
  if (id) {
    const preset = agentPresetService.get?.(id);
    if (preset) return preset;
  }
  return agentPresetService.getFirstActive?.() ?? agentPresetService.getActive();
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
