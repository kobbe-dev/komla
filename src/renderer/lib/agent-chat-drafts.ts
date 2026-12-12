/**
 * What the user typed in a chat's prompt box and hasn't sent, by the chat's session, kept across
 * tab switches and restarts: a chat that opens again for the session finds it there.
 */

const STORAGE_KEY = 'komla.agentChatDrafts';
/** How many sessions keep a draft; the oldest go first. */
const MAX_DRAFTS = 50;

type Drafts = Record<string, { text: string; savedAt: number }>;

function readDrafts(): Drafts {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const drafts: Drafts = {};
    for (const [sessionKey, draft] of Object.entries(parsed as Record<string, unknown>)) {
      const { text, savedAt } = (draft ?? {}) as { text?: unknown; savedAt?: unknown };
      if (typeof text === 'string' && typeof savedAt === 'number') {
        drafts[sessionKey] = { text, savedAt };
      }
    }
    return drafts;
  } catch {
    return {};
  }
}

function writeDrafts(drafts: Drafts): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    // Storage full or unavailable: the draft lives as long as the box does.
  }
}

export function loadChatDraft(sessionKey: string): string {
  return readDrafts()[sessionKey]?.text ?? '';
}

/** Keeps the session's draft, or forgets it when it's blank. */
export function saveChatDraft(sessionKey: string, text: string, now = Date.now()): void {
  const drafts = readDrafts();
  if (!text.trim()) {
    if (!(sessionKey in drafts)) return;
    delete drafts[sessionKey];
    writeDrafts(drafts);
    return;
  }
  drafts[sessionKey] = { text, savedAt: now };
  const kept = Object.entries(drafts)
    .sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .slice(0, MAX_DRAFTS);
  writeDrafts(Object.fromEntries(kept));
}
