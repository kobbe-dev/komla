/**
 * The resume commands local agents report with OSC 7577 (see lib/program-resume-osc), kept on
 * their workspace by Terminal so restarting it brings back each agent's own session in its own
 * place, where a preset's continue command could only reopen the folder's latest one.
 */
import { existsSync } from 'fs';
import { basename } from 'path';

import { savedLayoutTerminals } from '../../../shared/lib/saved-layout';
import { shellQuotePosix, shellQuotePowerShell } from '../../../shared/lib/shell-quote';
import {
  isSshWorkspace,
  type ProgramResume,
  type Workspace,
  type WorkspaceSavedLayout,
} from '../../../shared/types';
import {
  escapeNativeArgument,
  withLegacyNativeArguments,
} from '../../lib/powershell-native-arguments';
import { isWslMode } from '../../lib/wsl';

/** The program's name as a preset's command names it: no directory, and on Windows no extension. */
function programName(program: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return basename(program);
  return program
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();
}

/**
 * Whether Komla runs this command again on its own: only one that starts a program an agent
 * preset starts, given as the `executables` of their commands. Anything else in a terminal can
 * report too, and the report only proves it ran there, not that the user would want it run again.
 */
// Programs that run another program, which a preset may start the agent with. Naming one says
// nothing about which program a report would run, so none is taken as an agent's.
const LAUNCHERS = new Set([
  'npx',
  'bunx',
  'pnpx',
  'pnpm',
  'yarn',
  'npm',
  'uvx',
  'pipx',
  'node',
  'bun',
  'deno',
  'python',
  'python3',
  'env',
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'pwsh',
  'powershell',
  'cmd',
  'wsl',
  'sudo',
  'nohup',
  'exec',
]);

export function isResumableProgram(
  argv: readonly string[],
  executables: readonly string[],
  platform: NodeJS.Platform = process.platform
): boolean {
  const program = argv[0];
  if (!program) return false;
  const name = programName(program, platform);
  if (LAUNCHERS.has(name.toLowerCase())) return false;
  return executables.some((executable) => programName(executable, platform) === name);
}

/** Where a workspace's agents run, which decides how their commands are matched and quoted. */
export interface ResumeHost {
  platform: NodeJS.Platform;
  /** Whether this computer's terminals run in WSL. */
  wsl: boolean;
  /** Whether the agents run on an SSH host, where this computer can't see their folders. */
  remote: boolean;
}

/** An SSH workspace's agents run in a POSIX shell on its host; the rest run here. */
export function resumeHost(workspace: Workspace): ResumeHost {
  return isSshWorkspace(workspace)
    ? { platform: 'linux', wsl: false, remote: true }
    : { platform: process.platform, wsl: isWslMode(), remote: false };
}

/** Whether a terminal's programs run on its workspace's SSH host, in a managed tmux session. */
export function runsOnSshHost(workspace: Workspace, terminalId: string): boolean {
  if (!isSshWorkspace(workspace)) return false;
  const terminal = workspace.terminals.find((candidate) => candidate.id === terminalId);
  return !!terminal && terminal.executionLocation !== 'local-copy';
}

// The pid of the program each recorded command came from, while Komla runs: a record from disk
// has none. Kept apart from the workspace, which is saved and sent to the renderer.
const recordedPids = new WeakMap<Workspace, Map<string, number>>();

/**
 * Records what program `pid` in one of the workspace's Terminals reported; null forgets it, when
 * it is that program's. A report from a program no preset starts, such as an editor the agent
 * opened, leaves the agent's record alone. Returns whether the workspace changed. A Local copy of
 * an SSH workspace keeps none: its programs run here, and the workspace restarts on the host.
 */
export function recordProgramResume(
  workspace: Workspace,
  terminalId: string,
  resume: ProgramResume | null,
  executables: readonly string[],
  pid?: number
): boolean {
  const pids = recordedPids.get(workspace) ?? new Map<string, number>();
  recordedPids.set(workspace, pids);
  if (!resume) {
    const recordedPid = pids.get(terminalId);
    if (pid !== undefined && recordedPid !== undefined && recordedPid !== pid) return false;
    pids.delete(terminalId);
    return forgetProgramResume(workspace, terminalId);
  }
  const host = resumeHost(workspace);
  if (!isResumableProgram(resume.argv, executables, host.platform)) return false;
  const terminal = workspace.terminals.find((candidate) => candidate.id === terminalId);
  if (!terminal) return false;
  // A Local copy terminal of an SSH workspace runs here, where its restart starts nothing.
  if (host.remote && terminal.executionLocation === 'local-copy') return false;
  // A setup step starts its program again itself when the workspace restarts.
  if (terminal.setupStepId !== undefined) return forgetProgramResume(workspace, terminalId);
  if (pid !== undefined) pids.set(terminalId, pid);
  const resumes = workspace.programResumes;
  const current = resumes?.[terminalId];
  if (
    current &&
    current.cwd === resume.cwd &&
    current.argv.length === resume.argv.length &&
    current.argv.every((element, index) => element === resume.argv[index])
  ) {
    return false;
  }
  workspace.programResumes = { ...resumes, [terminalId]: resume };
  return true;
}

/** Forgets a Terminal's resume command, as when the user closes its tab. */
export function forgetProgramResume(workspace: Workspace, terminalId: string): boolean {
  const resumes = workspace.programResumes;
  if (!resumes || !(terminalId in resumes)) return false;
  const { [terminalId]: _forgotten, ...rest } = resumes;
  workspace.programResumes = Object.keys(rest).length > 0 ? rest : undefined;
  return true;
}

/** A resume command and the Terminal it was reported in. */
export interface RecordedResume {
  terminalId: string;
  resume: ProgramResume;
}

/** The resume commands a workspace restart runs. */
export interface RestartResumes {
  /** The primary Terminal's own command, if its agent reported one. */
  primary?: RecordedResume;
  /** The other agents' commands, each for a tab of its own. */
  others: RecordedResume[];
  /** The Terminals whose commands can't run: their directory is gone, or no preset starts them. */
  unusable: string[];
}

/**
 * The workspace's resume commands for a restart. The primary Terminal's is the one recorded for
 * `primaryTerminalId`; after a relaunch, when the workspace has no Terminal of its own yet, it is
 * the one saved as the primary's. Each stays recorded until its command has started; the programs
 * report again once they run.
 */
export function readRestartResumes(
  workspace: Workspace,
  primaryTerminalId: string | undefined,
  executables: readonly string[],
  directoryExists: (path: string) => boolean = existsSync
): RestartResumes {
  const resumes = workspace.programResumes;
  if (!resumes) return { others: [], unusable: [] };
  const host = resumeHost(workspace);
  const entries = Object.entries(resumes).map(([terminalId, resume]) => ({ terminalId, resume }));
  // A preset removed since, or a hand-edited file, doesn't get a program run.
  const usable = entries.filter(
    ({ resume }) =>
      isResumableProgram(resume.argv, executables, host.platform) &&
      // An SSH host's folders are checked as the command runs there.
      (resume.cwd === undefined || host.remote || directoryExists(resume.cwd))
  );
  const primaryIsLive = workspace.terminals.some((terminal) => terminal.id === primaryTerminalId);
  const primary = primaryIsLive
    ? usable.find(({ terminalId }) => terminalId === primaryTerminalId)
    : usable.find(({ resume }) => resume.primary);
  return {
    ...(primary && { primary }),
    others: usable.filter((entry) => entry !== primary),
    unusable: entries
      .filter((entry) => !usable.includes(entry))
      .map(({ terminalId }) => terminalId),
  };
}

/** A terminal a restart starts for an agent that reported how to resume it (OSC 7577). */
export interface RestoredTerminal {
  /** The terminal whose place it takes in the saved layout. */
  restoredFrom: string;
  /** Its name when saved; none takes the next free one. */
  name?: string;
  resume: RecordedResume;
}

/**
 * What a restart starts besides the agent and the Setup steps: a terminal for each agent that
 * reported how to resume it, in the saved layout's order and then the others. A saved terminal
 * without one, as a shell, doesn't come back: what made it worth keeping went with it.
 */
export function planRestoredTerminals(
  layout: WorkspaceSavedLayout | undefined,
  resumes: readonly RecordedResume[]
): RestoredTerminal[] {
  const unplaced = new Map(resumes.map((entry) => [entry.terminalId, entry]));
  const seen = new Set<string>();
  const planned: RestoredTerminal[] = [];
  for (const { terminalId, name } of savedLayoutTerminals(layout)) {
    if (seen.has(terminalId)) continue;
    seen.add(terminalId);
    const resume = unplaced.get(terminalId);
    unplaced.delete(terminalId);
    if (resume) planned.push({ restoredFrom: terminalId, name, resume });
  }
  for (const resume of unplaced.values()) {
    planned.push({ restoredFrom: resume.terminalId, resume });
  }
  return planned;
}

/**
 * Takes the workspace's resume commands for a restart, so another restart meanwhile doesn't run
 * them too; a command that fails to start can be put back with `restoreProgramResume`.
 */
export function takeRestartResumes(
  workspace: Workspace,
  primaryTerminalId: string | undefined,
  executables: readonly string[],
  directoryExists?: (path: string) => boolean
): RestartResumes {
  const taken = readRestartResumes(workspace, primaryTerminalId, executables, directoryExists);
  workspace.programResumes = undefined;
  return taken;
}

/**
 * Puts back a resume command a restart took, when it couldn't start. The primary's is marked, as
 * its Terminal is gone.
 */
export function restoreProgramResume(
  workspace: Workspace,
  { terminalId, resume }: RecordedResume,
  primary = false
): void {
  const restored = primary ? { ...resume, primary: true } : resume;
  workspace.programResumes = { ...workspace.programResumes, [terminalId]: restored };
}

// Komla fills in `{{name}}` placeholders in a terminal's command, quoted or not. Quoting is
// closed and reopened between the braces, so a program's text is never taken for one.
const DOUBLE_BRACE = /\{(?=\{)/g;

function posixWord(text: string): string {
  return shellQuotePosix(text).replace(DOUBLE_BRACE, "{''");
}

function powerShellWord(text: string): string {
  // Legacy argument passing drops an empty argument; quotes keep it.
  const pieces = (text === '' ? '""' : text).replace(DOUBLE_BRACE, '{\u0000').split('\u0000');
  const quoted = pieces.map(shellQuotePowerShell);
  return quoted.length === 1 ? quoted[0] : `(${quoted.join(' + ')})`;
}

/**
 * The command line that runs a resume command in this computer's terminal shell. Each element is
 * quoted whole, so it reaches the program as one argument, unchanged.
 */
export function programResumeCommand(
  resume: ProgramResume,
  platform: NodeJS.Platform = process.platform,
  wsl: boolean = isWslMode()
): string {
  if (platform === 'win32' && !wsl) {
    const [program, ...args] = resume.argv;
    const call = `& ${[powerShellWord(program), ...args.map((arg) => powerShellWord(escapeNativeArgument(arg)))].join(' ')}`;
    const run = withLegacyNativeArguments(call);
    return resume.cwd
      ? `Set-Location -LiteralPath ${powerShellWord(resume.cwd)} -ErrorAction Stop; ${run}`
      : run;
  }
  const run = resume.argv.map(posixWord).join(' ');
  return resume.cwd ? `cd -- ${posixWord(resume.cwd)} && ${run}` : run;
}

/**
 * The command line that runs a resume command on an SSH host, whose folders Komla can't check
 * beforehand: in a `cwd` gone from the host, it runs `fallback` instead, if any.
 */
export function remoteProgramResumeCommand(resume: ProgramResume, fallback: string | null): string {
  if (!resume.cwd || fallback === null) return programResumeCommand(resume, 'linux', false);
  const run = resume.argv.map(posixWord).join(' ');
  return `if cd -- ${posixWord(resume.cwd)}; then ${run}; else ${fallback}; fi`;
}
