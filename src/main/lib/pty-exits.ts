import type { IPty } from 'node-pty';

const running = new Set<IPty>();

/**
 * Keeps count of a PTY node-pty spawned here until it reports the exit. Until then node-pty has a
 * thread waiting for it, whose report aborts the process if it comes while Node tears down.
 */
export function trackPtyExit(pty: IPty): void {
  running.add(pty);
  pty.onExit(() => running.delete(pty));
}

/** Whether Node can tear down without a PTY's exit still to be reported. */
export function allPtysExited(): boolean {
  return running.size === 0;
}
