import { describe, expect, it } from 'vitest';

import {
  automationSaveParams,
  describeRoutineSchedule,
  detectSpacing,
  groupAutomations,
  routineCandidates,
  shiftScheduleDraft,
  spacedSchedules,
} from '../../../src/renderer/lib/automation-routines';
import { cronToDraft, describeSchedule } from '../../../src/renderer/lib/automation-schedule-draft';

import type { Automation } from '../../../src/shared/types/automation';

let next = 0;
function automation(overrides: Partial<Automation>): Automation {
  next++;
  return {
    id: `a${next}`,
    name: 'Daily SEO',
    prompt: 'Fix SEO',
    projectId: `p${next}`,
    target: { kind: 'local' },
    presetId: 'claude',
    schedule: { cron: '0 7 * * *', timeZone: 'Europe/Oslo' },
    enabled: true,
    missedRunGraceMinutes: 720,
    createdAt: next,
    updatedAt: next,
    ...overrides,
  };
}

describe('shiftScheduleDraft', () => {
  it('moves the time later on the same days', () => {
    expect(shiftScheduleDraft(cronToDraft('0 7 * * 1-5'), 90)?.time).toBe('08:30');
    expect(shiftScheduleDraft(cronToDraft('15 * * * *'), 30)?.minute).toBe(45);
  });

  it('refuses to move a schedule past midnight or past the hour', () => {
    expect(shiftScheduleDraft(cronToDraft('30 22 * * *'), 60)?.time).toBe('23:30');
    // It would list first, so the routine would read as 00:30 → 23:30.
    expect(shiftScheduleDraft(cronToDraft('30 23 * * *'), 60)).toBeUndefined();
    expect(shiftScheduleDraft(cronToDraft('30 23 * * 1-5'), 60)).toBeUndefined();
    expect(shiftScheduleDraft(cronToDraft('45 * * * *'), 30)).toBeUndefined();
    expect(shiftScheduleDraft(cronToDraft('0 7 1 * *'), 30)).toMatchObject({
      frequency: 'monthly',
      dayOfMonth: 1,
      time: '07:30',
    });
    expect(shiftScheduleDraft(cronToDraft('0 7 1,2 * *'), 30)).toBeUndefined();
  });
});

describe('detectSpacing', () => {
  it('finds the spacing that gives every member its schedule', () => {
    const members = ['0 7 * * *', '30 7 * * *', '0 8 * * *'].map((cron) =>
      automation({ schedule: { cron, timeZone: 'UTC' } })
    );
    expect(detectSpacing(members)?.spacing).toBe(30);
    expect(spacedSchedules(cronToDraft('0 7 * * *'), 30, 3)).toEqual(
      members.map((member) => member.schedule.cron)
    );
  });

  it('finds none for uneven times or different time zones', () => {
    expect(
      detectSpacing([
        automation({ schedule: { cron: '0 7 * * *', timeZone: 'UTC' } }),
        automation({ schedule: { cron: '50 7 * * *', timeZone: 'UTC' } }),
      ])
    ).toBeUndefined();
    expect(
      detectSpacing([
        automation({ schedule: { cron: '0 7 * * *', timeZone: 'UTC' } }),
        automation({ schedule: { cron: '0 7 * * *', timeZone: 'Europe/Oslo' } }),
      ])
    ).toBeUndefined();
  });
});

describe('groupAutomations', () => {
  it('puts a routine where its first member is, in run order', () => {
    const late = automation({ routineId: 'r', schedule: { cron: '0 9 * * *', timeZone: 'UTC' } });
    const single = automation({ name: 'Triage' });
    const early = automation({ routineId: 'r', schedule: { cron: '0 7 * * *', timeZone: 'UTC' } });
    expect(groupAutomations([late, single, early])).toEqual([
      { kind: 'routine', routineId: 'r', members: [early, late] },
      { kind: 'single', automation: single },
    ]);
  });

  it('shows a routine left with one member as that automation', () => {
    const alone = automation({ routineId: 'r' });
    expect(groupAutomations([alone])).toEqual([{ kind: 'single', automation: alone }]);
  });
});

describe('routineCandidates', () => {
  it('offers same-named automations in different projects', () => {
    const a = automation({});
    const b = automation({ name: ' daily seo ' });
    expect(routineCandidates([a, b, automation({ name: 'Triage' })])).toEqual([[a, b]]);
  });

  it('leaves out ones already in a routine, with a team, in Scratch, or whose agent is elsewhere', () => {
    expect(
      routineCandidates([
        automation({}),
        automation({ routineId: 'r' }),
        automation({ scratch: true, projectId: undefined }),
        automation({ presetId: undefined, agentName: 'Codex' }),
        automation({ team: { primary: { id: 'x', name: 'X' }, additional: [] } }),
      ])
    ).toEqual([]);
  });
});

describe('describeRoutineSchedule', () => {
  it('names the first and last time of spaced projects', () => {
    const members = ['0 7 * * *', '0 9 * * *'].map((cron) =>
      automation({ schedule: { cron, timeZone: 'UTC' } })
    );
    expect(describeRoutineSchedule(members, describeSchedule)).toBe('Every day at 07:00 → 09:00');
    expect(describeRoutineSchedule([members[0]!, members[0]!], describeSchedule)).toBe(
      'Every day at 07:00'
    );
  });
});

describe('automationSaveParams', () => {
  it('saves an automation again as it is, keeping its routine by leaving it out', () => {
    const saved = automation({ routineId: 'r', startBranch: 'main', revision: 3 });
    const params = automationSaveParams(saved);
    expect(params).toMatchObject({
      id: saved.id,
      revision: 3,
      previousTarget: saved.target,
      projectId: saved.projectId,
      presetId: 'claude',
      startBranch: 'main',
      schedule: saved.schedule,
    });
    expect(params).not.toHaveProperty('routineId');
  });
});
