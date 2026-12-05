import { describe, expect, it } from 'vitest';

import {
  hydrateWorkspace,
  normalizePersistedSshTerminals,
  serializeWorkspace,
} from '../../../../src/main/services/workspace/persisted-workspace';

import type { Workspace } from '../../../../src/shared/types/workspace';

// The command a launch started an agent from outlives a restart of Komla, so restarting the
// workspace or its SSH tab starts that agent again.

const base = {
  name: 'Workspace',
  isWorktree: false,
  projectId: null,
  windowId: null,
  categoryId: null,
  createdAt: 1000,
  lastActivityAt: 1000,
  order: 0,
};

describe('a launch’s agent command', () => {
  it('is saved with the workspace and read back', () => {
    const workspace = {
      ...base,
      id: 'w1',
      workingDirectory: '/w1',
      terminals: [],
      presetId: null,
      agentCommand: ['aider', '--yes'],
    } as unknown as Workspace;

    const saved = serializeWorkspace(workspace, () => undefined);
    expect(saved.agentCommand).toEqual(['aider', '--yes']);
    expect(hydrateWorkspace(saved).workspace.agentCommand).toEqual(['aider', '--yes']);
  });

  it('drops a saved command that is no program and its arguments', () => {
    for (const agentCommand of [[], [''], 'aider --yes', [1, 2]]) {
      const { workspace } = hydrateWorkspace({
        ...base,
        id: 'w1',
        workingDirectory: '/w1',
        agentCommand,
      } as never);
      expect(workspace.agentCommand).toBeUndefined();
    }
  });

  it('is kept on an SSH workspace’s tab', () => {
    const [kept, dropped] = normalizePersistedSshTerminals([
      {
        id: 't1',
        name: 'Agent',
        createdAt: 1,
        agentCommand: ['claude', 'fix it'],
      },
      {
        id: 't2',
        name: 'Other',
        createdAt: 2,
        agentCommand: 'claude' as never,
      },
    ]);
    expect(kept?.agentCommand).toEqual(['claude', 'fix it']);
    expect(dropped).not.toHaveProperty('agentCommand');
  });

  it('keeps a quiet command quiet on an SSH workspace’s tab after a relaunch', () => {
    const [quiet, other] = normalizePersistedSshTerminals([
      { id: 't1', name: 'dev', createdAt: 1, quietCommand: true },
      { id: 't2', name: 'Other', createdAt: 2, quietCommand: 'yes' as never },
    ]);
    expect(quiet?.quietCommand).toBe(true);
    expect(other).not.toHaveProperty('quietCommand');
  });
});
