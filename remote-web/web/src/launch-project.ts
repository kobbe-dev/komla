import type { RemoteProjectSummary } from '@komla/remote-protocol';

/** The project picker's value for a new Scratch workspace, which no project id takes. */
export const SCRATCH_CHOICE = 'scratch:';

/** What a new workspace starts in: a project, or a new Scratch folder outside any. */
export type LaunchProjectChoice = { projectId: string } | { scratch: true };

/** The choice `value` names, if the desktop or host still offers it. */
export function launchProjectChoice(
  value: string | null | undefined,
  projects: RemoteProjectSummary[],
  scratchOffered: boolean
): LaunchProjectChoice | undefined {
  if (!value) return undefined;
  if (value === SCRATCH_CHOICE) return scratchOffered ? { scratch: true } : undefined;
  return projects.some((project) => project.id === value) ? { projectId: value } : undefined;
}

/**
 * The picker's value from the first of `candidates` still offered, else the first project, else
 * Scratch, else none.
 */
export function defaultLaunchProjectValue(
  candidates: Array<string | null | undefined>,
  projects: RemoteProjectSummary[],
  scratchOffered: boolean
): string {
  const offered = candidates.find((value) => launchProjectChoice(value, projects, scratchOffered));
  return offered ?? projects[0]?.id ?? (scratchOffered ? SCRATCH_CHOICE : '');
}
