import { describe, expect, it } from 'vitest';

import {
  defaultLaunchProjectValue,
  launchProjectChoice,
  SCRATCH_CHOICE,
} from '../../web/src/launch-project';

const projects = [
  { id: 'p1', name: 'komla', repositoryPath: '/repo/komla' },
  { id: 'p2', name: 'site', repositoryPath: '/repo/site' },
];

describe('launchProjectChoice', () => {
  it('names a project offered, or Scratch where it is offered', () => {
    expect(launchProjectChoice('p2', projects, false)).toEqual({
      projectId: 'p2',
    });
    expect(launchProjectChoice(SCRATCH_CHOICE, projects, true)).toEqual({
      scratch: true,
    });
  });

  it('names nothing no longer offered', () => {
    expect(launchProjectChoice('gone', projects, true)).toBeUndefined();
    expect(launchProjectChoice(SCRATCH_CHOICE, projects, false)).toBeUndefined();
    expect(launchProjectChoice('', projects, true)).toBeUndefined();
    expect(launchProjectChoice(undefined, projects, true)).toBeUndefined();
  });
});

describe('defaultLaunchProjectValue', () => {
  it('keeps the first candidate still offered', () => {
    expect(defaultLaunchProjectValue(['gone', SCRATCH_CHOICE, 'p2'], projects, true)).toBe(
      SCRATCH_CHOICE
    );
    expect(defaultLaunchProjectValue([SCRATCH_CHOICE, 'p2'], projects, false)).toBe('p2');
  });

  it('falls back to the first project, then to Scratch', () => {
    expect(defaultLaunchProjectValue(['gone'], projects, true)).toBe('p1');
    expect(defaultLaunchProjectValue([undefined], [], true)).toBe(SCRATCH_CHOICE);
    expect(defaultLaunchProjectValue([undefined], [], false)).toBe('');
  });
});
