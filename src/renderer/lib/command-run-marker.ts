import type { Terminal } from '../../shared/types/terminal';

/**
 * What a tab shows for the quiet commands `komla run` started in its panes: that one still runs,
 * or how one failed. Nothing once they all ended well, or for a tab without one.
 */
export type CommandRunMarker =
  | { kind: 'running' }
  | { kind: 'failed'; exitCode: number; message?: string };

export function commandRunMarker(
  terminals: readonly Pick<Terminal, 'quietCommand' | 'commandRun'>[]
): CommandRunMarker | undefined {
  const runs = terminals.flatMap(({ quietCommand, commandRun }) =>
    quietCommand && commandRun ? [commandRun] : []
  );
  const failed = runs.find(
    (run) => !run.running && run.exitCode !== undefined && run.exitCode !== 0
  );
  if (failed?.exitCode !== undefined) {
    return {
      kind: 'failed',
      exitCode: failed.exitCode,
      ...(failed.message ? { message: failed.message } : {}),
    };
  }
  return runs.some((run) => run.running) ? { kind: 'running' } : undefined;
}

/** The marker's tooltip and accessible name. */
export function commandRunMarkerLabel(marker: CommandRunMarker): string {
  return marker.kind === 'running'
    ? 'Command running'
    : (marker.message ?? `Command failed with exit code ${marker.exitCode}`);
}
