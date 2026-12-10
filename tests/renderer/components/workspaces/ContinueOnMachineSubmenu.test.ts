/** @vitest-environment jsdom */

import { describe, expect, it } from 'vitest';

import { canContinueElsewhere } from '../../../../src/renderer/components/workspaces/ContinueOnMachineSubmenu';

import type { Workspace } from '../../../../src/shared/types/workspace';

const branch = {
  status: 'active',
  isWorktree: true,
  branchName: 'feature',
  projectId: 'project-1',
} as Workspace;

describe('canContinueElsewhere', () => {
  it('offers a move for a branch of a Git project and for a scratch workspace', () => {
    expect(canContinueElsewhere(branch)).toBe(true);
    expect(
      canContinueElsewhere({
        status: 'active',
        isWorktree: false,
        projectId: null,
        scratch: true,
      } as unknown as Workspace)
    ).toBe(true);
  });

  it('offers none for a folder, a trashed workspace or one still being created', () => {
    expect(canContinueElsewhere({ ...branch, isWorktree: false, branchName: undefined })).toBe(
      false
    );
    expect(canContinueElsewhere({ ...branch, status: 'trashed' })).toBe(false);
    expect(canContinueElsewhere({ ...branch, provisioning: true } as Workspace)).toBe(false);
  });
});
