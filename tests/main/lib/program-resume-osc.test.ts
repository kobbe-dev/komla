import { createHash } from 'crypto';

import { describe, expect, it } from 'vitest';

import {
  createProgramResumeToken,
  extractProgramResumeBodies,
  programResumeMac,
  verifyProgramResumeReport,
} from '../../../src/main/lib/program-resume-osc';

const TOKEN = 'dummy-token-replace-me-0123456789';
const NOW = 1_795_543_200;
const b64 = (text: string) => Buffer.from(text).toString('base64');

function signed(fields: string, token = TOKEN): string {
  return `${fields}:mac=${programResumeMac(fields, token)}`;
}

describe('program resume reports (OSC 7577)', () => {
  it('signs with plain SHA-256 over the body, a colon, then the token', () => {
    const fields = `pid=74877:time=${NOW}:clear=1`;
    expect(programResumeMac(fields, TOKEN)).toBe(
      createHash('sha256').update(`${fields}:${TOKEN}`).digest('hex')
    );
  });

  it('makes tokens the spec allows', () => {
    expect(createProgramResumeToken()).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
  });

  it('reads the command and directory of a signed report', () => {
    const argv = ['nvim', '-S', '/home/user/Session.vim'].map(b64).join(',');
    const body = signed(`pid=74877:time=${NOW}:argv=${argv}:cwd=${b64('/home/user')}`);

    expect(verifyProgramResumeReport(body, TOKEN, NOW)).toEqual({
      pid: 74877,
      time: NOW,
      argv: ['nvim', '-S', '/home/user/Session.vim'],
      cwd: '/home/user',
    });
  });

  it('reads a clear', () => {
    expect(verifyProgramResumeReport(signed(`pid=7:time=${NOW}:clear=1`), TOKEN, NOW)).toEqual({
      pid: 7,
      time: NOW,
      clear: true,
    });
  });

  it('ignores reports with a wrong mac or one outside the time window', () => {
    const fields = `pid=7:time=${NOW}:argv=${b64('pi')}`;
    expect(verifyProgramResumeReport(signed(fields, 'other-token-0123456789ab'), TOKEN, NOW)).toBe(
      null
    );
    expect(verifyProgramResumeReport(`${fields}:mac=${'0'.repeat(64)}`, TOKEN, NOW)).toBe(null);
    expect(verifyProgramResumeReport(signed(fields), TOKEN, NOW + 61)).toBe(null);
    expect(verifyProgramResumeReport(signed(fields), TOKEN, NOW - 60)).not.toBe(null);
  });

  it.each([
    ['no pid', `time=${NOW}:argv=${b64('pi')}`],
    ['a pid of 0', `pid=0:time=${NOW}:argv=${b64('pi')}`],
    ['both argv and clear', `pid=7:time=${NOW}:argv=${b64('pi')}:clear=1`],
    ['neither argv nor clear', `pid=7:time=${NOW}`],
    ['a relative program', `pid=7:time=${NOW}:argv=${b64('./pi')}`],
    ['a program that looks like an option', `pid=7:time=${NOW}:argv=${b64('-c')}`],
    ['an argument with a control character', `pid=7:time=${NOW}:argv=${b64('pi')},${b64('a\nb')}`],
    ['an argument that is not UTF-8', `pid=7:time=${NOW}:argv=${b64('pi')},/w==`],
    ['a relative cwd', `pid=7:time=${NOW}:argv=${b64('pi')}:cwd=${b64('src')}`],
    ['a key it needs that this terminal lacks', `pid=7:time=${NOW}:argv=${b64('pi')}:need=env`],
    ['a key given twice', `pid=7:pid=8:time=${NOW}:argv=${b64('pi')}`],
  ])('ignores a report with %s', (_name, fields) => {
    expect(verifyProgramResumeReport(signed(fields), TOKEN, NOW)).toBe(null);
  });

  it('ignores unknown keys it is not told it needs', () => {
    const report = verifyProgramResumeReport(
      signed(`pid=7:time=${NOW}:argv=${b64('pi')}:future=1:need=argv`),
      TOKEN,
      NOW
    );
    expect(report).toEqual({ pid: 7, time: NOW, argv: ['pi'] });
  });

  it('finds complete reports in output, ended by ST or BEL, and skips oversized ones', () => {
    const output = `a\x1b]7577;one\x1b\\b\x1b]7577;two\x07c\x1b]7577;${'x'.repeat(2048)}\x07\x1b]7577;cut`;
    expect(extractProgramResumeBodies(output)).toEqual(['one', 'two']);
  });
});
