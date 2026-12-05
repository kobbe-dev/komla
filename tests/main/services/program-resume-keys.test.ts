import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let base = '';
vi.mock('../../../src/main/services/paths', () => ({ getKomlaBasePath: () => base }));
vi.mock('../../../src/main/lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
  remoteProgramResumeToken,
  resetProgramResumeKeyForTests,
} from '../../../src/main/services/program-resume-keys';

const itOnPosix = process.platform === 'win32' ? it.skip : it;

describe('program resume keys', () => {
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'komla-resume-key-'));
    resetProgramResumeKeyForTests();
  });

  afterEach(() => {
    chmodSync(base, 0o700);
    rmSync(base, { recursive: true, force: true });
  });

  itOnPosix('gives each terminal a token of its own that stays the same across launches', () => {
    const token = remoteProgramResumeToken('term-1');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(remoteProgramResumeToken('term-2')).not.toBe(token);
    expect(statSync(join(base, 'program-resume.key')).mode & 0o777).toBe(0o600);

    resetProgramResumeKeyForTests();
    expect(remoteProgramResumeToken('term-1')).toBe(token);
  });

  itOnPosix('replaces a malformed key, as one cut short, and keeps one another Komla saved', () => {
    writeFileSync(join(base, 'program-resume.key'), Buffer.alloc(0));
    const token = remoteProgramResumeToken('term-1');
    expect(readFileSync(join(base, 'program-resume.key'))).toHaveLength(32);
    resetProgramResumeKeyForTests();
    expect(remoteProgramResumeToken('term-1')).toBe(token);
    expect(readdirSync(base)).toEqual(['program-resume.key']);
  });

  itOnPosix('keeps a key it can’t read now, which live sessions may hold', () => {
    const key = Buffer.alloc(32, 7);
    writeFileSync(join(base, 'program-resume.key'), key, { mode: 0o000 });
    if (process.getuid?.() === 0) return;

    expect(remoteProgramResumeToken('term-1')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    chmodSync(join(base, 'program-resume.key'), 0o600);
    expect(readFileSync(join(base, 'program-resume.key'))).toEqual(key);
  });
});
