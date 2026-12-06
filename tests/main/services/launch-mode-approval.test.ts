import { beforeEach, describe, expect, it, vi } from 'vitest';

import { approveLaunchMode } from '../../../src/main/services/launch-mode-approval';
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

const callerWorkspace = { id: 'workspace-1', name: 'fix-login', customName: 'Fix login' };
const targetWorkspace = { id: 'workspace-2', name: 'review-pr', customName: 'Review PR' };

describe('approveLaunchMode', () => {
  beforeEach(() => {
    mocks.decide.mockReset().mockResolvedValue('apply');
    mocks.decideOrAlways.mockReset().mockResolvedValue('apply');
    mocks.get.mockReset().mockImplementation((id: string) => {
      if (id === callerWorkspace.id) return callerWorkspace;
      if (id === targetWorkspace.id) return targetWorkspace;
      return undefined;
    });
  });

  it('asks with an Always allow button for workspace launches', async () => {
    const signal = new AbortController().signal;

    await expect(
      approveLaunchMode(
        {
          destination: 'workspace',
          preset: { id: 'claude', name: 'Claude Code' },
          mode: { id: 'yolo', name: 'YOLO', arguments: '--dangerously-skip-permissions' },
          target: 'this computer',
          allowAlways: true,
          callerWorkspaceId: 'workspace-1',
          callerTerminalId: 'term-1',
          project: 'Komla',
          name: 'Auth fix',
          branch: 'feat/auth',
          prompt: 'Fix the login flow',
        },
        signal
      )
    ).resolves.toBe('apply');

    expect(mocks.decideOrAlways).toHaveBeenCalledWith(
      {
        resource: 'launch-mode',
        workspace: callerWorkspace,
        terminalId: 'term-1',
        description:
          'An agent wants to start Claude Code (YOLO) on this computer (skips permission prompts). Always allow lets agents use this mode anywhere.',
        alwaysLabel: 'Always allow Claude Code YOLO',
        changes: [
          {
            operation: 'start',
            kind: 'workspace-launch',
            title: 'Claude Code (YOLO)',
            contentLabel: 'Prompt',
            content: 'Fix the login flow',
            details: [
              { label: 'Arguments', value: '--dangerously-skip-permissions' },
              { label: 'Project', value: 'Komla' },
              { label: 'Branch', value: 'feat/auth' },
              { label: 'Name', value: 'Auth fix' },
              { label: 'Asked in', value: 'Fix login' },
            ],
          },
        ],
      },
      signal
    );
  });

  it('uses agent-tab-launch with target workspace and returns always', async () => {
    mocks.decideOrAlways.mockResolvedValueOnce('always');

    await expect(
      approveLaunchMode(
        {
          destination: 'tab',
          preset: { id: 'codex', name: 'Codex' },
          mode: { id: 'yolo', name: 'YOLO', arguments: '--yolo' },
          target: 'this computer',
          allowAlways: true,
          targetWorkspaceId: 'workspace-2',
          name: 'Reviewer',
        },
        new AbortController().signal
      )
    ).resolves.toBe('always');

    const [prompt] = mocks.decideOrAlways.mock.calls[0];
    expect(prompt.changes[0]).toMatchObject({
      kind: 'agent-tab-launch',
      title: 'Codex (YOLO)',
      details: expect.arrayContaining([
        { label: 'Workspace', value: 'Review PR' },
        { label: 'Name', value: 'Reviewer' },
      ]),
    });
    expect(prompt.alwaysLabel).toBe('Always allow Codex YOLO');
  });

  it('omits Always allow and names the SSH host when allowAlways is false', async () => {
    await expect(
      approveLaunchMode(
        {
          destination: 'workspace',
          preset: { id: 'claude', name: 'Claude Code' },
          mode: { id: 'yolo', name: 'YOLO', arguments: '--dangerously-skip-permissions' },
          target: 'this computer',
          fromHost: { id: 'box', name: 'Sandbox VM' },
          allowAlways: false,
          project: 'Komla',
        },
        new AbortController().signal
      )
    ).resolves.toBe('apply');

    expect(mocks.decideOrAlways).not.toHaveBeenCalled();
    expect(mocks.decide).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: 'launch-mode',
        description:
          'An agent on Sandbox VM wants to start Claude Code (YOLO) on this computer (skips permission prompts).',
        changes: [
          expect.objectContaining({
            details: expect.arrayContaining([{ label: 'From', value: 'Sandbox VM' }]),
          }),
        ],
      }),
      expect.any(AbortSignal)
    );
  });

  it('returns unanswered when no Komla window is available', async () => {
    mocks.decideOrAlways.mockRejectedValueOnce(
      new SettingsManagementError('NO_APPROVAL_WINDOW', 'No window', 503)
    );

    await expect(
      approveLaunchMode(
        {
          destination: 'workspace',
          preset: { id: 'claude', name: 'Claude Code' },
          mode: { id: 'yolo', name: 'YOLO', arguments: '--yolo' },
          target: 'this computer',
          allowAlways: true,
        },
        new AbortController().signal
      )
    ).resolves.toBe('unanswered');
  });
});
