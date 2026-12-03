import { homedir } from 'os';
import { join } from 'path';

import { describe, expect, it } from 'vitest';

import {
  agyEnv,
  classifyAntigravityRun,
} from '../../../../src/main/services/agent-usage/antigravity-usage';
import { pinPlatform } from '../../../helpers/platform';

function failure(message: string, code?: unknown): Error & { code?: unknown } {
  return Object.assign(new Error(message), { code });
}

describe('classifyAntigravityRun', () => {
  it('reads the JSON agy printed, whatever its text says', () => {
    const output = { status: 'SUCCESS', response: 'Please sign in again next week' };
    expect(classifyAntigravityRun(null, JSON.stringify(output), '')).toEqual({
      kind: 'ok',
      output,
    });
  });

  it('tells a signed-out agy from one Komla cannot find', () => {
    const signIn =
      'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.\n';
    expect(classifyAntigravityRun(failure('exit 1', 1), signIn, '')).toEqual({
      kind: 'signed-out',
    });
    expect(classifyAntigravityRun(failure('spawn agy ENOENT', 'ENOENT'), '', '')).toEqual({
      kind: 'not-installed',
    });
  });

  it('says why any other run failed', () => {
    expect(classifyAntigravityRun(failure('exit 1', 1), '', 'network down\n')).toEqual({
      kind: 'failed',
      reason: 'network down',
    });
    expect(classifyAntigravityRun(null, 'Gemini Models\t95%', '')).toEqual({
      kind: 'failed',
      reason: 'output was not JSON',
    });
  });
});

describe('agyEnv', () => {
  it("adds Homebrew's directories and agy's install directory off Windows", () => {
    pinPlatform('darwin');
    const path = agyEnv({ PATH: '/usr/bin' }).PATH ?? '';
    // Split on the install directory itself: on a Windows host it holds a drive letter's colon.
    expect(path.startsWith('/usr/bin:')).toBe(true);
    expect(path).toContain(':/opt/homebrew/bin:');
    expect(path.endsWith(`:${join(homedir(), '.local', 'bin')}`)).toBe(true);
  });
});
