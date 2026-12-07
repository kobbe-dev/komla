/**
 * The two kinds of machine a workspace can move between, this computer and an SSH host, behind
 * the few operations a move needs: git in a folder, and copying files and folders to and from
 * this computer, where everything a move carries passes through.
 */
import { execFile } from 'child_process';
import { createWriteStream } from 'fs';
import {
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
import { homedir } from 'os';
import { basename, dirname, join, relative, resolve, sep } from 'path';
import { promisify } from 'util';
import { gunzip } from 'zlib';

import { shellQuotePosix } from '../../../shared/lib/shell-quote';

const execFileAsync = promisify(execFile);
const gunzipAsync = promisify(gunzip);

// A bundle or a big transcript can take a while over a slow link.
const TRANSFER_TIMEOUT_MS = 10 * 60_000;
const GIT_TIMEOUT_MS = 5 * 60_000;
// Codex starts each session file with its metadata, cwd included, on the first line.
const FIRST_LINE_BYTES = 256 * 1024;
// Caps uncompressed session archives so a malformed or hostile gzip stream cannot exhaust memory.
const MAX_SESSION_ARCHIVE_BYTES = 256 * 1024 * 1024;

export interface AgentHomes {
  /** Claude Code's folder: `$CLAUDE_CONFIG_DIR`, or `~/.claude`. */
  claude: string;
  /** Codex's folder: `$CODEX_HOME`, or `~/.codex`. */
  codex: string;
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
   * `['.']` copies the whole folder. Returns false when `folder` isn't there.
   */
  exportFiles(folder: string, paths: readonly string[], localFolder: string): Promise<boolean>;
  /** Copies the contents of `localFolder` into `folder` there, making it as needed. */
  importFolder(localFolder: string, folder: string): Promise<void>;
  agentHomes(): Promise<AgentHomes>;
  /**
   * The session files under Codex's `sessions` folder, relative to it, whose first line, where
   * Codex puts the session's metadata, has `needle`.
   */
  findCodexSessions(sessionsFolder: string, needle: string): Promise<string[]>;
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
  const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => []);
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

/** Whether `path` is a safe relative POSIX path to a Codex session file. */
function isSafeCodexSessionPath(path: string): boolean {
  if (!path || path.startsWith('/') || /[\0\r\n\\]/.test(path)) return false;
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('-'))) {
    return false;
  }
  return /^rollout-.*\.jsonl$/.test(parts[parts.length - 1]);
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

function parsePaxPath(payload: Buffer): string | undefined {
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
    if (record.startsWith('path=')) return record.slice('path='.length);
    offset = recordEnd;
  }
  return undefined;
}

/**
 * Unpacks a gzipped tar archive into `localFolder`, accepting only regular files and directories
 * inside `localFolder` (rejecting path traversal and skipping symlinks, hardlinks and device
 * nodes). Files are written user-only with their archived mtime preserved.
 */
async function unpackSafeTarGz(archive: string, localFolder: string): Promise<void> {
  const root = resolve(localFolder);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const tar = await gunzipAsync(await readFile(archive), {
    maxOutputLength: MAX_SESSION_ARCHIVE_BYTES,
  });
  let offset = 0;
  let paxPath: string | undefined;
  let gnuLongPath: string | undefined;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 500);
    const size = readTarNumber(header, 124, 136);
    const mtime = readTarNumber(header, 136, 148);
    const typeflag = String.fromCharCode(header[156]);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (!Number.isFinite(size) || size < 0 || dataEnd > tar.length) {
      throw new Error('The session archive was truncated.');
    }
    const payload = tar.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (typeflag === 'x') {
      paxPath = parsePaxPath(payload);
      continue;
    }
    if (typeflag === 'g') continue;
    if (typeflag === 'L') {
      gnuLongPath = payload.toString('utf8').replace(/\0+$/, '');
      continue;
    }

    const rawPath = paxPath ?? gnuLongPath ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = undefined;
    gnuLongPath = undefined;

    if (rawPath.startsWith('/') || /[\0\\]/.test(rawPath)) {
      throw new Error('Refused an unsafe path while unpacking agent sessions.');
    }
    const trimmed = rawPath.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    if (!trimmed || trimmed === '.') continue;
    const segments = trimmed.split('/');
    if (segments.some((segment) => !segment || segment === '..')) {
      throw new Error('Refused an unsafe path while unpacking agent sessions.');
    }
    const dest = resolve(root, ...segments);
    if (dest !== root && !dest.startsWith(`${root}${sep}`)) {
      throw new Error('Refused an unsafe path while unpacking agent sessions.');
    }

    if (typeflag === '5') {
      await mkdir(dest, { recursive: true, mode: 0o700 });
    } else if (typeflag === '0' || typeflag === '\0') {
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
      await writeFile(dest, payload, { mode: 0o600 });
      if (Number.isFinite(mtime) && mtime > 0) {
        const when = new Date(mtime * 1000);
        if (Number.isFinite(when.getTime())) await utimes(dest, when, when);
      }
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
    async exportFiles(folder, paths, localFolder) {
      if (!(await stat(folder).catch(() => null))?.isDirectory()) return false;
      for (const path of paths) {
        await cp(join(folder, path), join(localFolder, path), {
          recursive: true,
          preserveTimestamps: true,
          filter: isNotSymlink,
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
  };
}

/** The script that prints Claude Code's and Codex's folders on a host, one per line. */
export const AGENT_HOMES_SCRIPT =
  'printf "%s\\n%s\\n" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" "${CODEX_HOME:-$HOME/.codex}"';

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

/** Writes a gzipped tar of `paths` in `folder` to stdout as base64, or `-` when it isn't there. */
export function exportFilesScript(folder: string, paths: readonly string[]): string {
  const tarPaths = paths.map((path) =>
    path === '.' || path.startsWith('./') ? path : `./${path}`
  );
  return [
    `cd -- ${shellQuotePosix(folder)} 2>/dev/null || { printf -- -; exit 0; }`,
    'tmp=$(umask 077 && mktemp) || exit 1',
    `trap 'rm -f "$tmp"' EXIT`,
    `COPYFILE_DISABLE=1 tar -czf "$tmp" ${tarPaths.map(shellQuotePosix).join(' ')} || exit 1`,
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
    async exportFiles(folder, paths, localFolder) {
      if (paths.length === 0) return true;
      const archive = `${localFolder}.tgz`;
      await mkdir(dirname(archive), { recursive: true });
      const file = base64File(archive);
      const code = await streamFor(exportFilesScript(folder, paths), file).catch(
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
        await unpackSafeTarGz(archive, localFolder);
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
      const [claude, codex] = (await transport.run(AGENT_HOMES_SCRIPT, GIT_TIMEOUT_MS))
        .split('\n')
        .map((line) => line.trim());
      if (!claude || !codex) throw new Error(`Couldn't find the agents' folders on ${name}.`);
      return { claude, codex };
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
