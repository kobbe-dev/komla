import { describe, expect, it } from 'vitest';

import { setupDestination, setupLocation, setupRule } from '../../../src/shared/lib/setup-target';

describe('Workspace Setup destinations', () => {
  it('keeps desktop secrets on this computer when widening a local-only scope', () => {
    const local = setupDestination({ ...setupRule('desktop'), scope: 'local' });
    for (const scope of ['all', 'ssh'] as const) {
      expect(setupLocation(setupDestination({ ...setupRule(local), scope }), true)).toBe(
        'local-copy'
      );
    }
  });

  it.each([
    ['workspace-repository', 'workspace', 'workspace'],
    ['local-workspace-repository', 'workspace', null],
    ['ssh-workspace-repository', null, 'workspace'],
    ['ssh-local-copy', null, 'local-copy'],
    ['local-desktop', 'workspace', null],
    ['desktop', 'workspace', 'local-copy'],
  ] as const)('round trips %s and resolves both machines', (destination, local, ssh) => {
    expect(setupDestination(setupRule(destination))).toBe(destination);
    expect(setupLocation(destination, false)).toBe(local);
    expect(setupLocation(destination, true)).toBe(ssh);
  });
});
