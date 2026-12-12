import {
  ArrowClockwise,
  ArrowUp,
  ChatCircleDots,
  PencilSimple,
  Stop,
  TerminalWindow,
  X,
} from '@phosphor-icons/react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Spinner } from '@/components/ui/spinner';
import { loadChatDraft, saveChatDraft } from '@/lib/agent-chat-drafts';
import { ipcErrorMessage } from '@/lib/ipc-error-message';
import { chatSessionKey } from '@/lib/recent-agent-chats';
import { cn } from '@/lib/utils';
import { listenForAgentChatEvents, useAgentChatStore } from '@/stores/agent-chat.store';
import { useLayoutStore } from '@/stores/layout.store';
import { usePaneSurfacesStore } from '@/stores/pane-surfaces.store';
import { useToastStore } from '@/stores/toast.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';

import { formatTokens } from '../../../../shared/lib/format-tokens';
import {
  AGENT_CHAT_AGENT_NAMES,
  agentChatResumeCommand,
} from '../../../../shared/types/agent-chat';

import { AgentChatBetaBadge } from './agent-chat/AgentChatBetaBadge';
import { AgentChatRowView } from './agent-chat/AgentChatEntries';
import { groupChatRows } from './agent-chat/chat-rows';

import type { SurfaceBodyProps } from './surface-props';
import type {
  AgentChatAgentId,
  AgentChatConfigOption,
  AgentChatQuestionAnswers,
  AgentChatStartRequest,
  AgentChatState,
} from '../../../../shared/types/agent-chat';

/** A chat main couldn't start, shown stopped with why, so its Restart can try again. */
function stoppedChat(request: AgentChatStartRequest, error: unknown): AgentChatState {
  return {
    chatId: request.chatId,
    workspaceId: request.workspaceId,
    agent: request.agent,
    status: 'stopped',
    error: `Couldn't start ${AGENT_CHAT_AGENT_NAMES[request.agent]}: ${ipcErrorMessage(error)}`,
    sessionId: request.sessionId,
    entries: [],
    configOptions: [],
    commands: [],
    queued: [],
  };
}

function startChat(request: AgentChatStartRequest): void {
  const { setChat } = useAgentChatStore.getState();
  void window.api.startAgentChat(request).then(setChat, (error: unknown) => {
    setChat(stoppedChat(request, error));
  });
}

function restartChat(chat: AgentChatState): void {
  const { chatId, workspaceId, agent, sessionId } = chat;
  const request = { chatId, workspaceId, agent, sessionId };
  const { setChat } = useAgentChatStore.getState();
  // The chat holds its session again, not a terminal.
  usePaneSurfacesStore.getState().setChatTerminal(chatId, undefined);
  // One that never started in main starts now.
  void window.api.restartAgentChat(chatId).then(
    (state) => (state ? setChat(state) : startChat(request)),
    (error: unknown) => setChat(stoppedChat(request, error))
  );
}

/**
 * Stops the chat, then opens a terminal tab that continues its session in the agent's own CLI, so
 * the two never have the session open at once. The queued messages go back to the prompt box,
 * and the chat's Restart loads the session back here.
 */
/** How many hand-offs each chat has had, so a toast from an older one can't act on a later one. */
const handOffs = new Map<string, number>();

async function continueInTerminal(
  chat: AgentChatState,
  command: string,
  takeBack: (texts: string[]) => void
): Promise<void> {
  const handOff = (handOffs.get(chat.chatId) ?? 0) + 1;
  handOffs.set(chat.chatId, handOff);
  takeBack(await window.api.handOffAgentChatToTerminal(chat.chatId));
  const name = chat.title || AGENT_CHAT_AGENT_NAMES[chat.agent];
  try {
    const terminal = await useWorkspacesStore
      .getState()
      .addTerminal(chat.workspaceId, name, command, 'tab', 'agent');
    const layout = useLayoutStore.getState();
    layout.addTab(chat.workspaceId, terminal.id);
    layout.showTabInFullPane(terminal.id);
    usePaneSurfacesStore.getState().setChatTerminal(chat.chatId, terminal.id);
  } catch (error) {
    useToastStore
      .getState()
      .addToast(`Couldn't open a terminal for this chat: ${ipcErrorMessage(error)}`, 'error', {
        action: {
          label: 'Restart the chat',
          onClick: () => {
            // Only the chat still stopped from this hand-off: not one restarted or handed off
            // since, or closed.
            const current = useAgentChatStore.getState().chats[chat.chatId];
            if (current?.status === 'stopped' && handOffs.get(chat.chatId) === handOff) {
              restartChat(current);
            }
          },
        },
      });
  }
}

const NO_ENTRIES: AgentChatState['entries'] = [];

/** How close to the bottom the transcript counts as following new messages. */
const STICK_TO_BOTTOM_PX = 48;

/** A chat with an agent run through ACP: its transcript, its settings and a prompt box. */
export function AgentChatSurface({
  surfaceId,
  workspace,
  isTabActive,
  header,
  agent,
  chatId,
  sessionId,
}: SurfaceBodyProps & { agent: AgentChatAgentId; chatId: string; sessionId?: string }) {
  const chat = useAgentChatStore((s) => s.chats[chatId]);
  const agentName = AGENT_CHAT_AGENT_NAMES[agent];

  // Starts the chat, or picks up the one main runs already, as after a remount or a move here.
  const startRef = useRef({ workspaceId: workspace.id, agent, sessionId });
  useEffect(() => {
    listenForAgentChatEvents();
    const { workspaceId, agent: chatAgent, sessionId: resumeId } = startRef.current;
    startChat({ chatId, workspaceId, agent: chatAgent, sessionId: resumeId });
  }, [chatId]);

  // The tab's name and the saved layout follow the session.
  const started = !!chat;
  const chatSessionId = chat?.sessionId;
  const title = chat?.title;
  const resumeCommand = agentChatResumeCommand(agent, chatSessionId);
  // Only between turns, and once the session holds a conversation the CLI can resume.
  const canContinueInTerminal =
    !!resumeCommand &&
    chat?.status === 'ready' &&
    chat.entries.some((entry) => entry.type === 'user');
  const [handingOff, setHandingOff] = useState(false);
  const takeBackRef = useRef<(texts: string[]) => void>(() => undefined);
  useEffect(() => {
    if (!started) return;
    usePaneSurfacesStore.getState().setChatSession(surfaceId, { sessionId: chatSessionId, title });
  }, [surfaceId, started, chatSessionId, title]);

  return (
    <>
      {header(
        <>
          <span className="truncate">{chat?.title || agentName}</span>
          <AgentChatBetaBadge />
        </>,
        {
          icon: <ChatCircleDots />,
          titleTooltip: `${agentName} chat`,
          actions: (
            <>
              {canContinueInTerminal && resumeCommand && (
                <IconButton
                  label="Continue in terminal"
                  size="xs"
                  disabled={handingOff}
                  onClick={() => {
                    if (handingOff) return;
                    setHandingOff(true);
                    void continueInTerminal(chat, resumeCommand, takeBackRef.current).finally(() =>
                      setHandingOff(false)
                    );
                  }}
                >
                  <TerminalWindow />
                </IconButton>
              )}
              {chat?.status === 'stopped' && (
                <IconButton label="Restart" size="xs" onClick={() => restartChat(chat)}>
                  <ArrowClockwise />
                </IconButton>
              )}
            </>
          ),
        }
      )}
      <div className="flex min-h-0 flex-1 flex-col" data-agent-chat={agent}>
        <Transcript chatId={chatId} chat={chat} agentName={agentName} />
        <Composer
          chatId={chatId}
          chat={chat}
          agentName={agentName}
          focusOnShow={isTabActive}
          takeBackRef={takeBackRef}
        />
      </div>
    </>
  );
}

function Transcript({
  chatId,
  chat,
  agentName,
}: {
  chatId: string;
  chat: AgentChatState | undefined;
  agentName: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);
  const entries = chat?.entries ?? NO_ENTRIES;
  const rows = useMemo(() => groupChatRows(entries), [entries]);
  const working = chat?.status === 'working';

  const onRespond = useCallback(
    (entryId: string, optionId: string) =>
      void window.api.respondToAgentChatPermission(chatId, entryId, optionId),
    [chatId]
  );
  const onAnswer = useCallback(
    (entryId: string, answers: AgentChatQuestionAnswers | null) =>
      void window.api.answerAgentChatQuestion(chatId, entryId, answers),
    [chatId]
  );

  // New messages scroll into view while the user follows along at the bottom.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && followingRef.current) element.scrollTop = element.scrollHeight;
  }, [entries]);

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto"
      onScroll={(event) => {
        const element = event.currentTarget;
        followingRef.current =
          element.scrollHeight - element.scrollTop - element.clientHeight < STICK_TO_BOTTOM_PX;
      }}
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-3 px-4 py-4">
        {entries.length === 0 && chat?.status !== 'stopped' && (
          <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
            {chat?.status === 'ready' ? (
              <span>Ask {agentName} anything about this workspace.</span>
            ) : (
              <>
                <Spinner size="md" />
                <span>{chat?.statusDetail ?? `Starting ${agentName}…`}</span>
              </>
            )}
          </div>
        )}
        {rows.map((row, index) => (
          <AgentChatRowView
            key={row.type === 'work' ? row.id : row.entry.id}
            row={row}
            live={working && index === rows.length - 1}
            onRespond={onRespond}
            onAnswer={onAnswer}
          />
        ))}
        {working && <WorkingIndicator />}
        {chat?.status === 'stopped' && (
          <div className="flex flex-col items-start gap-2 rounded-md border border-border px-3 py-2 text-xs">
            <span className="whitespace-pre-wrap text-muted-foreground select-text">
              {chat.error ?? `${agentName} stopped.`}
            </span>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => restartChat(chat)}
            >
              <ArrowClockwise className="mr-1.5" />
              Restart
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** How long the agent has been on this turn, counted from when this pane saw it start. */
function WorkingIndicator() {
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - startedAt) / 1000);
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return (
    <div className="flex items-center gap-2 px-1 text-[13px]">
      <span className="text-shimmer">Working</span>
      <span className="text-xs text-muted-foreground tabular-nums">{elapsed}</span>
    </div>
  );
}

/** The slash commands that match what's typed, while the box holds only a command's name. */
function matchingCommands(
  text: string,
  commands: AgentChatState['commands']
): AgentChatState['commands'] {
  const match = /^\/(\S*)$/.exec(text);
  if (!match) return [];
  const query = match[1].toLowerCase();
  const starts = commands.filter(({ name }) => name.toLowerCase().startsWith(query));
  const contains = commands.filter(
    ({ name, description }) =>
      !name.toLowerCase().startsWith(query) &&
      (name.toLowerCase().includes(query) || description.toLowerCase().includes(query))
  );
  return [...starts, ...contains];
}

function Composer({
  chatId,
  chat,
  agentName,
  focusOnShow,
  takeBackRef,
}: {
  chatId: string;
  chat: AgentChatState | undefined;
  agentName: string;
  focusOnShow: boolean;
  /** Set to this box's takeBack, for the header's Continue in terminal. */
  takeBackRef: React.MutableRefObject<(texts: string[]) => void>;
}) {
  const [text, setText] = useState('');
  const [commandIndex, setCommandIndex] = useState(0);
  const [commandMenuClosedFor, setCommandMenuClosedFor] = useState<string | null>(null);
  /** Which earlier message Up brought back, while the user goes through them. */
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const status = chat?.status;
  const draftKey = chat?.sessionId && chatSessionKey(chat.workspaceId, chat.agent, chat.sessionId);
  const entries = chat?.entries ?? NO_ENTRIES;
  // The user's messages, oldest first, a message sent twice in a row once.
  const history = useMemo(
    () =>
      entries
        .flatMap((entry) => (entry.type === 'user' && entry.text.trim() ? [entry.text] : []))
        .filter((message, index, messages) => message !== messages[index - 1]),
    [entries]
  );
  // While the agent works or starts, a message waits in the queue for its turn.
  const canSend = !!chat && status !== 'stopped' && text.trim().length > 0;
  const queued = chat?.queued ?? [];
  const commands = useMemo(
    () => (commandMenuClosedFor === text ? [] : matchingCommands(text, chat?.commands ?? [])),
    [text, chat?.commands, commandMenuClosedFor]
  );
  const activeCommand = commands[Math.min(commandIndex, commands.length - 1)];

  useEffect(() => {
    if (focusOnShow && status === 'ready') textareaRef.current?.focus();
  }, [focusOnShow, status]);

  // What the user left unsent in the session comes back, unless they've started typing.
  useEffect(() => {
    if (!draftKey) return;
    const draft = loadChatDraft(draftKey);
    if (draft) setText((current) => current || draft);
  }, [draftKey]);
  // An earlier message brought back isn't a draft of its own.
  useEffect(() => {
    if (draftKey && historyIndex === null) saveChatDraft(draftKey, text);
  }, [draftKey, text, historyIndex]);

  // The box grows with its text, up to a third of the pane.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [text]);

  const changeText = (value: string) => {
    setText(value);
    setCommandIndex(0);
    setHistoryIndex(null);
  };

  /** Puts the earlier message at `index` in the box, or empties it past the latest. */
  const recall = (index: number | null) => {
    // The history can get shorter while browsing, as when a restarted chat's session didn't load.
    const recalled = index === null ? '' : (history[index] ?? '');
    setHistoryIndex(index === null || index >= history.length ? null : index);
    setText(recalled);
    // Up and Down go on through the messages, not the commands a recalled one would list.
    setCommandMenuClosedFor(recalled);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      textarea?.setSelectionRange(recalled.length, recalled.length);
    });
  };

  /** Puts messages back in the box, after what's there, for the user to send again. */
  const takeBack = (texts: string[]) => {
    if (texts.length === 0) return;
    // What's in the box is now the user's own text, not an earlier message brought back.
    setHistoryIndex(null);
    setText((current) => [current, ...texts].filter((part) => part.trim()).join('\n\n'));
    textareaRef.current?.focus();
  };
  takeBackRef.current = takeBack;

  /**
   * Up in an empty box brings back the last message, and goes on to earlier ones; Down comes back,
   * to an empty box past the latest. A draft is never replaced. Returns whether it took the key.
   */
  const browseHistory = (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
    if (event.key === 'ArrowUp' && history.length > 0 && (historyIndex !== null || text === '')) {
      event.preventDefault();
      const from = Math.min(historyIndex ?? history.length, history.length);
      recall(Math.max(0, from - 1));
      return true;
    }
    if (event.key === 'ArrowDown' && historyIndex !== null) {
      event.preventDefault();
      recall(historyIndex >= history.length - 1 ? null : historyIndex + 1);
      return true;
    }
    return false;
  };

  const send = () => {
    if (!canSend) return;
    void window.api.promptAgentChat(chatId, text);
    setText('');
    setHistoryIndex(null);
  };

  const pickCommand = (name: string) => {
    setText(`/${name} `);
    textareaRef.current?.focus();
  };

  return (
    <div className="border-t border-border px-3 pt-2 pb-2">
      <div className="mx-auto flex max-w-3xl flex-col gap-1.5">
        {queued.length > 0 && (
          <ul className="flex flex-col gap-1" aria-label="Queued messages">
            {queued.map((message) => (
              <li
                key={message.id}
                data-queued-message
                className="group/queued flex items-center gap-2 rounded-md border border-dashed border-border px-2.5 py-1 text-xs"
              >
                <span className="shrink-0 text-muted-foreground">Queued</span>
                <span className="min-w-0 flex-1 truncate" title={message.text}>
                  {message.text}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs"
                  title={
                    status === 'working'
                      ? `Stop ${agentName}'s turn and send this now`
                      : 'Send this next'
                  }
                  onClick={() => void window.api.sendQueuedAgentChatMessageNow(chatId, message.id)}
                >
                  Send now
                </Button>
                <IconButton
                  label="Edit"
                  size="xs"
                  onClick={() =>
                    void window.api
                      .unqueueAgentChatMessage(chatId, message.id)
                      .then((back) => back !== null && takeBack([back]))
                  }
                >
                  <PencilSimple />
                </IconButton>
                <IconButton
                  label="Remove"
                  size="xs"
                  onClick={() => void window.api.unqueueAgentChatMessage(chatId, message.id)}
                >
                  <X />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <div className="relative">
          {commands.length > 0 && (
            <div
              role="listbox"
              aria-label="Commands"
              className="absolute right-0 bottom-full left-0 z-20 mb-1 max-h-64 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-md"
            >
              {commands.map((command) => (
                <div
                  key={command.name}
                  role="option"
                  aria-selected={command === activeCommand}
                  className={cn(
                    'flex cursor-pointer items-baseline gap-2 rounded-md px-2 py-1 text-xs',
                    command === activeCommand && 'bg-accent text-accent-foreground'
                  )}
                  ref={(element) => {
                    if (command === activeCommand) element?.scrollIntoView({ block: 'nearest' });
                  }}
                  // Keeps the focus in the box.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickCommand(command.name)}
                >
                  <span className="shrink-0 font-mono">/{command.name}</span>
                  <span className="min-w-0 truncate text-muted-foreground">
                    {command.description}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2 rounded-lg border border-input bg-card px-2.5 py-1.5 focus-within:border-ring/70">
            <textarea
              ref={textareaRef}
              rows={1}
              value={text}
              aria-label={`Message ${agentName}`}
              placeholder={
                status === 'stopped'
                  ? `${agentName} stopped`
                  : status === 'working'
                    ? `Queue a message for ${agentName}`
                    : `Message ${agentName}${chat?.commands.length ? ' — / for commands' : ''}`
              }
              disabled={status === 'stopped'}
              className="max-h-[33vh] min-h-6 flex-1 resize-none bg-transparent py-0.5 text-sm outline-hidden placeholder:text-muted-foreground"
              onChange={(event) => changeText(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (activeCommand) {
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    const step = event.key === 'ArrowDown' ? 1 : -1;
                    const index = commands.indexOf(activeCommand);
                    setCommandIndex((index + step + commands.length) % commands.length);
                    return;
                  }
                  if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                    event.preventDefault();
                    pickCommand(activeCommand.name);
                    return;
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setCommandMenuClosedFor(text);
                    return;
                  }
                }
                if (browseHistory(event)) return;
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  send();
                }
              }}
            />
            {status === 'working' && (
              <IconButton
                label={queued.length > 0 ? 'Stop, and take back the queued messages' : 'Stop'}
                size="xs"
                variant="secondary"
                onClick={() => void window.api.cancelAgentChat(chatId).then(takeBack)}
              >
                <Stop weight="fill" />
              </IconButton>
            )}
            {(status !== 'working' || text.trim().length > 0) && (
              <IconButton
                label={status === 'ready' ? 'Send' : 'Queue'}
                size="xs"
                variant="default"
                disabled={!canSend}
                onClick={send}
              >
                <ArrowUp weight="bold" />
              </IconButton>
            )}
          </div>
        </div>
        {chat && chat.configOptions.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {chat.configOptions.map((option) => (
              <ConfigOptionSelect
                key={option.id}
                chatId={chatId}
                option={option}
                disabled={status !== 'ready'}
              />
            ))}
            {chat.usage && chat.usage.size > 0 && (
              <span
                className="ml-auto text-[11px] text-muted-foreground tabular-nums"
                title={`${chat.usage.used.toLocaleString()} of ${chat.usage.size.toLocaleString()} tokens of context used`}
              >
                {formatTokens(chat.usage.used)} / {formatTokens(chat.usage.size)}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ConfigOptionSelect({
  chatId,
  option,
  disabled,
}: {
  chatId: string;
  option: AgentChatConfigOption;
  disabled: boolean;
}) {
  if (option.options.length < 2) return null;
  // A model or a mode says what it is; "Off" or "Medium" needs its setting's name.
  const namesItself = option.category === 'model' || option.category === 'mode';
  return (
    <select
      aria-label={option.name}
      title={option.name}
      value={option.currentValue}
      disabled={disabled}
      className={cn(
        'h-6 max-w-44 truncate rounded-md bg-transparent px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60'
      )}
      onChange={(event) =>
        void window.api.setAgentChatConfigOption(chatId, option.id, event.target.value)
      }
    >
      {option.options.map((choice) => (
        <option key={choice.value} value={choice.value} title={choice.description}>
          {namesItself ? choice.name : `${option.name}: ${choice.name}`}
        </option>
      ))}
    </select>
  );
}
