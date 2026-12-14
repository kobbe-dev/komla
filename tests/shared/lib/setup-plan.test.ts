import { describe, expect, it } from 'vitest';

import { setupPlan } from '../../../src/shared/lib/setup-plan';

import type { SetupStep } from '../../../src/shared/types';

const install: SetupStep = {
  id: 'install',
  name: 'Install',
  placement: 'background',
  command: 'npm ci',
  trigger: 'workspace-creation',
};
const options = { actions: new Map(), agentLayoutOrder: 1, ssh: true, localCopySupported: true };

describe('Workspace Setup plan', () => {
  it('warns about desktop variables inside SSH Saved Prompts', () => {
    const actions = new Map([
      [
        'prompt',
        {
          id: 'prompt',
          title: 'Review',
          type: 'prompt' as const,
          content: 'Review {{projectPath}}',
        },
      ],
    ]);
    const steps = [{ ...install, actionId: 'prompt', command: '' }];
    expect(setupPlan({ ...options, steps, actions })[0]?.warning).toBe(
      'Desktop path unavailable on SSH'
    );
  });
  it('only warns about overlapping background commands on the same machine', () => {
    const steps: SetupStep[] = [install, { ...install, id: 'desktop', destination: 'desktop' }];
    const ssh = setupPlan({ ...options, steps });
    expect(ssh.map((row) => row.location)).toEqual(['ssh', 'ssh', 'local-copy']);
    expect(ssh.every((row) => !row.warning)).toBe(true);
    const local = setupPlan({ ...options, steps, ssh: false });
    expect(local[2]?.warning).toBe('Repeated background command');
  });

  it('keeps the agent slot and notes when an SSH copy cannot be prepared', () => {
    const steps: SetupStep[] = [
      { ...install, destination: 'local-workspace-repository' },
      { ...install, id: 'browser', kind: 'browser', placement: 'tab' },
      {
        ...install,
        id: 'secret',
        kind: 'secret-file',
        command: '',
        file: '.env',
        destination: 'desktop',
      },
    ];
    const plan = setupPlan({ ...options, steps, localCopySupported: false });
    expect(plan).toMatchObject([
      { stepIndex: null, location: 'ssh', when: 'every-start' },
      { stepIndex: 1, location: 'window', when: 'creation' },
      { stepIndex: 2, location: 'local-copy', warning: 'Local copy unavailable' },
    ]);
  });
});
