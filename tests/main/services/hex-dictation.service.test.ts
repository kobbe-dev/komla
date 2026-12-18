import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/main/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../src/main/lib/shell', () => ({ buildTerminalEnv: () => ({ PATH: '' }) }));

import {
  controlResult,
  createHexDictation,
  hexCandidates,
  type ExecResult,
} from '../../../src/main/services/hex-dictation.service';
import { offersBuiltinVoice, resolveVoiceEngine } from '../../../src/shared/types/hex';

const ok = (json: unknown): ExecResult => ({
  exitCode: 0,
  stdout: JSON.stringify(json),
  stderr: '',
});
const notRunning: ExecResult = {
  exitCode: 3,
  stdout: JSON.stringify({ status: 'error', code: 'not-running', message: 'Hex isn’t running' }),
  stderr: '',
};
const idleStatus = ok({ app_version: '1.0.0', capture: { state: 'idle', recording: null } });

function hex(answers: (file: string, args: string[]) => ExecResult, found = ['/bin/hex']) {
  const exec = vi.fn(async (file: string, args: string[]) => answers(file, args));
  const service = createHexDictation({
    exec,
    candidates: () => found,
    isExecutable: () => true,
    sleep: async () => {},
  });
  return { exec, service };
}

describe('hexCandidates', () => {
  it('looks inside the app on macOS before PATH', () => {
    expect(hexCandidates('darwin', { PATH: '/opt/homebrew/bin:/usr/bin' }, '/Users/me')).toEqual([
      '/Applications/Hex.app/Contents/MacOS/hex',
      '/Users/me/Applications/Hex.app/Contents/MacOS/hex',
      '/opt/homebrew/bin/hex',
      '/usr/bin/hex',
    ]);
  });

  it('uses the console build on Windows', () => {
    const found = hexCandidates(
      'win32',
      { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', Path: 'C:\\tools' },
      'C:\\Users\\me'
    );
    expect(found).toEqual([
      'C:\\Users\\me\\AppData\\Roaming\\hex\\bin\\hex.com',
      'C:\\tools\\hex.com',
    ]);
  });

  it('checks the install script’s and packages’ places on Linux, once each', () => {
    expect(hexCandidates('linux', { PATH: '/usr/bin:/home/me/.local/bin' }, '/home/me')).toEqual([
      '/home/me/.local/bin/hex',
      '/usr/bin/hex',
      '/usr/local/bin/hex',
    ]);
  });
});

describe('controlResult', () => {
  it('reads a done answer, and one that changed nothing', () => {
    expect(controlResult(ok({ status: 'done', changed: true }))).toEqual({
      ok: true,
      changed: true,
    });
    expect(controlResult(ok({ status: 'done', changed: false }))).toEqual({
      ok: true,
      changed: false,
    });
  });

  it('passes on Hex’s own refusal', () => {
    const result = controlResult({
      exitCode: 1,
      stdout: JSON.stringify({ status: 'error', code: 'busy', message: 'Hex is busy' }),
      stderr: '',
    });
    expect(result).toEqual({ ok: false, code: 'busy', message: 'Hex is busy' });
  });

  it('falls back to the exit code and stderr without JSON', () => {
    expect(controlResult({ exitCode: 3, stdout: '', stderr: '' })).toMatchObject({
      ok: false,
      code: 'not-running',
    });
    expect(controlResult({ exitCode: 1, stdout: 'oops', stderr: 'broken pipe' })).toEqual({
      ok: false,
      code: 'failed',
      message: 'broken pipe',
    });
  });
});

describe('createHexDictation', () => {
  it('says Hex is missing when no candidate answers like Hex', async () => {
    const { service } = hex(() => ({ exitCode: 1, stdout: 'usage: hex FILE', stderr: '' }));
    await expect(service.getStatus()).resolves.toEqual({
      installed: false,
      running: false,
      capture: 'unknown',
    });
    await expect(service.dictation('start')).resolves.toMatchObject({
      ok: false,
      code: 'not-installed',
    });
  });

  it('skips another program called hex for the real one', async () => {
    const { service } = hex(
      (file) =>
        file === '/usr/bin/hex' ? { exitCode: 0, stdout: '00ff', stderr: '' } : idleStatus,
      ['/usr/bin/hex', '/home/me/.local/bin/hex']
    );
    await expect(service.getStatus()).resolves.toEqual({
      installed: true,
      running: true,
      capture: 'idle',
    });
  });

  it('asks the Hex found last, without looking everywhere again', async () => {
    const candidates = vi.fn(() => ['/bin/hex']);
    const exec = vi.fn(async () => idleStatus);
    const service = createHexDictation({
      exec,
      candidates,
      isExecutable: () => true,
      sleep: async () => {},
    });
    await service.getStatus();
    await service.getStatus();
    await service.getStatus();
    expect(candidates).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledTimes(3);
  });

  it('reports what Hex is recording', async () => {
    const { service } = hex(() => ok({ app_version: '1', capture: { state: 'recording' } }));
    await expect(service.getStatus()).resolves.toMatchObject({ capture: 'recording' });
  });

  it('runs dictation commands as JSON', async () => {
    const { exec, service } = hex((_file, args) =>
      args[0] === 'status' ? idleStatus : ok({ status: 'done', changed: true })
    );
    await expect(service.dictation('stop')).resolves.toEqual({ ok: true, changed: true });
    expect(exec).toHaveBeenLastCalledWith('/bin/hex', ['dictation', 'stop', '--json'], 15_000);
  });

  it('opens Hex to start a dictation, retrying until it answers', async () => {
    let launched = false;
    let tries = 0;
    const { exec, service } = hex((_file, args) => {
      if (args[0] === 'status') return launched ? idleStatus : notRunning;
      if (args[0] === 'start') {
        launched = true;
        return ok({ status: 'done' });
      }
      tries += 1;
      return tries < 3 ? notRunning : ok({ status: 'done', changed: true });
    });

    await expect(service.dictation('start')).resolves.toEqual({ ok: true, changed: true });
    expect(exec).toHaveBeenCalledWith('/bin/hex', ['start', '--json'], 30_000);
    expect(tries).toBe(3);
  });

  it('doesn’t open Hex only to stop or cancel', async () => {
    const { exec, service } = hex(() => notRunning);
    await expect(service.dictation('cancel')).resolves.toMatchObject({
      ok: false,
      code: 'not-recording',
    });
    expect(exec.mock.calls.map(([, args]) => args[0])).toEqual(['status']);
  });
});

describe('resolveVoiceEngine', () => {
  it('uses Hex for anyone without a built-in model', () => {
    expect(resolveVoiceEngine(undefined, false, false)).toBe('hex');
    expect(resolveVoiceEngine(undefined, null, null)).toBe('hex');
    expect(resolveVoiceEngine('hex', false, false)).toBe('hex');
  });

  it('keeps the built-in engine for those with a model until Hex is installed or picked', () => {
    expect(resolveVoiceEngine(undefined, false, true)).toBe('builtin');
    expect(resolveVoiceEngine(undefined, null, true)).toBe('builtin');
    expect(resolveVoiceEngine(undefined, true, true)).toBe('hex');
    expect(resolveVoiceEngine('hex', false, true)).toBe('hex');
    expect(resolveVoiceEngine('builtin', true, true)).toBe('builtin');
  });

  it('keeps the built-in engine once picked, even after its models are deleted', () => {
    expect(resolveVoiceEngine('builtin', true, false)).toBe('builtin');
    expect(offersBuiltinVoice('builtin', false)).toBe(true);
    expect(offersBuiltinVoice(undefined, false)).toBe(false);
    expect(offersBuiltinVoice(undefined, true)).toBe(true);
  });
});
