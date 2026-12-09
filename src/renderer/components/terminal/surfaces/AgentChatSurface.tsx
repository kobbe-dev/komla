import { ArrowClockwise, ArrowUp, ChatCircleDots, Stop } from '@phosphor-icons/react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Spinner } from '@/components/ui/spinner';
import { ipcErrorMessage } from '@/lib/ipc-error-message';
import { cn } from '@/lib/utils';
import { listenForAgentChatEvents, useAgentChatStore } from '@/stores/agent-chat.store';
import { usePaneSurfacesStore } from '@/stores/pane-surfaces.store';

import { formatTokens } from '../../../../shared/lib/format-tokens';
import { AGENT_CHAT_AGENT_NAMES } from '../../../../shared/types/agent-chat';

import { AgentChatBetaBadge } from './agent-chat/AgentChatBetaBadge';
import { AgentChatRowView } from './agent-chat/AgentChatEntries';
import { groupChatRows } from './agent-chat/chat-rows';

import type { SurfaceBodyProps } from './surface-props';
import type {
  AgentChatAgentId,
  AgentChatConfigOption,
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
  // One that never started in main starts now.
  void window.api.restartAgentChat(chatId).then(
    (state) => (state ? setChat(state) : startChat(request)),
    (error: unknown) => setChat(stoppedChat(request, error))
  );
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
          actions:
            chat?.status === 'stopped' ? (
              <IconButton label="Restart" size="xs" onClick={() => restartChat(chat)}>
                <ArrowClockwise />
              </IconButton>
            ) : undefined,
        }
      )}
      <div className="flex min-h-0 flex-1 flex-col" data-agent-chat={agent}>
        <Transcript chatId={chatId} chat={chat} agentName={agentName} />
        <Composer chatId={chatId} chat={chat} agentName={agentName} focusOnShow={isTabActive} />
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

function Composer({
  chatId,
  chat,
  agentName,
  focusOnShow,
}: {
  chatId: string;
  chat: AgentChatState | undefined;
  agentName: string;
  focusOnShow: boolean;
}) {
  const [text, setText] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const status = chat?.status;
  const canSend = status === 'ready' && text.trim().length > 0;

  useEffect(() => {
    if (focusOnShow && status === 'ready') textareaRef.current?.focus();
  }, [focusOnShow, status]);

  // The box grows with its text, up to a third of the pane.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [text]);

  const send = () => {
    if (!canSend) return;
    void window.api.promptAgentChat(chatId, text);
    setText('');
  };

  return (
    <div className="border-t border-border px-3 pt-2 pb-2">
      <div className="mx-auto flex max-w-3xl flex-col gap-1.5">
        <div className="flex items-end gap-2 rounded-lg border border-input bg-card px-2.5 py-1.5 focus-within:border-ring/70">
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            aria-label={`Message ${agentName}`}
            placeholder={status === 'stopped' ? `${agentName} stopped` : `Message ${agentName}`}
            disabled={status === 'stopped'}
            className="max-h-[33vh] min-h-6 flex-1 resize-none bg-transparent py-0.5 text-sm outline-hidden placeholder:text-muted-foreground"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send();
              }
            }}
          />
          {status === 'working' ? (
            <IconButton
              label="Stop"
              size="xs"
              variant="secondary"
              onClick={() => void window.api.cancelAgentChat(chatId)}
            >
              <Stop weight="fill" />
            </IconButton>
          ) : (
            <IconButton label="Send" size="xs" variant="default" disabled={!canSend} onClick={send}>
              <ArrowUp weight="bold" />
            </IconButton>
          )}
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
