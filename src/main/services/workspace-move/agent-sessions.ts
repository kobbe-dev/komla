/**
 * Carries the conversations of the agents that worked in a workspace, Claude Code's and Codex's,
 * to its new folder on another machine, where each agent finds them by that folder.
 *
 * Claude Code keeps a folder's sessions in `projects/<the folder's path, each character other than
 * a letter or digit made a dash>/`, which comes along whole, its memory included. Codex keeps every
 * session under `sessions/<date>/`, naming its folder on the first line, so the files that name
 * this workspace's folder come along at the same paths. The old folder's path in them becomes the
 * new one's, so the agents' records point at the files where they now are.
 */
import { readdir, readFile, stat, utimes, writeFile } from 'fs/promises';
import { join } from 'path';

import type { MoveMachine } from './machines';

export type CarriedAgent = 'claude' | 'codex';

/** The agents whose conversations a move carries, by the program their preset starts. */
export function carriedAgent(executable: string | undefined): CarriedAgent | undefined {
  const name = executable
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/\.(exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();
  return name === 'claude' || name === 'codex' ? name : undefined;
}

/** The folder name Claude Code keeps a working folder's sessions under. */
export function claudeProjectFolderName(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-');
}

function joinOn(machine: MoveMachine, ...parts: string[]): string {
  const separator = machine.posix ? '/' : '\\';
  return parts
    .map((part, index) => (index === 0 ? part.replace(/[\\/]+$/, '') : part))
    .join(separator);
}

/** A path as it appears inside a JSON string. */
function jsonText(path: string): string {
  return JSON.stringify(path).slice(1, -1);
}

// Both agents name sessions by UUID. The names come from the machine the workspace leaves, which
// may be an SSH host, and the id goes on the agent's command line here, so anything else, such as a
// name starting with `-` that the agent would read as an option, is never resumed.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODEX_SESSION_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

export interface CollectedSessions {
  /** Where this computer holds the copies until they go to the target. */
  folder: string;
  claude: boolean;
  codex: boolean;
}

/** Copies the workspace folder's sessions from `machine` into `localFolder`. */
export async function collectAgentSessions(
  machine: MoveMachine,
  workingDirectory: string,
  localFolder: string
): Promise<CollectedSessions> {
  const homes = await machine.agentHomes();
  const claude = await machine.exportFiles(
    joinOn(machine, homes.claude, 'projects', claudeProjectFolderName(workingDirectory)),
    ['.'],
    join(localFolder, 'claude')
  );
  const codexSessions = joinOn(machine, homes.codex, 'sessions');
  const codexFiles = await machine.findCodexSessions(
    codexSessions,
    `"cwd":"${jsonText(workingDirectory)}"`
  );
  const codex =
    codexFiles.length > 0 &&
    (await machine.exportFiles(codexSessions, codexFiles, join(localFolder, 'codex')));
  return { folder: localFolder, claude, codex };
}

async function sessionFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(entry.parentPath, entry.name));
}

/**
 * Replaces the old folder's path with the new one's in every session file, where it's the whole
 * path or a folder of one, as it is in JSON text.
 */
export async function rewriteSessionPaths(
  collected: CollectedSessions,
  from: string,
  to: string
): Promise<void> {
  if (from === to) return;
  const escapedFrom = jsonText(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Followed by a separator or the string's end, so /work/app doesn't rewrite /work/app2.
  const pattern = new RegExp(`${escapedFrom}(?=/|\\\\|")`, 'g');
  const replacement = jsonText(to).replace(/\$/g, '$$$$');
  for (const file of await sessionFiles(collected.folder)) {
    const text = await readFile(file, 'utf8');
    const rewritten = text.replace(pattern, replacement);
    if (rewritten !== text) {
      const { atime, mtime } = await stat(file);
      await writeFile(file, rewritten);
      // The newest session is the one an agent resumes, so the times stay.
      await utimes(file, atime, mtime);
    }
  }
}

/** The id of the agent's latest session among those collected, if there is one. */
export async function latestSessionId(
  collected: CollectedSessions,
  agent: CarriedAgent
): Promise<string | undefined> {
  const folder = join(collected.folder, agent);
  let latest: { id: string; mtime: number } | undefined;
  const files =
    agent === 'claude'
      ? (await readdir(folder, { withFileTypes: true }).catch(() => []))
          .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
          .map((entry) => join(folder, entry.name))
      : await sessionFiles(folder);
  for (const file of files) {
    const id =
      agent === 'claude'
        ? file
            .split(/[\\/]/)
            .pop()!
            .replace(/\.jsonl$/, '')
        : CODEX_SESSION_ID.exec(file)?.[1];
    if (!id || !SESSION_ID.test(id)) continue;
    const { mtimeMs, size } = await stat(file);
    if (size === 0) continue;
    if (!latest || mtimeMs > latest.mtime) latest = { id, mtime: mtimeMs };
  }
  return latest?.id;
}

/** Puts the collected sessions where the agents on `machine` look for the new folder's. */
export async function placeAgentSessions(
  machine: MoveMachine,
  collected: CollectedSessions,
  workingDirectory: string
): Promise<void> {
  if (!collected.claude && !collected.codex) return;
  const homes = await machine.agentHomes();
  if (collected.claude) {
    await machine.importFolder(
      join(collected.folder, 'claude'),
      joinOn(machine, homes.claude, 'projects', claudeProjectFolderName(workingDirectory))
    );
  }
  if (collected.codex) {
    await machine.importFolder(
      join(collected.folder, 'codex'),
      joinOn(machine, homes.codex, 'sessions')
    );
  }
}

/**
 * The command that resumes `sessionId` from a preset's continue command, which reopens the
 * folder's latest session or a picker: Claude Code's `--resume` and Codex's `resume` take the id
 * right after them. Undefined when the command has neither, as a user's own may not.
 */
export function resumeSessionCommand(
  continueCommand: string,
  agent: CarriedAgent,
  sessionId: string
): string | undefined {
  if (!SESSION_ID.test(sessionId)) return undefined;
  const word = agent === 'claude' ? '--resume' : 'resume';
  const pattern = new RegExp(`(^|\\s)${word.replace(/-/g, '\\-')}(?=\\s|$)`);
  if (!pattern.test(continueCommand)) return undefined;
  return continueCommand.replace(pattern, `$1${word} ${sessionId}`);
}
