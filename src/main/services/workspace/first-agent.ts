import { randomUUID } from 'crypto';
import { stat } from 'fs/promises';
import { basename } from 'path';

import {
  buildProjectSetupPrompt,
  isProjectSetupPrompt,
} from '../../../shared/constants/project-setup-prompt';
import { presetChatLaunch } from '../../../shared/lib/agent-chat-preset';
import { promptSkillFamily } from '../../../shared/lib/agent-skills';
import { isSshWorkspace } from '../../../shared/types/workspace';
import { publishHookEvent } from '../../lib/hook-events';
import { createLogger } from '../../lib/logger';
import { agentPresetService } from '../agent-preset.service';
import { configService } from '../config.service';
import { workspaceFileService } from '../workspace-file.service';
import { workspaceSetupService } from '../workspace-setup.service';

import {
  agentCommandLine,
  knownAgentSettings,
  resolveAgentCommand,
  resolvePreset,
} from './agent-launch';
import { dispatchAutomationGroup } from './automation-group';
import { workspaceStore } from './store';

import type { WorkspaceNaming } from './naming';
import type { WorkspaceTerminals } from './terminals';
import type { AgentPreset, CreateWorkspaceParams, Workspace } from '../../../shared/types';
import type { AgentChatAgentId } from '../../../shared/types/agent-chat';
import type { AgentSettings } from '../agent-preset.service';
import type { TerminalAttention } from '../terminal-attention/terminal-attention';

const logger = createLogger('WorkspaceService');

// How long workspace.created hooks wait for a new workspace's name before running without it.
const CREATED_HOOK_NAMING_WAIT_MS = 15_000;

/** A first agent ready to start. `prepare` makes one, for `start`. */
interface PreparedAgent {
  params: CreateWorkspaceParams;
  /** What the first terminal runs; null for a shell. */
  command: string | null;
  /** The agent to open a chat with, in place of starting it in the first terminal. */
  chatAgent: AgentChatAgentId | null;
  attachmentRefs: string[];
  /** Whether its Terminal shows working from the launch. */
  working: boolean;
}

export interface FirstAgentDeps {
  attention: TerminalAttention;
  naming: WorkspaceNaming;
  terminals: WorkspaceTerminals;
}

/**
 * Starts what a new workspace opens with: its agent, in a terminal or a chat, beside the project's
 * setup steps. A workspace made at once and one finished in the background both start it here.
 */
export class FirstAgent {
  constructor(private readonly deps: FirstAgentDeps) {}

  /** Shows the agent a stored workspace will start once it is made, working if it will be. */
  expect(workspace: Workspace, params: CreateWorkspaceParams): void {
    const preset = resolveLaunchPreset(params, workspace);
    // Recorded now, so the workspace starts this agent even if the user changes theirs meanwhile.
    if (preset) Object.assign(workspace, launchedAgentFields(preset, params));
    if (startsWorkingOnPrompt(params, preset)) this.deps.attention.agentLaunching(workspace.id);
  }

  /**
   * Records the agent on the workspace and gets its launch ready, copying in the prompt's
   * attachments. `finishWorkspace` runs between the two, for work that needs the agent recorded
   * and comes before any file of the workspace; a command it returns starts in the agent's place.
   */
  async prepare(
    workspace: Workspace,
    params: CreateWorkspaceParams,
    finishWorkspace?: () => Promise<string | undefined>
  ): Promise<PreparedAgent> {
    const preset = resolveLaunchPreset(params, workspace);
    Object.assign(workspace, launchedAgentFields(preset, params));
    if (params.agentCommand && !preset) workspace.agentCommand = [...params.agentCommand];

    const givenCommand = await finishWorkspace?.();
    const chatAgent = givenCommand == null ? resolveChatLaunchAgent(params, preset) : null;
    const attachmentRefs =
      givenCommand == null ? await importPromptAttachments(workspace, params, preset) : [];
    // Only now: a stored workspace whose attachments fail keeps what is set on it, with no chat.
    if (chatAgent) workspace.agentInChat = true;
    // A preset that opens in Agent Chat starts its agent there, and the terminal as a shell.
    const command =
      givenCommand ??
      (chatAgent ? null : resolveInitialCommand(params, preset, workspace, attachmentRefs));
    if (preset && !params.skipRecordUsage) {
      agentPresetService.recordPresetUsage?.(
        preset.id,
        params.launchModeId,
        params.reasoningLevelId,
        params.modelId
      );
    }
    const working = !chatAgent && startsWorkingOnPrompt(params, preset);
    return { params, command, chatAgent, attachmentRefs, working };
  }

  /**
   * Starts a prepared agent in its stored workspace, then names the workspace and tells hooks of
   * it. `shown` is for one the windows show already: they hear of its terminals first. `named` is
   * for one that has its AI title.
   */
  async start(
    workspace: Workspace,
    agent: PreparedAgent,
    { shown = false, named = false }: { shown?: boolean; named?: boolean } = {}
  ): Promise<void> {
    const { params, chatAgent, attachmentRefs } = agent;
    if (chatAgent) {
      workspaceStore.saveWorkspaces();
      startChatLaunch(workspace, chatAgent, params, attachmentRefs);
    }
    if (params.automationGroup) {
      await this.startAutomationGroup(workspace, agent, params.automationGroup);
    } else {
      await this.startTerminal(workspace, agent);
    }
    if (shown) workspaceStore.broadcastWorkspaceUpdate(workspace);
    publishCreated(
      workspace,
      named ? undefined : this.deps.naming.maybeAutoName(workspace, params)
    );
  }

  /** The project's setup steps can make the first terminal; without them the workspace opens one. */
  private async startTerminal(
    workspace: Workspace,
    { params, command, working }: PreparedAgent
  ): Promise<void> {
    let terminal =
      params.mode === 'worktree' && params.projectId
        ? workspaceSetupService.start(workspace, command, 'create')
        : undefined;
    if (!terminal) {
      terminal = await this.deps.terminals.addTerminal(workspace.id, workspace.name, command);
      workspace.primaryTerminalId = terminal.id;
    }
    if (working) this.deps.attention.agentLaunched(terminal.id);
  }

  private async startAutomationGroup(
    workspace: Workspace,
    { command }: PreparedAgent,
    group: NonNullable<CreateWorkspaceParams['automationGroup']>
  ): Promise<void> {
    await dispatchAutomationGroup(
      group,
      workspace,
      (name, cmd, hint) => this.deps.terminals.addTerminal(workspace.id, name, cmd, hint),
      (id) => this.deps.attention.agentLaunched(id),
      (primary) => {
        if (workspace.isWorktree) {
          workspaceSetupService.start(workspace, command, 'create', primary);
        }
      }
    );
  }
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
 * The preset a new workspace's first agent starts with: none for a launch from a command no
 * preset runs (`agentCommand` without `presetId`), else `presetId`'s or the first active one.
 */
function resolveLaunchPreset(params: CreateWorkspaceParams, workspace?: Workspace) {
  if (params.agentCommand && !params.presetId) return null;
  return resolvePreset(params.presetId, workspace);
}

/** What a workspace records of the agent it starts with. */
function launchedAgentFields(
  preset: AgentPreset | null | undefined,
  params: CreateWorkspaceParams
): Pick<Workspace, 'presetId' | keyof AgentSettings> {
  return { presetId: preset?.id ?? null, ...knownAgentSettings(preset, params) };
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
function resolveInitialCommand(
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
function resolveChatLaunchAgent(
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
function startChatLaunch(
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
function startsWorkingOnPrompt(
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
async function importPromptAttachments(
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
 * Tells hooks a workspace was created once its terminals have started and it has its name, so
 * they see the title the sidebar shows; naming that takes too long doesn't hold them back.
 */
function publishCreated(workspace: Workspace, naming: Promise<void> | undefined): void {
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
