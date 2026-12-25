import { expect, it } from 'vitest';

import { allPtysExited, trackPtyExit } from '../../../src/main/lib/pty-exits';

import type { IPty } from 'node-pty';

it('counts a PTY as running until it reports its exit', () => {
  let exit = (): void => {};
  const pty = { onExit: (listener: () => void) => (exit = listener) } as unknown as IPty;
  expect(allPtysExited()).toBe(true);

  trackPtyExit(pty);
  expect(allPtysExited()).toBe(false);

  exit();
  expect(allPtysExited()).toBe(true);
});
