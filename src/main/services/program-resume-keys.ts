/**
 * The OSC 7577 tokens of SSH workspaces' terminals (see lib/program-resume-osc). A local terminal
 * gets a fresh token each time its PTY starts, but a terminal on an SSH host lives on in its tmux
 * session across Komla's relaunches, so its token has to be the same every time Komla attaches.
 * Each is derived from the terminal's id with this installation's own key, so none is saved with
 * the workspace or sent to the window.
 */
import { createHmac, randomBytes } from 'crypto';
import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

import { createLogger } from '../lib/logger';

import { getKomlaBasePath } from './paths';

const logger = createLogger('ProgramResumeKeys');

const KEY_FILE = 'program-resume.key';
const KEY_BYTES = 32;

let key: Buffer | undefined;

/** The saved key, 'missing' when there's none or it's malformed, or 'unreadable'. */
function readKey(path: string): Buffer | 'missing' | 'unreadable' {
  try {
    const saved = readFileSync(path);
    return saved.length === KEY_BYTES ? saved : 'missing';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

function readOrCreateKey(): Buffer {
  const path = join(getKomlaBasePath(), KEY_FILE);
  const saved = readKey(path);
  if (Buffer.isBuffer(saved)) return saved;
  // Its terminals then get tokens until Komla quits, and resume after a restart, not a relaunch.
  const created = randomBytes(KEY_BYTES);
  // One that's there but can't be read now may be what the sessions that run on hold.
  if (saved === 'unreadable') {
    logger.warn('Could not read the key for SSH terminals to resume programs');
    return created;
  }
  // Whole or not at all, readable by the user alone, as the commands its tokens let a program
  // record; and never over one another Komla just saved.
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(temporary, created, { mode: 0o600, flag: 'wx' });
    try {
      linkSync(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const other = readKey(path);
      if (Buffer.isBuffer(other)) return other;
      // Malformed, as after a crash mid-write before keys were saved whole.
      renameSync(temporary, path);
    }
  } catch (error) {
    logger.warn('Could not save the key for SSH terminals to resume programs', { error });
  } finally {
    rmSync(temporary, { force: true });
  }
  return created;
}

/** The OSC7577_TOKEN of an SSH workspace's terminal: 32 bytes as base64url, as a local one. */
export function remoteProgramResumeToken(terminalId: string): string {
  key ??= readOrCreateKey();
  return createHmac('sha256', key).update(`osc7577:${terminalId}`).digest('base64url');
}

/** Forgets the key read, for tests. */
export function resetProgramResumeKeyForTests(): void {
  key = undefined;
}
