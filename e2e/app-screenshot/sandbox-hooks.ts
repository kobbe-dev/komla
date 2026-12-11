import fs from 'fs';
import path from 'path';

/**
 * The agent hook files the app writes its `komla notify` hooks into, under a home folder.
 * A run's app installs hooks that call `<sandbox>/bin/komla`; if they reach the real home, as
 * through a steps file that symlinks `~/.claude` into the sandbox's home for a logged-in agent,
 * every agent session on the machine fails them once the sandbox is deleted. They also take the
 * place of the real Komla's own hooks, which the app updates in place.
 */
export const AGENT_HOOK_FILES = [
  path.join('.claude', 'settings.json'),
  path.join('.codex', 'hooks.json'),
  path.join('.gemini', 'config', 'hooks.json'),
  path.join('.config', 'opencode', 'plugins', 'komla-notify.js'),
];

/** Each hook file's text under `home`, or undefined where there is none, to put back after a run. */
export type HookFileSnapshot = Map<string, string | undefined>;

export function snapshotHookFiles(home: string): HookFileSnapshot {
  return new Map(
    AGENT_HOOK_FILES.map((relative) => {
      const file = path.join(home, relative);
      return [file, readText(file)];
    })
  );
}

/**
 * Puts back each file a run's hooks reached, as the snapshot holds it, and removes one the run
 * created. Hooks name the sandbox with forward slashes, and JSON escapes a backslash, so each
 * spelling counts. Returns the files it put back or removed.
 */
export function restoreHookFiles(snapshot: HookFileSnapshot, sandbox: string): string[] {
  const spellings = [sandbox, sandbox.replace(/\\/g, '/'), JSON.stringify(sandbox).slice(1, -1)];
  const restored: string[] = [];
  for (const [file, before] of snapshot) {
    const now = readText(file);
    if (now === undefined || !spellings.some((spelling) => now.includes(spelling))) continue;
    if (before === undefined) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, before);
    restored.push(file);
  }
  return restored;
}

function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}
