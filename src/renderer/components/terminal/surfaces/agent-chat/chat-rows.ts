import { diffLines } from '../../../../../shared/lib/line-diff';

import type { AgentChatEntry, AgentChatToolContent } from '../../../../../shared/types/agent-chat';

export type WorkEntry = Extract<AgentChatEntry, { type: 'tool' | 'thought' }>;

/** What the transcript shows: an entry of its own, or a run of the agent's work between messages. */
export type ChatRow =
  | { type: 'entry'; entry: Exclude<AgentChatEntry, WorkEntry> }
  | { type: 'work'; id: string; entries: WorkEntry[] };

function isWork(entry: AgentChatEntry): entry is WorkEntry {
  return entry.type === 'tool' || entry.type === 'thought';
}

/** Whether a permission was granted to a tool call the transcript shows, which says enough. */
function isGrantedForShownTool(entry: AgentChatEntry, shownTools: Set<string>): boolean {
  if (entry.type !== 'permission' || !shownTools.has(entry.toolCallId)) return false;
  const chosen = entry.options.find((option) => option.optionId === entry.outcome);
  return !!chosen?.kind.startsWith('allow');
}

/**
 * Gathers each run of tool calls and thinking into one row. A permission granted to a call that
 * shows goes, so the calls around it stay one run, as does the call a question card stands for.
 */
export function groupChatRows(entries: AgentChatEntry[]): ChatRow[] {
  const shownTools = new Set(
    entries.flatMap((entry) => (entry.type === 'tool' ? [entry.toolCallId] : []))
  );
  const askingTools = new Set(
    entries.flatMap((entry) =>
      entry.type === 'question' && entry.toolCallId ? [entry.toolCallId] : []
    )
  );
  const rows: ChatRow[] = [];
  for (const entry of entries) {
    const last = rows.at(-1);
    if (isGrantedForShownTool(entry, shownTools)) continue;
    if (entry.type === 'tool' && askingTools.has(entry.toolCallId)) continue;
    if (!isWork(entry)) rows.push({ type: 'entry', entry });
    else if (last?.type === 'work') last.entries.push(entry);
    else rows.push({ type: 'work', id: entry.id, entries: [entry] });
  }
  return rows;
}

const KIND_PHRASES: Record<string, [one: string, many: string]> = {
  edit: ['edited a file', 'edited # files'],
  read: ['read a file', 'read # files'],
  execute: ['ran a command', 'ran # commands'],
  search: ['searched once', 'searched # times'],
  delete: ['deleted a file', 'deleted # files'],
  move: ['moved a file', 'moved # files'],
  fetch: ['fetched a page', 'fetched # pages'],
};
const KIND_ORDER = ['edit', 'delete', 'move', 'read', 'search', 'execute', 'fetch'];

const FILE_KINDS = new Set(['edit', 'read', 'delete', 'move']);

function toolFile(entry: Extract<WorkEntry, { type: 'tool' }>): string | undefined {
  const diff = entry.content.find((content) => content.type === 'diff');
  return entry.locations[0] ?? (diff?.type === 'diff' ? diff.path : undefined);
}

/** "Edited 2 files, read a file, ran 3 commands": what a run of work did, most telling first. */
export function summarizeWork(entries: WorkEntry[]): string {
  // Files count once however often they're touched, as when one is written and then edited.
  const seen = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (entry.type !== 'tool') continue;
    const kind = KIND_PHRASES[entry.kind] ? entry.kind : 'other';
    const target = FILE_KINDS.has(kind) ? toolFile(entry) : undefined;
    const keys = seen.get(kind) ?? new Set<string>();
    keys.add(target ?? entry.id);
    seen.set(kind, keys);
  }
  const counts = new Map([...seen].map(([kind, keys]) => [kind, keys.size]));
  const phrases = [...KIND_ORDER, 'other'].flatMap((kind) => {
    const count = counts.get(kind);
    if (!count) return [];
    const [one, many] = KIND_PHRASES[kind] ?? ['used a tool', 'used # tools'];
    return [count === 1 ? one : many.replace('#', String(count))];
  });
  const text = phrases.length > 0 ? phrases.join(', ') : 'thought';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface DiffStats {
  added: number;
  removed: number;
}

/**
 * Each tool call's stats, by its content. An update replaces only the entries that changed, so the
 * rest keep their content and the line diffs behind it aren't worked out again.
 */
const diffStatsCache = new WeakMap<AgentChatToolContent[], DiffStats | null>();

/** Lines a tool call's edits add and remove, or null when it edits nothing. */
export function diffStats(content: AgentChatToolContent[]): DiffStats | null {
  if (diffStatsCache.has(content)) return diffStatsCache.get(content) ?? null;
  const stats = countDiffStats(content);
  diffStatsCache.set(content, stats);
  return stats;
}

function countDiffStats(content: AgentChatToolContent[]): DiffStats | null {
  let stats: DiffStats | null = null;
  for (const item of content) {
    if (item.type !== 'diff') continue;
    stats ??= { added: 0, removed: 0 };
    for (const line of diffLines(item.oldText, item.newText)) {
      if (line.type === 'added') stats.added += 1;
      else if (line.type === 'removed') stats.removed += 1;
    }
  }
  return stats;
}

/** The sum of the stats that aren't null, or null when all are. */
export function addDiffStats(all: (DiffStats | null)[]): DiffStats | null {
  return all.reduce<DiffStats | null>(
    (sum, stats) =>
      stats
        ? { added: (sum?.added ?? 0) + stats.added, removed: (sum?.removed ?? 0) + stats.removed }
        : sum,
    null
  );
}
