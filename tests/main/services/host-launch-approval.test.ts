import { beforeEach, describe, expect, it, vi } from 'vitest';

import { approveHostLaunch } from '../../../src/main/services/host-launch-approval';
import { SettingsManagementError } from '../../../src/main/services/settings-management.service';

const mocks = vi.hoisted(() => ({
  decide: vi.fn(),
  decideOrAlways: vi.fn(),
  get: vi.fn(),
}));

vi.mock('../../../src/main/services/settings-approval.service', () => ({
  settingsApprovalService: {
    decide: mocks.decide,
    decideOrAlways: mocks.decideOrAlways,
  },
}));
vi.mock('../../../src/main/services/workspace.service', () => ({
  workspaceService: { get: mocks.get },
}));

const callerWorkspace = { id: 'workspace-1', name: 'clanker', customName: 'Clanker Drive Storage' };

describe('approveHostLaunch', () => {
  beforeEach(() => {
    mocks.decide.mockReset().mockResolvedValue('apply');
    mocks.decideOrAlways.mockReset().mockResolvedValue('apply');
    mocks.get
      .mockReset()
      .mockImplementation((id: string) =>
        id === callerWorkspace.id ? callerWorkspace : undefined
      );
  });

  it('names both the source host and target in the Always allow button', async () => {
    const signal = new AbortController().signal;

    await expect(
      approveHostLaunch(
        {
          fromHost: { id: 'hetzner', name: 'Hetzner' },
          target: 'dev-box',
          callerWorkspaceId: 'workspace-1',
          callerTerminalId: 'term-1',
          scratch: true,
          name: 'FINN deals',
          agent: 'Antigravity CLI (YOLO)',
          prompt: 'Migrate storage',
        },
        signal
      )
    ).resolves.toBe('apply');

    expect(mocks.decideOrAlways).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: 'host-launch',
        workspace: callerWorkspace,
        terminalId: 'term-1',
        alwaysLabel: 'Always allow from Hetzner to dev-box',
      }),
      signal
    );
  });

  it('names this computer in the Always allow button for local targets', async () => {
    await approveHostLaunch(
      {
        action: 'move',
        fromHost: { id: 'hetzner', name: 'Hetzner' },
        target: 'this computer',
        callerWorkspaceId: 'workspace-1',
      },
      new AbortController().signal
    );

    expect(mocks.decideOrAlways).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: 'host-move',
        alwaysLabel: 'Always allow from Hetzner to this computer',
      }),
      expect.any(AbortSignal)
    );
  });

  it('omits Always allow when launching a custom command', async () => {
    await approveHostLaunch(
      {
        fromHost: { id: 'hetzner', name: 'Hetzner' },
        target: 'dev-box',
        command: 'bash -lc echo',
      },
      new AbortController().signal
    );

    expect(mocks.decideOrAlways).not.toHaveBeenCalled();
    expect(mocks.decide).toHaveBeenCalledTimes(1);
  });

  it('returns unanswered when no Komla window is available', async () => {
    mocks.decideOrAlways.mockRejectedValueOnce(
      new SettingsManagementError('NO_APPROVAL_WINDOW', 'No window', 503)
    );

    await expect(
      approveHostLaunch(
        {
          fromHost: { id: 'hetzner', name: 'Hetzner' },
          target: 'dev-box',
        },
        new AbortController().signal
      )
    ).resolves.toBe('unanswered');
  });
});
