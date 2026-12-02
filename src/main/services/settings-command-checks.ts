import { hasWorkspaceFiles } from '../../shared/lib/workspace-provision-state';
import { isSshWorkspace } from '../../shared/types';

import type { CommandCheckOutcome } from './command-items';
import type { RunOn } from '../../shared/types/status-items';
import type { Workspace } from '../../shared/types/workspace';

/**
 * After the user applies status bar items, sidebar panels or plugins, `komla settings apply` runs
 * each new or changed item's and panel's commands once, where Komla will run them, so the agent
 * learns of one that fails in an SSH workspace now and not days later. They run only after the
 * user approved them, as anything an agent writes does, and only the commands meant to read: an
 * item's `command` and `popoverCommand` and a panel's `command`, never buttons or hooks.
 */

export type CommandCheckKind = 'status-item' | 'sidebar-panel';

/** An item or panel whose commands apply checks; a plugin's has its id as `<plugin>.<id>`. */
export interface CommandCheckTarget {
  kind: CommandCheckKind;
  id: string;
  runOn?: RunOn;
}

/** One command's run, as apply's result lists it. */
export interface CommandCheck extends CommandCheckOutcome<'command' | 'popoverCommand'> {
  kind: CommandCheckKind;
  id: string;
  /** `this computer`, or the SSH host it ran on. */
  ranOn: string;
  /** The workspace it ran for; none for one that runs once on this computer. */
  workspace?: string;
}

/** Why an item or panel ran nowhere. */
export type NotCheckedReason =
  | 'no workspace shows it'
  | "the workspaces that show it have no folder to run in yet, or one Komla can't use"
  | "it couldn't run when Komla tried, as when its workspace went away";

export interface CommandChecks {
  /** How many of the runs failed; one still running hasn't. */
  failed: number;
  runs: CommandCheck[];
  /** SSH hosts that would run them but aren't connected, so nothing ran there. */
  notConnected?: string[];
  /** Items and panels that ran nowhere, with why. */
  notChecked?: { kind: CommandCheckKind; id: string; reason: NotCheckedReason }[];
  /** Why Komla couldn't check them at all. */
  error?: string;
}

/** Runs an item's or panel's commands once: undefined when there's none or it can't run now. */
export type RunEntryCommands = (
  kind: CommandCheckKind,
  workspaceId: string,
  id: string
) => Promise<CommandCheckOutcome<'command' | 'popoverCommand'>[] | undefined>;

export interface CommandCheckDependencies {
  listWorkspaces(): Workspace[];
  canRun(workspace: Workspace): boolean;
  hostName(hostId: string): string | undefined;
  /** Whether the workspace shows the item or panel, for its `projects`. */
  shows(kind: CommandCheckKind, workspaceId: string, id: string): boolean;
  run: RunEntryCommands;
}

/**
 * How long apply waits for each command, which then goes on to its own timeout, so an item that
 * may run for minutes doesn't hold apply up.
 */
export const CHECK_WAIT_MS = 60_000;

const THIS_COMPUTER = 'this computer';

/** Where a target's commands run once each: the workspace, or none for once on this computer. */
interface Placement {
  workspace?: Workspace;
  ranOn: string;
  /** The SSH host's name, for a workspace there. */
  host?: string;
}

/**
 * Where to run a target so each place Komla runs it is tried once: on this computer once for
 * `local`, or for one workspace for `local-per-workspace`; otherwise in one workspace here and one
 * on each SSH host. Hosts that aren't connected are left out, and named, since logging in to check
 * would ask the user for nothing they did. Without a place, why there's none.
 */
function placements(
  target: CommandCheckTarget,
  deps: CommandCheckDependencies,
  notConnected: Set<string>
): { places: Placement[] } | { reason: NotCheckedReason } {
  const showing = deps
    .listWorkspaces()
    .filter(
      (workspace) =>
        workspace.status !== 'trashed' && deps.shows(target.kind, workspace.id, target.id)
    );
  if (showing.length === 0) return { reason: 'no workspace shows it' };
  // It runs in the home folder, whatever state the workspaces are in.
  if (target.runOn === 'local') return { places: [{ ranOn: THIS_COMPUTER }] };
  // Until its folder exists, a run there could only fail.
  const ready = showing.filter((workspace) => hasWorkspaceFiles(workspace));
  if (ready.length === 0) {
    return {
      reason: "the workspaces that show it have no folder to run in yet, or one Komla can't use",
    };
  }
  if (target.runOn === 'local-per-workspace') {
    return { places: [{ workspace: ready[0], ranOn: THIS_COMPUTER }] };
  }
  const places: Placement[] = [];
  const here = ready.find((workspace) => !isSshWorkspace(workspace));
  if (here) places.push({ workspace: here, ranOn: THIS_COMPUTER });
  const hosts = new Map<string, Workspace[]>();
  for (const workspace of ready) {
    if (!isSshWorkspace(workspace)) continue;
    const { hostId } = workspace.backend;
    hosts.set(hostId, [...(hosts.get(hostId) ?? []), workspace]);
  }
  for (const [hostId, onHost] of hosts) {
    const name = deps.hostName(hostId) ?? hostId;
    const connected = onHost.find((workspace) => deps.canRun(workspace));
    if (connected) places.push({ workspace: connected, ranOn: name, host: name });
    else notConnected.add(name);
  }
  return { places };
}

/** Runs each target's commands once wherever Komla runs them, at once, and lists how each went. */
export async function checkCommands(
  targets: CommandCheckTarget[],
  deps: CommandCheckDependencies
): Promise<CommandChecks> {
  const notConnected = new Set<string>();
  const notChecked: NonNullable<CommandChecks['notChecked']> = [];
  const runs = await Promise.all(
    targets.flatMap((target) => {
      const placed = placements(target, deps, notConnected);
      if ('reason' in placed) {
        notChecked.push({ kind: target.kind, id: target.id, reason: placed.reason });
        return [];
      }
      return placed.places.map(async ({ workspace, ranOn, host }) => {
        const outcomes = await deps.run(target.kind, workspace?.id ?? '', target.id);
        if (!outcomes) {
          // Its host went away since, or the entry or workspace did.
          if (host) notConnected.add(host);
          else {
            notChecked.push({
              kind: target.kind,
              id: target.id,
              reason: "it couldn't run when Komla tried, as when its workspace went away",
            });
          }
          return [];
        }
        return outcomes.map((outcome): CommandCheck => ({
          kind: target.kind,
          id: target.id,
          ranOn,
          ...(workspace && { workspace: workspace.customName || workspace.name }),
          ...outcome,
        }));
      });
    })
  );
  const all = runs.flat();
  return {
    failed: all.filter((run) => run.error !== undefined).length,
    runs: all,
    ...(notConnected.size > 0 && { notConnected: [...notConnected] }),
    ...(notChecked.length > 0 && { notChecked }),
  };
}
