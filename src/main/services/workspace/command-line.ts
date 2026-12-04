import { shellQuotePosix, shellQuotePowerShell } from '../../../shared/lib/shell-quote';
import {
  escapeNativeArgument,
  withLegacyNativeArguments,
} from '../../lib/powershell-native-arguments';
import { usesPowerShell } from '../../lib/workspace-launch-variables';

import type { ShellFamily } from '../execution-location/launch-variables';

/**
 * A command line for the terminal's shell that runs `words`, a program and its arguments, as
 * typed. A Terminal Command's {{branchName}} and the like are filled in, but these words go as
 * typed, so each {{ is split across two quoted strings the shell joins again. With `program`,
 * already written for each shell, as `komla run`'s CLI is, every word is one of its arguments.
 */
export function typedCommandLine(
  words: readonly string[],
  shellFamily: ShellFamily,
  program?: { posix: string; powerShell: string }
): string {
  const [first = '', ...rest] = words;
  if (usesPowerShell(shellFamily)) {
    // PowerShell reads a quoted program as a string, so `&` calls it. Windows PowerShell 5.1
    // passes a native program's arguments its own legacy way, which drops '' and mangles ".
    const braced = (quoted: string): string =>
      quoted.includes('{{') ? `(${splitBraces(quoted, "{'+'")})` : quoted;
    const quote = (word: string): string =>
      // Legacy passing drops '', but passes "" on as an empty argument.
      word === '' ? `'""'` : braced(shellQuotePowerShell(escapeNativeArgument(word)));
    const call = program?.powerShell ?? `& ${braced(shellQuotePowerShell(first))}`;
    return withLegacyNativeArguments([call, ...(program ? words : rest).map(quote)].join(' '));
  }
  const quote = (word: string): string => splitBraces(shellQuotePosix(word), "{''");
  // A plain program name stays unquoted, so the shell still expands an alias of it, as Claude
  // Code's local install sets up.
  const posixProgram = /^[\w@%+=:,./-]+$/.test(first) ? first : quote(first);
  return [program?.posix ?? posixProgram, ...(program ? words : rest).map(quote)].join(' ');
}

function splitBraces(quoted: string, joint: string): string {
  return quoted.replace(/\{(?=\{)/g, joint);
}
