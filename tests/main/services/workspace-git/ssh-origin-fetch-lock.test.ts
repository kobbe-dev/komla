import { execFile, spawn } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mockElectron } from '../../../mocks/electron';

vi.mock('electron', () => mockElectron());

import {
  OWNERLESS_SETUP_LOCK_STALE_SECONDS,
  staleSetupLockLines,
} from '../../../../src/main/services/workspace-git/ssh-origin-fetch';

const execFileAsync = promisify(execFile);

/** Runs `script` in sh after the lock helper; resolves its exit status. */
async function sh(script: string): Promise<number> {
  const body = [...staleSetupLockLines(), script].join('\n');
  try {
    await execFileAsync('sh', ['-c', body]);
    return 0;
  } catch (error) {
    return (error as { code: number }).code;
  }
}

describe.skipIf(process.platform === 'win32')('setup lock shell helpers', () => {
  let dir: string;
  let lock: string;
  const longAgo = () => new Date(Date.now() - (OWNERLESS_SETUP_LOCK_STALE_SECONDS + 5) * 1000);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'komla-setup-lock-'));
    lock = join(dir, '.setup-lock');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('calls an ownerless lock stale only once it has sat past the window', async () => {
    mkdirSync(lock);
    expect(await sh(`setup_lock_is_stale '${lock}'`), 'fresh, no pid file').toBe(1);
    writeFileSync(join(lock, 'pid'), '');
    expect(await sh(`setup_lock_is_stale '${lock}'`), 'fresh, empty pid').toBe(1);

    utimesSync(lock, longAgo(), longAgo());
    expect(await sh(`setup_lock_is_stale '${lock}'`), 'old, empty pid').toBe(0);
    rmSync(join(lock, 'pid'));
    utimesSync(lock, longAgo(), longAgo());
    expect(await sh(`setup_lock_is_stale '${lock}'`), 'old, no pid file').toBe(0);
    expect(existsSync(`${lock}.clock`), 'clock file left behind').toBe(false);
  });

  it('goes by whether the owner is alive when there is one, however old the lock', async () => {
    const holder = spawn('sleep', ['30']);
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, 'pid'), `${holder.pid}\n`);
      utimesSync(lock, longAgo(), longAgo());
      expect(await sh(`setup_lock_is_stale '${lock}'`), 'live owner').toBe(1);
    } finally {
      holder.kill();
    }
    writeFileSync(join(lock, 'pid'), '999999999\n');
    expect(await sh(`setup_lock_is_stale '${lock}'`), 'exited owner').toBe(0);
  });
});
