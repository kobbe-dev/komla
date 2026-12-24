import { tmpdir } from 'os';
import { join, resolve } from 'path';

import { describe, expect, it } from 'vitest';

// @ts-expect-error -- a plain ES module script without type declarations
import { needsBuild, parseArgs } from '../../../scripts/app-screenshot.mjs';

const NOW = new Date('2026-12-04T15:04:05.678Z');
const CWD = join(tmpdir(), 'where-it-was-typed');
const parse = (...argv: string[]): Record<string, unknown> => parseArgs(argv, NOW, CWD);

describe('app:screenshot options', () => {
  it('defaults to a dark 1280x800 shot of the seeded app, named by the time, in the temp folder', () => {
    expect(parse()).toEqual({
      out: join(tmpdir(), 'komla-app-screenshots', '20261204-150405.png'),
      theme: 'dark',
      size: [1280, 800],
      empty: false,
      workspace: false,
      clicks: [],
      steps: null,
      before: null,
      build: 'auto',
    });
  });

  // npm runs scripts from the package root, so a path is resolved against where it was typed.
  it('keeps clicks in order and resolves paths against the folder the command ran in', () => {
    expect(
      parse(
        '--workspace',
        '--click',
        'Settings',
        '--click',
        'Appearance',
        '--steps',
        'flow.ts',
        '--out',
        'shots/after.png',
        '--theme',
        'light',
        '--size',
        '1600x1000',
        '--before',
        'main',
        '--no-build'
      )
    ).toMatchObject({
      workspace: true,
      clicks: ['Settings', 'Appearance'],
      steps: resolve(CWD, 'flow.ts'),
      out: resolve(CWD, 'shots/after.png'),
      theme: 'light',
      size: [1600, 1000],
      before: 'main',
      build: 'never',
    });
  });

  it.each([
    [['--click'], '--click needs a value'],
    [['--click', '--workspace'], '--click needs a value'],
    [['--before'], '--before needs a value'],
    [['--theme', 'sepia'], '--theme is light or dark'],
    [['--size', '1280'], '--size is <width>x<height> from 400x300 to 3840x2400, such as 1280x800'],
    [['--out', 'shot.jpg'], '--out must name a .png file'],
    [
      ['--empty', '--workspace'],
      '--workspace needs the seeded project, so it cannot go with --empty',
    ],
    [['--fast'], 'unknown option --fast'],
  ])('refuses %j', (argv, error) => {
    expect(parse(...argv)).toEqual({ error });
  });

  it('answers --help with no options', () => {
    expect(parse('--help')).toEqual({ help: true });
  });
});

describe('app:screenshot build', () => {
  it('builds when there is no build, or a source is newer than it', () => {
    expect(needsBuild('auto', null, 5)).toBe(true);
    expect(needsBuild('auto', 10, 11)).toBe(true);
    expect(needsBuild('auto', 10, 10)).toBe(false);
    expect(needsBuild('auto', 10, 9)).toBe(false);
  });

  it('builds always with --build and never with --no-build', () => {
    expect(needsBuild('always', 10, 1)).toBe(true);
    expect(needsBuild('never', null, 5)).toBe(false);
  });
  it('takes a window size within the virtual screen only', () => {
    expect(parse('--size', '1440x900')).toMatchObject({ size: [1440, 900] });
    for (const size of ['0x800', '1280x0', '5000x800', '1280', 'axb']) {
      expect(parse('--size', size)).toEqual({ error: expect.stringContaining('--size') });
    }
  });
});
