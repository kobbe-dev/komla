import type { RemoteNotificationIntegrationUpdate } from './notification-integration';

/** Where adding an SSH host started; reported with `ssh_host_added`. */
export const SSH_HOST_ADDED_SOURCES = [
  'tips',
  'new_workspace',
  'settings',
  'onboarding',
  // `komla launch --host` named a host Komla didn't know.
  'cli',
] as const;
export type SshHostAddedSource = (typeof SSH_HOST_ADDED_SOURCES)[number];

export interface SshHost {
  id: string;
  name: string;
  hostname: string;
  user?: string;
  port?: number;
  identityFile?: string;
  /**
   * Where ~/.komla resolved on the host when it was last set up, so paths planned before Komla can
   * ask the host again are already absolute.
   */
  komlaFolder?: string;
  forwardAgent?: boolean;
  /** New SSH terminals use the companion by default. Only false selects legacy tmux. */
  nativeTerminals?: boolean;
  /** The user treats the host as a sandbox, so agents may start modes there that skip prompts. */
  isolated?: boolean;
  /**
   * Legacy blanket flag: lets agents on this host start or move workspaces on any other machine
   * without asking. Prefer `launchTargets` for per-destination permissions.
   */
  launchesElsewhere?: boolean;
  /**
   * Machines agents on this host may start or move workspaces on without asking each time:
   * `'local'` for this computer, or `'ssh:<hostId>'` for another configured SSH host.
   */
  launchTargets?: SshHostLaunchTarget[];
  extraSshArgs?: string[];
  portForwards?: SshPortForward[];
  setupPending?: boolean;
  capabilities?: SshHostCapabilities;
}

/** An SSH_ASKPASS prompt that main asks the renderer to show. */
export interface AskpassRequest {
  id: string;
  prompt: string;
  /** Whether the dialog may offer to remember the answer until Komla quits. */
  canRemember: boolean;
  /** Epoch milliseconds when main stops waiting and cancels the request. */
  expiresAt: number;
}

export interface SshPortForward {
  id: string;
  name: string;
  /** Defaults to local-to-remote for forwards saved before directions were configurable. */
  direction?: 'local-to-remote' | 'remote-to-local';
  localPort: number;
  remotePort: number;
  enabled: boolean;
}

/** A Host entry in the user's ~/.ssh/config, as the add-host dialog lists it. */
export interface SshConfigHost {
  alias: string;
  hostname?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  proxyJump?: string;
}

/** What happened the last time Komla ran a command on an SSH host. */
export interface SshHostStatus {
  hostId: string;
  state: 'connected' | 'unreachable';
  /** When, in epoch milliseconds. */
  checkedAt: number;
  /** Why ssh could not connect, from its last error line. */
  message?: string;
}

export interface SshPortForwardStatus {
  hostId: string;
  state: 'stopped' | 'connecting' | 'connected' | 'error';
  error?: string;
}

/** A port Komla forwards to or from an SSH host, as the SSH hosts menu lists it. */
export interface SshForwardedPort {
  /** Unique among the listed ports; a link's is the id its toast stops it by. */
  id: string;
  hostId: string;
  /**
   * What it's for: a link opened in the default browser, a browser tab, a virtual desktop,
   * a forward saved with the host, or Komla's own tunnel for notifications and data.
   */
  kind: 'link' | 'browser-tab' | 'desktop' | 'saved' | 'komla';
  /** As for a saved forward: which side's port the other side reaches. */
  direction: NonNullable<SshPortForward['direction']>;
  localPort: number;
  remotePort: number;
  /** A link's or browser tab's workspace. */
  workspaceId?: string;
  tabId?: string;
  /** A saved forward's name. */
  name?: string;
  /** Whether its tunnel runs: the saved forwards' tunnel, or the one browser tabs and links share. */
  state?: SshPortForwardStatus['state'];
}

/**
 * What listens on a port of this computer where localhost reaches it: one of Komla's forwards
 * from an SSH host, or another program.
 */
export type LocalPortHolder =
  | { kind: 'forward'; hostId: string; remotePort: number }
  | { kind: 'program'; name: string };

const KOMLA_SSH_REMOTE_PORT_BASE = 62_000;
const KOMLA_SSH_REMOTE_PORT_RANGE = 2_000;

export function komlaSshRemoteDataPort(hostId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < hostId.length; i++) {
    hash ^= hostId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return KOMLA_SSH_REMOTE_PORT_BASE + ((hash >>> 0) % KOMLA_SSH_REMOTE_PORT_RANGE);
}

export interface SshHostCapabilities {
  checkedAt: string;
  git: {
    status: 'available' | 'missing';
    version?: string;
  };
  /** Whether the host can keep a Local copy. */
  localCopy: {
    platform: 'supported' | 'unsupported';
    localRsync: 'available' | 'missing';
    remoteRsync: 'available' | 'missing';
  };
  tmux: {
    status: 'available' | 'missing' | 'unusable';
    version?: string;
  };
  monitoring?: {
    status: 'available' | 'missing';
    missingRequirements: string[];
  };
}

export interface SshHostSetupResult extends Omit<SshHostCapabilities, 'checkedAt'> {
  ok: true;
  prepared: boolean;
  resolvedBasePath: string;
  notifyScriptPath?: string;
  gitIdentity?: {
    configured: boolean;
    userName?: string;
    userEmail?: string;
  };
  localGitIdentity?: {
    configured: boolean;
    userName?: string;
    userEmail?: string;
  };
}

export type SshAgent = 'claude' | 'codex' | 'antigravity' | 'opencode';
export type SshIntegrationType = 'notifications' | 'mcp';
export interface RemoteAgentIntegrationStatus {
  notifications: boolean;
  mcp: boolean;
  /** Set when Komla's notification setup differs from what Komla installs now. */
  update?: RemoteNotificationIntegrationUpdate;
}
export type SshIntegrationStatus = Record<SshAgent, RemoteAgentIntegrationStatus> & {
  /** Whether the host's skills folders have the Komla skill, which every agent there shares. */
  komlaSkill: boolean;
};
/** The notification configuration Komla would install for each agent whose setup needs an update. */
export type SshIntegrationUpdates = Partial<Record<SshAgent, string>>;
export type SshPreviewScheme = 'http' | 'https';

export interface SshPreviewForward {
  id: string;
  workspaceId: string;
  localUrl: string;
  localPort: number;
  remotePort: number;
}

/** The forward a link opened in the default browser goes through. */
export interface SshLinkForward extends SshPreviewForward {
  /** False when a forward the host already had serves the link. */
  started: boolean;
}

/** Komla's folder on every SSH host: its repositories, worktrees, helpers and runtime. */
export const SSH_KOMLA_FOLDER = '~/.komla';

/** Whether a saved ~/.komla location is the absolute folder workspace paths can be planned in. */
export function isSshKomlaFolder(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && value.replace(/\/+$/, '') !== '';
}

export function isValidSshHostname(value: string): boolean {
  const hostname = value.trim();
  if (!hostname) return false;
  if (/\s/.test(hostname)) return false;
  if (hostname.includes('@')) return false;
  if (hostname.includes('://')) return false;
  if (hostname.includes('/')) return false;
  if (hostname.startsWith('[') || hostname.endsWith(']')) return false;

  const colonCount = (hostname.match(/:/g) ?? []).length;
  if (colonCount === 1) return false;

  return true;
}

/**
 * A destination machine an SSH host is allowed to start or move workspaces on without asking:
 * `'local'` for this computer, or `'ssh:<hostId>'` for another configured SSH host.
 */
export type SshHostLaunchTarget = 'local' | `ssh:${string}`;

export function isSshHostLaunchTarget(value: unknown): value is SshHostLaunchTarget {
  if (value === 'local') return true;
  if (typeof value !== 'string' || !value.startsWith('ssh:')) return false;
  const hostId = value.slice('ssh:'.length);
  return hostId.length > 0 && hostId.length <= 256 && hostId.trim() === hostId;
}

export function hostLaunchTargetKey(
  target: { kind: 'local' } | { kind: 'ssh'; hostId: string }
): SshHostLaunchTarget {
  return target.kind === 'local' ? 'local' : `ssh:${target.hostId}`;
}

export function isHostLaunchTargetAllowed(
  host: Pick<SshHost, 'launchesElsewhere' | 'launchTargets'> | undefined,
  target: { kind: 'local' } | { kind: 'ssh'; hostId: string }
): boolean {
  if (!host) return false;
  if (host.launchesElsewhere) return true;
  return host.launchTargets?.includes(hostLaunchTargetKey(target)) ?? false;
}

/** Canonical ordering for `launchTargets`: `'local'` first, then SSH host targets sorted by key. */
export function sortSshHostLaunchTargets(
  targets: readonly SshHostLaunchTarget[]
): SshHostLaunchTarget[] {
  return [...new Set(targets)].sort((a, b) => {
    if (a === b) return 0;
    if (a === 'local') return -1;
    if (b === 'local') return 1;
    return a.localeCompare(b);
  });
}
