/**
 * The two kinds of machine a workspace can move between, this computer and an SSH host, behind
 * the few operations a move needs: git in a folder, and copying files and folders to and from
 * this computer, where everything a move carries passes through.
 */
import { execFile } from 'child_process';
import { createWriteStream } from 'fs';
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'os';
import { basename, dirname, join, relative, resolve, sep } from 'path';
import { promisify } from 'util';
import { gunzip } from 'zlib';

import { isAgentSessionId } from '../../../shared/lib/agent-session-id';
import { shellQuotePosix } from '../../../shared/lib/shell-quote';

const execFileAsync = promisify(execFile);
const gunzipAsync = promisify(gunzip);

// A bundle or a big transcript can take a while over a slow link.
const TRANSFER_TIMEOUT_MS = 10 * 60_000;
const GIT_TIMEOUT_MS = 5 * 60_000;
// Codex starts each session file with its metadata, cwd included, on the first line.
const FIRST_LINE_BYTES = 256 * 1024;
// Caps what an archive from a host unpacks to, so a malformed or hostile gzip stream can't
// exhaust memory. It is also as big as a scratch folder moving from a host can be.
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;

export interface AgentHomes {
  /** Claude Code's folder: `$CLAUDE_CONFIG_DIR`, or `~/.claude`. */
  claude: string;
  /** Codex's folder: `$CODEX_HOME`, or `~/.codex`. */
  codex: string;
  /** Antigravity CLI's folder: `$ANTIGRAVITY_APP_DATA_DIR`, or `~/.gemini/antigravity-cli`. */
  antigravity: string;
}

export interface MoveMachine {
  /** How the user knows it: `this computer`, or the SSH host's name. */
  readonly name: string;
  /** Whether paths there are POSIX paths in a POSIX shell. */
  readonly posix: boolean;
  /**
   * Why a move can't reach the agents' conversations there, as a sentence, or undefined when it
   * can.
   */
  readonly conversationsUnreachable?: string;
  /** Runs git in `cwd` and returns its output, trimmed. */
  git(
    cwd: string,
    args: readonly string[],
    env?: Readonly<Record<string, string>>
  ): Promise<string>;
  /** Copies a file of this computer's to `path` there. */
  upload(localPath: string, path: string): Promise<void>;
  /** Copies the file at `path` there to this computer. */
  download(path: string, localPath: string): Promise<void>;
  /** Removes a file there, if it's there. */
  remove(path: string): Promise<void>;
  /**
   * Copies `paths`, relative to `folder` there, into `localFolder` with the same relative paths.
   * `['.']` copies the whole folder. Anything named one of `exclude`, at any depth, stays behind.
   * Returns false when `folder` isn't there.
   */
  exportFiles(
    folder: string,
    paths: readonly string[],
    localFolder: string,
    exclude?: readonly string[]
  ): Promise<boolean>;
  /** Copies the contents of `localFolder` into `folder` there, making it as needed. */
  importFolder(localFolder: string, folder: string): Promise<void>;
  agentHomes(): Promise<AgentHomes>;
  /**
   * The session files under Codex's `sessions` folder, relative to it, whose first line, where
   * Codex puts the session's metadata, has `needle`.
   */
  findCodexSessions(sessionsFolder: string, needle: string): Promise<string[]>;
  /**
   * The files and folders under Antigravity CLI's home folder (`conversations/<id>.db`,
   * `annotations/<id>.pbtxt`, `brain/<id>`) belonging to `workingDirectory`, relative to it.
   */
  findAntigravitySessions(antigravityHome: string, workingDirectory: string): Promise<string[]>;
}

/** The SSH calls a move makes, as SshWorkspaceService offers them. */
export interface SshMoveTransport {
  run(command: string, timeoutMs: number): Promise<string>;
  runWithFileInput(command: string, localPath: string, timeoutMs: number): Promise<string>;
  /** Runs `command`, handing its stdout over as it comes; resolves with its exit code. */
  runStreaming(
    command: string,
    onData: (data: string) => void,
    signal: AbortSignal
  ): Promise<number>;
}

async function firstLine(path: string): Promise<string> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(FIRST_LINE_BYTES);
    const { bytesRead } = await file.read(buffer, 0, FIRST_LINE_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const end = text.indexOf('\n');
    return end === -1 ? text : text.slice(0, end);
  } finally {
    await file.close();
  }
}

async function walkFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, {
    withFileTypes: true,
    recursive: true,
  }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/**
 * This computer. `gitEnv` gives git's environment, as Komla's own git calls have it, with the
 * move's variables added.
 */
const isNotSymlink = async (source: string): Promise<boolean> =>
  !(await lstat(source)).isSymbolicLink();

/**
 * Copies only files and folders: no links, sockets or pipes, which `cp` would refuse, and nothing
 * named one of `exclude`.
 */
function copyFilter(exclude: readonly string[] = []): (source: string) => Promise<boolean> {
  const names = new Set(exclude);
  return async (source) => {
    if (names.has(basename(source))) return false;
    const stats = await lstat(source);
    return stats.isFile() || stats.isDirectory();
  };
}

/** Whether `path` is a safe relative POSIX path to a Codex session file. */
function isSafeCodexSessionPath(path: string): boolean {
  if (!path || path.startsWith('/') || /[\0\r\n\\]/.test(path)) return false;
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('-'))) {
    return false;
  }
  return /^rollout-.*\.jsonl$/.test(parts[parts.length - 1]);
}

const ANTIGRAVITY_SESSION_PATH =
  /^(?:conversations\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.db(?:-wal|-shm)?|annotations\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pbtxt|brain\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Whether `path` is a safe relative POSIX path to an Antigravity CLI session file or folder. */
export function isSafeAntigravitySessionPath(path: string): boolean {
  return ANTIGRAVITY_SESSION_PATH.test(path);
}

/** Encodes a single `file://` URI path segment per RFC 3986 `pchar` rules. */
export function encodeFileUriSegment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /%(?:21|24|26|27|28|29|2A|2B|2C|3A|3B|3D|40)/gi,
    (hex) => String.fromCharCode(parseInt(hex.slice(1), 16))
  );
}

/** A workspace folder path as the `file://` URI Antigravity CLI records for it. */
export function antigravityWorkspaceUri(workingDirectory: string, posix: boolean): string {
  if (posix) {
    const trimmed =
      workingDirectory.length > 1 ? workingDirectory.replace(/\/+$/, '') : workingDirectory;
    return `file://${trimmed
      .split('/')
      .map((segment) => encodeFileUriSegment(segment))
      .join('/')}`;
  }
  if (/^\\\\[^\\]/.test(workingDirectory)) {
    const unc = workingDirectory.slice(2).replace(/\\/g, '/').replace(/\/+$/, '');
    const [host, ...rest] = unc.split('/');
    return `file://${host}${rest.length > 0 ? `/${rest.map(encodeFileUriSegment).join('/')}` : ''}`;
  }
  const slashes = workingDirectory.replace(/\\/g, '/').replace(/^\/+/, '');
  const trimmed = /^[a-zA-Z]:\/+$/.test(slashes)
    ? slashes.slice(0, 3)
    : slashes.replace(/\/+$/, '');
  const encoded = trimmed
    .split('/')
    .map((segment, index) =>
      index === 0 && /^[a-zA-Z]:$/.test(segment) ? segment : encodeFileUriSegment(segment)
    )
    .join('/');
  return `file:///${encoded}`;
}

export function normalizeWorkspaceUri(uri: string, posix: boolean): string {
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    // Keep as-is when not valid percent-encoding.
  }
  const trimmed = decoded.length > 'file:///'.length ? decoded.replace(/\/+$/, '') : decoded;
  if (!posix) {
    return trimmed.replace(/^file:\/\/\/([a-zA-Z]):/, (_, drive: string) => {
      return `file:///${drive.toLowerCase()}:`;
    });
  }
  return trimmed;
}

function matchesAntigravityWorkspace(
  workspaceUrisJson: string,
  targetNormalizedUri: string,
  posix: boolean
): boolean {
  try {
    const parsed: unknown = JSON.parse(workspaceUrisJson);
    if (!Array.isArray(parsed)) return false;
    return parsed.some(
      (uri) => typeof uri === 'string' && normalizeWorkspaceUri(uri, posix) === targetNormalizedUri
    );
  } catch {
    return false;
  }
}

function readTarString(header: Buffer, start: number, end: number): string {
  const zero = header.indexOf(0, start);
  const stop = zero === -1 || zero > end ? end : zero;
  return header.subarray(start, stop).toString('utf8');
}

function readTarNumber(header: Buffer, start: number, end: number): number {
  if ((header[start] & 0x80) !== 0) {
    // GNU base-256: bit 6 indicates a negative two's-complement value.
    if ((header[start] & 0x40) !== 0) return -1;
    let value = header[start] & 0x3f;
    for (let i = start + 1; i < end; i++) value = value * 256 + header[i];
    return value;
  }
  const text = readTarString(header, start, end).trim();
  return text ? parseInt(text, 8) : 0;
}

/** The `path` and `linkpath` records of a pax extended header. */
function parsePax(payload: Buffer): { path?: string; linkpath?: string } {
  const found: { path?: string; linkpath?: string } = {};
  let offset = 0;
  while (offset < payload.length) {
    const space = payload.indexOf(0x20, offset);
    if (space === -1) break;
    const length = parseInt(payload.subarray(offset, space).toString('ascii'), 10);
    if (!Number.isFinite(length) || length <= 0 || offset + length > payload.length) break;
    const recordEnd = offset + length;
    if (space + 1 >= recordEnd) break;
    const record = payload
      .subarray(space + 1, recordEnd)
      .toString('utf8')
      .replace(/\n$/, '');
    if (record.startsWith('path=')) found.path = record.slice('path='.length);
    if (record.startsWith('linkpath=')) found.linkpath = record.slice('linkpath='.length);
    offset = recordEnd;
  }
  return found;
}

const tooBig = (): Error =>
  new Error(`It holds more than ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB of files to copy.`);

/** Where a hard link's target is inside `root`, or undefined when it is anywhere else. */
function safeLinkTarget(root: string, rawLink: string): string | undefined {
  try {
    return safeTarDest(root, rawLink);
  } catch {
    return undefined;
  }
}

/** `rawPath` from an archive as a path inside `root`, or undefined for the root itself. */
function safeTarDest(root: string, rawPath: string): string | undefined {
  if (rawPath.startsWith('/') || /[\0\\]/.test(rawPath)) {
    throw new Error('Refused an unsafe path while unpacking files.');
  }
  const trimmed = rawPath.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (!trimmed || trimmed === '.') return undefined;
  const segments = trimmed.split('/');
  if (segments.some((segment) => !segment || segment === '..')) {
    throw new Error('Refused an unsafe path while unpacking files.');
  }
  const dest = resolve(root, ...segments);
  if (dest !== root && !dest.startsWith(`${root}${sep}`)) {
    throw new Error('Refused an unsafe path while unpacking files.');
  }
  return dest;
}

function isAllowedTarDest(dest: string, root: string, allowedDests: readonly string[]): boolean {
  if (dest === root) return true;
  return allowedDests.some((allowed) => dest === allowed || dest.startsWith(`${allowed}${sep}`));
}

/**
 * Unpacks a gzipped tar archive into `localFolder`, accepting only regular files and directories
 * inside `localFolder` (rejecting path traversal and skipping symlinks and device nodes). When
 * `allowedPaths` is given, only entries at or under those relative paths are unpacked. A hard
 * link becomes a copy of the file it links to. Files are written user-only, executable when they were, with their archived mtime.
 */
async function unpackSafeTarGz(
  archive: string,
  localFolder: string,
  allowedPaths?: readonly string[]
): Promise<void> {
  const root = resolve(localFolder);
  const allowedDests = allowedPaths
    ? allowedPaths
        .map((path) => safeTarDest(root, path))
        .filter((dest): dest is string => dest !== undefined)
    : undefined;
  await mkdir(root, { recursive: true, mode: 0o700 });
  const tar = await gunzipAsync(await readFile(archive), {
    maxOutputLength: MAX_ARCHIVE_BYTES,
  }).catch((error: unknown) => {
    if (error instanceof RangeError) throw tooBig();
    throw error;
  });
  let offset = 0;
  let pax: { path?: string; linkpath?: string } = {};
  let gnuLongPath: string | undefined;
  let gnuLongLink: string | undefined;
  /** The size of each file written, by where it was written. */
  const written = new Map<string, number>();
  let copied = tar.length;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 500);
    const mode = readTarNumber(header, 100, 108);
    const size = readTarNumber(header, 124, 136);
    const mtime = readTarNumber(header, 136, 148);
    const typeflag = String.fromCharCode(header[156]);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (!Number.isFinite(size) || size < 0 || dataEnd > tar.length) {
      throw new Error('The archive was truncated.');
    }
    const payload = tar.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (typeflag === 'x') {
      pax = parsePax(payload);
      continue;
    }
    if (typeflag === 'g') continue;
    if (typeflag === 'L') {
      gnuLongPath = payload.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeflag === 'K') {
      gnuLongLink = payload.toString('utf8').replace(/\0+$/, '');
      continue;
    }

    const rawPath = pax.path ?? gnuLongPath ?? (prefix ? `${prefix}/${name}` : name);
    const rawLink = pax.linkpath ?? gnuLongLink ?? readTarString(header, 157, 257);
    pax = {};
    gnuLongPath = undefined;
    gnuLongLink = undefined;

    const dest = safeTarDest(root, rawPath);
    if (!dest) continue;
    if (allowedDests && !isAllowedTarDest(dest, root, allowedDests)) continue;

    if (typeflag === '5') {
      await mkdir(dest, { recursive: true, mode: 0o700 });
    } else if (typeflag === '0' || typeflag === '\0') {
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      // User-only, keeping whether it runs, as a script in a scratch folder does.
      await writeFile(dest, payload, {
        mode: 0o600 | (mode > 0 ? mode & 0o100 : 0),
      });
      if (Number.isFinite(mtime) && mtime > 0) {
        const when = new Date(mtime * 1000);
        if (Number.isFinite(when.getTime())) await utimes(dest, when, when);
      }
      written.set(dest, payload.length);
    } else if (typeflag === '1') {
      // tar archives a file's second and later hard links as links to the first. Each copy counts
      // toward the limit, so a small archive of many links can't fill the disk.
      const target = safeLinkTarget(root, rawLink);
      const targetSize = target === undefined ? undefined : written.get(target);
      if (target === undefined || targetSize === undefined) continue;
      copied += targetSize;
      if (copied > MAX_ARCHIVE_BYTES) throw tooBig();
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      await copyFile(target, dest);
      written.set(dest, targetSize);
    }
  }
}

export function localMachine(
  gitEnv: (extra?: Readonly<Record<string, string>>) => NodeJS.ProcessEnv = (extra) => ({
    ...process.env,
    ...extra,
  }),
  conversationsUnreachable?: string
): MoveMachine {
  return {
    name: 'this computer',
    posix: process.platform !== 'win32',
    ...(conversationsUnreachable ? { conversationsUnreachable } : {}),
    async git(cwd, args, env) {
      const { stdout } = await execFileAsync('git', [...args], {
        cwd,
        encoding: 'utf8',
        maxBuffer: 50 * 1024 * 1024,
        timeout: GIT_TIMEOUT_MS,
        env: gitEnv(env),
      });
      return stdout.trim();
    },
    async upload(localPath, path) {
      await cp(localPath, path);
    },
    async download(path, localPath) {
      await cp(path, localPath);
    },
    async remove(path) {
      await rm(path, { force: true });
    },
    async exportFiles(folder, paths, localFolder, exclude) {
      if (!(await stat(folder).catch(() => null))?.isDirectory()) return false;
      for (const path of paths) {
        await cp(join(folder, path), join(localFolder, path), {
          recursive: true,
          preserveTimestamps: true,
          filter: copyFilter(exclude),
        });
      }
      return true;
    },
    async importFolder(localFolder, folder) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await cp(localFolder, folder, {
        recursive: true,
        preserveTimestamps: true,
        filter: isNotSymlink,
      });
    },
    async agentHomes() {
      return {
        claude: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
        codex: process.env.CODEX_HOME || join(homedir(), '.codex'),
        antigravity:
          process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity-cli'),
      };
    },
    async findCodexSessions(sessionsFolder, needle) {
      const found: string[] = [];
      for (const path of await walkFiles(sessionsFolder)) {
        if (!/rollout-.*\.jsonl$/.test(path)) continue;
        const line = await firstLine(path).catch(() => '');
        if (line.includes(needle)) found.push(relative(sessionsFolder, path).split(sep).join('/'));
      }
      return found;
    },
    async findAntigravitySessions(antigravityHome, workingDirectory) {
      const summariesPath = join(antigravityHome, 'conversation_summaries.db');
      if (!(await stat(summariesPath).catch(() => null))?.isFile()) return [];
      const posix = process.platform !== 'win32';
      const targetUri = normalizeWorkspaceUri(
        antigravityWorkspaceUri(workingDirectory, posix),
        posix
      );
      const ids: string[] = [];
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(summariesPath, { readOnly: true, timeout: 5000 });
        const rows = db
          .prepare('SELECT conversation_id, workspace_uris FROM conversation_summaries')
          .all() as { conversation_id?: unknown; workspace_uris?: unknown }[];
        for (const row of rows) {
          if (
            typeof row.conversation_id === 'string' &&
            typeof row.workspace_uris === 'string' &&
            isAgentSessionId(row.conversation_id) &&
            matchesAntigravityWorkspace(row.workspace_uris, targetUri, posix)
          ) {
            ids.push(row.conversation_id);
          }
        }
      } catch {
        return [];
      } finally {
        db?.close();
      }
      const paths: string[] = [];
      for (const id of ids) {
        const dbRel = `conversations/${id}.db`;
        const dbInfo = await lstat(join(antigravityHome, dbRel)).catch(() => null);
        if (!dbInfo?.isFile() || dbInfo.isSymbolicLink()) continue;
        paths.push(dbRel);
        for (const extra of [
          `conversations/${id}.db-wal`,
          `conversations/${id}.db-shm`,
          `annotations/${id}.pbtxt`,
        ]) {
          const info = await lstat(join(antigravityHome, extra)).catch(() => null);
          if (info?.isFile() && !info.isSymbolicLink()) {
            paths.push(extra);
          }
        }
        const brainRel = `brain/${id}`;
        const brainInfo = await lstat(join(antigravityHome, brainRel)).catch(() => null);
        if (brainInfo?.isDirectory() && !brainInfo.isSymbolicLink()) {
          paths.push(brainRel);
        }
      }
      return paths;
    },
  };
}

/** The script that prints Claude Code's, Codex's and Antigravity CLI's folders on a host, one per line. */
export const AGENT_HOMES_SCRIPT =
  'printf "%s\\n%s\\n%s\\n" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" "${CODEX_HOME:-$HOME/.codex}" "${ANTIGRAVITY_APP_DATA_DIR:-$HOME/.gemini/antigravity-cli}"';

/** Lists the Codex session files under `sessions` whose first line has `needle`. */
export function codexSessionsScript(sessionsFolder: string, needle: string): string {
  return [
    `cd -- ${shellQuotePosix(sessionsFolder)} 2>/dev/null || exit 0`,
    `find . -type f -name 'rollout-*.jsonl' | while IFS= read -r f; do`,
    `  head -n 1 "$f" | grep -qF -- ${shellQuotePosix(needle)} && printf '%s\\n' "\${f#./}"`,
    'done',
    'exit 0',
  ].join('\n');
}

/**
 * Lists the Antigravity CLI files and folders under `antigravityHome` belonging to `targetUri`.
 * Queries `conversation_summaries.db` via python3, sqlite3, or node (whichever is available).
 */
export function antigravitySessionsScript(antigravityHome: string, targetUri: string): string {
  const quotedHome = shellQuotePosix(antigravityHome);
  const quotedUri = shellQuotePosix(targetUri);
  const decodedUri = normalizeWorkspaceUri(targetUri, true);
  const sqliteNeedles = Array.from(
    new Set([targetUri, `${targetUri}/`, decodedUri, `${decodedUri}/`])
  );
  const grepFlags = sqliteNeedles.map((u) => `-e ${shellQuotePosix(`"${u}"`)}`).join(' ');
  return [
    `cd -- ${quotedHome} 2>/dev/null || exit 0`,
    '[ -f conversation_summaries.db ] || exit 0',
    'ids=""',
    'ok=0',
    'if command -v python3 >/dev/null 2>&1; then',
    `  if ids=$(python3 -c 'import json, sqlite3, sys, urllib.parse
target = urllib.parse.unquote(sys.argv[1]).rstrip("/")
conn = sqlite3.connect("file:conversation_summaries.db?mode=ro", uri=True, timeout=5)
for cid, uris in conn.execute("SELECT conversation_id, workspace_uris FROM conversation_summaries"):
    try:
        items = json.loads(uris)
    except Exception:
        continue
    if isinstance(items, list) and any(isinstance(u, str) and urllib.parse.unquote(u).rstrip("/") == target for u in items):
        print(cid)
' ${quotedUri} 2>/dev/null); then ok=1; fi`,
    'fi',
    'if [ "$ok" -eq 0 ] && command -v node >/dev/null 2>&1; then',
    `  if ids=$(node -e 'const { DatabaseSync } = require("node:sqlite");
const norm = (u) => { try { u = decodeURIComponent(u); } catch {} return u.length > 8 ? u.replace(/\\/+$/, "") : u; };
const target = norm(process.argv[1]);
const db = new DatabaseSync("conversation_summaries.db", { readOnly: true, timeout: 5000 });
for (const row of db.prepare("SELECT conversation_id, workspace_uris FROM conversation_summaries").all()) {
  try {
    const items = JSON.parse(row.workspace_uris);
    if (Array.isArray(items) && items.some((u) => typeof u === "string" && norm(u) === target)) console.log(row.conversation_id);
  } catch {}
}' -- ${quotedUri} 2>/dev/null); then ok=1; fi`,
    'fi',
    'if [ "$ok" -eq 0 ] && command -v sqlite3 >/dev/null 2>&1; then',
    `  ids=$(sqlite3 -readonly -cmd '.timeout 5000' -separator '	' conversation_summaries.db "SELECT conversation_id, workspace_uris FROM conversation_summaries" 2>/dev/null | grep -F ${grepFlags} | cut -f1)`,
    'fi',
    // Windows helpers can emit CRLF. A trailing CR makes the file checks miss the session.
    'printf "%s\\n" "$ids" | tr -d "\\r" | while IFS= read -r id; do',
    '  [ -n "$id" ] || continue',
    '  [ -f "conversations/$id.db" ] && [ ! -L "conversations/$id.db" ] || continue',
    '  printf "%s\\n" "conversations/$id.db"',
    '  [ -f "conversations/$id.db-wal" ] && [ ! -L "conversations/$id.db-wal" ] && printf "%s\\n" "conversations/$id.db-wal"',
    '  [ -f "conversations/$id.db-shm" ] && [ ! -L "conversations/$id.db-shm" ] && printf "%s\\n" "conversations/$id.db-shm"',
    '  [ -f "annotations/$id.pbtxt" ] && [ ! -L "annotations/$id.pbtxt" ] && printf "%s\\n" "annotations/$id.pbtxt"',
    '  [ -d "brain/$id" ] && [ ! -L "brain/$id" ] && printf "%s\\n" "brain/$id"',
    'done',
    'exit 0',
  ].join('\n');
}

/**
 * Writes a gzipped tar of `paths` in `folder` to stdout as base64, or `-` when it isn't there,
 * leaving out anything named one of `exclude`, at any depth.
 */
export function exportFilesScript(
  folder: string,
  paths: readonly string[],
  exclude: readonly string[] = []
): string {
  const tarPaths = paths.map((path) =>
    path === '.' || path.startsWith('./') ? path : `./${path}`
  );
  // GNU tar and bsdtar both match a pattern without a slash against each part of a path.
  const excludes = exclude.map((name) => `--exclude=${shellQuotePosix(name)} `).join('');
  return [
    `cd -- ${shellQuotePosix(folder)} 2>/dev/null || { printf -- -; exit 0; }`,
    'tmp=$(umask 077 && mktemp) || exit 1',
    `trap 'rm -f "$tmp"' EXIT`,
    `COPYFILE_DISABLE=1 tar -czf "$tmp" ${excludes}${tarPaths.map(shellQuotePosix).join(' ')} || exit 1`,
    'base64 < "$tmp"',
  ].join('\n');
}

export function sshMachine(name: string, transport: SshMoveTransport): MoveMachine {
  /** Streams a command's output into `file`, giving up once a transfer has taken too long. */
  const streamFor = async (command: string, file: Base64File): Promise<number> => {
    const abort = new AbortController();
    const limit = setTimeout(() => abort.abort(), TRANSFER_TIMEOUT_MS);
    try {
      return await transport.runStreaming(command, (data) => file.write(data), abort.signal);
    } catch (error) {
      if (abort.signal.aborted) throw new Error(`Copying from ${name} took too long.`);
      throw error;
    } finally {
      clearTimeout(limit);
    }
  };
  return {
    name,
    posix: true,
    async git(cwd, args, env) {
      const assignments = Object.entries(env ?? {}).map(
        ([key, value]) => `${key}=${shellQuotePosix(value)}`
      );
      const command = [
        `cd -- ${shellQuotePosix(cwd)} &&`,
        ...(assignments.length > 0 ? ['env', ...assignments] : []),
        'git',
        ...args.map(shellQuotePosix),
      ].join(' ');
      return (await transport.run(command, GIT_TIMEOUT_MS)).trim();
    },
    async upload(localPath, path) {
      await transport.runWithFileInput(
        `(umask 077 && cat > ${shellQuotePosix(path)})`,
        localPath,
        TRANSFER_TIMEOUT_MS
      );
    },
    async download(path, localPath) {
      const file = base64File(localPath);
      const code = await streamFor(`base64 < ${shellQuotePosix(path)}`, file).catch(
        async (error: unknown) => {
          await file.discard();
          throw error;
        }
      );
      if (code !== 0) {
        await file.discard();
        throw new Error(`Couldn't read ${path} on ${name}.`);
      }
      await file.finish();
    },
    async remove(path) {
      await transport.run(`rm -f ${shellQuotePosix(path)}`, GIT_TIMEOUT_MS);
    },
    async exportFiles(folder, paths, localFolder, exclude) {
      if (paths.length === 0) return true;
      const archive = `${localFolder}.tgz`;
      await mkdir(dirname(archive), { recursive: true });
      const file = base64File(archive);
      const code = await streamFor(exportFilesScript(folder, paths, exclude), file).catch(
        async (error: unknown) => {
          await file.discard();
          throw error;
        }
      );
      if (code !== 0) {
        await file.discard();
        throw new Error(`Couldn't copy ${folder} from ${name}.`);
      }
      // The script prints a lone `-` for a folder that isn't there.
      if (file.onlyMarker()) {
        await file.discard();
        return false;
      }
      await file.finish();
      try {
        await unpackSafeTarGz(archive, localFolder, paths.includes('.') ? undefined : paths);
      } finally {
        await rm(archive, { force: true });
      }
      return true;
    },
    async importFolder(localFolder, folder) {
      const archive = `${localFolder}.tgz`;
      // Run from the parent folder with relative names so GNU tar on Windows doesn't mistake `C:\...` for a remote host.
      await execFileAsync('tar', ['-czf', basename(archive), '-C', basename(localFolder), '.'], {
        cwd: dirname(archive),
        timeout: GIT_TIMEOUT_MS,
        // macOS tar would add a `._` file beside each file with extended attributes.
        env: { ...process.env, COPYFILE_DISABLE: '1' },
      });
      try {
        const quoted = shellQuotePosix(folder);
        await transport.runWithFileInput(
          `(umask 077 && mkdir -p -- ${quoted} && tar -xzf - -C ${quoted})`,
          archive,
          TRANSFER_TIMEOUT_MS
        );
      } finally {
        await rm(archive, { force: true });
      }
    },
    async agentHomes() {
      const [claude, codex, antigravity] = (await transport.run(AGENT_HOMES_SCRIPT, GIT_TIMEOUT_MS))
        .split('\n')
        .map((line) => line.trim());
      if (!claude || !codex || !antigravity) {
        throw new Error(`Couldn't find the agents' folders on ${name}.`);
      }
      return { claude, codex, antigravity };
    },
    async findCodexSessions(sessionsFolder, needle) {
      const output = await transport.run(
        codexSessionsScript(sessionsFolder, needle),
        TRANSFER_TIMEOUT_MS
      );
      return output
        .split('\n')
        .map((line) => line.trim())
        .filter(isSafeCodexSessionPath);
    },
    async findAntigravitySessions(antigravityHome, workingDirectory) {
      const targetUri = antigravityWorkspaceUri(workingDirectory, true);
      const output = await transport.run(
        antigravitySessionsScript(antigravityHome, targetUri),
        TRANSFER_TIMEOUT_MS
      );
      return output
        .split('\n')
        .map((line) => line.trim())
        .filter(isSafeAntigravitySessionPath);
    },
  };
}

interface Base64File {
  write(chunk: string): void;
  /** Whether all that arrived is the lone `-` a script prints for nothing to send. */
  onlyMarker(): boolean;
  finish(): Promise<void>;
  discard(): Promise<void>;
}

/** Decodes base64 into a file as it arrives in pieces, with line breaks anywhere. */
function base64File(localPath: string): Base64File {
  const out = createWriteStream(localPath);
  const done = new Promise<void>((resolve, reject) => {
    out.on('finish', resolve);
    out.on('error', reject);
  });
  done.catch(() => {});
  let carry = '';
  let wrote = false;
  return {
    write(chunk) {
      const text = carry + chunk.replace(/\s+/g, '');
      const whole = text.length - (text.length % 4);
      if (whole > 0) {
        out.write(Buffer.from(text.slice(0, whole), 'base64'));
        wrote = true;
      }
      carry = text.slice(whole);
    },
    onlyMarker: () => !wrote && carry === '-',
    async finish() {
      out.end(carry ? Buffer.from(carry, 'base64') : undefined);
      await done;
    },
    async discard() {
      out.destroy();
      await rm(localPath, { force: true });
    },
  };
}
