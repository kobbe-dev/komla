import { execFile, spawn } from 'child_process';
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'fs';
import path from 'path';
import { promisify } from 'util';

import { is } from '@electron-toolkit/utils';

import {
  AGENT_CHAT_AGENT_IDS,
  AGENT_CHAT_AGENT_NAMES,
  AGENT_CHAT_CLIS,
  type AgentChatAgentId,
} from '../../../shared/types/agent-chat';
import { createLogger } from '../../lib/logger';
import { MAIN_BUNDLE_DIR } from '../../lib/module-path';
import { getShell } from '../../lib/shell';
import { isWslMode } from '../../lib/wsl';
import { getKomlaBasePath } from '../paths';

const execFileAsync = promisify(execFile);
const logger = createLogger('AgentChatLaunch');

/**
 * An adapter that serves an agent CLI over ACP, which Komla installs from npm into its own folder
 * the first time a chat needs it. It and every package it needs are pinned by the lockfile in
 * resources/acp-adapters/<folder>: an adapter runs with full access to the workspace, so new code
 * comes with a Komla update, not on its own.
 */
export interface AcpAdapter {
  /** Its folder in resources/acp-adapters, with the package.json and lockfile to install. */
  folder: string;
  packageName: string;
  version: string;
  /** The variable that points the adapter at the user's own CLI, so it uses their login. */
  cliPathVariable: string;
}

interface AgentLaunchSpec {
  /** The CLI on PATH that the agent is. */
  cli: string;
  /** Arguments that make the CLI itself serve ACP, for an agent that needs no adapter. */
  acpArgs?: string[];
  adapter?: AcpAdapter;
}

export const AGENT_LAUNCH_SPECS: Record<AgentChatAgentId, AgentLaunchSpec> = {
  claude: {
    cli: AGENT_CHAT_CLIS.claude,
    adapter: {
      folder: 'claude',
      packageName: '@agentclientprotocol/claude-agent-acp',
      version: '0.113.0',
      cliPathVariable: 'CLAUDE_CODE_EXECUTABLE',
    },
  },
  codex: {
    cli: AGENT_CHAT_CLIS.codex,
    adapter: {
      folder: 'codex',
      packageName: '@agentclientprotocol/codex-acp',
      version: '2.12.1',
      cliPathVariable: 'CODEX_PATH',
    },
  },
  antigravity: { cli: AGENT_CHAT_CLIS.antigravity, acpArgs: ['acp'] },
};

export interface AgentProcessCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** Set when `args` is one command line for cmd.exe, already quoted. */
  windowsVerbatimArguments?: boolean;
}

/**
 * How to run `file` with `args`. Node runs a Windows .cmd or .bat script, such as npm or a CLI
 * npm installed, only through cmd.exe, which takes one command line: each part is quoted, so a
 * path with spaces, such as C:\Program Files, stays whole.
 */
export function processCommand(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv
): AgentProcessCommand {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) {
    return { command: file, args, env };
  }
  const line = [file, ...args].map((part) => `"${part}"`).join(' ');
  return {
    command: env.ComSpec ?? env.COMSPEC ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    env,
    windowsVerbatimArguments: true,
  };
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    if (process.platform !== 'win32') accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Where a CLI is on the PATH of `env`, or null when it isn't there. */
export function resolveExecutable(name: string, env: NodeJS.ProcessEnv): string | null {
  const pathValue = env.PATH ?? env.Path ?? '';
  const pathApi = process.platform === 'win32' ? path.win32 : path.posix;
  const extensions =
    process.platform === 'win32' ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const directory of pathValue.split(pathApi.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = pathApi.join(directory, name + extension);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

/** The adapter's folder in a Komla folder's acp-adapters, one for each version. */
export function adapterFolderName(adapter: AcpAdapter): string {
  return `${adapter.packageName.replace(/^@/, '').replace(/\//g, '-')}-${adapter.version}`;
}

function adapterDirectory(adapter: AcpAdapter): string {
  return path.join(getKomlaBasePath(), 'acp-adapters', adapterFolderName(adapter));
}

/**
 * `npm ci` installs exactly what the lockfile says, checked against its hashes, without the CLI
 * binaries the adapters' packages would bring as optional dependencies, since an adapter runs the
 * user's own CLI. The adapters need no install scripts, and none from their dependencies run.
 */
export const ADAPTER_INSTALL_ARGS = [
  'ci',
  '--omit=optional',
  '--no-audit',
  '--no-fund',
  '--ignore-scripts',
  '--loglevel=error',
];

/** The adapter's entry script, read from its package's `bin`. */
function adapterEntry(adapter: AcpAdapter): string | null {
  const packageDir = path.join(adapterDirectory(adapter), 'node_modules', adapter.packageName);
  try {
    const manifest = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as {
      bin?: string | Record<string, string>;
    };
    const bin =
      typeof manifest.bin === 'string' ? manifest.bin : Object.values(manifest.bin ?? {})[0];
    if (!bin) return null;
    const entry = path.join(packageDir, bin);
    return existsSync(entry) ? entry : null;
  } catch {
    return null;
  }
}

/** The adapter's package.json and lockfile, which Komla ships. */
export function bundledAdapterDirectory(adapter: AcpAdapter): string {
  const resources = is.dev ? path.join(MAIN_BUNDLE_DIR, '../../resources') : process.resourcesPath;
  return path.join(resources, 'acp-adapters', adapter.folder);
}

const installs = new Map<string, Promise<string>>();

/** Installs the adapter once. Returns its entry script. */
async function ensureAdapter(adapter: AcpAdapter, env: NodeJS.ProcessEnv): Promise<string> {
  const installed = adapterEntry(adapter);
  if (installed) return installed;
  const key = `${adapter.packageName}@${adapter.version}`;
  let install = installs.get(key);
  if (!install) {
    install = installAdapter(adapter, env).finally(() => installs.delete(key));
    installs.set(key, install);
  }
  return install;
}

async function installAdapter(adapter: AcpAdapter, env: NodeJS.ProcessEnv): Promise<string> {
  const npm = resolveExecutable('npm', env);
  if (!npm) {
    throw new Error(
      `Installing the ACP adapter for this agent needs npm, which isn't on your PATH. Install Node.js, then try again.`
    );
  }
  const target = adapterDirectory(adapter);
  // Into a folder of its own first, so a failed install never leaves a half one in its place.
  const staging = `${target}.partial-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  logger.info('Installing ACP adapter', { adapter: adapter.packageName, version: adapter.version });
  try {
    const bundled = bundledAdapterDirectory(adapter);
    for (const file of ['package.json', 'package-lock.json']) {
      copyFileSync(path.join(bundled, file), path.join(staging, file));
    }
    const install = processCommand(npm, ADAPTER_INSTALL_ARGS, withoutNpmSettings(env));
    await execFileAsync(install.command, install.args, {
      cwd: staging,
      env: install.env,
      timeout: 5 * 60_000,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
      windowsVerbatimArguments: install.windowsVerbatimArguments,
    });
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(
      `Couldn't install ${adapter.packageName}: ${stderr?.split('\n').slice(-3).join(' ') || String(error)}`
    );
  }
  const entry = adapterEntry(adapter);
  if (!entry) throw new Error(`${adapter.packageName} installed without an entry script.`);
  return entry;
}

/**
 * The environment without the settings an `npm run` that started Komla passes down, such as its
 * project's own allowed scripts, which would apply to the adapter's install too.
 */
function withoutNpmSettings(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^npm_/i.test(key)));
}

const SHELL_PATH_MARKER = '__KOMLA_SHELL_PATH__';
const SHELL_PATH_TIMEOUT_MS = 10_000;

/**
 * PATH as the user's login shell sets it, which is where Komla's terminals find agent CLIs. An app
 * opened from the Dock or a launcher gets only a bare PATH of its own. Null on Windows, whose PATH
 * comes from the registry, or when the shell doesn't answer.
 *
 * The shell runs in a session of its own, so an interactive one can't stop Komla with SIGTTIN, and
 * the timeout kills it with all it started.
 */
function loginShellPath(env: NodeJS.ProcessEnv): Promise<string | null> {
  if (process.platform === 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    let stdout = '';
    const child = spawn(getShell(), ['-ilc', `echo ${SHELL_PATH_MARKER}; printenv PATH`], {
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }, SHELL_PATH_TIMEOUT_MS);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    const finish = () => {
      clearTimeout(timer);
      const printed = stdout.split(SHELL_PATH_MARKER).at(-1)?.trim().split('\n')[0]?.trim();
      resolve(stdout.includes(SHELL_PATH_MARKER) && printed ? printed : null);
    };
    child.on('error', finish);
    child.on('close', finish);
  });
}

/** `env` with the login shell's PATH first, then the directories only Komla's PATH has. */
async function withLoginShellPath(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  return withShellPath(env, await loginShellPath(env));
}

function withShellPath(env: NodeJS.ProcessEnv, shellPath: string | null): NodeJS.ProcessEnv {
  if (!shellPath) return env;
  const directories = [...shellPath.split(':'), ...(env.PATH ?? '').split(':')].filter(Boolean);
  return { ...env, PATH: [...new Set(directories)].join(':') };
}

const WSL_UNSUPPORTED =
  'Agent chats run on Windows itself for now, so they don’t start while Komla’s terminals run in WSL.';

// Komla's own binary runs an adapter as Node, but what the adapter starts, the agent CLI and its
// commands, must not: an Electron app the agent opens would run as plain Node too.
const CLEAR_RUN_AS_NODE = 'data:text/javascript,delete process.env.ELECTRON_RUN_AS_NODE';

/** Why chats don't start on this computer, when they don't. */
export function localChatsUnsupported(): string | null {
  return isWslMode() ? WSL_UNSUPPORTED : null;
}

/**
 * The agents whose CLI a chat started here would find, looked up as `resolveAgentCommand` does,
 * or null when the login shell didn't say its PATH: Komla's own PATH alone would miss agents
 * that a chat started once the shell answers would find.
 */
export async function installedLocalAgents(
  komlaEnv: NodeJS.ProcessEnv
): Promise<AgentChatAgentId[] | null> {
  const shellPath = await loginShellPath(komlaEnv);
  if (shellPath === null && process.platform !== 'win32') return null;
  const env = withShellPath(komlaEnv, shellPath);
  return AGENT_CHAT_AGENT_IDS.filter(
    (agent) => resolveExecutable(AGENT_LAUNCH_SPECS[agent].cli, env) !== null
  );
}

/**
 * The command that serves the agent over ACP on stdio: the CLI itself where it can, else its
 * adapter run by Komla's own Node, pointed at the user's CLI.
 */
export async function resolveAgentCommand(
  agent: AgentChatAgentId,
  komlaEnv: NodeJS.ProcessEnv,
  onProgress: (detail: string) => void
): Promise<AgentProcessCommand> {
  if (isWslMode()) throw new Error(WSL_UNSUPPORTED);
  const spec = AGENT_LAUNCH_SPECS[agent];
  const env = await withLoginShellPath(komlaEnv);
  const cli = resolveExecutable(spec.cli, env);
  if (!cli) {
    throw new Error(
      `${AGENT_CHAT_AGENT_NAMES[agent]} isn't installed: \`${spec.cli}\` isn't on your PATH.`
    );
  }
  if (!spec.adapter) {
    return processCommand(cli, spec.acpArgs ?? [], env);
  }
  if (!adapterEntry(spec.adapter)) onProgress(`Installing ${spec.adapter.packageName}…`);
  const entry = await ensureAdapter(spec.adapter, env);
  return {
    command: process.execPath,
    args: ['--import', CLEAR_RUN_AS_NODE, entry],
    env: { ...env, ELECTRON_RUN_AS_NODE: '1', [spec.adapter.cliPathVariable]: cli },
  };
}
