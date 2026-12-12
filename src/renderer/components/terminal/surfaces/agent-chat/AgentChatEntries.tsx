import {
  ArrowsClockwise,
  Brain,
  CaretRight,
  CheckCircle,
  Circle,
  CircleDashed,
  FileText,
  Globe,
  ListChecks,
  MagnifyingGlass,
  PencilSimple,
  ShieldCheck,
  ShieldSlash,
  ShieldWarning,
  Terminal as TerminalIcon,
  Trash,
  Wrench,
} from '@phosphor-icons/react';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import React, { memo, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { openLinkInBrowser } from '@/components/workspaces/file-viewer/MarkdownPreview';
import { cn } from '@/lib/utils';

import { diffLines, withContext } from '../../../../../shared/lib/line-diff';

import {
  addDiffStats,
  diffStats,
  summarizeWork,
  type ChatRow,
  type DiffStats,
  type WorkEntry,
} from './chat-rows';
import { QuestionCard } from './QuestionCard';

import type {
  AgentChatEntry,
  AgentChatQuestionAnswers,
  AgentChatToolContent,
} from '../../../../../shared/types/agent-chat';

type EntryOf<T extends AgentChatEntry['type']> = Extract<AgentChatEntry, { type: T }>;

/**
 * One row of the transcript. `live` is set on the last row while the agent works, so what it is
 * doing right now shows as under way.
 */
export const AgentChatRowView = memo(function AgentChatRowView({
  row,
  live,
  onRespond,
  onAnswer,
}: {
  row: ChatRow;
  live: boolean;
  onRespond: (entryId: string, optionId: string) => void;
  onAnswer: (entryId: string, answers: AgentChatQuestionAnswers | null) => void;
}) {
  if (row.type === 'work') return <WorkGroup entries={row.entries} live={live} />;
  const { entry } = row;
  switch (entry.type) {
    case 'user':
      return (
        <div className="ml-12 max-w-[85%] self-end rounded-2xl bg-muted px-3.5 py-2 text-sm whitespace-pre-wrap select-text">
          {entry.text}
        </div>
      );
    case 'agent':
      return <ChatMarkdown text={entry.text} />;
    case 'plan':
      return <PlanView entry={entry} />;
    case 'permission':
      return <PermissionView entry={entry} onRespond={onRespond} />;
    case 'question':
      return <QuestionCard entry={entry} onAnswer={onAnswer} />;
    case 'notice':
      return (
        <div
          className={cn(
            'rounded-lg border px-3 py-2 text-xs whitespace-pre-wrap select-text',
            entry.tone === 'error'
              ? 'border-destructive/40 bg-destructive/10 text-destructive'
              : 'border-border text-muted-foreground'
          )}
        >
          {entry.text}
        </div>
      );
  }
});

function ChatMarkdown({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(
    () =>
      DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: false }), {
        FORBID_TAGS: ['form', 'style'],
      }),
    [text]
  );
  useEffect(() => {
    const element = ref.current;
    element?.addEventListener('click', openLinkInBrowser);
    return () => element?.removeEventListener('click', openLinkInBrowser);
  }, []);
  return (
    <div
      ref={ref}
      className="markdown-preview min-w-0 text-sm select-text"
      // Sanitized above.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/**
 * A run of tool calls and thinking. While the agent works on it, each step shows; once it has
 * moved on, a run of several folds into one line saying what it did.
 */
function WorkGroup({ entries, live }: { entries: WorkEntry[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const folded = !live && entries.length >= 2;
  const stats = useMemo(
    () =>
      folded
        ? addDiffStats(
            entries.map((entry) => (entry.type === 'tool' ? diffStats(entry.content) : null))
          )
        : null,
    [entries, folded]
  );
  if (!folded) return <WorkRows entries={entries} live={live} />;
  return (
    <div className="flex flex-col">
      <WorkLine
        icon={<ListChecks />}
        label={summarizeWork(entries)}
        trailing={stats && <DiffStatsView stats={stats} />}
        open={open}
        onToggle={() => setOpen(!open)}
      />
      {open && (
        <div className="ml-2 border-l border-border pl-2.5">
          <WorkRows entries={entries} live={false} />
        </div>
      )}
    </div>
  );
}

function WorkRows({ entries, live }: { entries: WorkEntry[]; live: boolean }) {
  return (
    <div className="flex flex-col">
      {entries.map((entry, index) => {
        const active = live && index === entries.length - 1;
        return entry.type === 'tool' ? (
          <ToolRow key={entry.id} entry={entry} live={live} />
        ) : (
          <ThoughtRow key={entry.id} entry={entry} active={active} />
        );
      })}
    </div>
  );
}

/** A line of the work log: an icon, what happened, and details that open below it. */
function WorkLine({
  icon,
  label,
  trailing,
  open,
  onToggle,
  children,
}: {
  icon: React.ReactNode;
  label: React.ReactNode;
  trailing?: React.ReactNode;
  open?: boolean;
  onToggle?: () => void;
  children?: React.ReactNode;
}) {
  const line = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground group-hover/line:text-foreground">
        {label}
      </span>
      {trailing}
      {onToggle && (
        <CaretRight
          className={cn(
            'size-3 shrink-0 text-muted-foreground opacity-0 transition group-hover/line:opacity-100',
            open && 'rotate-90 opacity-100'
          )}
        />
      )}
    </>
  );
  const lineClass =
    'group/line flex min-h-6 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left text-[13px]';
  return (
    <div className="flex min-w-0 flex-col">
      {onToggle ? (
        <button
          type="button"
          className={cn(lineClass, 'hover:bg-accent/40')}
          aria-expanded={open}
          onClick={onToggle}
        >
          {line}
        </button>
      ) : (
        <div className={lineClass}>{line}</div>
      )}
      {open && children && <div className="mt-1 mb-2 ml-7">{children}</div>}
    </div>
  );
}

const TOOL_ICONS: Record<string, React.ElementType> = {
  read: FileText,
  edit: PencilSimple,
  delete: Trash,
  move: ArrowsClockwise,
  search: MagnifyingGlass,
  execute: TerminalIcon,
  fetch: Globe,
};

/** A tool's title, without the backticks some agents put around a command. */
function toolLabel(entry: EntryOf<'tool'>): React.ReactNode {
  const title = entry.title.replace(/^`([^`]*)`$/, '$1');
  return entry.kind === 'execute' ? <span className="font-mono text-xs">{title}</span> : title;
}

function ToolRow({ entry, live }: { entry: EntryOf<'tool'>; live: boolean }) {
  const [open, setOpen] = useState(false);
  const stats = useMemo(() => diffStats(entry.content), [entry.content]);
  const Icon = TOOL_ICONS[entry.kind] ?? Wrench;
  // A call the agent left unfinished, as when a turn is stopped, doesn't spin on.
  const running = live && (entry.status === 'pending' || entry.status === 'in_progress');
  const failed = entry.status === 'failed';
  return (
    <WorkLine
      icon={
        running ? (
          <Spinner size="xs" />
        ) : (
          <Icon className={cn(failed && 'text-destructive')} weight={failed ? 'bold' : 'regular'} />
        )
      }
      label={
        <span className={cn(running && 'text-shimmer')} title={entry.title}>
          {toolLabel(entry)}
        </span>
      }
      trailing={
        <>
          {failed && <span className="shrink-0 text-xs text-destructive">Failed</span>}
          {stats && <DiffStatsView stats={stats} />}
        </>
      }
      open={open}
      onToggle={entry.content.length > 0 ? () => setOpen(!open) : undefined}
    >
      <div className="flex flex-col gap-2">
        {entry.content.map((content, index) => (
          <ToolContentView key={index} content={content} />
        ))}
      </div>
    </WorkLine>
  );
}

function ThoughtRow({ entry, active }: { entry: EntryOf<'thought'>; active: boolean }) {
  const [open, setOpen] = useState(false);
  const preview = entry.text.trim().split('\n')[0]?.replace(/\*\*/g, '');
  return (
    <WorkLine
      icon={<Brain />}
      label={
        active ? (
          <span className="text-shimmer">Thinking</span>
        ) : (
          <>
            Thought
            {preview && <span className="ml-2 text-muted-foreground/70">{preview}</span>}
          </>
        )
      }
      open={open}
      onToggle={() => setOpen(!open)}
    >
      <div className="text-xs whitespace-pre-wrap text-muted-foreground select-text">
        {entry.text.trim()}
      </div>
    </WorkLine>
  );
}

function DiffStatsView({ stats }: { stats: DiffStats }) {
  return (
    <span className="flex shrink-0 gap-1 font-mono text-[11px] tabular-nums">
      {stats.added > 0 && <span className="text-success">+{stats.added}</span>}
      {stats.removed > 0 && <span className="text-destructive">−{stats.removed}</span>}
    </span>
  );
}

function ToolContentView({ content }: { content: AgentChatToolContent }) {
  if (content.type === 'text') {
    return (
      <pre className="max-h-72 overflow-auto rounded-md bg-muted/50 px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted-foreground select-text">
        {content.text}
      </pre>
    );
  }
  return <DiffView path={content.path} oldText={content.oldText} newText={content.newText} />;
}

function DiffView({
  path,
  oldText,
  newText,
}: {
  path: string;
  oldText: string | null;
  newText: string;
}) {
  const lines = useMemo(() => withContext(diffLines(oldText, newText)), [oldText, newText]);
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <div className="truncate border-b border-border bg-muted/50 px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
        {path}
      </div>
      <div className="max-h-80 overflow-auto py-1 font-mono text-[11px] leading-relaxed select-text">
        {lines.map((line, index) =>
          line === null ? (
            <div key={index} className="px-2.5 text-muted-foreground/60 select-none">
              ⋯
            </div>
          ) : (
            <div
              key={index}
              className={cn(
                'flex px-2.5 whitespace-pre',
                line.type === 'added' && 'bg-success/10',
                line.type === 'removed' && 'bg-destructive/10'
              )}
            >
              <span
                className={cn(
                  'mr-2.5 w-2 shrink-0 select-none',
                  line.type === 'added' && 'text-success',
                  line.type === 'removed' && 'text-destructive'
                )}
              >
                {line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ''}
              </span>
              <span className={cn(line.type === 'same' && 'text-muted-foreground')}>
                {line.text}
              </span>
            </div>
          )
        )}
      </div>
    </div>
  );
}

function PlanView({ entry }: { entry: EntryOf<'plan'> }) {
  const done = entry.entries.filter((step) => step.status === 'completed').length;
  return (
    <div className="rounded-lg border border-border px-3 py-2.5 text-[13px]">
      <div className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <ListChecks className="size-3.5" />
        <span className="font-medium">Plan</span>
        <span className="ml-auto tabular-nums">
          {done} of {entry.entries.length} done
        </span>
      </div>
      <ul className="flex flex-col gap-1">
        {entry.entries.map((step, index) => (
          <li key={index} className="flex items-start gap-2">
            {step.status === 'completed' ? (
              <CheckCircle weight="fill" className="mt-0.5 size-3.5 shrink-0 text-success" />
            ) : step.status === 'in_progress' ? (
              <CircleDashed className="mt-0.5 size-3.5 shrink-0 text-primary" />
            ) : (
              <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span
              className={cn(step.status === 'completed' && 'text-muted-foreground line-through')}
            >
              {step.content}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PermissionView({
  entry,
  onRespond,
}: {
  entry: EntryOf<'permission'>;
  onRespond: (entryId: string, optionId: string) => void;
}) {
  if (entry.outcome) {
    const chosen = entry.options.find((option) => option.optionId === entry.outcome);
    const allowed = chosen?.kind.startsWith('allow');
    return (
      <WorkLine
        icon={allowed ? <ShieldCheck /> : <ShieldSlash />}
        label={`${chosen ? chosen.name : 'Cancelled'}: ${entry.title}`}
      />
    );
  }
  return (
    <div
      className="rounded-lg border border-warning/40 bg-warning/5 px-3 py-2.5"
      role="group"
      aria-label="Permission request"
    >
      <div className="mb-2.5 flex items-start gap-2 text-[13px]">
        <ShieldWarning className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">Allow this?</div>
          <div className="font-medium break-words">{entry.title}</div>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5 pl-6">
        {entry.options.map((option) => (
          <Button
            key={option.optionId}
            size="sm"
            variant={
              option.kind === 'allow_once'
                ? 'default'
                : option.kind.startsWith('allow')
                  ? 'outline'
                  : 'ghost'
            }
            className="h-7 text-xs"
            onClick={() => onRespond(entry.id, option.optionId)}
          >
            {option.name}
          </Button>
        ))}
      </div>
    </div>
  );
}
