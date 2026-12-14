/**
 * Continue on another machine: moves a worktree workspace between this computer and an SSH host,
 * or between two hosts, with its branch, its uncommitted changes and its agent's conversation, and
 * starts the agent there resuming that conversation. The old workspace goes to the Trash.
 *
 * A Scratch workspace, which has no repository, moves to a new scratch folder there instead, with
 * its files copied but for the folders `SCRATCH_LEFT_BEHIND` names, which installing makes again.
 *
 * The workspace stops first, so nothing changes its files or conversation while they're copied.
 * The new one is created as any other, its Setup steps included, and its folder is filled before
 * any of its terminals start, so the agent opens on the files it left.
 */
import { randomUUID } from 'crypto';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { presetChatAgent } from '../../../shared/lib/agent-chat-preset';
import { shellQuotePosix, shellQuotePowerShell } from '../../../shared/lib/shell-quote';
import { isProvisioning } from '../../../shared/lib/workspace-provision-state';
import {
  isSshWorkspace,
  type CreateWorkspaceParams,
  type Workspace,
  type WorkspaceMoveProgress,
  getWorkspaceCwdIdentity,
} from '../../../shared/types/workspace';
import { escapeNativeArgument } from '../../lib/powershell-native-arguments';

import {
  carriedAgent,
  collectAgentSessions,
  latestSessionId,
  placeAgentSessions,
  resumeSessionCommand,
  rewriteSessionPaths,
  type CarriedAgent,
} from './agent-sessions';
import {
  applyGitSnapshot,
  bundlePathIn,
  canApplyBundle,
  createGitSnapshot,
  snapshotBlocker,
  dropGitSnapshot,
  type GitSnapshot,
} from './git-snapshot';

import type { MoveMachine } from './machines';
import type { DesiredWorkspaceEnvironment } from '../../../shared/lib/agent-environment';
import type { AgentChatAgentId } from '../../../shared/types/agent-chat';
import type { AgentPreset } from '../../../shared/types/agent-preset';

/**
 * Folders a scratch folder leaves behind when it moves, at any depth: big, made by installing or
 * building, and often tied to the machine they were made on.
 */
export const SCRATCH_LEFT_BEHIND = [
  'node_modules',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.next',
  '.turbo',
  '.parcel-cache',
  '.gradle',
] as const;

/** Long enough for a stopped agent to exit and write the last of its conversation. */
const AGENT_EXIT_GRACE_MS = 1500;

export type MoveTarget = DesiredWorkspaceEnvironment;

/** Who asked: the user, from the workspace's menu, or its agent, with `komla workspace move`. */
export type MoveRequester = 'user' | 'agent';

export interface MoveOptions {
  requester?: MoveRequester;
  /**
   * Whether the agent that asked was mid-turn, so the resumed agent is told to carry on. A move
   * the user asks for tells it so when any of the workspace's agents was working.
   */
  cutShort?: boolean;
  /** Why a move that waited for the agent's turn won't go ahead after all. */
  refusal?: string;
}

export type WorkspaceMoveEvent = WorkspaceMoveProgress;

export interface WorkspaceMoveDependencies {
  getWorkspace(workspaceId: string): Workspace | undefined;
  /** The machine a workspace's files are on. */
  machineOf(workspace: Workspace): MoveMachine;
  machineFor(target: MoveTarget): MoveMachine;
  presetOf(workspace: Workspace): AgentPreset | undefined;
  /** The program the preset starts. */
  executableOf(preset: AgentPreset): string | undefined;
  /** The preset's command that resumes the agent, with the workspace's mode, effort and model. */
  continueCommand(preset: AgentPreset, workspace: Workspace): string | null;
  isAgentTurnActive(terminalId: string): boolean;
  /**
   * Stopped copies of the workspace on the target machine, as the Trash keeps after an earlier
   * move away: the same project's, on the same branch.
   */
  earlierCopies(source: Workspace, target: MoveTarget): Workspace[];
  /**
   * Deletes such a copy for good, keeping its branch: its folder is where the workspace comes back
   * to, and the workspace carries newer work than it.
   */
  removeEarlierCopy(copy: Workspace): Promise<void>;
  /** Why a move its agent asked for would leave edits behind that only an editor holds. */
  unsavedFilesBlocker?(workspace: Workspace): string | undefined;
  /** The set of workspaces moving now, which the rest of Komla checks. */
  moving?: Set<string>;
  stop(workspaceId: string): Promise<void>;
  /** Stops the workspace's Agent Chats, returning their agents and sessions, newest last. */
  stopChats?(workspaceId: string): Promise<{ agent: AgentChatAgentId; sessionId?: string }[]>;
  /** Starts a workspace a failed move stopped, as it was. */
  restart(workspaceId: string): Promise<void>;
  /** Records on the workspace left behind where it moved, which keeps it stopped for good. */
  markMoved(source: Workspace, movedTo: Workspace): void;
  create(params: CreateWorkspaceParams): Promise<Workspace>;
  /** Removes the folder of a workspace whose creation failed, which nothing else knows of. */
  discardUnpublished(workspace: Workspace): Promise<void>;
  publish(event: WorkspaceMoveEvent): void;
  sleep?(ms: number): Promise<void>;
  makeTempFolder?(): Promise<string>;
}

export class WorkspaceMoveError extends Error {
  constructor(
    readonly code:
      | 'WORKSPACE_NOT_MOVABLE'
      | 'WORKSPACE_ALREADY_THERE'
      | 'WORKSPACE_MOVE_IN_PROGRESS'
      | 'WORKSPACE_NOT_ACTIVE',
    message: string
  ) {
    super(message);
  }
}

function sameMachine(workspace: Workspace, target: MoveTarget): boolean {
  if (!isSshWorkspace(workspace)) return target.kind === 'local';
  return target.kind === 'ssh' && target.hostId === workspace.backend.hostId;
}

/** Why a workspace can't move, in words for the user, or undefined when it can. */
export function moveBlocker(workspace: Workspace, target?: MoveTarget): string | undefined {
  if (workspace.status !== undefined && workspace.status !== 'active') {
    return 'It is in the Trash.';
  }
  if (
    !workspace.scratch &&
    (!workspace.isWorktree || !workspace.projectId || !workspace.branchName)
  ) {
    return 'Only a scratch workspace or one on a branch of a Git project can move to another machine.';
  }
  if (isProvisioning(workspace)) return 'It is still being created.';
  if (target && sameMachine(workspace, target)) return 'It is already there.';
  return undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim();
}

/** The words the resumed agent starts its next turn with, after a move cut its turn short. */
export function continuePrompt(from: string, to: string, folder: string, scratch = false): string {
  const carried = scratch
    ? `Its files and this conversation came along, but not ${SCRATCH_LEFT_BEHIND.join(', ')} folders: install or build again what needs them.`
    : 'Its branch, uncommitted changes and this conversation came along.';
  return `This workspace moved from ${singleLine(from)} to ${singleLine(to)}, in ${singleLine(folder)}. ${carried} Carry on where you left off.`;
}

/** How a move carries a stopped workspace's files from its folder to the new one's. */
interface FilesCarrier {
  /** Puts them in the new workspace's folder, `to`. */
  place(to: string): Promise<void>;
  /** Removes what carrying them left in the source. */
  drop(): Promise<void>;
}

/** A worktree's branch and uncommitted changes, as a Git bundle. */
async function gitCarrier(
  sourceMachine: MoveMachine,
  targetMachine: MoveMachine,
  from: string,
  local: string
): Promise<FilesCarrier> {
  const moveId = randomUUID();
  let snapshot: GitSnapshot | undefined = await createGitSnapshot(sourceMachine, from, moveId);
  const bundle = join(local, 'snapshot.bundle');
  try {
    await sourceMachine.download(snapshot.bundlePath, bundle);
  } catch (error) {
    await dropGitSnapshot(sourceMachine, from, snapshot);
    throw error;
  }
  return {
    async place(to) {
      const targetBundle = await bundlePathIn(targetMachine, to);
      await targetMachine.upload(bundle, targetBundle);
      if (!(await canApplyBundle(targetMachine, to, targetBundle))) {
        // The target lacks commits the bundle builds on, as origin's, so it takes them all.
        await dropGitSnapshot(sourceMachine, from, snapshot!);
        // Undefined until the new one is made, so a failure here doesn't drop it twice.
        snapshot = undefined;
        snapshot = await createGitSnapshot(sourceMachine, from, moveId, true);
        await sourceMachine.download(snapshot.bundlePath, bundle);
        await targetMachine.upload(bundle, targetBundle);
      }
      await applyGitSnapshot(targetMachine, to, targetBundle, snapshot!);
    },
    async drop() {
      if (snapshot) await dropGitSnapshot(sourceMachine, from, snapshot);
    },
  };
}

/** A scratch folder's files, copied through this computer. */
async function folderCarrier(
  sourceMachine: MoveMachine,
  targetMachine: MoveMachine,
  from: string,
  local: string
): Promise<FilesCarrier> {
  const files = join(local, 'files');
  if (!(await sourceMachine.exportFiles(from, ['.'], files, SCRATCH_LEFT_BEHIND))) {
    throw new Error(`Its folder is no longer on ${sourceMachine.name}.`);
  }
  return {
    place: (to) => targetMachine.importFolder(files, to),
    drop: async () => {},
  };
}

function promptWord(prompt: string, posix: boolean): string {
  return posix ? shellQuotePosix(prompt) : shellQuotePowerShell(escapeNativeArgument(prompt));
}

export class WorkspaceMove {
  private readonly moving: Set<string>;

  constructor(private readonly deps: WorkspaceMoveDependencies) {
    this.moving = deps.moving ?? new Set();
  }

  isMoving(workspaceId: string): boolean {
    return this.moving.has(workspaceId);
  }

  /** Refuses a move that can't start, before anything stops. */
  check(workspaceId: string, target: MoveTarget, requester: MoveRequester = 'user'): Workspace {
    const workspace = this.deps.getWorkspace(workspaceId);
    if (!workspace) {
      throw new WorkspaceMoveError('WORKSPACE_NOT_ACTIVE', 'That workspace no longer exists.');
    }
    if (this.moving.has(workspaceId)) {
      throw new WorkspaceMoveError(
        'WORKSPACE_MOVE_IN_PROGRESS',
        'This workspace is already moving.'
      );
    }
    const blocker = moveBlocker(workspace, target);
    if (blocker) {
      const code = sameMachine(workspace, target)
        ? 'WORKSPACE_ALREADY_THERE'
        : workspace.status !== undefined && workspace.status !== 'active'
          ? 'WORKSPACE_NOT_ACTIVE'
          : 'WORKSPACE_NOT_MOVABLE';
      throw new WorkspaceMoveError(code, blocker);
    }
    // The user was asked before a move from the menu; an agent's may have waited out a turn.
    const unsaved = requester === 'agent' ? this.deps.unsavedFilesBlocker?.(workspace) : undefined;
    if (unsaved) throw new WorkspaceMoveError('WORKSPACE_NOT_MOVABLE', unsaved);
    return workspace;
  }

  /** Moves the workspace and resolves with the new one. Publishes how it goes either way. */
  async move(
    workspaceId: string,
    target: MoveTarget,
    { requester = 'user', cutShort, refusal }: MoveOptions = {}
  ): Promise<Workspace> {
    let source: Workspace;
    let sourceMachine: MoveMachine;
    let targetMachine: MoveMachine;
    try {
      if (refusal) throw new WorkspaceMoveError('WORKSPACE_NOT_MOVABLE', refusal);
      source = this.check(workspaceId, target, requester);
      sourceMachine = this.deps.machineOf(source);
      targetMachine = this.deps.machineFor(target);
    } catch (error) {
      const workspace = this.deps.getWorkspace(workspaceId);
      this.deps.publish({
        workspaceId,
        title: workspace?.customName || workspace?.name || '',
        target: target.kind === 'local' ? 'this computer' : 'the SSH host',
        requester,
        phase: 'refused',
        error: errorText(error),
      });
      throw error;
    }
    const title = source.customName || source.name;
    const event = { workspaceId, title, target: targetMachine.name, requester };
    this.moving.add(workspaceId);
    this.deps.publish({ ...event, phase: 'started' });
    try {
      const { workspace, conversationNote } = await this.carry(
        source,
        target,
        sourceMachine,
        targetMachine,
        cutShort ??
          (requester === 'user' &&
            source.terminals.some((terminal) => this.deps.isAgentTurnActive(terminal.id)))
      );
      this.deps.publish({
        ...event,
        phase: 'moved',
        movedToWorkspaceId: workspace.id,
        ...(conversationNote ? { conversationNote } : {}),
      });
      return workspace;
    } catch (error) {
      this.deps.publish({ ...event, phase: 'failed', error: errorText(error) });
      throw error;
    } finally {
      this.moving.delete(workspaceId);
    }
  }

  private async carry(
    source: Workspace,
    target: MoveTarget,
    sourceMachine: MoveMachine,
    targetMachine: MoveMachine,
    cutShort: boolean
  ): Promise<{ workspace: Workspace; conversationNote?: string }> {
    // What can refuse the move is asked first, so a refused one leaves the workspace running: the
    // target must be reachable, and the source's worktree one a snapshot can carry.
    await targetMachine.agentHomes();
    // The folder on each machine: an SSH workspace's working directory is an ssh:// address.
    const from = getWorkspaceCwdIdentity(source);
    const blocker = source.scratch
      ? undefined
      : await snapshotBlocker(sourceMachine, from, source.branchName!);
    if (blocker) throw new WorkspaceMoveError('WORKSPACE_NOT_MOVABLE', blocker);
    await this.deps.stop(source.id);
    // Its chats stop too, so their agents leave the worktree and the sessions as they are.
    const chats = (await this.deps.stopChats?.(source.id)) ?? [];
    let moved = false;
    try {
      const result = await this.carryStopped(
        source,
        target,
        sourceMachine,
        targetMachine,
        from,
        cutShort,
        chats
      );
      this.deps.markMoved(source, result.workspace);
      moved = true;
      return result;
    } finally {
      // A move that fails starts the workspace again where it was, as the user left it.
      if (!moved) {
        this.moving.delete(source.id);
        await this.deps.restart(source.id).catch(() => {});
      }
    }
  }

  private async carryStopped(
    source: Workspace,
    target: MoveTarget,
    sourceMachine: MoveMachine,
    targetMachine: MoveMachine,
    from: string,
    cutShort: boolean,
    chats: readonly { agent: AgentChatAgentId; sessionId?: string }[]
  ): Promise<{ workspace: Workspace; conversationNote?: string }> {
    await (this.deps.sleep ?? delay)(AGENT_EXIT_GRACE_MS);

    const local = await (this.deps.makeTempFolder ?? makeTempFolder)();
    let files: FilesCarrier | undefined;
    let created: Workspace | undefined;
    try {
      files = await (source.scratch ? folderCarrier : gitCarrier)(
        sourceMachine,
        targetMachine,
        from,
        local
      );
      const unreachable =
        sourceMachine.conversationsUnreachable ?? targetMachine.conversationsUnreachable;
      const sessions = unreachable
        ? { folder: join(local, 'sessions'), claude: false, codex: false, antigravity: false }
        : await collectAgentSessions(sourceMachine, from, join(local, 'sessions'));
      const preset = this.deps.presetOf(source);
      const agent = carriedAgent(preset && this.deps.executableOf(preset));
      const sessionId = agent ? await latestSessionId(sessions, agent) : undefined;
      // An agent that ran in Agent Chat starts in a chat there, resuming its chat's session, else
      // the folder's latest.
      const chatAgent = source.agentInChat ? presetChatAgent(preset) : null;
      const chatSessionId =
        chats.findLast((chat) => chat.agent === chatAgent && chat.sessionId)?.sessionId ??
        sessionId;
      const chatSession = chatAgent ? { agent: chatAgent, sessionId: chatSessionId } : undefined;
      let conversationNote: string | undefined;

      const fill = async (workspace: Workspace): Promise<string | undefined> => {
        created = workspace;
        const to = getWorkspaceCwdIdentity(workspace);
        await files!.place(to);
        await rewriteSessionPaths(sessions, from, to);
        await placeAgentSessions(targetMachine, sessions, to);
        // A chat resumes the conversation itself, beside a shell.
        const resume = chatSession
          ? undefined
          : this.resumeCommand(
              preset,
              workspace,
              agent,
              sessionId,
              cutShort
                ? continuePrompt(sourceMachine.name, targetMachine.name, to, source.scratch)
                : undefined,
              targetMachine.posix
            );
        if (!resume && preset && !chatSession?.sessionId) {
          conversationNote = !agent
            ? `Komla can carry only Claude Code's, Codex's and Antigravity CLI's conversations, so ${preset.name} starts a new one.`
            : unreachable
              ? `${unreachable} so ${preset.name} starts a new conversation.`
              : `${preset.name} had no conversation there to resume, so it starts a new one.`;
        }
        return resume;
      };

      // A copy the Trash keeps from an earlier move away holds the branch and the folder there.
      // It goes for good, so the workspace comes back on its own branch, in its own folder.
      // A scratch workspace gets a new folder, which no copy holds.
      const earlier = source.scratch ? [] : this.deps.earlierCopies(source, target);
      for (const copy of earlier) await this.deps.removeEarlierCopy(copy);
      const workspace = await this.deps.create(
        this.createParams(source, target, fill, earlier, chatSession)
      );
      return { workspace, ...(conversationNote ? { conversationNote } : {}) };
    } catch (error) {
      const unpublished = created as Workspace | undefined;
      if (unpublished && !this.deps.getWorkspace(unpublished.id)) {
        await this.deps.discardUnpublished(unpublished).catch(() => {});
      }
      throw error;
    } finally {
      await files?.drop();
      await rm(local, { recursive: true, force: true }).catch(() => {});
    }
  }

  private resumeCommand(
    preset: AgentPreset | undefined,
    workspace: Workspace,
    agent: CarriedAgent | undefined,
    sessionId: string | undefined,
    prompt: string | undefined,
    posix: boolean
  ): string | undefined {
    if (!preset || !agent || !sessionId) return undefined;
    const continueCommand = this.deps.continueCommand(preset, workspace);
    if (!continueCommand) return undefined;
    const command = resumeSessionCommand(continueCommand, agent, sessionId);
    // A continue command that can't take an id, as `claude --continue`, still opens the latest
    // conversation in the folder, which is the one that came along.
    if (!command) return continueCommand;
    if (!prompt) return command;
    // Antigravity CLI reads interactive prompts only via -i/--prompt-interactive, not positionally.
    const promptFlag = agent === 'antigravity' ? '-i' : '--';
    return `${command} ${promptFlag} ${promptWord(prompt, posix)}`;
  }

  private createParams(
    source: Workspace,
    target: MoveTarget,
    fill: (workspace: Workspace) => Promise<string | undefined>,
    earlier: readonly Workspace[],
    chatSession: CreateWorkspaceParams['chatSession']
  ): CreateWorkspaceParams {
    const placement: Pick<CreateWorkspaceParams, 'mode'> & Partial<CreateWorkspaceParams> =
      source.scratch
        ? // A new scratch folder there, under the name the workspace had.
          { mode: 'directory', scratch: true, name: source.name }
        : {
            mode: 'worktree',
            projectId: source.projectId!,
            branchName: source.branchName!,
            useExactBranchName: true,
            autoResolveBranchConflicts: true,
            sharesBranchWith: [source.id, ...earlier.map((copy) => copy.id)],
            // An SSH host starts a new branch unless told to check out the one it has.
            ...(target.kind === 'ssh' && earlier.length > 0
              ? { checkoutExistingBranch: true }
              : {}),
          };
    return {
      ...placement,
      environment: target,
      ...(source.customName ? { customName: source.customName } : {}),
      ...(source.customDescription ? { customDescription: source.customDescription } : {}),
      ...(source.presetId ? { presetId: source.presetId } : {}),
      ...(source.agentCommand && !source.presetId ? { agentCommand: source.agentCommand } : {}),
      ...(source.launchModeId ? { launchModeId: source.launchModeId } : {}),
      reasoningLevelId: source.reasoningLevelId ?? null,
      modelId: source.modelId ?? null,
      ...(source.categoryId ? { categoryId: source.categoryId } : {}),
      ...(source.windowId ? { windowId: source.windowId } : {}),
      skipRecordUsage: true,
      beforeTerminalsStart: fill,
      ...(chatSession ? { chatSession } : {}),
    };
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeTempFolder(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'komla-move-'));
}
