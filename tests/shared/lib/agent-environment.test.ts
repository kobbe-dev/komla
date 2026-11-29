import { describe, expect, it } from 'vitest';

import {
  agentLaunchWorkspacePlacement,
  resolveWorkspaceCreationEnvironment,
} from '../../../src/shared/lib/agent-environment';

describe('workspace creation environment', () => {
  const config = { sshHosts: [{ id: 'build-host' }] };

  it('starts locally until an environment has been picked', () => {
    expect(resolveWorkspaceCreationEnvironment(config)).toEqual({
      environment: { kind: 'local' },
    });
  });

  it('starts on the last-used SSH host', () => {
    expect(
      resolveWorkspaceCreationEnvironment({
        ...config,
        lastWorkspaceEnvironment: { kind: 'ssh', hostId: 'build-host' },
      })
    ).toEqual({ environment: { kind: 'ssh', hostId: 'build-host' } });
  });

  it('reports stale environment references without silently falling back', () => {
    expect(
      resolveWorkspaceCreationEnvironment({
        ...config,
        lastWorkspaceEnvironment: { kind: 'ssh', hostId: 'deleted-host' },
      })
    ).toMatchObject({ issue: 'missing-ssh-host' });
  });
});

describe('agent launch placement', () => {
  const pinned = { agentLaunchDefaultSshHostId: 'box' };
  const worktree = { mode: 'worktree' as const, sourceIsSsh: false };

  it('starts a worktree from this computer on the pinned SSH host once it is ready', () => {
    expect(agentLaunchWorkspacePlacement(pinned, worktree, () => true)).toEqual({
      environment: { kind: 'ssh', hostId: 'box' },
    });
  });

  // A pinned mode may start anywhere, so starting it elsewhere could run it unprotected here.
  it('names a pinned SSH host that is not ready rather than starting the worktree elsewhere', () => {
    expect(agentLaunchWorkspacePlacement(pinned, worktree, () => false)).toEqual({
      unreadyHostId: 'box',
    });
  });

  it('leaves an SSH source to its own host', () => {
    expect(
      agentLaunchWorkspacePlacement(pinned, { ...worktree, sourceIsSsh: true }, () => true)
    ).toEqual({});
  });

  // New Workspace's last pick may be an SSH host the calling workspace's project isn't on.
  it('starts every other launch on this computer, where the calling agent runs', () => {
    expect(agentLaunchWorkspacePlacement({}, worktree, () => true)).toEqual({
      environment: { kind: 'local' },
    });
    expect(
      agentLaunchWorkspacePlacement(pinned, { ...worktree, mode: 'directory' }, () => true)
    ).toEqual({ environment: { kind: 'local' } });
  });

  describe('with a project of its own choice', () => {
    const projectHost = { kind: 'ssh' as const, hostId: 'project-box' };

    it("starts the project's worktrees on its SSH host, over the pin", () => {
      expect(
        agentLaunchWorkspacePlacement(
          pinned,
          { ...worktree, projectEnvironment: projectHost },
          () => true
        )
      ).toEqual({ environment: projectHost });
    });

    it('starts them on this computer when the project says so, over the pin', () => {
      expect(
        agentLaunchWorkspacePlacement(
          pinned,
          { ...worktree, projectEnvironment: { kind: 'local' } },
          () => true
        )
      ).toEqual({ environment: { kind: 'local' } });
    });

    it("names the project's SSH host when it isn't ready rather than starting elsewhere", () => {
      expect(
        agentLaunchWorkspacePlacement(
          {},
          { ...worktree, projectEnvironment: projectHost },
          (hostId) => hostId !== 'project-box'
        )
      ).toEqual({ unreadyHostId: 'project-box', project: true });
    });

    // Agents on an SSH host start beside themselves, whatever the project says.
    it('leaves an SSH source to its own host', () => {
      expect(
        agentLaunchWorkspacePlacement(
          {},
          { ...worktree, sourceIsSsh: true, projectEnvironment: { kind: 'local' } },
          () => true
        )
      ).toEqual({});
    });

    it('keeps folders on this computer', () => {
      expect(
        agentLaunchWorkspacePlacement(
          {},
          { ...worktree, mode: 'directory', projectEnvironment: projectHost },
          () => true
        )
      ).toEqual({ environment: { kind: 'local' } });
    });
  });
});
