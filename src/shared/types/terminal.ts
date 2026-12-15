/**
 * Terminal-related types shared between main and renderer processes.
 */

import type { WorkspaceAttention } from './workspace';

export type TerminalStatus = 'starting' | 'running' | 'stopped';
export type TerminalExecutionLocation = 'workspace' | 'local-copy';
/** Launch-time target. `remote` explicitly bypasses an SSH project's Local copy policy. */
export type TerminalLaunchLocation = TerminalExecutionLocation | 'remote';

export function isLocalTerminalExecutionLocation(
  location: TerminalExecutionLocation | undefined
): boolean {
  return location === 'local-copy';
}

export interface TerminalHostInfo {
  hostname: string;
  isLocal: boolean;
}

export interface Terminal {
  id: string;
  name: string;
  status: TerminalStatus;
  dynamicTitle?: string;
  createdAt: number;
  layoutHint?: 'tab' | 'split-right' | 'split-bottom';
  /** The Setup step that started it, whose next start takes its place in a saved layout. */
  setupStepId?: string;
  /** The terminal of the saved layout whose place it takes, as a restart started it. Not saved. */
  restoredFrom?: string;
  /**
   * The program and arguments a launch started its agent from, as typed, in place of a preset.
   * A restart resumes it as the agent preset that runs the same program, else runs it again.
   */
  agentCommand?: string[];
  /**
   * A command `komla run` started without --notify: how it goes shows on its tab only, never as
   * an agent working, a done or a notification, since it may be a server that never ends.
   */
  quietCommand?: boolean;
  /** How the quiet command `komla run` started is going, once it reported. */
  commandRun?: CommandRun;
  /** Where this terminal executes. Undefined means the workspace's normal location. */
  executionLocation?: TerminalExecutionLocation;
  /** Startup failure shown in the terminal pane when no PTY could be created. */
  startupError?: string;
  /** Why its SSH connection last failed or dropped, until it runs again. Not saved. */
  connectionError?: string;
  // Terminal Execution State, stored as three fields. Only shared/lib/terminal-execution-state
  // reads them; ask its questions instead.
  /** Compatibility projection of Managed Remote Terminal Session presence. */
  remoteSessionActive?: boolean;
  /** Compatibility projection of Managed Remote Terminal Session persistence support. */
  remoteSessionResumable?: boolean;
  /**
   * Whether the last sync found this tab's tmux session on its SSH host while
   * this device wasn't attached, e.g. because another device runs it.
   */
  remoteSessionOnHost?: boolean;
  agentActive?: boolean;
  /** When the agent started processing, while `agentActive`. */
  agentActiveSince?: number;
  /** The spinner is on only for commands run with `komla notify --`, not for an agent. */
  commandActive?: boolean;
  attention?: WorkspaceAttention;
  /** A read receipt waiting for the SSH companion, even after the pane badge is gone. */
  pendingSeen?: { source: string; deliveryId: string };
  /** Durable idempotency cursor for the latest accepted remote terminal hook. */
  lastAcceptedHookDeliveryId?: string;
  /** The delivery of the newest hook taken in from its Hook Journal. */
  lastJournalDeliveryId?: string;
}

/** The shell this computer runs Terminal Commands and Setup steps in, as Settings names it. */
export interface CommandShell {
  kind: 'powershell' | 'windows-powershell' | 'wsl' | 'posix';
  /** Such as "PowerShell 7", "Windows PowerShell 5.1", "WSL (Ubuntu)" or "zsh". */
  name: string;
}

/** How a command `komla run` started is going, as `komla notify --` reports it. */
export interface CommandRun {
  running: boolean;
  startedAt: number;
  /** When it ended, once it did. */
  endedAt?: number;
  /** How it ended; none when stopped with Ctrl-C or when it couldn't say. */
  exitCode?: number;
  /** What `komla notify --` said about its end, such as "npm test failed with exit code 1". */
  message?: string;
}
