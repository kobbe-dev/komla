import { describe, expect, it } from 'vitest';

import { sshWorkspaceBasePath } from '../../../src/main/services/ssh-workspace-base-path';

describe('sshWorkspaceBasePath', () => {
  it('finds the host’s Komla folder from where a Scratch folder is', () => {
    expect(
      sshWorkspaceBasePath({
        kind: 'ssh',
        hostId: 'host-a',
        remoteDirectory: '/home/dev/.komla/scratch/swift-fox',
        scratch: true,
      })
    ).toBe('/home/dev/.komla');
  });

  it('takes the Komla folder saved with a folder of the user’s, which could be anywhere', () => {
    expect(
      sshWorkspaceBasePath({
        kind: 'ssh',
        hostId: 'host-a',
        remoteDirectory: '/srv/notes',
        scratch: true,
        folder: true,
        basePath: '/home/dev/.komla',
      })
    ).toBe('/home/dev/.komla');
  });
});
