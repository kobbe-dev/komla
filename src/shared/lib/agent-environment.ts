/** Sentinel launch-mode ID for launching a preset without a selected mode. */
export const DEFAULT_LAUNCH_MODE_ID = '__default__';

export type DesiredWorkspaceEnvironment = { kind: 'local' } | { kind: 'ssh'; hostId: string };

export interface EnvironmentDecision {
  environment: DesiredWorkspaceEnvironment;
  issue?: 'missing-ssh-host';
}

interface WorkspaceEnvironmentConfig {
  lastWorkspaceEnvironment?: DesiredWorkspaceEnvironment;
  sshHosts?: Array<{ id: string }>;
}

interface AgentLaunchDefaultsConfig {
  agentLaunchDefaultSshHostId?: string;
}

export type AgentLaunchPlacement =
  | { environment?: DesiredWorkspaceEnvironment }
  /**
   * The chosen host isn't set up yet; the launch must not start anywhere else. `project` says
   * the project's settings chose it, not the pin.
   */
  | { unreadyHostId: string; project?: true };

/**
 * Placement for a workspace an agent launches. An agent on this computer starts a worktree
 * where its project says, else on the pinned SSH host, else here; folders always start here.
 * An SSH source's own location decides for it, whatever the project or pin says. A pinned mode
 * may start anywhere, so a chosen host that isn't ready is reported rather than skipped, which
 * could start that mode on this computer. A launch never goes wherever New Workspace last
 * started one, which may be an SSH host the project isn't on.
 */
export function agentLaunchWorkspacePlacement(
  config: AgentLaunchDefaultsConfig,
  target: {
    mode: 'worktree' | 'directory';
    scratch?: boolean;
    sourceIsSsh: boolean;
    /** Where the project's settings start its workspaces, over the pin. */
    projectEnvironment?: DesiredWorkspaceEnvironment;
  },
  isSshHostReady: (hostId: string) => boolean
): AgentLaunchPlacement {
  if (target.sourceIsSsh) return {};
  const pinnedHostId = config.agentLaunchDefaultSshHostId;
  const chosen =
    target.projectEnvironment ??
    (pinnedHostId ? { kind: 'ssh' as const, hostId: pinnedHostId } : undefined);
  if (chosen?.kind === 'ssh' && (target.mode === 'worktree' || target.scratch)) {
    if (isSshHostReady(chosen.hostId)) return { environment: chosen };
    return target.projectEnvironment
      ? { unreadyHostId: chosen.hostId, project: true }
      : { unreadyHostId: chosen.hostId };
  }
  return { environment: { kind: 'local' } };
}

/**
 * Why a launch the chosen SSH host refused didn't start, naming the host as Settings does,
 * or saying it's gone when the choice names a host this computer doesn't have. `project` is
 * the project whose settings chose it, else the pin did.
 */
export function unreadyPinnedHostMessage(
  host: { name: string } | undefined,
  project?: { name: string }
): string {
  const where = project
    ? `Where agents here start workspaces in ${project.name}'s settings`
    : 'Where agents here start workspaces in Settings → Agents';
  return host
    ? `Agents start new workspaces on ${host.name}, which isn't set up yet. Finish setting it up, or change ${where}.`
    : `Agents start new workspaces on an SSH host that isn't in Komla any more. Change ${where}.`;
}

interface WorkspacePlacementParams {
  mode: 'worktree' | 'directory';
  environment?: DesiredWorkspaceEnvironment;
  location?: { kind: 'local' } | { kind: 'ssh'; hostId: string };
}

/**
 * The environment a new workspace's placement fields name, or none. Workspace creation
 * and the agent launch gate both read placement through this.
 */
export function requestedWorkspaceEnvironment(
  params: WorkspacePlacementParams
): DesiredWorkspaceEnvironment | undefined {
  if (params.environment) return params.environment;
  if (params.location?.kind === 'ssh') return { kind: 'ssh', hostId: params.location.hostId };
  if (params.location?.kind === 'local') return { kind: 'local' };
  return undefined;
}

/**
 * Resolve where a new workspace starts: the environment last picked in the new
 * workspace dialog, or local. Main performs contextual SSH validation.
 */
export function resolveWorkspaceCreationEnvironment(
  config: WorkspaceEnvironmentConfig
): EnvironmentDecision {
  const requested = config.lastWorkspaceEnvironment ?? { kind: 'local' as const };

  if (
    requested.kind === 'ssh' &&
    config.sshHosts &&
    !config.sshHosts.some((host) => host.id === requested.hostId)
  ) {
    return { environment: requested, issue: 'missing-ssh-host' };
  }

  return { environment: requested };
}
