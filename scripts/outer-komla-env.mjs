#!/usr/bin/env node
// The environment variables that tie a process to the Komla it was started in, such as an agent's
// terminal. A test or dev build that inherits them talks to that running app instead of its own
// sandbox, or behaves as part of the agent's session. Each command that starts Komla or its tests
// clears them: scripts/verify.mjs, scripts/dev.sh, tests/setup.ts and the Playwright and
// integration configs. Run directly, it prints the names set now, one per line, for the shell.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The KOMLA_* variables a developer sets for these commands, which stay. Any other is taken as the
 * running app's, so a new one of its own never slips through; add a new switch here.
 */
const SWITCHES =
  /^KOMLA_(?:(?:DEV|DIAGNOSTICS|E2E|PERF|R2|TEST|UTILITY|VIDEO)(?:_|$)|(?:APP_SCREENSHOT|CHECKOUT|DISTRIBUTION|ENV|FORCE_NATIVE_TESTS|SITE_PUBLIC_DIR|SSH_EXEC_CHANNEL|STARTUP_TIMING|TELEMETRY)$)/;

/** Set by the tmux session or Claude Code session around it, as buildTerminalEnv() drops them. */
const SESSION = ['TMUX', 'TMUX_PANE', 'OSC7577_TOKEN', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_JOB_DIR'];

/**
 * The names in `env` that come from the Komla around this process.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function outerKomlaVars(env) {
  return Object.keys(env).filter(
    (name) => SESSION.includes(name) || (name.startsWith('KOMLA_') && !SWITCHES.test(name))
  );
}

/** Removes them from this process, and so from what it starts. */
export function clearOuterKomla() {
  for (const name of outerKomlaVars(process.env)) delete process.env[name];
}

// Compared through realpath, so a symlinked checkout or another drive-letter case still runs.
if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  for (const name of outerKomlaVars(process.env)) console.log(name);
}
