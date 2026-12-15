/* eslint-disable import/order -- Vitest's hoisted mocks must precede service imports. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { mockElectron } from '../../../mocks/electron';

vi.mock('electron', () => mockElectron());

import { LocalAutomationStore } from '../../../../src/main/services/automation/local-store';
import { MAX_AUTOMATION_RUNS } from '../../../../src/shared/types/automation';

import type { Automation } from '../../../../src/shared/types/automation';

const automation: Automation = {
  id: 'nightly',
  name: 'Nightly deps',
  prompt: 'Update dependencies',
  projectId: 'project-1',
  target: { kind: 'local' },
  schedule: { cron: '0 9 * * *', timeZone: 'UTC' },
  enabled: true,
  missedRunGraceMinutes: 720,
  createdAt: 1,
  updatedAt: 1,
};

describe('LocalAutomationStore', () => {
  let directory: string | undefined;
  const path = () => {
    directory ??= mkdtempSync(join(tmpdir(), 'komla-automations-'));
    return join(directory, 'automations.json');
  };

  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it('atomically claims a group once and recovers unresolved rows without replay', async () => {
    const store = new LocalAutomationStore(path());
    await store.saveAutomation(automation);
    expect(JSON.parse(readFileSync(path(), 'utf8')).version).toBe(1);
    const team = {
      primary: { id: 'a', name: 'A' },
      additional: [{ id: 'b', name: 'B', prompt: 'Research' }],
    };
    const saved = { ...automation, team };
    await store.saveAutomation(saved);
    expect(JSON.parse(readFileSync(path(), 'utf8')).version).toBe(2);
    const run = {
      id: 'first',
      automationId: automation.id,
      startedAt: 1,
      trigger: 'schedule' as const,
      scheduledFor: 1,
      status: 'pending' as const,
      agents: [
        { id: 'a', name: 'A', status: 'launched' as const, terminalId: 't1' },
        { id: 'b', name: 'B', status: 'pending' as const },
      ],
    };
    expect(
      await Promise.all([store.claim(run, saved), store.claim({ ...run, id: 'duplicate' }, saved)])
    ).toEqual([undefined, run]);
    const restarted = new LocalAutomationStore(path());
    expect(restarted.read().automations[0]?.team).toEqual(team);
    expect(
      await restarted.claim({ ...run, id: 'again' }, restarted.read().automations[0]!)
    ).toMatchObject({
      id: 'first',
      status: 'unknown',
      agents: [{ terminalId: 't1', status: 'launched' }, { status: 'unknown' }],
    });
    expect(restarted.read().runs.nightly).toHaveLength(1);
    const disabling = store.saveAutomation({ ...saved, enabled: false });
    await expect(store.claim({ ...run, scheduledFor: 2 }, saved)).rejects.toThrow('changed');
    await disabling;
    expect(store.read().runs.nightly).toHaveLength(1);
  });

  it('blocks overwrites of malformed teams', async () => {
    const raw = JSON.stringify({
      version: 2,
      automations: [{ ...automation, team: { additional: [] } }],
      runs: {},
    });
    writeFileSync(path(), raw);
    await expect(new LocalAutomationStore(path()).saveAutomation(automation)).rejects.toThrow();
    expect(readFileSync(path(), 'utf8')).toBe(raw);
  });

  it('keeps automations and their newest runs across restarts', async () => {
    const store = new LocalAutomationStore(path());
    await store.saveAutomation(automation);
    for (let index = 0; index < MAX_AUTOMATION_RUNS + 5; index += 1) {
      await store.addRun({
        id: `run-${index}`,
        automationId: 'nightly',
        trigger: 'schedule',
        scheduledFor: index,
        startedAt: index,
        status: 'started',
      });
    }

    const reloaded = new LocalAutomationStore(path()).read();
    expect(reloaded.automations).toEqual([automation]);
    expect(reloaded.runs.nightly).toHaveLength(MAX_AUTOMATION_RUNS);
    expect(reloaded.runs.nightly?.[0]?.id).toBe(`run-${MAX_AUTOMATION_RUNS + 4}`);
  });

  it('keeps an automation’s level, extra arguments and start branch across restarts', async () => {
    const tuned = {
      ...automation,
      reasoningLevelId: 'high',
      extraArguments: '--model opus',
      startBranch: 'release/1.x',
    };
    await new LocalAutomationStore(path()).saveAutomation(tuned);

    expect(new LocalAutomationStore(path()).read().automations).toEqual([tuned]);
  });

  it('forgets an automation’s runs with it', async () => {
    const store = new LocalAutomationStore(path());
    await store.saveAutomation(automation);
    await store.addRun({
      id: 'run',
      automationId: 'nightly',
      trigger: 'manual',
      startedAt: 1,
      status: 'started',
    });
    await store.deleteAutomation('nightly');

    expect(JSON.parse(readFileSync(path(), 'utf8'))).toEqual({
      version: 1,
      automations: [],
      runs: {},
    });
  });

  it('keeps the newest scheduled run past the limit, so its time isn’t started again', async () => {
    const store = new LocalAutomationStore(path());
    await store.saveAutomation(automation);
    await store.addRun({
      id: 'scheduled',
      automationId: 'nightly',
      trigger: 'schedule',
      scheduledFor: 5,
      startedAt: 5,
      status: 'started',
    });
    for (let index = 0; index < MAX_AUTOMATION_RUNS + 5; index += 1) {
      await store.addRun({
        id: `manual-${index}`,
        automationId: 'nightly',
        trigger: 'manual',
        startedAt: 10 + index,
        status: 'started',
      });
    }

    const runs = new LocalAutomationStore(path()).read().runs.nightly ?? [];
    expect(runs).toHaveLength(MAX_AUTOMATION_RUNS + 1);
    expect(runs[0]?.id).toBe(`manual-${MAX_AUTOMATION_RUNS + 4}`);
    expect(runs.at(-1)?.id).toBe('scheduled');
  });

  it('drops a run of an automation deleted while it was starting', async () => {
    const store = new LocalAutomationStore(path());

    await store.addRun({
      id: 'run',
      automationId: 'deleted',
      trigger: 'schedule',
      scheduledFor: 1,
      startedAt: 1,
      status: 'started',
    });

    expect(store.read().runs).toEqual({});
  });

  it('skips entries it cannot read', () => {
    writeFileSync(
      path(),
      JSON.stringify({ version: 1, automations: [automation, { id: 'broken' }], runs: {} })
    );
    expect(new LocalAutomationStore(path()).read().automations).toEqual([automation]);
  });

  it('leaves a file it can’t read as it is, and says why', async () => {
    writeFileSync(path(), '{not json');
    const broken = new LocalAutomationStore(path());
    expect(broken.read()).toMatchObject({
      automations: [],
      runs: {},
      error: expect.stringContaining("Couldn't read"),
    });
    await expect(broken.saveAutomation(automation)).rejects.toThrow("Couldn't read");
    expect(readFileSync(path(), 'utf8')).toBe('{not json');

    const newer = JSON.stringify({ version: 3, automations: [{ id: 'future' }], runs: {} });
    writeFileSync(path(), newer);
    const downgraded = new LocalAutomationStore(path());
    expect(downgraded.read().error).toContain('newer version of Komla');
    await expect(downgraded.saveAutomation(automation)).rejects.toThrow('newer version');
    expect(readFileSync(path(), 'utf8')).toBe(newer);
  });
});
