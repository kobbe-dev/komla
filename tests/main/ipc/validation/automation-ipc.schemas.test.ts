import { describe, expect, it } from 'vitest';

import { automationSaveArgsSchema } from '../../../../src/shared/ipc/schemas/automation-ipc.schemas';

const base = {
  name: 'Daily summary',
  prompt: 'Summarize yesterday',
  target: { kind: 'local' },
  schedule: { cron: '0 9 * * *', timeZone: 'Europe/Oslo' },
  enabled: true,
  missedRunGraceMinutes: 720,
};

describe('automation IPC schemas', () => {
  it('saves runs that start in a project or in a Scratch workspace', () => {
    expect(automationSaveArgsSchema.safeParse([{ ...base, projectId: 'p1' }]).success).toBe(true);
    expect(automationSaveArgsSchema.safeParse([{ ...base, scratch: true }]).success).toBe(true);
  });

  it('refuses runs with both a project and a Scratch workspace, or neither', () => {
    for (const params of [base, { ...base, projectId: 'p1', scratch: true }]) {
      expect(automationSaveArgsSchema.safeParse([params]).success).toBe(false);
    }
  });

  it('saves runs that start in a folder, given by its full path', () => {
    expect(automationSaveArgsSchema.safeParse([{ ...base, folder: '/srv/notes' }]).success).toBe(
      true
    );
    const onHost = { ...base, target: { kind: 'ssh', hostId: 'host-1' } };
    expect(automationSaveArgsSchema.safeParse([{ ...onHost, folder: '~/notes' }]).success).toBe(
      true
    );
    for (const params of [
      { ...base, folder: 'notes' },
      { ...base, folder: '' },
      { ...base, folder: '/srv/notes', projectId: 'p1' },
      { ...base, folder: '/srv/notes', scratch: true },
      { ...base, folder: '/srv/notes', startBranch: 'main' },
      { ...onHost, folder: '~/../root' },
      { ...onHost, folder: 'C:\\notes' },
    ]) {
      expect(automationSaveArgsSchema.safeParse([params]).success).toBe(false);
    }
  });

  it('refuses a branch to start from for Scratch runs, which have no repository', () => {
    expect(
      automationSaveArgsSchema.safeParse([{ ...base, scratch: true, startBranch: 'main' }]).success
    ).toBe(false);
  });
});
