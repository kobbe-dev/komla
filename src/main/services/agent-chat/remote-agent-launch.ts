import { readFileSync } from 'fs';
import path from 'path';

import { shellQuotePosix } from '../../../shared/lib/shell-quote';
import {
  AGENT_CHAT_AGENT_IDS,
  AGENT_CHAT_AGENT_NAMES,
  type AgentChatAgentId,
} from '../../../shared/types/agent-chat';
import { createLogger } from '../../lib/logger';
import { sshConnectionService } from '../ssh-connection.service';
import { sshWorkspaceService } from '../ssh-workspace.service';

import {
  ADAPTER_INSTALL_ARGS,
  AGENT_LAUNCH_SPECS,
  adapterFolderName,
  bundledAdapterDirectory,
  type AcpAdapter,
} from './agent-launch';

import type { SshHost } from '../../../shared/types';
import type { ChildProcessWithoutNullStreams } from 'child_process';

const logger = createLogger('AgentChatRemoteLaunch');

const INSTALL_TIMEOUT_MS = 5 * 60_000;
/** How long looking up the host's agents gets, its login shell's 10 seconds included. */
const INSTALLED_AGENTS_TIMEOUT_MS = 20_000;
const FOUND_MARKER = '__komla_agent_found__';
const NO_SHELL_PATH_MARKER = '__komla_no_shell_path__';
const SHELL_PATH_MARKER = '__KOMLA_SHELL_PATH__';
/** The oldest Node the adapters run on. */
const MIN_NODE_MAJOR = 22;

/** Where an SSH workspace's chat runs: its host and its folder there. */
export interface RemoteAgentTarget {
  host: SshHost;
  remoteDirectory: string;
}

/** How long the host's login shell gets to say its PATH. */
const SHELL_PATH_TIMEOUT_SECONDS = 10;

/**
 * Shell that puts PATH as the host's login shell sets it, which is where its terminals find agent
 * CLIs: ssh runs a command without reading the shell's startup files. Only PATH comes back, after
 * a marker, so whatever those files print can't reach the agent's stdout. A shell that doesn't
 * answer in time is killed, leaving PATH as it is: in plain `sh`, as macOS has no `timeout`, with
 * SIGKILL, as an interactive shell ignores SIGTERM, and through a private file, as whatever the
 * shell left running could hold a pipe open. Without one, PATH stays as it is.
 */
const LOGIN_SHELL_PATH = [
  'komla_path=',
  'if komla_out=$(mktemp 2>/dev/null); then',
  `  "\${SHELL:-/bin/sh}" -ilc 'echo ${SHELL_PATH_MARKER}; printenv PATH' </dev/null >"$komla_out" 2>/dev/null &`,
  '  komla_shell=$!',
  `  (sleep ${SHELL_PATH_TIMEOUT_SECONDS}; kill -KILL "$komla_shell") </dev/null >/dev/null 2>&1 &`,
  '  komla_timer=$!',
  '  { wait "$komla_shell"; } 2>/dev/null',
  '  kill "$komla_timer" 2>/dev/null',
  `  komla_path=$(sed -n '/^${SHELL_PATH_MARKER}$/{n;p;}' "$komla_out" | tail -n 1)`,
  '  rm -f "$komla_out"',
  'fi',
  'if [ -n "$komla_path" ]; then PATH="$komla_path:$PATH"; export PATH; fi',
].join('\n');

function missing(message: string): string {
  return `{ printf '%s\\n' ${shellQuotePosix(message)} >&2; exit 127; }`;
}

/** The adapter's entry script inside its package, as its bundled lockfile records it. */
export function adapterBin(adapter: AcpAdapter): string {
  const lockfile = JSON.parse(
    readFileSync(path.join(bundledAdapterDirectory(adapter), 'package-lock.json'), 'utf8')
  ) as { packages: Record<string, { bin?: string | Record<string, string> }> };
  const bin = lockfile.packages[`node_modules/${adapter.packageName}`]?.bin;
  const entry = typeof bin === 'string' ? bin : Object.values(bin ?? {})[0];
  if (!entry) throw new Error(`${adapter.packageName} has no entry script.`);
  return entry;
}

function remoteAdapterDirectory(basePath: string, adapter: AcpAdapter): string {
  return path.posix.join(basePath, 'acp-adapters', adapterFolderName(adapter));
}

/**
 * The script that installs the adapter on the host from its lockfile, which comes on stdin, into a
 * folder of its own first, so a failed install never leaves a half one in its place.
 */
export function remoteInstallScript(
  adapter: AcpAdapter,
  directory: string,
  entry: string,
  packageJson: string,
  hostName: string
): string {
  const quoted = shellQuotePosix(directory);
  return [
    LOGIN_SHELL_PATH,
    `command -v npm >/dev/null 2>&1 || ${missing(`Installing ${adapter.packageName} on ${hostName} needs npm, which isn't on its PATH. Install Node.js there, then try again.`)}`,
    `staging=${quoted}.partial-$$`,
    'rm -rf "$staging" && mkdir -p "$staging" || exit 1',
    'cat > "$staging/package-lock.json" || exit 1',
    `printf '%s' ${shellQuotePosix(packageJson)} > "$staging/package.json" || exit 1`,
    `if ! (cd "$staging" && npm ${ADAPTER_INSTALL_ARGS.join(' ')} >&2); then rm -rf "$staging"; exit 1; fi`,
    // Another install that finished first is kept, as its agent may be running from it.
    `if [ -f ${shellQuotePosix(entry)} ]; then rm -rf "$staging"; exit 0; fi`,
    `rm -rf ${quoted} && mv "$staging" ${quoted}`,
  ].join('\n');
}

/**
 * The script that prints a marker line for each agent whose CLI is on the host's PATH, as the
 * launch script finds it, or one saying the login shell didn't tell its PATH.
 */
export function remoteInstalledAgentsScript(): string {
  return [
    LOGIN_SHELL_PATH,
    `[ -n "$komla_path" ] || { echo ${NO_SHELL_PATH_MARKER}; exit 0; }`,
    ...AGENT_CHAT_AGENT_IDS.map((agent) => {
      const cli = shellQuotePosix(AGENT_LAUNCH_SPECS[agent].cli);
      return `command -v ${cli} >/dev/null 2>&1 && echo ${FOUND_MARKER} ${agent}`;
    }),
    'true',
  ].join('\n');
}

/**
 * The agents the script's output marks found, or null when the host's login shell didn't say its
 * PATH, as the bare one would miss agents a chat started later finds.
 */
export function parseRemoteInstalledAgents(stdout: string): AgentChatAgentId[] | null {
  const lines = stdout.split('\n').map((line) => line.trim());
  if (lines.includes(NO_SHELL_PATH_MARKER)) return null;
  const found = new Set(
    lines
      .filter((line) => line.startsWith(`${FOUND_MARKER} `))
      .map((line) => line.slice(FOUND_MARKER.length + 1))
  );
  return AGENT_CHAT_AGENT_IDS.filter((agent) => found.has(agent));
}

/**
 * The agents installed on the host. It runs in the background, so ssh asks for no password: a
 * host that would need one throws, as does one that's disconnected.
 */
export async function installedRemoteAgents(host: SshHost): Promise<AgentChatAgentId[] | null> {
  // ssh hands the command to the user's shell, which may not be a POSIX one.
  const stdout = await sshConnectionService.run(
    host,
    `sh -c ${shellQuotePosix(remoteInstalledAgentsScript())}`,
    { timeout: INSTALLED_AGENTS_TIMEOUT_MS, prompt: false }
  );
  return parseRemoteInstalledAgents(stdout);
}

/** The script that serves the agent over ACP on the host's stdio, in the workspace's folder. */
export function remoteLaunchScript(
  agent: AgentChatAgentId,
  remoteDirectory: string,
  env: Record<string, string>,
  hostName: string,
  adapterEntry: string | null
): string {
  const spec = AGENT_LAUNCH_SPECS[agent];
  const name = AGENT_CHAT_AGENT_NAMES[agent];
  const lines = [
    `cd ${shellQuotePosix(remoteDirectory)} || exit 1`,
    LOGIN_SHELL_PATH,
    ...Object.entries(env).map(([key, value]) => `export ${key}=${shellQuotePosix(value)}`),
    `cli=$(command -v ${shellQuotePosix(spec.cli)}) || ${missing(`${name} isn't installed on ${hostName}: \`${spec.cli}\` isn't on its PATH.`)}`,
  ];
  if (!spec.adapter || !adapterEntry) {
    const args = (spec.acpArgs ?? []).map(shellQuotePosix).join(' ');
    return [...lines, `exec "$cli" ${args}`].join('\n');
  }
  return [
    ...lines,
    `node=$(command -v node) || ${missing(`${name} chats need Node.js ${MIN_NODE_MAJOR} or later on ${hostName}, and node isn't on its PATH.`)}`,
    `[ "$("$node" -p 'process.versions.node.split(".")[0]')" -ge ${MIN_NODE_MAJOR} ] 2>/dev/null || ${missing(`${name} chats need Node.js ${MIN_NODE_MAJOR} or later on ${hostName}.`)}`,
    `${spec.adapter.cliPathVariable}="$cli" exec "$node" ${shellQuotePosix(adapterEntry)}`,
  ].join('\n');
}

/**
 * Installs under way, by host and adapter, so chats starting together share one and each hears
 * its progress.
 */
const remoteInstalls = new Map<
  string,
  { entry: Promise<string>; listeners: Set<(detail: string) => void> }
>();

/** Installs the agent's adapter on the host once. Returns its entry script there. */
function ensureRemoteAdapter(
  host: SshHost,
  adapter: AcpAdapter,
  onProgress: (detail: string) => void
): Promise<string> {
  const key = `${host.id}\0${adapterFolderName(adapter)}`;
  const shared = remoteInstalls.get(key);
  if (shared) {
    shared.listeners.add(onProgress);
    return shared.entry;
  }
  const listeners = new Set([onProgress]);
  const entry = installRemoteAdapter(host, adapter, (detail) => {
    for (const listener of listeners) listener(detail);
  }).finally(() => remoteInstalls.delete(key));
  remoteInstalls.set(key, { entry, listeners });
  return entry;
}

async function installRemoteAdapter(
  host: SshHost,
  adapter: AcpAdapter,
  onProgress: (detail: string) => void
): Promise<string> {
  const basePath = await sshWorkspaceService.resolveWorkspaceBasePath(host.id);
  const directory = remoteAdapterDirectory(basePath, adapter);
  const entry = path.posix.join(
    directory,
    'node_modules',
    adapter.packageName,
    adapterBin(adapter)
  );
  const installed = await sshConnectionService.run(
    host,
    `test -f ${shellQuotePosix(entry)} && echo yes || true`
  );
  if (installed.trim() === 'yes') return entry;
  onProgress(`Installing ${adapter.packageName} on ${host.name}…`);
  logger.info('Installing ACP adapter on SSH host', {
    hostId: host.id,
    adapter: adapter.packageName,
    version: adapter.version,
  });
  const bundled = bundledAdapterDirectory(adapter);
  const packageJson = readFileSync(path.join(bundled, 'package.json'), 'utf8');
  const lockfile = readFileSync(path.join(bundled, 'package-lock.json'), 'utf8');
  try {
    await sshConnectionService.runWithInput(
      host,
      remoteInstallScript(adapter, directory, entry, packageJson, host.name),
      lockfile,
      { timeout: INSTALL_TIMEOUT_MS }
    );
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(
      stderr?.split('\n').slice(-3).join(' ') ||
        `Couldn't install ${adapter.packageName} on ${host.name}: ${String(error)}`
    );
  }
  return entry;
}

/**
 * Starts the agent on the SSH workspace's host, served over ACP on the ssh's stdio. An agent that
 * needs an adapter gets it installed there once, run by the host's Node and pointed at its CLI.
 */
export async function startRemoteAgent(
  agent: AgentChatAgentId,
  target: RemoteAgentTarget,
  env: Record<string, string>,
  onProgress: (detail: string) => void
): Promise<ChildProcessWithoutNullStreams> {
  const { host } = target;
  onProgress(`Connecting to ${host.name}…`);
  const adapter = AGENT_LAUNCH_SPECS[agent].adapter;
  const entry = adapter ? await ensureRemoteAdapter(host, adapter, onProgress) : null;
  onProgress(`Starting ${AGENT_CHAT_AGENT_NAMES[agent]} on ${host.name}…`);
  const script = remoteLaunchScript(agent, target.remoteDirectory, env, host.name, entry);
  // ssh hands the command to the user's shell, which may not be a POSIX one.
  return sshConnectionService.openSession(host, `sh -c ${shellQuotePosix(script)}`);
}
