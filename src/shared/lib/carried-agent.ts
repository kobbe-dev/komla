import { presetExecutable } from './agent-skills';

import type { AgentPreset } from '../types';

/**
 * Agents whose conversation transcripts Komla carries when moving a workspace between machines.
 * Shared between main (carrying and resuming sessions) and renderer (warning before a move when
 * the workspace's agent isn't one of them).
 */
export type CarriedAgent = 'claude' | 'codex' | 'antigravity';

/** The agents whose conversations a move carries, by the program their preset starts. */
export function carriedAgent(executable: string | undefined): CarriedAgent | undefined {
  const name = executable
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/\.(exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();
  if (name === 'claude' || name === 'codex') return name;
  if (name === 'agy') return 'antigravity';
  return undefined;
}

/**
 * The executable name of a preset for session-carrying checks, preferring `openCommand` and
 * falling back to `promptCommand`. Shared so the renderer warning and main move service agree.
 */
export function presetCarriedExecutable(
  preset: Pick<AgentPreset, 'openCommand' | 'promptCommand'> | null | undefined
): string | undefined {
  return (
    presetExecutable({ openCommand: preset?.openCommand ?? '', promptCommand: '' }) ||
    presetExecutable(preset) ||
    undefined
  );
}
