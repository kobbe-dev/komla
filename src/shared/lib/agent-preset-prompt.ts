import { posixStartupArgumentLimit, shellQuotePosix } from './shell-quote';

import type { AgentPreset } from '../types/agent-preset';

/**
 * Whether an agent can start with a prompt: it has a prompt command. Agents without
 * one, such as Kimi Code and Crush, open without the prompt.
 */
export function canStartWithPrompt(preset: Pick<AgentPreset, 'promptCommand'>): boolean {
  return Boolean(preset.promptCommand?.trim());
}

export function escapePosixPrompt(normalized: string): string {
  // POSIX: escape for printf's single-quoted format string, then wrap in
  // $(printf -- '…').  The command substitution is evaluated inside double quotes
  // added by the build methods, so the CLI receives an argument with real
  // newline characters.
  const escaped = normalized
    .replace(/\\/g, '\\\\') // Backslashes (printf interprets \-sequences)
    .replace(/%/g, '%%') // Percent signs (printf format specifiers)
    .replace(/'/g, "'\\''") // Single quotes (end-quote, escaped quote, re-open)
    .replace(/\n/g, '\\n'); // Newlines → printf \n (becomes real newlines)

  return `$(printf -- '${escaped}')`;
}

/** The local shell receives the command and its quoted echo. Reserve 1 KiB for
 * the preset and shell setup. Main checks the final script before spawning. */
export function fitsPosixStartupPrompt(prompt: string, platform: string): boolean {
  const limit = posixStartupArgumentLimit(platform);
  if (prompt.length * 2 >= limit) return false;
  const escaped = escapePosixPrompt(prompt);
  const bytes = new TextEncoder().encode(escaped + shellQuotePosix(escaped)).length;
  return bytes + 1024 < limit;
}
