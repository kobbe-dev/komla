import { spawnSync } from 'child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { unlessMissing } from '../../../src/main/lib/komla-cli';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/mock/app', getPath: () => '/mock/home' },
}));

// What an agent does with a hook: hand it to sh.
const runHook = (command: string) => spawnSync('sh', ['-c', command], { encoding: 'utf8' });

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(process.platform === 'win32')('unlessMissing', () => {
  it('does nothing, and succeeds, once the program is gone', () => {
    dir = mkdtempSync(join(tmpdir(), 'unless-missing-'));
    const cli = JSON.stringify(join(dir, 'bin', 'komla'));

    const result = runHook(`${unlessMissing(cli, `${cli} notify --event Stop`)} # marker`);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('runs the program while it exists, and keeps its failure', () => {
    dir = mkdtempSync(join(tmpdir(), 'unless-missing-'));
    const program = join(dir, 'komla');
    writeFileSync(program, '#!/bin/sh\necho "ran $*"\nexit 3\n');
    chmodSync(program, 0o755);
    const cli = JSON.stringify(program);

    const result = runHook(`${unlessMissing(cli, `${cli} notify --event Stop`)} # marker`);

    expect(result.stdout).toBe('ran notify --event Stop\n');
    expect(result.status).toBe(3);
  });

  it("prints the agent's reply in the program's place once it is gone", () => {
    dir = mkdtempSync(join(tmpdir(), 'unless-missing-'));
    const cli = JSON.stringify(join(dir, 'komla'));
    const hook = unlessMissing(cli, `${cli} notify --event Stop`, '{"decision":"stop"}');

    const missing = runHook(`${hook} # marker`);
    expect(missing.stdout).toBe('{"decision":"stop"}\n');
    expect(missing.status).toBe(0);

    writeFileSync(join(dir, 'komla'), '#!/bin/sh\necho "{\\"from\\":\\"cli\\"}"\n');
    chmodSync(join(dir, 'komla'), 0o755);
    expect(runHook(`${hook} # marker`).stdout).toBe('{"from":"cli"}\n');
  });
});
