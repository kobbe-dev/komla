import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { Readable, Writable } from 'stream';

import * as acp from '@agentclientprotocol/sdk';
import { app, type WebContents } from 'electron';

import { IPC } from '../../../shared/constants/ipc-channels';
import { AGENT_CHAT_AGENT_NAMES } from '../../../shared/types/agent-chat';
import { createLogger } from '../../lib/logger';
import { buildTerminalEnv } from '../../lib/shell';
import { sshWorkspaceService } from '../ssh-workspace.service';
import { windowService } from '../window.service';
import { workspaceService } from '../workspace.service';

import { resolveAgentCommand } from './agent-launch';
import { startRemoteAgent } from './remote-agent-launch';
import { AgentChatTranscript, toConfigOptions } from './transcript';

import type {
  AgentChatAgentId,
  AgentChatEvent,
  AgentChatPermissionOption,
  AgentChatStartRequest,
  AgentChatState,
} from '../../../shared/types/agent-chat';

const logger = createLogger('AgentChat');

/** How often a streaming chat sends its changed entries to the windows. */
const FLUSH_INTERVAL_MS = 50;
/** How much of an agent's stderr a chat keeps, to say why it stopped. */
const STDERR_TAIL_LENGTH = 4000;

interface PendingPermission {
  entry: Extract<AgentChatState['entries'][number], { type: 'permission' }>;
  resolve: (outcome: acp.RequestPermissionResponse['outcome']) => void;
}

/** One chat's agent process, its ACP connection and its transcript. */
class AgentChat {
  readonly state: AgentChatState;
  private readonly transcript: AgentChatTranscript;
  private child: ChildProcessWithoutNullStreams | null = null;
  private connection: acp.ClientConnection | null = null;
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private flushTimer: NodeJS.Timeout | null = null;
  private stderrTail = '';
  private closed = false;
  /**
   * Asked once the agent is ready, then forgotten, so a restart doesn't ask it again; a restart
   * of a chat that never got ready asks it.
   */
  private initialPrompt: string | undefined;

  constructor(
    request: AgentChatStartRequest,
    private readonly cwd: string,
    private readonly emit: (event: AgentChatEvent) => void,
    /** Set for an SSH workspace, whose agent runs on its host, in `cwd` there. */
    private readonly remote?: { hostId: string; remoteDirectory: string }
  ) {
    this.transcript = new AgentChatTranscript(cwd);
    this.initialPrompt = request.initialPrompt;
    this.state = {
      chatId: request.chatId,
      workspaceId: request.workspaceId,
      agent: request.agent,
      status: 'starting',
      sessionId: request.sessionId,
      entries: this.transcript.entries,
      configOptions: [],
      commands: [],
    };
  }

  /** The first prompt, until the agent got ready to be asked it. */
  get unsentPrompt(): string | undefined {
    return this.initialPrompt;
  }

  async start(): Promise<void> {
    try {
      const child = await this.spawnAgent();
      // Stopped or closed while it started, as by a move.
      if (this.closed || this.state.status === 'stopped') {
        child.kill();
        return;
      }
      this.child = child;
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_LENGTH);
      });
      child.on('error', (error) => this.stop(`Couldn't start the agent: ${error.message}`));
      // A write to an agent that just exited fails with EPIPE, which unheard would crash main;
      // its exit says what happened.
      child.stdin.on('error', () => undefined);
      child.on('exit', (code, signal) => {
        if (this.closed) return;
        const why = signal ? `was stopped (${signal})` : `exited with code ${code}`;
        this.stop(`The agent ${why}.${this.stderrSummary()}`);
      });

      const stream = acp.ndJsonStream(
        Writable.toWeb(child.stdin),
        // Node types a stream's chunks as any; a child's stdout gives bytes.
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
      );
      this.connection = acp
        .client({ name: 'Komla' })
        .onRequest(acp.methods.client.session.requestPermission, ({ params }) =>
          this.requestPermission(params)
        )
        .onNotification(acp.methods.client.session.update, ({ params }) =>
          this.applyUpdate(params.update)
        )
        .connect(stream);
      const agent = this.connection.agent;

      const init = await agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'Komla', version: app.getVersion() },
      });

      const resumeId = this.state.sessionId;
      if (resumeId && init.agentCapabilities?.loadSession) {
        this.setState({ statusDetail: 'Loading the conversation…' });
        try {
          const loaded = await agent.request(acp.methods.agent.session.load, {
            sessionId: resumeId,
            cwd: this.cwd,
            mcpServers: [],
          });
          this.setState({
            sessionId: resumeId,
            configOptions: toConfigOptions(loaded?.configOptions),
          });
        } catch (error) {
          logger.warn('Could not load chat session', { error: String(error) });
          this.transcript.addNotice(
            "The earlier conversation couldn't be loaded, so this is a new one.",
            'error'
          );
          await this.newSession(agent);
        }
      } else {
        await this.newSession(agent);
      }
      this.flush();
      this.setState({ status: 'ready', statusDetail: undefined });
      const initialPrompt = this.initialPrompt;
      this.initialPrompt = undefined;
      if (initialPrompt?.trim()) void this.prompt(initialPrompt);
    } catch (error) {
      this.stop(`${errorMessage(error)}${this.stderrSummary()}`);
    }
  }

  /** Starts the agent, here or on the SSH workspace's host, serving ACP on its stdio. */
  private async spawnAgent(): Promise<ChildProcessWithoutNullStreams> {
    const agentEnv = {
      KOMLA_WORKSPACE_ID: this.state.workspaceId,
      // The pane shows the chat's status, so the agent's Komla hooks, which would mark the
      // workspace working with no Stop of a terminal to clear it, stay out: they leave without
      // a valid port.
      KOMLA_NOTIFY_PORT: '0',
    };
    const onProgress = (detail: string) => this.setState({ statusDetail: detail });
    if (this.remote) {
      // Looked up here, so a host that's gone stops the chat with why.
      const { hostId, remoteDirectory } = this.remote;
      const target = { host: sshWorkspaceService.getHost(hostId), remoteDirectory };
      return startRemoteAgent(this.state.agent, target, agentEnv, onProgress);
    }
    const command = await resolveAgentCommand(
      this.state.agent,
      { ...buildTerminalEnv(), ...agentEnv },
      onProgress
    );
    this.setState({ statusDetail: `Starting ${AGENT_CHAT_AGENT_NAMES[this.state.agent]}…` });
    return spawn(command.command, command.args, {
      cwd: this.cwd,
      env: command.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: command.windowsVerbatimArguments,
    });
  }

  private async newSession(agent: acp.ClientContext): Promise<void> {
    const session = await agent.request(acp.methods.agent.session.new, {
      cwd: this.cwd,
      mcpServers: [],
    });
    this.setState({
      sessionId: session.sessionId,
      configOptions: toConfigOptions(session.configOptions),
    });
  }

  async prompt(text: string): Promise<void> {
    const agent = this.connection?.agent;
    const sessionId = this.state.sessionId;
    if (!agent || !sessionId || this.state.status !== 'ready') return;
    this.transcript.addUserMessage(text);
    this.flush();
    this.setState({ status: 'working' });
    try {
      const result = await agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: 'text', text }],
      });
      if (result.stopReason === 'refusal') this.transcript.addNotice('The agent refused.', 'error');
      if (result.stopReason === 'max_tokens' || result.stopReason === 'max_turn_requests') {
        this.transcript.addNotice('The agent stopped: it reached its limit for one turn.');
      }
    } catch (error) {
      if (!this.closed) this.transcript.addNotice(errorMessage(error), 'error');
    }
    // The agent may have stopped while it worked.
    if (this.closed || this.isStopped()) return;
    this.flush();
    this.setState({ status: 'ready' });
  }

  cancel(): void {
    const sessionId = this.state.sessionId;
    if (!this.connection || !sessionId) return;
    for (const pending of this.pendingPermissions.values())
      pending.resolve({ outcome: 'cancelled' });
    void this.connection.agent
      .notify(acp.methods.agent.session.cancel, { sessionId })
      .catch(() => undefined);
  }

  respondToPermission(entryId: string, optionId: string): void {
    this.pendingPermissions.get(entryId)?.resolve({ outcome: 'selected', optionId });
  }

  async setConfigOption(configId: string, value: string): Promise<void> {
    const agent = this.connection?.agent;
    const sessionId = this.state.sessionId;
    if (!agent || !sessionId) return;
    try {
      const result = await agent.request(acp.methods.agent.session.setConfigOption, {
        sessionId,
        configId,
        value,
      });
      this.setState({ configOptions: toConfigOptions(result.configOptions) });
    } catch (error) {
      this.transcript.addNotice(errorMessage(error), 'error');
      this.flush();
    }
  }

  private isStopped(): boolean {
    return this.state.status === 'stopped';
  }

  /** Stops the agent; `error` says why when it wasn't asked to. */
  stop(error?: string): void {
    if (this.state.status === 'stopped') return;
    for (const pending of this.pendingPermissions.values())
      pending.resolve({ outcome: 'cancelled' });
    this.connection?.close();
    this.connection = null;
    if (this.child && this.child.exitCode === null) this.child.kill();
    this.child = null;
    this.flush();
    this.setState({ status: 'stopped', statusDetail: undefined, error });
  }

  close(): void {
    this.stop();
    this.closed = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
  }

  private requestPermission(
    params: acp.RequestPermissionRequest
  ): Promise<acp.RequestPermissionResponse> {
    const options: AgentChatPermissionOption[] = params.options.map((option) => ({
      optionId: option.optionId,
      name: option.name,
      kind: option.kind,
    }));
    const entry = this.transcript.addPermission(
      params.toolCall.toolCallId,
      params.toolCall.title ?? 'Allow this?',
      options
    );
    this.flush();
    return new Promise((resolve) => {
      this.pendingPermissions.set(entry.id, {
        entry,
        resolve: (outcome) => {
          this.pendingPermissions.delete(entry.id);
          this.transcript.resolvePermission(
            entry,
            outcome.outcome === 'selected' ? outcome.optionId : 'cancelled'
          );
          this.scheduleFlush();
          resolve({ outcome });
        },
      });
    });
  }

  private applyUpdate(update: acp.SessionUpdate): void {
    const effects = this.transcript.apply(update);
    const changes: Partial<AgentChatState> = {};
    if (effects.title !== undefined) changes.title = effects.title;
    if (effects.configOptions) changes.configOptions = effects.configOptions;
    if (effects.commands) changes.commands = effects.commands;
    if (effects.usage) changes.usage = effects.usage;
    if (effects.currentModeId !== undefined) {
      changes.configOptions = this.state.configOptions.map((option) =>
        option.category === 'mode' ? { ...option, currentValue: effects.currentModeId! } : option
      );
    }
    if (Object.keys(changes).length > 0) this.setState(changes);
    this.scheduleFlush();
  }

  private setState(changes: Partial<AgentChatState>): void {
    Object.assign(this.state, changes);
    if (this.closed) return;
    this.emit({ chatId: this.state.chatId, type: 'state', state: this.snapshot() });
  }

  /** The state without its entries, which go in entry events. */
  private snapshot(): AgentChatState {
    return { ...this.state, entries: [] };
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), FLUSH_INTERVAL_MS);
  }

  private flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const entries = this.transcript.takeChanged();
    if (entries.length === 0 || this.closed) return;
    this.emit({ chatId: this.state.chatId, type: 'entries', entries: structuredClone(entries) });
  }

  private stderrSummary(): string {
    const lines = this.stderrTail.trim().split('\n').filter(Boolean).slice(-3);
    return lines.length > 0 ? `\n\n${lines.join('\n')}` : '';
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

/**
 * The agent chats of every window. A chat lives in main, not in its pane, so it keeps running
 * when its pane remounts or its workspace moves to another window.
 */
/** How long chats of a closed window wait for the window its workspaces move to. */
const CLOSED_WINDOW_HANDOVER_MS = 30_000;

class AgentChatService {
  private readonly chats = new Map<string, AgentChat>();

  /** The window that last showed each chat, whose reload or close ends it. */
  private readonly owners = new Map<string, WebContents>();
  private readonly watchedWindows = new WeakSet<WebContents>();

  /**
   * Starts a chat, or returns the one with its id when it's started already, as when its pane
   * remounts or its workspace moves to `owner` from another window.
   */
  start(request: AgentChatStartRequest, owner?: WebContents): AgentChatState {
    if (owner) this.setOwner(request.chatId, owner);
    const existing = this.chats.get(request.chatId);
    if (existing) return { ...existing.state, entries: [...existing.state.entries] };
    const workspace = workspaceService.get(request.workspaceId);
    if (!workspace) throw new Error('No such workspace');
    const backend = workspace.backend?.kind === 'ssh' ? workspace.backend : undefined;
    const emit = (event: AgentChatEvent) =>
      windowService.broadcastToAll(IPC.AGENT_CHAT_EVENT, event);
    const chat = backend
      ? new AgentChat(request, backend.remoteDirectory, emit, {
          hostId: backend.hostId,
          remoteDirectory: backend.remoteDirectory,
        })
      : new AgentChat(request, workspace.workingDirectory, emit);
    this.chats.set(request.chatId, chat);
    void chat.start();
    return { ...chat.state, entries: [...chat.state.entries] };
  }

  /** Starts a stopped chat again, resuming its session. */
  restart(chatId: string, owner?: WebContents): AgentChatState | null {
    const chat = this.chats.get(chatId);
    if (!chat) return null;
    const { workspaceId, agent, sessionId } = chat.state;
    const initialPrompt = chat.unsentPrompt;
    this.close(chatId);
    return this.start({ chatId, workspaceId, agent, sessionId, initialPrompt }, owner);
  }

  private setOwner(chatId: string, owner: WebContents): void {
    this.owners.set(chatId, owner);
    if (this.watchedWindows.has(owner)) return;
    this.watchedWindows.add(owner);
    // A window that reloads starts its chats again from its saved layout, so the old ones end.
    const closeOwned = () => {
      for (const [id, chatOwner] of this.owners) if (chatOwner === owner) this.close(id);
    };
    owner.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) closeOwned();
    });
    // A closed window's workspaces move to another window, whose panes take its chats over by
    // starting them again; the ones no window takes end.
    owner.once('destroyed', () => {
      setTimeout(closeOwned, CLOSED_WINDOW_HANDOVER_MS).unref();
    });
  }

  prompt(chatId: string, text: string): void {
    void this.chats.get(chatId)?.prompt(text);
  }

  cancel(chatId: string): void {
    this.chats.get(chatId)?.cancel();
  }

  respondToPermission(chatId: string, entryId: string, optionId: string): void {
    this.chats.get(chatId)?.respondToPermission(entryId, optionId);
  }

  setConfigOption(chatId: string, configId: string, value: string): Promise<void> {
    return this.chats.get(chatId)?.setConfigOption(configId, value) ?? Promise.resolve();
  }

  close(chatId: string): void {
    const chat = this.chats.get(chatId);
    if (!chat) return;
    this.chats.delete(chatId);
    this.owners.delete(chatId);
    chat.close();
    windowService.broadcastToAll(IPC.AGENT_CHAT_EVENT, { chatId, type: 'closed' });
  }

  /**
   * Stops the workspace's chats, as a move does, leaving each in its pane to start again. Returns
   * their agents and sessions, in the order they started.
   */
  stopWorkspace(
    workspaceId: string,
    reason: string
  ): { agent: AgentChatAgentId; sessionId?: string }[] {
    const stopped: { agent: AgentChatAgentId; sessionId?: string }[] = [];
    for (const chat of this.chats.values()) {
      if (chat.state.workspaceId !== workspaceId) continue;
      chat.stop(reason);
      stopped.push({ agent: chat.state.agent, sessionId: chat.state.sessionId });
    }
    return stopped;
  }

  /** The workspace's window opened the chat its first agent started in, which it no longer asks. */
  launchOpened(workspaceId: string, chatId: string): void {
    const workspace = workspaceService.get(workspaceId);
    if (workspace?.chatLaunch?.chatId !== chatId) return;
    // Workspaces aren't saved with it, so a restart can't open it again either.
    delete workspace.chatLaunch;
  }

  closeAll(): void {
    // Deleting the entry being visited doesn't upset a Map's iterator.
    for (const chatId of this.chats.keys()) this.close(chatId);
  }
}

export const agentChatService = new AgentChatService();
