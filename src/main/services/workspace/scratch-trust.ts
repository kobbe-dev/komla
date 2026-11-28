import { realpathSync, statSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';

import { createLogger } from '../../lib/logger';
import { isSamePath } from '../../lib/same-path';
import {
  readUserConfigFile,
  readUserJsonObjectFile,
  writeUserConfigFile,
} from '../../lib/user-config-file';
import { isWslMode } from '../../lib/wsl';

const logger = createLogger('ScratchTrust');

interface ClaudeJson {
  projects?: Record<string, { hasTrustDialogAccepted?: boolean; [key: string]: unknown }>;
  [key: string]: unknown;
}

/** How Claude Code keys a folder in `projects`: its real path, with forward slashes on Windows. */
export function claudeProjectKey(realPath: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? realPath.replaceAll('\\', '/') : realPath;
}

export interface ScratchTrustOptions {
  home?: string;
  platform?: NodeJS.Platform;
  /** Where the agents' config is, as their CLAUDE_CONFIG_DIR and COPILOT_HOME say. */
  env?: NodeJS.ProcessEnv;
}

/** The config files that trust a scratch root, as they were when they did. */
const trustedRoots = new Set<string>();

/**
 * Trusts a new Scratch folder for Claude Code and GitHub Copilot, so neither asks whether to
 * trust it before starting: Komla made it, empty, so it holds nothing for that question to guard
 * against. Both trust a folder inside a trusted one, so the scratch root is trusted once; Claude
 * Code's trust stops at a repository's root, so one cloned into a Scratch folder still asks.
 * Other agents need nothing: Codex asks only in a repository, and the ones that ask anyway are
 * started with a flag that skips it. An agent's config that's missing is left missing, and one
 * Komla can't update leaves the agent asking as before.
 */
export function trustScratchFolder(folder: string, options: ScratchTrustOptions = {}): void {
  // Agents in WSL read their config from its home folder, not this one.
  if (isWslMode()) return;
  const home = options.home ?? homedir();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  let realRoot: string;
  try {
    realRoot = dirname(realpathSync(folder));
  } catch (error) {
    logger.warn('Could not resolve the scratch folder to trust', error);
    return;
  }
  const claudeJson = env.CLAUDE_CONFIG_DIR
    ? join(env.CLAUDE_CONFIG_DIR, '.claude.json')
    : join(home, '.claude.json');
  const copilotConfig = join(env.COPILOT_HOME || join(home, '.copilot'), 'config.json');
  trustOnce('Claude Code', claudeJson, claudeProjectKey(realRoot, platform), trustForClaudeCode);
  trustOnce('Copilot', copilotConfig, realRoot, trustForCopilot);
}

/** The file as it is now, to tell whether it changed since; undefined when it's missing. */
function fileVersion(path: string, root: string): string | undefined {
  const stats = statSync(path, { throwIfNoEntry: false });
  return stats && JSON.stringify([path, root, stats.mtimeMs, stats.size]);
}

/** Trusts `root` in the agent's config at `path`, read again only once it has changed. */
function trustOnce(
  agent: string,
  path: string,
  root: string,
  trust: (path: string, root: string) => void
): void {
  try {
    const before = fileVersion(path, root);
    if (before === undefined || trustedRoots.has(before)) return;
    trust(path, root);
    const after = fileVersion(path, root);
    if (after !== undefined) trustedRoots.add(after);
  } catch (error) {
    logger.warn(`Could not trust the scratch folder for ${agent}`, error);
  }
}

function trustForClaudeCode(path: string, root: string): void {
  const config = readUserJsonObjectFile<ClaudeJson>(path);
  const projects = config.projects ?? {};
  const project: unknown = projects[root];
  if (
    project !== undefined &&
    (typeof project !== 'object' || project === null || Array.isArray(project))
  ) {
    throw new Error(`projects[${root}] in ${path} is not an object`);
  }
  if (projects[root]?.hasTrustDialogAccepted === true) return;
  config.projects = { ...projects, [root]: { ...projects[root], hasTrustDialogAccepted: true } };
  writeUserConfigFile(path, JSON.stringify(config, null, 2));
}

/** Copilot's config.json is JSON after a few `//` lines saying not to edit it by hand. */
function trustForCopilot(path: string, root: string): void {
  const content = readUserConfigFile(path);
  const header = /^(?:[ \t]*\/\/[^\n]*\n)*/.exec(content)![0];
  const json = content.slice(header.length);
  const config: unknown = json.trim() === '' ? {} : JSON.parse(json);
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  const { trustedFolders = [] } = config as { trustedFolders?: unknown };
  if (!Array.isArray(trustedFolders)) throw new Error(`trustedFolders in ${path} is not a list`);
  if (trustedFolders.some((folder) => typeof folder === 'string' && isSamePath(folder, root))) {
    return;
  }
  const trusted = { ...config, trustedFolders: [...trustedFolders, root] };
  writeUserConfigFile(path, `${header}${JSON.stringify(trusted, null, 2)}\n`);
}
