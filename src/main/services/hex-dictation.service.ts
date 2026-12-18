import { execFile } from 'child_process';
import { accessSync, constants, readdirSync, statSync } from 'fs';
import { homedir } from 'os';
import path from 'path';

import { createLogger } from '../lib/logger';
import { buildTerminalEnv } from '../lib/shell';

import type {
  HexCaptureState,
  HexDictationAction,
  HexDictationResult,
  HexStatus,
} from '../../shared/types/hex';

// Hex (github.com/anomalyco/hex) is a dictation app with a `hex` CLI made for other
// programs: `hex dictation start` records, and Hex pastes the text into whatever has
// focus. Komla drives it through that CLI rather than its local API, whose discovery
// file isn't documented.

const logger = createLogger('HexDictation');

/** The CLI's exit code when Hex isn't running; control commands never launch it. */
const EXIT_NOT_RUNNING = 3;
const CONTROL_TIMEOUT_MS = 15_000;
const STATUS_TIMEOUT_MS = 5_000;
const LAUNCH_TIMEOUT_MS = 30_000;
/** After `hex start`, how long to keep retrying a command that found Hex not running yet. */
const LAUNCH_WAIT_MS = 10_000;
const LAUNCH_RETRY_MS = 500;

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type HexExec = (file: string, args: string[], timeoutMs: number) => Promise<ExecResult>;

const ENV_TTL_MS = 60_000;
let envCache: { env: NodeJS.ProcessEnv; at: number } | null = null;

/** The terminal environment, kept a minute: on Windows building it runs `reg` twice, blocking. */
function terminalEnv(): NodeJS.ProcessEnv {
  const now = Date.now();
  if (!envCache || now - envCache.at > ENV_TTL_MS) envCache = { env: buildTerminalEnv(), at: now };
  return envCache.env;
}

const defaultExec: HexExec = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { env: terminalEnv(), timeout: timeoutMs, windowsHide: true },
      (error, stdout, stderr) => {
        let exitCode = 0;
        if (error) {
          const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
          exitCode = typeof code === 'number' ? code : -1;
        }
        resolve({ exitCode, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    );
    child.stdin?.end();
  });

/**
 * Whether `filePath` is an executable file whose name matches exactly. On macOS the
 * file system ignores case, so a check for Hex.app/Contents/MacOS/hex would otherwise
 * find the GUI binary `Hex` of another app by that name, and run it.
 */
function isExactExecutable(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (process.platform !== 'win32') accessSync(filePath, constants.X_OK);
    const name = path.basename(filePath);
    return readdirSync(path.dirname(filePath)).includes(name);
  } catch {
    return false;
  }
}

/** Where Hex's installers put the CLI, then the CLI on PATH. */
export function hexCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = terminalEnv(),
  home: string = homedir()
): string[] {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const known: string[] = [];
  if (platform === 'darwin') {
    known.push(
      '/Applications/Hex.app/Contents/MacOS/hex',
      pathApi.join(home, 'Applications/Hex.app/Contents/MacOS/hex')
    );
  } else if (platform === 'win32') {
    const appData = env.APPDATA ?? pathApi.join(home, 'AppData', 'Roaming');
    known.push(pathApi.join(appData, 'hex', 'bin', 'hex.com'));
  } else {
    known.push(pathApi.join(home, '.local/bin/hex'), '/usr/bin/hex', '/usr/local/bin/hex');
  }
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path');
  const directories = (pathKey ? (env[pathKey] ?? '') : '')
    .split(pathApi.delimiter)
    .filter(Boolean);
  // Terminals on Windows run hex.com, the console build; hex.exe is the app.
  const names = platform === 'win32' ? ['hex.com'] : ['hex'];
  const onPath = directories.flatMap((dir) => names.map((name) => pathApi.join(dir, name)));
  return [...new Set([...known, ...onPath])];
}

function parseJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function captureState(status: Record<string, unknown> | null): HexCaptureState {
  const capture = status?.capture;
  const state =
    capture && typeof capture === 'object' ? (capture as Record<string, unknown>).state : null;
  return state === 'idle' || state === 'recording' || state === 'transcribing' ? state : 'unknown';
}

/** The answer of a control command, from its JSON and exit code. */
export function controlResult({ exitCode, stdout, stderr }: ExecResult): HexDictationResult {
  const json = parseJson(stdout);
  if (exitCode === 0 && json?.status !== 'error') {
    return { ok: true, changed: json?.changed !== false };
  }
  const code =
    typeof json?.code === 'string'
      ? json.code
      : exitCode === EXIT_NOT_RUNNING
        ? 'not-running'
        : 'failed';
  const message =
    typeof json?.message === 'string' && json.message
      ? json.message
      : stderr.trim() || `hex exited with code ${exitCode}`;
  return { ok: false, code, message };
}

/** A Hex CLI answers `status --json` with JSON, or exits 3 when Hex isn't running. */
function looksLikeHex({ exitCode, stdout }: ExecResult): boolean {
  if (exitCode === EXIT_NOT_RUNNING) return true;
  const json = parseJson(stdout);
  return exitCode === 0 && json !== null && ('capture' in json || 'app_version' in json);
}

export function createHexDictation({
  exec = defaultExec,
  candidates = () => hexCandidates(),
  isExecutable = isExactExecutable,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: {
  exec?: HexExec;
  candidates?: () => string[];
  isExecutable?: (filePath: string) => boolean;
  sleep?: (ms: number) => Promise<void>;
} = {}) {
  let cachedPath: string | null = null;

  /** The Hex CLI, found again whenever the last one found is gone. */
  async function findHex(): Promise<{ path: string; status: ExecResult } | null> {
    const tried = new Set<string>();
    const tryCandidate = async (candidate: string) => {
      if (tried.has(candidate)) return null;
      tried.add(candidate);
      if (!isExecutable(candidate)) return null;
      const status = await exec(candidate, ['status', '--json'], STATUS_TIMEOUT_MS);
      if (!looksLikeHex(status)) return null;
      if (cachedPath !== candidate) logger.info('Found Hex', { path: candidate });
      cachedPath = candidate;
      return { path: candidate, status };
    };
    // The list is built only when the last Hex found is gone: Komla asks often while dictating.
    if (cachedPath) {
      const found = await tryCandidate(cachedPath);
      if (found) return found;
    }
    for (const candidate of candidates()) {
      const found = await tryCandidate(candidate);
      if (found) return found;
    }
    cachedPath = null;
    return null;
  }

  async function getStatus(): Promise<HexStatus> {
    const found = await findHex();
    if (!found) return { installed: false, running: false, capture: 'unknown' };
    const running = found.status.exitCode === 0;
    return {
      installed: true,
      running,
      capture: running ? captureState(parseJson(found.status.stdout)) : 'unknown',
    };
  }

  async function dictation(action: HexDictationAction): Promise<HexDictationResult> {
    const found = await findHex();
    if (!found) return { ok: false, code: 'not-installed', message: 'Hex isn’t installed.' };
    const run = () => exec(found.path, ['dictation', action, '--json'], CONTROL_TIMEOUT_MS);
    if (found.status.exitCode !== EXIT_NOT_RUNNING) return controlResult(await run());
    // Hex isn't running. Stop and cancel have nothing to act on; start and toggle open it.
    if (action === 'stop' || action === 'cancel') {
      return { ok: false, code: 'not-recording', message: 'Hex isn’t running.' };
    }
    logger.info('Starting Hex for dictation');
    const launch = await exec(found.path, ['start', '--json'], LAUNCH_TIMEOUT_MS);
    if (launch.exitCode !== 0) return controlResult(launch);
    const deadline = Date.now() + LAUNCH_WAIT_MS;
    for (;;) {
      const result = controlResult(await run());
      if (result.ok || result.code !== 'not-running' || Date.now() >= deadline) return result;
      await sleep(LAUNCH_RETRY_MS);
    }
  }

  return { getStatus, dictation };
}

export const hexDictationService = createHexDictation();
