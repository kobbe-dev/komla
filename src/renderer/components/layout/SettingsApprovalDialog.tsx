import { ArrowRight, ShieldCheck, TerminalWindow } from '@phosphor-icons/react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { agentName } from '@/components/workspaces/AgentDetails';
import { longestCommonSubsequence } from '@/lib/longest-common-subsequence';
import { openWorkspace } from '@/lib/open-workspace';
import { endAppearancePreview, previewAppearance } from '@/lib/theme-palette';
import { cn } from '@/lib/utils';
import { useWindowStore } from '@/stores/window.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';

import { getWorkspaceDisplayTitle } from '../../../shared/lib/workspace-title';

import type { BadgeTone } from '@/components/ui/badge';
import type {
  SettingsApprovalDecision,
  SettingsApprovalPrompt,
  Terminal,
  Workspace,
} from '@/types';

const operationLabels = {
  add: 'Add',
  edit: 'Edit',
  delete: 'Delete',
  change: 'Change',
  send: 'Send',
  start: 'Start',
  move: 'Move',
} as const;

const operationTones: Record<keyof typeof operationLabels, BadgeTone> = {
  add: 'success',
  edit: 'info',
  delete: 'error',
  change: 'info',
  send: 'info',
  start: 'info',
  move: 'info',
};

/** What a prompt calls itself and its buttons: settings changes, or a message into a terminal. */
function promptCopy(prompt: SettingsApprovalPrompt) {
  if (prompt.resource === 'host-launch') {
    return {
      waiting: 'Workspace waiting',
      title: 'Allow this workspace?',
      confirm: 'Start workspace',
      confirming: 'Starting…',
    };
  }
  if (prompt.resource === 'launch-mode') {
    const isTab = prompt.changes[0]?.kind === 'agent-tab-launch';
    return {
      waiting: isTab ? 'Agent tab waiting' : 'Workspace waiting',
      title: 'Allow this launch mode?',
      confirm: isTab ? 'Start tab' : 'Start workspace',
      confirming: 'Starting…',
    };
  }
  if (prompt.resource === 'host-move') {
    return {
      waiting: 'Workspace move waiting',
      title: 'Allow this move?',
      confirm: 'Move workspace',
      confirming: 'Moving…',
    };
  }
  return prompt.resource === 'terminal-send'
    ? {
        waiting: 'Message waiting',
        title: 'Allow this message?',
        confirm: 'Send message',
        confirming: 'Sending…',
      }
    : {
        waiting: 'Settings changes waiting',
        title: 'Review settings changes',
        confirm: 'Apply changes',
        confirming: 'Applying…',
      };
}

const MAX_VISIBLE_CHANGES = 12;

const codeBlockClassName =
  'max-h-36 overflow-auto rounded-lg border border-border/60 bg-background/90 font-mono text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-foreground shadow-inner';

const diffBlockClassName =
  'max-h-60 overflow-auto rounded-lg border border-border/60 bg-background/90 py-1 font-mono text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-foreground shadow-inner';

const MONO_DETAIL_LABELS = new Set(['Arguments', 'Branch', 'Command', 'Path']);

const DIFF_CONTEXT_LINES = 2;
const MIN_COLLAPSED_LINES = 2;
/** Cap the O(N*M) LCS DP table so huge agent-supplied prompts/scripts cannot freeze or OOM the renderer. */
const MAX_LCS_CELLS = 250_000;

type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string };
type DiffSpan = { start: number; end: number };

function splitDiffLines(text: string): string[] {
  return text === '' ? [] : text.split(/\r?\n/);
}

/** Lines both versions keep, in order, with the ones only one of them has between. */
function diffLines(before: string[], after: string[]): DiffLine[] {
  let prefix = 0;
  const maxPrefix = Math.min(before.length, after.length);
  while (prefix < maxPrefix && before[prefix] === after[prefix]) prefix++;

  let suffix = 0;
  const maxSuffix = Math.min(before.length - prefix, after.length - prefix);
  while (
    suffix < maxSuffix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }

  const lines: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) lines.push({ kind: 'same', text: before[i] });

  const midBefore = before.slice(prefix, before.length - suffix);
  const midAfter = after.slice(prefix, after.length - suffix);
  if (midBefore.length * midAfter.length > MAX_LCS_CELLS) {
    for (const text of midBefore) lines.push({ kind: 'removed', text });
    for (const text of midAfter) lines.push({ kind: 'added', text });
  } else {
    let i = 0;
    let j = 0;
    for (const [keptI, keptJ] of longestCommonSubsequence(midBefore, midAfter)) {
      while (i < keptI) lines.push({ kind: 'removed', text: midBefore[i++] });
      while (j < keptJ) lines.push({ kind: 'added', text: midAfter[j++] });
      lines.push({ kind: 'same', text: midBefore[i++] });
      j++;
    }
    while (i < midBefore.length) lines.push({ kind: 'removed', text: midBefore[i++] });
    while (j < midAfter.length) lines.push({ kind: 'added', text: midAfter[j++] });
  }

  for (let i = before.length - suffix; i < before.length; i++) {
    lines.push({ kind: 'same', text: before[i] });
  }
  return lines;
}

const isWordBoundary = (text: string, index: number) =>
  index === 0 || index === text.length || /\s/.test(text[index - 1]) || /\s/.test(text[index]);

/** Where two versions of a line start and stop differing, at whole words. */
function changedSpan(before: string, after: string): DiffSpan {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  while (start > 0 && !(isWordBoundary(before, start) && isWordBoundary(after, start))) start--;
  let end = 0;
  while (end < shorter - start && before.at(-end - 1) === after.at(-end - 1)) end++;
  while (
    end > 0 &&
    !(isWordBoundary(before, before.length - end) && isWordBoundary(after, after.length - end))
  )
    end--;
  return { start, end };
}

/** Word-level highlight spans for each single line replaced in place. */
function lineChangedSpans(lines: DiffLine[]): Map<number, DiffSpan> {
  const spans = new Map<number, DiffSpan>();
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].kind !== 'removed' || lines[i + 1].kind !== 'added') continue;
    if (i > 0 && lines[i - 1].kind !== 'same') continue;
    if (i + 2 < lines.length && lines[i + 2].kind !== 'same') continue;
    const changed = changedSpan(lines[i].text, lines[i + 1].text);
    // A line that changes as a whole has nothing to single out.
    const kept =
      lines[i].text.slice(0, changed.start) +
      lines[i].text.slice(lines[i].text.length - changed.end);
    if (kept.trim()) {
      spans.set(i, changed);
      spans.set(i + 1, changed);
    }
  }
  return spans;
}

type DiffEntry =
  | { kind: 'line'; index: number; line: DiffLine }
  | { kind: 'collapsed'; start: number; end: number };

/** Collapses long unchanged runs far from any edit so the changed lines stay in view. */
function collapseDiffLines(lines: DiffLine[], expandedStarts: ReadonlySet<number>): DiffEntry[] {
  const changedIndices: number[] = [];
  lines.forEach((line, index) => {
    if (line.kind !== 'same') changedIndices.push(index);
  });
  if (changedIndices.length === 0) {
    return lines.map((line, index) => ({ kind: 'line', index, line }));
  }

  const visible = Array.from({ length: lines.length }, () => false);
  for (const index of changedIndices) {
    const from = Math.max(0, index - DIFF_CONTEXT_LINES);
    const to = Math.min(lines.length - 1, index + DIFF_CONTEXT_LINES);
    for (let i = from; i <= to; i++) visible[i] = true;
  }

  const entries: DiffEntry[] = [];
  let i = 0;
  while (i < lines.length) {
    if (visible[i]) {
      entries.push({ kind: 'line', index: i, line: lines[i] });
      i++;
      continue;
    }
    const start = i;
    while (i < lines.length && !visible[i]) i++;
    const end = i;
    if (end - start < MIN_COLLAPSED_LINES || expandedStarts.has(start)) {
      for (let j = start; j < end; j++) {
        entries.push({ kind: 'line', index: j, line: lines[j] });
      }
    } else {
      entries.push({ kind: 'collapsed', start, end });
    }
  }
  return entries;
}

function DiffLineText({ text, span }: { text: string; span?: DiffSpan }) {
  if (!span) return text;
  // The spaces around the changed words stay unmarked.
  const changed = text.slice(span.start, text.length - span.end);
  const middle = changed.trim();
  if (!middle) return text;
  const start = span.start + changed.indexOf(middle);
  const end = start + middle.length;
  return (
    <>
      {text.slice(0, start)}
      <mark className="rounded-sm bg-current/20 px-0.5 text-inherit [unicode-bidi:isolate]">
        {middle}
      </mark>
      {text.slice(end)}
    </>
  );
}

function LabeledContent({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <figure aria-labelledby={labelId} className="mt-2">
      <figcaption id={labelId} className="text-xs text-muted-foreground">
        {label}
      </figcaption>
      {children}
    </figure>
  );
}

/** One block with what an edit removes and adds, instead of the old and new versions in full. */
function ContentDiff({
  label,
  ariaLabel,
  before,
  after,
}: {
  label?: string;
  ariaLabel?: string;
  before: string;
  after: string;
}) {
  const [expandedStarts, setExpandedStarts] = useState<Set<number>>(() => new Set());
  const { lines, spans } = useMemo(() => {
    const computedLines = diffLines(splitDiffLines(before), splitDiffLines(after));
    return { lines: computedLines, spans: lineChangedSpans(computedLines) };
  }, [before, after]);
  const entries = collapseDiffLines(lines, expandedStarts);

  const body = (
    <div className={cn(label ? 'mt-1.5' : 'mt-3', diffBlockClassName)}>
      {entries.map((entry) => {
        if (entry.kind === 'collapsed') {
          const count = entry.end - entry.start;
          return (
            <button
              key={`collapsed:${entry.start}`}
              type="button"
              onClick={() => setExpandedStarts((current) => new Set(current).add(entry.start))}
              className="flex w-full items-center border-y border-border/40 bg-muted/35 py-0.5 text-left font-sans text-[11px] text-muted-foreground transition-colors hover:bg-muted/65 hover:text-foreground"
            >
              <span aria-hidden="true" className="w-5 shrink-0 text-center font-mono select-none">
                ⋯
              </span>
              <span className="pr-2.5">
                {count} unchanged {count === 1 ? 'line' : 'lines'}
              </span>
            </button>
          );
        }

        const { line, index } = entry;
        const sign = line.kind === 'removed' ? '−' : line.kind === 'added' ? '+' : ' ';
        const span = line.kind === 'same' ? undefined : spans.get(index);
        const content = (
          <>
            <span aria-hidden="true" className="w-5 shrink-0 text-center select-none">
              {sign}
            </span>
            <span className="min-w-0 pr-2.5">
              <DiffLineText text={line.text} span={span} />
            </span>
          </>
        );
        const key = `${line.kind}:${index}`;
        if (line.kind === 'removed') {
          return (
            <del
              key={key}
              className="flex bg-error/10 py-0.5 text-error no-underline [unicode-bidi:isolate]"
            >
              {content}
            </del>
          );
        }
        if (line.kind === 'added') {
          return (
            <ins
              key={key}
              className="flex bg-success/10 py-0.5 text-success no-underline [unicode-bidi:isolate]"
            >
              {content}
            </ins>
          );
        }
        return (
          <div key={key} className="flex py-0.5 text-muted-foreground">
            {content}
          </div>
        );
      })}
    </div>
  );

  if (label) {
    return <LabeledContent label={label}>{body}</LabeledContent>;
  }
  return <figure aria-label={ariaLabel ?? 'Content'}>{body}</figure>;
}

/** The workspace a prompt came from, while it's open, and its terminal while that's open too. */
function usePromptSource(
  prompt: SettingsApprovalPrompt | undefined
): { workspace: Workspace; terminal?: Terminal } | undefined {
  const workspaceId = prompt?.source?.workspaceId;
  const workspace = useWorkspacesStore((state) =>
    workspaceId ? state.workspaces.find((candidate) => candidate.id === workspaceId) : undefined
  );
  // Opening one in the Trash would restore it, which looking at where a request came from shouldn't.
  if (workspace?.status !== 'active') return undefined;
  const terminalId = prompt?.source?.terminalId;
  const terminal = terminalId
    ? workspace.terminals.find((candidate) => candidate.id === terminalId)
    : undefined;
  return { workspace, terminal };
}

/** The workspace and terminal, named as on the workspace's card. */
function SourceName({ workspace, terminal }: { workspace: Workspace; terminal?: Terminal }) {
  const terminalName = terminal && agentName({ workspace, terminal });
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <TerminalWindow aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="truncate font-medium text-foreground">
        {getWorkspaceDisplayTitle(workspace)}
      </span>
      {terminalName && (
        <>
          <span aria-hidden="true">·</span>
          <span className="truncate">{terminalName}</span>
        </>
      )}
    </span>
  );
}

/** Keeps toasts, which share the card's corner, stacked above it while it shows. */
function useToastsAbove(card: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const root = document.documentElement;
    const update = () =>
      root.style.setProperty(
        '--toast-inset',
        `calc(${element.offsetHeight}px + 0.5rem + var(--window-banner-inset, 0px))`
      );
    update();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--toast-inset');
    };
  }, [card]);
}

const waitingCardOverlay = 'settings-approval';
const waitingCardSelector = `[data-native-overlay="${waitingCardOverlay}"]`;

/** What stays on screen while the user looks around Komla before deciding. */
function WaitingCard({
  prompt,
  source,
  submitting,
  reviewRef,
  onShowSource,
  onReview,
  onCancel,
}: {
  prompt: SettingsApprovalPrompt;
  source: ReturnType<typeof usePromptSource>;
  submitting: SettingsApprovalDecision | null;
  reviewRef: RefObject<HTMLButtonElement | null>;
  onShowSource: () => void;
  onReview: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const cardRef = useRef<HTMLElement>(null);
  useToastsAbove(cardRef);
  return (
    <section
      ref={cardRef}
      aria-labelledby={titleId}
      // A browser preview under the card steps aside for it, as for a dialog.
      data-native-overlay={waitingCardOverlay}
      className="floating-surface fixed right-4 bottom-[calc(1rem_+_var(--status-bar-height,0px)_+_var(--window-banner-inset,0px))] z-50 w-80 rounded-[calc(var(--radius)+2px)] border p-3 shadow-xl animate-in fade-in-0"
    >
      <div className="flex items-start gap-2.5">
        <div className="rounded-md bg-primary/10 p-1.5 text-primary">
          <ShieldCheck className="size-4" weight="duotone" />
        </div>
        <div className="min-w-0 flex-1 space-y-0.5 text-xs text-muted-foreground">
          <h2 id={titleId} className="text-sm font-semibold text-foreground">
            {promptCopy(prompt).waiting}
          </h2>
          <p className="truncate">
            {prompt.target}
            {prompt.preview && ' · previewing'}
          </p>
          {source && (
            <button
              type="button"
              className="flex max-w-full items-center rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              onClick={onShowSource}
            >
              <span className="sr-only">
                {source.terminal ? 'Show terminal: ' : 'Show workspace: '}
              </span>
              <SourceName {...source} />
            </button>
          )}
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="outline" size="sm" disabled={submitting !== null} onClick={onCancel}>
          {submitting === 'cancel' ? 'Cancelling…' : 'Cancel'}
        </Button>
        <Button ref={reviewRef} size="sm" disabled={submitting !== null} onClick={onReview}>
          Review
        </Button>
      </div>
    </section>
  );
}

export function SettingsApprovalDialog() {
  const [queue, setQueue] = useState<SettingsApprovalPrompt[]>([]);
  const [submitting, setSubmitting] = useState<SettingsApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Long lists start collapsed; the prompt the user expanded stays expanded.
  const [expandedPromptId, setExpandedPromptId] = useState<string | null>(null);
  // The prompt the user stepped away from to look around Komla, which waits in a card meanwhile.
  const [steppedAwayFromId, setSteppedAwayFromId] = useState<string | null>(null);
  const currentWindowId = useWindowStore((state) => state.windowId);
  const active = queue[0];
  const source = usePromptSource(active);
  const steppedAway = active !== undefined && steppedAwayFromId === active.id;
  const showAllChanges = active !== undefined && expandedPromptId === active.id;
  const visibleChanges =
    (showAllChanges ? active.changes : active?.changes.slice(0, MAX_VISIBLE_CHANGES)) ?? [];
  const hiddenChangeCount = active ? active.changes.length - visibleChanges.length : 0;
  const preview = active?.preview;

  // Show proposed appearance live until the prompt ends, however it ends.
  useEffect(() => {
    if (!preview) return;
    previewAppearance(preview);
    return () => {
      void endAppearancePreview();
    };
  }, [preview]);

  useEffect(() => {
    const removeRequested = window.api.onSettingsApprovalRequested((prompt) => {
      setQueue((current) =>
        current.some((candidate) => candidate.id === prompt.id) ? current : [...current, prompt]
      );
    });
    const removeDismissed = window.api.onSettingsApprovalDismissed((id) => {
      setQueue((current) => current.filter((prompt) => prompt.id !== id));
    });
    // Recover a prompt delivered while this listener was mounting or remounting.
    void window.api.requestPendingSettingsApproval();
    return () => {
      removeRequested();
      removeDismissed();
    };
  }, []);

  // Set once a decision made here goes through, so the request after it gets focus moved off the
  // button that decided.
  const decidedRef = useRef(false);
  const decide = async (decision: SettingsApprovalDecision): Promise<void> => {
    if (!active || submitting) return;
    const id = active.id;
    setSubmitting(decision);
    setError(null);
    try {
      await window.api.resolveSettingsApproval(id, decision);
      decidedRef.current = true;
      setQueue((current) => current.filter((prompt) => prompt.id !== id));
    } catch (decisionError) {
      // The error shows in the dialog, not the card.
      setSteppedAwayFromId(null);
      setError(
        decisionError instanceof Error
          ? decisionError.message
          : 'Komla could not submit this decision.'
      );
    } finally {
      setSubmitting(null);
    }
  };

  // Where focus goes once the dialog steps aside: left where the user went, to the card, or back
  // to what had it before the dialog opened, as after Escape. Radix's own return can't do that
  // last one: reopened from the card, the dialog would return focus to the card's Review button,
  // which is gone by then.
  const focusAfterStepAwayRef = useRef<'left' | 'card' | 'restore' | null>(null);
  const focusedBeforeRef = useRef<HTMLElement | null>(null);
  const reviewRef = useRef<HTMLButtonElement>(null);
  const stepAway = (focus: 'left' | 'card' | 'restore' = 'card') => {
    if (!active) return;
    focusAfterStepAwayRef.current = focus;
    setSteppedAwayFromId(active.id);
  };

  // The dialog opens while the user may be typing elsewhere, so a stray Enter or Space lands on the
  // dialog itself rather than on a button that decides.
  const contentRef = useRef<HTMLDivElement>(null);
  const focusContent = () => contentRef.current?.focus();
  // The next request takes the place of one just decided without the dialog closing, so focus
  // leaves the button that decided it, which a second Enter would otherwise press for this one.
  const activeId = active?.id;
  useEffect(() => {
    const decided = decidedRef.current;
    decidedRef.current = false;
    if (activeId && decided && contentRef.current?.contains(document.activeElement)) {
      focusContent();
    }
  }, [activeId]);

  const showSource = () => {
    if (!source) return;
    stepAway('left');
    void openWorkspace(source.workspace, currentWindowId, source.terminal?.id);
  };

  return (
    <>
      {active && steppedAway && (
        <WaitingCard
          prompt={active}
          source={source}
          submitting={submitting}
          reviewRef={reviewRef}
          onShowSource={showSource}
          onReview={() => setSteppedAwayFromId(null)}
          onCancel={() => void decide('cancel')}
        />
      )}
      <Dialog
        open={Boolean(active) && !steppedAway}
        // Escape, often meant for the terminal the dialog opened over, steps aside and gives that
        // terminal its focus back rather than cancelling; only the Cancel buttons cancel.
        onOpenChange={(open) => {
          if (!open && submitting === null) stepAway('restore');
        }}
      >
        <DialogContent
          ref={contentRef}
          // One column no wider than the dialog, so a long workspace title truncates rather than
          // widening it.
          className="max-w-2xl grid-cols-1 gap-0 overflow-hidden border-border/80 p-0 shadow-2xl ring-1 ring-foreground/[0.05] sm:rounded-xl"
          showCloseButton={false}
          // A preview needs the window behind the dialog to stay visible.
          overlayClassName={preview ? 'bg-black/10' : undefined}
          // Clicking Komla behind the dialog means looking around before deciding, not cancelling.
          onPointerDownOutside={(event) => {
            event.preventDefault();
            stepAway('left');
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            // Reopened from the card, whose Review button had focus and is gone by now, what had
            // focus before is still what the dialog first took it from.
            const focused = document.activeElement;
            if (
              focused instanceof HTMLElement &&
              focused !== document.body &&
              !focused.closest(waitingCardSelector)
            ) {
              focusedBeforeRef.current = focused;
            }
            focusContent();
          }}
          // Focus leaving on its own, as when a terminal takes it, is neither.
          onFocusOutside={(event) => event.preventDefault()}
          // Once it steps aside, focus goes where stepAway said; a decision returns it as usual.
          onCloseAutoFocus={(event) => {
            const focusAfter = focusAfterStepAwayRef.current;
            focusAfterStepAwayRef.current = null;
            if (!focusAfter) return;
            event.preventDefault();
            const focusedBefore = focusedBeforeRef.current;
            if (focusAfter === 'restore' && focusedBefore?.isConnected) focusedBefore.focus();
            else if (focusAfter !== 'left') reviewRef.current?.focus();
          }}
        >
          {active && (
            <>
              <DialogHeader className="px-6 pt-5 pb-4">
                <div className="flex items-start gap-3.5">
                  <div
                    className={cn(
                      'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border shadow-xs',
                      active.warning
                        ? 'border-warning/25 bg-warning/10 text-warning'
                        : 'border-primary/20 bg-primary/10 text-primary'
                    )}
                  >
                    <ShieldCheck className="size-5" weight="duotone" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <DialogTitle className="text-base font-semibold tracking-tight">
                      {promptCopy(active).title}
                    </DialogTitle>
                    <DialogDescription className="text-[13px] leading-relaxed">
                      {active.description ?? (
                        <>
                          An agent wants Komla to update{' '}
                          <span className="font-medium text-foreground">{active.target}</span>.
                        </>
                      )}
                      {preview && ' Komla is previewing it; nothing is saved until you apply it.'}
                    </DialogDescription>
                    {source && (
                      <div className="flex min-w-0 items-center gap-2 pt-1.5 text-xs text-muted-foreground">
                        <span className="shrink-0">From</span>
                        <SourceName {...source} />
                        <Button
                          variant="link"
                          size="sm"
                          className="h-auto shrink-0 gap-1 p-0 text-xs"
                          onClick={showSource}
                        >
                          {source.terminal ? 'Show terminal' : 'Show workspace'}
                          <ArrowRight aria-hidden="true" className="size-3" />
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              </DialogHeader>

              <div className="max-h-[60vh] space-y-3 overflow-y-auto px-6 pb-5">
                {active.warning && <Callout tone="warning">{active.warning}</Callout>}

                <div className="space-y-3">
                  {visibleChanges.map((change, index) => {
                    const typeDetail = change.details.find((detail) => detail.label === 'Type');
                    const supportingDetails = change.details.filter(
                      (detail) => detail.label !== 'Type' || detail.previous !== undefined
                    );

                    return (
                      <section
                        key={`${active.id}:${change.kind}:${change.title}:${index}`}
                        className="rounded-xl border border-border/80 bg-muted/20 p-4 shadow-xs"
                      >
                        <div className="flex min-w-0 items-start justify-between gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <h3 className="text-sm leading-5 font-semibold break-words text-foreground">
                              {change.title}
                            </h3>
                            <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                              <span className="capitalize">{change.kind.replaceAll('-', ' ')}</span>
                              {(typeDetail?.value || change.contentLabel) && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{typeDetail?.value ?? change.contentLabel}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <Badge tone={operationTones[change.operation]} size="md">
                            {operationLabels[change.operation]}
                          </Badge>
                        </div>

                        {change.previousContent !== undefined && change.content !== undefined ? (
                          <ContentDiff
                            ariaLabel={change.contentLabel ?? 'Content'}
                            before={change.previousContent}
                            after={change.content}
                          />
                        ) : (
                          change.content !== undefined && (
                            <pre className={cn('mt-3 px-3 py-2.5', codeBlockClassName)}>
                              {change.content}
                            </pre>
                          )
                        )}

                        {change.moreContent?.map((more) =>
                          more.previous === undefined ? (
                            <LabeledContent key={more.label} label={more.label}>
                              <pre className={cn('mt-1.5 px-3 py-2', codeBlockClassName)}>
                                {more.content}
                              </pre>
                            </LabeledContent>
                          ) : (
                            <ContentDiff
                              key={more.label}
                              label={more.label}
                              before={more.previous}
                              after={more.content}
                            />
                          )
                        )}

                        {supportingDetails.length > 0 && (
                          <dl className="mt-3 grid grid-cols-1 gap-x-5 gap-y-2 border-t border-border/60 pt-3 text-xs sm:grid-cols-2">
                            {supportingDetails.map((detail, detailIndex) => {
                              const isMono = MONO_DETAIL_LABELS.has(detail.label);
                              return (
                                <div
                                  key={`${detail.label}:${detailIndex}`}
                                  className="min-w-0 space-y-0.5"
                                >
                                  <dt className="text-[11px] font-medium text-muted-foreground">
                                    {detail.label}
                                  </dt>
                                  <dd
                                    className={cn(
                                      'flex min-w-0 flex-wrap items-baseline gap-x-1.5 font-medium break-words text-foreground',
                                      isMono && 'font-mono text-[12px]'
                                    )}
                                  >
                                    {detail.previous !== undefined && (
                                      <>
                                        <del className="font-normal text-muted-foreground">
                                          {detail.previous}
                                        </del>
                                        <span aria-hidden="true" className="text-muted-foreground">
                                          →
                                        </span>
                                      </>
                                    )}
                                    <span>{detail.value}</span>
                                  </dd>
                                </div>
                              );
                            })}
                          </dl>
                        )}
                      </section>
                    );
                  })}
                </div>

                {hiddenChangeCount > 0 && (
                  <div className="pt-1 text-center">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setExpandedPromptId(active.id)}
                    >
                      Show all {active.changes.length} changes
                    </Button>
                  </div>
                )}
              </div>

              {error && (
                <div className="border-t border-border/70 px-6 py-3">
                  <Callout tone="error" role="alert">
                    {error}
                  </Callout>
                </div>
              )}

              <DialogFooter className="flex-wrap items-center gap-2 border-t border-border/80 bg-muted/25 px-6 py-3.5 sm:space-x-0">
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground sm:mr-auto"
                  disabled={submitting !== null}
                  onClick={() => stepAway('card')}
                >
                  Look around first
                </Button>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={submitting !== null}
                    onClick={() => void decide('cancel')}
                  >
                    {submitting === 'cancel' ? 'Cancelling…' : 'Cancel'}
                  </Button>
                  {active.alwaysLabel && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={submitting !== null}
                      onClick={() => void decide('always')}
                    >
                      {submitting === 'always' ? promptCopy(active).confirming : active.alwaysLabel}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    disabled={submitting !== null}
                    onClick={() => void decide('apply')}
                  >
                    {submitting === 'apply'
                      ? promptCopy(active).confirming
                      : promptCopy(active).confirm}
                  </Button>
                </div>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
