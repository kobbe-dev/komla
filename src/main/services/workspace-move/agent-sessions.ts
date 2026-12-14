/**
 * Carries the conversations of the agents that worked in a workspace — Claude Code, Codex, and
 * Antigravity CLI — to its new folder on another machine, where each agent finds them by that
 * folder.
 *
 * Claude Code keeps a folder's sessions in `projects/<the folder's path, each character other than
 * a letter or digit made a dash>/`, which comes along whole, its memory included. Codex keeps every
 * session under `sessions/<date>/`, naming its folder on the first line, so the files that name
 * this workspace's folder come along at the same paths. Antigravity CLI indexes conversations in
 * `conversation_summaries.db` by workspace `file://` URI and stores each conversation in
 * `conversations/<id>.db`, `annotations/<id>.pbtxt`, and `brain/<id>/`. The old folder's path in
 * them becomes the new one's, so the agents' records point at the files where they now are.
 */
import { readdir, readFile, rm, stat, utimes, writeFile } from 'fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join, relative } from 'path';

import { isAgentSessionId } from '../../../shared/lib/agent-session-id';
import { carriedAgent, type CarriedAgent } from '../../../shared/lib/carried-agent';

import {
  antigravityWorkspaceUri,
  encodeFileUriSegment,
  isSafeAntigravitySessionPath,
  normalizeWorkspaceUri,
  type MoveMachine,
} from './machines';

export { carriedAgent, type CarriedAgent };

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
const CODEX_SESSION_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

export interface CollectedSessions {
  /** Where this computer holds the copies until they go to the target. */
  folder: string;
  claude: boolean;
  codex: boolean;
  antigravity: boolean;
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
  const antigravityFiles = await machine.findAntigravitySessions(
    homes.antigravity,
    workingDirectory
  );
  const antigravity =
    antigravityFiles.length > 0 &&
    (await machine.exportFiles(
      homes.antigravity,
      antigravityFiles,
      join(localFolder, 'antigravity')
    ));
  if (antigravity) {
    const antigravityFolder = join(localFolder, 'antigravity');
    await pruneUnexpectedAntigravityFiles(antigravityFolder);
    await checkpointAntigravityDbs(join(antigravityFolder, 'conversations'));
  }
  return { folder: localFolder, claude, codex, antigravity };
}

const MAX_METADATA_BLOB_BYTES = 16 * 1024 * 1024;
const MAX_PROTOBUF_DEPTH = 64;
const FILE_URI_PREFIX = Buffer.from('file://', 'utf8');

function isAllowedAntigravityExtractedRelPath(relPosix: string): boolean {
  if (isSafeAntigravitySessionPath(relPosix)) return true;
  const parts = relPosix.split('/');
  return parts.length >= 2 && parts[0] === 'brain' && isAgentSessionId(parts[1]);
}

/**
 * Defense-in-depth: removes any staged entry outside `conversations/<uuid>.db*`,
 * `annotations/<uuid>.pbtxt`, or `brain/<uuid>/...` so importing into `homes.antigravity`
 * can never overwrite top-level Antigravity files such as `settings.json` or
 * `conversation_summaries.db`.
 */
async function pruneUnexpectedAntigravityFiles(antigravityFolder: string): Promise<void> {
  const topEntries = await readdir(antigravityFolder, { withFileTypes: true }).catch(() => []);
  for (const top of topEntries) {
    if (top.name !== 'conversations' && top.name !== 'annotations' && top.name !== 'brain') {
      await rm(join(antigravityFolder, top.name), { recursive: true, force: true }).catch(() => {});
    }
  }
  const entries = await readdir(antigravityFolder, { withFileTypes: true, recursive: true }).catch(
    () => []
  );
  for (const entry of entries) {
    const full = join(entry.parentPath, entry.name);
    const rel = relative(antigravityFolder, full).replace(/\\/g, '/');
    if (rel === 'conversations' || rel === 'annotations' || rel === 'brain') continue;
    if (!isAllowedAntigravityExtractedRelPath(rel)) {
      await rm(full, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/** Folds any copied WAL files into each Antigravity conversation `.db`, keeping the newest mtime. */
async function checkpointAntigravityDbs(conversationsFolder: string): Promise<void> {
  const entries = await readdir(conversationsFolder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
    const dbPath = join(conversationsFolder, entry.name);
    const walPath = `${dbPath}-wal`;
    const shmPath = `${dbPath}-shm`;
    const walStat = await stat(walPath).catch(() => null);
    if (!walStat?.isFile()) continue;
    const dbStat = await stat(dbPath);
    const newestAtime = walStat.mtimeMs > dbStat.mtimeMs ? walStat.atime : dbStat.atime;
    const newestMtime = walStat.mtimeMs > dbStat.mtimeMs ? walStat.mtime : dbStat.mtime;
    let checkpointed = false;
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(dbPath, { timeout: 5000 });
      db.exec('PRAGMA trusted_schema = OFF');
      const result = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as
        | { busy?: unknown }
        | undefined;
      checkpointed = result !== undefined && Number(result.busy ?? 1) === 0;
    } catch {
      // Leave files as copied if SQLite cannot checkpoint them.
    } finally {
      db?.close();
    }
    if (checkpointed) {
      await rm(walPath, { force: true }).catch(() => {});
      await rm(shmPath, { force: true }).catch(() => {});
      await utimes(dbPath, newestAtime, newestMtime).catch(() => {});
    }
  }
}

/** Reads an unsigned 32-bit protobuf varint (for tags and wire-type-2 lengths). */
function readUint32Varint(buf: Buffer, offset: number): { value: number; next: number } | null {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length && shift <= 28) {
    const byte = buf[pos++];
    if (shift === 28 && byte > 0x0f) return null;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: pos };
    shift += 7;
  }
  return null;
}

/** Skips a protobuf varint of up to 10 bytes (64-bit / negative two's-complement values). */
function skipVarint(buf: Buffer, offset: number): number | null {
  let pos = offset;
  for (let i = 0; i < 10 && pos < buf.length; i++) {
    const byte = buf[pos++];
    if ((byte & 0x80) === 0) {
      if (i === 9 && byte > 0x01) return null;
      return pos;
    }
  }
  return null;
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value;
  while (remaining >= 0x80) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  bytes.push(remaining);
  return Buffer.from(bytes);
}

function isPrintableUtf8(buf: Buffer): boolean {
  const text = buf.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(buf)) return false;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 0x20) return false;
  }
  return true;
}

function rewriteFileUriString(
  text: string,
  normalizedFrom: string,
  fromPosix: boolean,
  toUri: string
): string | null {
  const norm = normalizeWorkspaceUri(text, fromPosix);
  if (norm === normalizedFrom) return toUri;
  const fromPrefix = normalizedFrom.endsWith('/') ? normalizedFrom : `${normalizedFrom}/`;
  if (norm.startsWith(fromPrefix)) {
    const suffix = norm.slice(fromPrefix.length - 1);
    const encodedSuffix = suffix.split('/').map(encodeFileUriSegment).join('/');
    const toBase = toUri.endsWith('/') ? toUri.slice(0, -1) : toUri;
    return `${toBase}${encodedSuffix}`;
  }
  return null;
}

function rewriteProtobufMessage(
  buf: Buffer,
  normalizedFrom: string,
  fromPosix: boolean,
  toUri: string,
  depth = 0
): { buffer: Buffer; changed: boolean } | null {
  if (depth > MAX_PROTOBUF_DEPTH) return null;
  const chunks: Buffer[] = [];
  let changed = false;
  let pos = 0;
  while (pos < buf.length) {
    const fieldStart = pos;
    const tag = readUint32Varint(buf, pos);
    if (!tag || tag.value < 8 || tag.value > 0xffffffff) return null;
    pos = tag.next;
    const wireType = tag.value & 7;
    if (wireType === 0) {
      const next = skipVarint(buf, pos);
      if (next === null) return null;
      pos = next;
      chunks.push(buf.subarray(fieldStart, pos));
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) return null;
      pos += 8;
      chunks.push(buf.subarray(fieldStart, pos));
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) return null;
      pos += 4;
      chunks.push(buf.subarray(fieldStart, pos));
    } else if (wireType === 2) {
      const len = readUint32Varint(buf, pos);
      if (!len || len.value > 0x7fffffff || len.next + len.value > buf.length) return null;
      const payloadStart = len.next;
      const payloadEnd = payloadStart + len.value;
      pos = payloadEnd;
      const payload = buf.subarray(payloadStart, payloadEnd);
      if (!payload.includes(FILE_URI_PREFIX)) {
        chunks.push(buf.subarray(fieldStart, pos));
        continue;
      }
      if (
        payload.subarray(0, FILE_URI_PREFIX.length).equals(FILE_URI_PREFIX) &&
        isPrintableUtf8(payload)
      ) {
        const replacedUri = rewriteFileUriString(
          payload.toString('utf8'),
          normalizedFrom,
          fromPosix,
          toUri
        );
        if (replacedUri !== null) {
          const replaced = Buffer.from(replacedUri, 'utf8');
          chunks.push(buf.subarray(fieldStart, tag.next), encodeVarint(replaced.length), replaced);
          changed = true;
          continue;
        }
      }
      const nested = rewriteProtobufMessage(payload, normalizedFrom, fromPosix, toUri, depth + 1);
      if (nested && nested.changed) {
        chunks.push(
          buf.subarray(fieldStart, tag.next),
          encodeVarint(nested.buffer.length),
          nested.buffer
        );
        changed = true;
      } else {
        chunks.push(buf.subarray(fieldStart, pos));
      }
    } else {
      return null;
    }
  }
  return { buffer: changed ? Buffer.concat(chunks) : buf, changed };
}

/**
 * Rewrites `fromUri` to `toUri` in length-delimited string fields of a protobuf message,
 * updating enclosing message lengths. Returns the original buffer untouched if it isn't valid
 * protobuf or contains no matching URI.
 */
export function rewriteProtobufUri(buf: Buffer, fromUri: string, toUri: string): Buffer {
  if (fromUri === toUri || fromUri.length === 0 || !buf.includes(FILE_URI_PREFIX)) return buf;
  const fromPosix = !/^file:\/\/\/[a-zA-Z]:/i.test(fromUri);
  const normalizedFrom = normalizeWorkspaceUri(fromUri, fromPosix);
  const rewritten = rewriteProtobufMessage(buf, normalizedFrom, fromPosix, toUri);
  return rewritten?.changed ? rewritten.buffer : buf;
}

function looksPosixPath(path: string): boolean {
  return !/^[a-zA-Z]:[\\/]/.test(path) && !path.startsWith('\\\\');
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
  if (collected.antigravity) {
    await rewriteAntigravityWorkspaceUris(
      join(collected.folder, 'antigravity', 'conversations'),
      antigravityWorkspaceUri(from, looksPosixPath(from)),
      antigravityWorkspaceUri(to, looksPosixPath(to))
    );
  }
}

async function rewriteAntigravityWorkspaceUris(
  conversationsFolder: string,
  fromUri: string,
  toUri: string
): Promise<void> {
  if (fromUri === toUri) return;
  const entries = await readdir(conversationsFolder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
    const dbPath = join(conversationsFolder, entry.name);
    const { atime, mtime } = await stat(dbPath);
    let updatedDb = false;
    let checkpointed = false;
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(dbPath, { timeout: 5000 });
      db.exec('PRAGMA trusted_schema = OFF');
      const table = db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'trajectory_metadata_blob'"
        )
        .get();
      const trigger = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' LIMIT 1")
        .get();
      if (!table || trigger) continue;
      const sizeRow = db
        .prepare("SELECT length(data) AS len FROM trajectory_metadata_blob WHERE id = 'main'")
        .get() as { len?: unknown } | undefined;
      if (
        typeof sizeRow?.len !== 'number' ||
        sizeRow.len <= 0 ||
        sizeRow.len > MAX_METADATA_BLOB_BYTES
      ) {
        continue;
      }
      const row = db
        .prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'")
        .get() as { data?: Uint8Array } | undefined;
      if (row?.data) {
        const original = Buffer.from(row.data);
        const updated = rewriteProtobufUri(original, fromUri, toUri);
        if (updated !== original) {
          db.prepare("UPDATE trajectory_metadata_blob SET data = ? WHERE id = 'main'").run(updated);
          updatedDb = true;
          const result = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as
            | { busy?: unknown }
            | undefined;
          checkpointed = result !== undefined && Number(result.busy ?? 1) === 0;
        }
      }
    } catch {
      // If a DB can't be rewritten, keep it intact so --resume still opens it.
    } finally {
      db?.close();
    }
    if (updatedDb) {
      if (checkpointed) {
        await rm(`${dbPath}-wal`, { force: true }).catch(() => {});
        await rm(`${dbPath}-shm`, { force: true }).catch(() => {});
      }
      await utimes(dbPath, atime, mtime).catch(() => {});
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
      : agent === 'antigravity'
        ? (await readdir(join(folder, 'conversations'), { withFileTypes: true }).catch(() => []))
            .filter((entry) => entry.isFile() && entry.name.endsWith('.db'))
            .map((entry) => join(folder, 'conversations', entry.name))
        : await sessionFiles(folder);
  for (const file of files) {
    const id =
      agent === 'claude'
        ? file
            .split(/[\\/]/)
            .pop()!
            .replace(/\.jsonl$/, '')
        : agent === 'antigravity'
          ? file.split(/[\\/]/).pop()!.replace(/\.db$/, '')
          : CODEX_SESSION_ID.exec(file)?.[1];
    if (!id || !isAgentSessionId(id)) continue;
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
  if (!collected.claude && !collected.codex && !collected.antigravity) return;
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
  if (collected.antigravity) {
    const antigravityFolder = join(collected.folder, 'antigravity');
    // Remove any stale WAL/SHM on the target machine (e.g. after a round-trip move) so SQLite
    // doesn't replay old WAL frames onto the newer database we're about to import.
    const stagedDbs = await readdir(join(antigravityFolder, 'conversations'), {
      withFileTypes: true,
    }).catch(() => []);
    for (const entry of stagedDbs) {
      if (!entry.isFile() || !entry.name.endsWith('.db')) continue;
      if (!isAgentSessionId(entry.name.replace(/\.db$/, ''))) continue;
      await machine
        .remove(joinOn(machine, homes.antigravity, 'conversations', `${entry.name}-wal`))
        .catch(() => {});
      await machine
        .remove(joinOn(machine, homes.antigravity, 'conversations', `${entry.name}-shm`))
        .catch(() => {});
    }
    await machine.importFolder(antigravityFolder, homes.antigravity);
  }
}

/**
 * The command that resumes `sessionId` from a preset's continue command, which reopens the
 * folder's latest session or a picker: Claude Code's `--resume`, Codex's `resume`, and
 * Antigravity CLI's `--resume`/`--continue` take the id right after them. Undefined when the
 * command has none, as a user's own may not.
 */
export function resumeSessionCommand(
  continueCommand: string,
  agent: CarriedAgent,
  sessionId: string
): string | undefined {
  if (!isAgentSessionId(sessionId)) return undefined;
  if (agent === 'antigravity') {
    const pattern = /(^|\s)(?:--resume|--conversation|-r|--continue|-c)(?=\s|$)/;
    if (!pattern.test(continueCommand)) return undefined;
    return continueCommand.replace(pattern, `$1--resume ${sessionId}`);
  }
  const word = agent === 'claude' ? '--resume' : 'resume';
  const pattern = new RegExp(`(^|\\s)${word.replace(/-/g, '\\-')}(?=\\s|$)`);
  if (!pattern.test(continueCommand)) return undefined;
  return continueCommand.replace(pattern, `$1${word} ${sessionId}`);
}
