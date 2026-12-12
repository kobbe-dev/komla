import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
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
import { acceptedAnswers, toQuestionFields } from './question-form';
import { startRemoteAgent } from './remote-agent-launch';
import { AgentChatTranscript, toConfigOptions, type QuestionEntry } from './transcript';

import type {
  AgentChatAgentId,
  AgentChatEvent,
  AgentChatPermissionOption,
  AgentChatQuestionAnswers,
  AgentChatQueuedMessage,
  AgentChatStartRequest,
  AgentChatState,
} from '../../../shared/types/agent-chat';

const logger = createLogger('AgentChat');

/** How often a streaming chat sends its changed entries to the windows. */
const FLUSH_INTERVAL_MS = 50;
/** How much of an agent's stderr a chat keeps, to say why it stopped. */
const STDERR_TAIL_LENGTH = 4000;

/**
 * What a chat tells its workspace, which shows it as it does a terminal agent's hooks: working
 * while a turn runs, then done, a question or an error, with the notifications and `agent.*`
 * hooks those bring. The agent's own hooks can't: it runs through an SDK, whose hooks Komla's
 * notify script leaves out.
 */
export interface AgentChatStatusReporter {
  turnStarted(prompt: string): void;
  turnEnded(): void;
  attention(kind: 'turn-complete' | 'input-required' | 'error', message?: string): void;
}

/** The agents' names as their hooks give them, which a chat's status reports too. */
const ATTENTION_SOURCES: Record<AgentChatAgentId, string> = {
  claude: 'claude-code',
  codex: 'codex',
  antigravity: 'antigravity',
};

interface PendingQuestion {
  entry: QuestionEntry;
  resolve: (response: acp.CreateElicitationResponse) => void;
}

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
  private readonly pendingQuestions = new Map<string, PendingQuestion>();
  private flushTimer: NodeJS.Timeout | null = null;
  private stderrTail = '';
  private closed = false;
  /**
   * Asked once the agent is ready, then forgotten, so a restart doesn't ask it again; a restart
   * of a chat that never got ready asks it.
   */
  private initialPrompt: string | undefined;
  /** Whether a prompt is with the agent, from sending it until its turn ends. */
  private turnRunning = false;
  /** Send now stopped the turn: the queue goes on however the turn ended. */
  private sendingNow = false;

  constructor(
    request: AgentChatStartRequest,
    private readonly cwd: string,
    private readonly emit: (event: AgentChatEvent) => void,
    private readonly status: AgentChatStatusReporter,
    /** Set for an SSH workspace, whose agent runs on its host, in `cwd` there. */
    private readonly remote?: { hostId: string; remoteDirectory: string },
    /** Messages a chat that restarts had waiting. */
    queued: AgentChatQueuedMessage[] = []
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
      queued,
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
      child.on('error', (error) => this.fail(`Couldn't start the agent: ${error.message}`));
      // A write to an agent that just exited fails with EPIPE, which unheard would crash main;
      // its exit says what happened.
      child.stdin.on('error', () => undefined);
      child.on('exit', (code, signal) => {
        if (this.closed) return;
        const why = signal ? `was stopped (${signal})` : `exited with code ${code}`;
        this.fail(`The agent ${why}.${this.stderrSummary()}`);
      });

      const stream = acp.ndJsonStream(
        Writable.toWeb(child.stdin),
        // Node types a stream's chunks as any; a child's stdout gives bytes.
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
      );
      this.connection = acp
        .client({ name: 'Komla' })
        .onRequest(acp.methods.client.session.requestPermission, ({ params, signal }) =>
          this.requestPermission(params, signal)
        )
        .onRequest(acp.methods.client.elicitation.create, ({ params, signal }) =>
          this.askQuestion(params, signal)
        )
        .onNotification(acp.methods.client.session.update, ({ params }) =>
          this.applyUpdate(params.update)
        )
        .connect(stream);
      const agent = this.connection.agent;

      const init = await agent.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          // Questions, as Claude Code's AskUserQuestion, come as forms the chat shows as cards.
          elicitation: { form: {} },
        },
        clientInfo: { name: 'Komla', version: app.getVersion() },
      });

      this.state.canLoadSession = !!init.agentCapabilities?.loadSession;
      const resumeId = this.state.sessionId;
      if (resumeId && this.state.canLoadSession) {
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
      if (initialPrompt?.trim()) void this.runTurn(initialPrompt);
      else this.sendNextQueued();
    } catch (error) {
      this.fail(`${errorMessage(error)}${this.stderrSummary()}`);
    }
  }

  /** Starts the agent, here or on the SSH workspace's host, serving ACP on its stdio. */
  private async spawnAgent(): Promise<ChildProcessWithoutNullStreams> {
    const agentEnv = {
      KOMLA_WORKSPACE_ID: this.state.workspaceId,
      // The chat reports its status itself (AgentChatStatusReporter), so the agent's Komla hooks,
      // which would mark the workspace working with no Stop of a terminal to clear it, stay out:
      // they leave without a valid port.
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

  /**
   * Sends the user's message, or queues it while the agent works or starts: each turn that ends
   * sends the next one.
   */
  prompt(text: string): void {
    if (this.isStopped() || this.closed) return;
    if (this.turnRunning || this.state.status !== 'ready') {
      this.setState({ queued: [...this.state.queued, { id: randomUUID(), text }] });
      return;
    }
    void this.runTurn(text);
  }

  private async runTurn(text: string): Promise<void> {
    const agent = this.connection?.agent;
    const sessionId = this.state.sessionId;
    if (!agent || !sessionId) return;
    this.turnRunning = true;
    this.transcript.addUserMessage(text);
    this.flush();
    this.setState({ status: 'working' });
    this.status.turnStarted(text);
    let ending: { kind: 'turn-complete' | 'error'; message?: string } | null = null;
    try {
      const result = await agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: 'text', text }],
      });
      if (result.stopReason === 'refusal') {
        this.transcript.addNotice('The agent refused.', 'error');
        ending = { kind: 'error', message: 'The agent refused.' };
      } else if (result.stopReason === 'max_tokens' || result.stopReason === 'max_turn_requests') {
        this.transcript.addNotice('The agent stopped: it reached its limit for one turn.');
        ending = { kind: 'turn-complete', message: this.lastReply() };
      } else if (result.stopReason !== 'cancelled') {
        ending = { kind: 'turn-complete', message: this.lastReply() };
      }
    } catch (error) {
      if (!this.closed) this.transcript.addNotice(errorMessage(error), 'error');
      ending = { kind: 'error', message: errorMessage(error) };
    }
    this.turnRunning = false;
    const sentNow = this.sendingNow;
    this.sendingNow = false;
    // The agent may have stopped while it worked, which ended the turn.
    if (this.closed || this.isStopped()) return;
    this.flush();
    // A failed turn keeps the queue for the user, rather than sending it into the same failure.
    // What the user sends next, often the fix, goes ahead of it; the queue follows that turn.
    if ((ending?.kind !== 'error' || sentNow) && this.sendNextQueued()) return;
    this.setState({ status: 'ready' });
    this.status.turnEnded();
    if (ending) this.status.attention(ending.kind, ending.message);
  }

  /** Sends the first queued message, if any. */
  private sendNextQueued(): boolean {
    const [next, ...rest] = this.state.queued;
    if (!next) return false;
    this.setState({ queued: rest });
    void this.runTurn(next.text);
    return true;
  }

  /** What the agent last said in this turn, which its done shows. */
  private lastReply(): string | undefined {
    const entries = this.transcript.entries;
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      if (entry.type === 'user') return undefined;
      if (entry.type === 'agent' && entry.text.trim()) return entry.text;
    }
    return undefined;
  }

  /**
   * Stops the agent's turn. The messages queued behind it are taken back, for the user to send
   * again, and returned.
   */
  cancel(): string[] {
    const taken = this.state.queued.map(({ text }) => text);
    if (taken.length > 0) this.setState({ queued: [] });
    this.cancelTurn();
    return taken;
  }

  private cancelTurn(): void {
    const sessionId = this.state.sessionId;
    if (!this.connection || !sessionId || !this.turnRunning) return;
    this.cancelPendingInput();
    void this.connection.agent
      .notify(acp.methods.agent.session.cancel, { sessionId })
      .catch(() => undefined);
  }

  /** Stops the agent's turn to send a queued message next, ahead of the others. */
  sendQueuedNow(messageId: string): void {
    const message = this.state.queued.find(({ id }) => id === messageId);
    if (!message) return;
    this.setState({
      queued: [message, ...this.state.queued.filter(({ id }) => id !== messageId)],
    });
    if (this.turnRunning) {
      this.sendingNow = true;
      this.cancelTurn();
    } else if (this.state.status === 'ready') this.sendNextQueued();
  }

  /** Takes a queued message back before the agent gets it. Returns its text. */
  unqueue(messageId: string): string | undefined {
    const message = this.state.queued.find(({ id }) => id === messageId);
    if (!message) return undefined;
    this.setState({ queued: this.state.queued.filter(({ id }) => id !== messageId) });
    return message.text;
  }

  respondToPermission(entryId: string, optionId: string): void {
    this.pendingPermissions.get(entryId)?.resolve({ outcome: 'selected', optionId });
  }

  /** Answers a question the agent asked, or skips it when `answers` is null. */
  answerQuestion(entryId: string, answers: AgentChatQuestionAnswers | null): void {
    const pending = this.pendingQuestions.get(entryId);
    if (!pending) return;
    pending.resolve(
      answers
        ? { action: 'accept', content: acceptedAnswers(pending.entry.fields, answers) }
        : { action: 'decline' }
    );
  }

  /** Ends what the agent waits on the user for, as a turn that stops does. */
  private cancelPendingInput(): void {
    for (const pending of this.pendingPermissions.values())
      pending.resolve({ outcome: 'cancelled' });
    for (const pending of this.pendingQuestions.values()) pending.resolve({ action: 'cancel' });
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

  /**
   * Stops it because the agent failed. Failing while it starts or works shows as an error, as a
   * terminal agent's would; a turn that already ended in the failure has shown it, and an idle
   * chat whose SSH connection dropped has nothing the user was waiting on.
   */
  private fail(error: string): void {
    if (this.isStopped() || this.closed) return;
    const interrupted = this.turnRunning || this.state.status === 'starting';
    this.stop(error);
    if (interrupted) this.status.attention('error', error);
  }

  /** Stops the agent; `error` says why when it wasn't asked to. */
  stop(error?: string): void {
    if (this.state.status === 'stopped') return;
    if (this.turnRunning || this.state.status === 'working') this.status.turnEnded();
    this.turnRunning = false;
    this.cancelPendingInput();
    this.connection?.close();
    this.connection = null;
    if (this.child && this.child.exitCode === null) this.child.kill();
    this.child = null;
    this.flush();
    this.setState({ status: 'stopped', statusDetail: undefined, error });
  }

  /**
   * Stops it for its session to go on in a terminal tab, leaving it to start again here. Returns
   * the queued messages, which the user gets back, so a later Restart doesn't send them unasked.
   */
  handOffToTerminal(): string[] {
    if (this.isStopped()) return [];
    const taken = this.state.queued.map(({ text }) => text);
    if (taken.length > 0) this.setState({ queued: [] });
    this.transcript.addNotice(
      'This conversation continues in a terminal tab. Restart to pick it up here again.'
    );
    this.stop();
    return taken;
  }

  close(): void {
    this.stop();
    this.closed = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
  }

  private requestPermission(
    params: acp.RequestPermissionRequest,
    signal: AbortSignal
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
    this.status.attention('input-required', entry.title);
    return new Promise((resolve) => {
      const pending: PendingPermission = {
        entry,
        resolve: (outcome) => {
          if (this.pendingPermissions.get(entry.id) !== pending) return;
          this.pendingPermissions.delete(entry.id);
          this.transcript.resolvePermission(
            entry,
            outcome.outcome === 'selected' ? outcome.optionId : 'cancelled'
          );
          this.scheduleFlush();
          resolve({ outcome });
        },
      };
      this.pendingPermissions.set(entry.id, pending);
      // The agent withdrew it, as when its tool call was cancelled.
      signal.addEventListener('abort', () => pending.resolve({ outcome: 'cancelled' }), {
        once: true,
      });
    });
  }

  /**
   * A form the agent asks the user to fill in, as Claude Code's AskUserQuestion: it shows as a
   * question card, which raises "needs input" as a permission request does.
   */
  private askQuestion(
    params: acp.CreateElicitationRequest,
    signal: AbortSignal
  ): Promise<acp.CreateElicitationResponse> {
    // Only forms were offered; a URL to open or a mode yet to come is turned down.
    const form = params as {
      mode: string;
      requestedSchema?: acp.ElicitationSchema;
      toolCallId?: string | null;
    };
    if (form.mode !== 'form' || !form.requestedSchema)
      return Promise.resolve({ action: 'decline' });
    const entry = this.transcript.addQuestion(
      params.message,
      toQuestionFields(form.requestedSchema),
      form.toolCallId ?? undefined
    );
    this.flush();
    this.status.attention('input-required', params.message);
    return new Promise((resolve) => {
      const pending: PendingQuestion = {
        entry,
        resolve: (response) => {
          if (this.pendingQuestions.get(entry.id) !== pending) return;
          this.pendingQuestions.delete(entry.id);
          const outcome =
            response.action === 'accept'
              ? 'answered'
              : response.action === 'decline'
                ? 'skipped'
                : 'cancelled';
          const answers =
            response.action === 'accept'
              ? ((response as { content?: AgentChatQuestionAnswers | null }).content ?? {})
              : undefined;
          this.transcript.resolveQuestion(entry, outcome, answers);
          this.scheduleFlush();
          resolve(response);
        },
      };
      this.pendingQuestions.set(entry.id, pending);
      signal.addEventListener('abort', () => pending.resolve({ action: 'cancel' }), {
        once: true,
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

/** Reports a chat's status to its workspace's attention, as its agent's hooks would. */
function chatStatusReporter(
  { chatId, workspaceId, agent }: AgentChatStartRequest,
  cwd: string
): AgentChatStatusReporter {
  const source = ATTENTION_SOURCES[agent];
  return {
    turnStarted: (prompt) =>
      workspaceService.attention.chatTurnStarted(workspaceId, chatId, source, prompt),
    turnEnded: () => workspaceService.attention.chatTurnEnded(workspaceId, chatId),
    attention: (kind, message) => {
      const shown = workspaceService.attention.chatAttention(workspaceId, {
        kind,
        source,
        cwd,
        ...(message && { message }),
      });
      // An SSH workspace's attention is saved on its host, for its other devices.
      if (shown) {
        void workspaceService
          .persistSshAttention(workspaceId)
          .catch((error) => logger.warn('Could not save chat attention', { error: String(error) }));
      }
    },
  };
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
  start(
    request: AgentChatStartRequest,
    owner?: WebContents,
    queued?: AgentChatQueuedMessage[]
  ): AgentChatState {
    if (owner) this.setOwner(request.chatId, owner);
    const existing = this.chats.get(request.chatId);
    if (existing) return { ...existing.state, entries: [...existing.state.entries] };
    const workspace = workspaceService.get(request.workspaceId);
    if (!workspace) throw new Error('No such workspace');
    const backend = workspace.backend?.kind === 'ssh' ? workspace.backend : undefined;
    const emit = (event: AgentChatEvent) =>
      windowService.broadcastToAll(IPC.AGENT_CHAT_EVENT, event);
    const status = chatStatusReporter(request, workspace.workingDirectory);
    const chat = backend
      ? new AgentChat(
          request,
          backend.remoteDirectory,
          emit,
          status,
          { hostId: backend.hostId, remoteDirectory: backend.remoteDirectory },
          queued
        )
      : new AgentChat(request, workspace.workingDirectory, emit, status, undefined, queued);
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
    const queued = chat.state.queued;
    this.close(chatId);
    return this.start({ chatId, workspaceId, agent, sessionId, initialPrompt }, owner, queued);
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
    this.chats.get(chatId)?.prompt(text);
  }

  handOffToTerminal(chatId: string): string[] {
    return this.chats.get(chatId)?.handOffToTerminal() ?? [];
  }

  cancel(chatId: string): string[] {
    return this.chats.get(chatId)?.cancel() ?? [];
  }

  sendQueuedNow(chatId: string, messageId: string): void {
    this.chats.get(chatId)?.sendQueuedNow(messageId);
  }

  unqueue(chatId: string, messageId: string): string | null {
    return this.chats.get(chatId)?.unqueue(messageId) ?? null;
  }

  respondToPermission(chatId: string, entryId: string, optionId: string): void {
    this.chats.get(chatId)?.respondToPermission(entryId, optionId);
  }

  answerQuestion(chatId: string, entryId: string, answers: AgentChatQuestionAnswers | null): void {
    this.chats.get(chatId)?.answerQuestion(entryId, answers);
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
