import { execFile } from 'child_process';
import { homedir } from 'os';
import { join } from 'path';

import { hostToolEnv } from '../../lib/host-tool-env';

/** What `agy usage --json` gave: its output, a sign-in to ask for, or why it failed. */
export type AntigravityUsageRun =
  | { kind: 'ok'; output: unknown }
  | { kind: 'signed-out' }
  | { kind: 'not-installed' }
  | { kind: 'failed'; reason: string };

export type RunAntigravityUsage = () => Promise<AntigravityUsageRun>;

const RUN_TIMEOUT_MS = 30_000;

/** Antigravity CLI's installer puts `agy` here, which a GUI app's PATH can leave out on macOS. */
function agyInstallDir(): string {
  return join(homedir(), '.local', 'bin');
}

/** Komla's PATH, with Homebrew's directories and `agy`'s install directory. */
export function agyEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = hostToolEnv(source);
  if (process.platform === 'win32') return env;
  const dirs = (env.PATH ?? '').split(':').filter(Boolean);
  if (dirs.includes(agyInstallDir())) return env;
  return { ...env, PATH: [...dirs, agyInstallDir()].join(':') };
}

/** Classifies a finished run. */
export function classifyAntigravityRun(
  error: (Error & { code?: unknown }) | null,
  stdout: string,
  stderr: string
): AntigravityUsageRun {
  if (error?.code === 'ENOENT') return { kind: 'not-installed' };
  if (!error) {
    try {
      return { kind: 'ok', output: JSON.parse(stdout) };
    } catch {
      // Read as a failure below.
    }
  }
  if (/please sign in/i.test(`${stdout}\n${stderr}`)) return { kind: 'signed-out' };
  return { kind: 'failed', reason: stderr.trim() || error?.message || 'output was not JSON' };
}

/**
 * Antigravity's usage, as `agy usage` shows it. Its sign-in lasts an hour, and `agy` renews it,
 * so Komla asks `agy` rather than Antigravity's service with the token on disk.
 */
export const runAntigravityUsage: RunAntigravityUsage = () =>
  new Promise((resolve) => {
    const child = execFile(
      'agy',
      ['usage', '--json'],
      { env: agyEnv(), timeout: RUN_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => resolve(classifyAntigravityRun(error, stdout, stderr))
    );
    // A run that asks for input gets none rather than waiting for it.
    child.stdin?.end();
  });
