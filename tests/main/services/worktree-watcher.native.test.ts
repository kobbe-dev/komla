import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { worktreeWatcherService as service } from '../../../src/main/services/worktree-watcher.service';

import type { SubscribeCallback } from '@parcel/watcher';

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../../src/main/lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
const published = vi.hoisted(() => vi.fn());
vi.mock('../../../src/main/lib/komla-events', () => ({ publishWorkingTreeEvents: published }));
vi.mock('../../../src/main/services/git.service', () => ({
  gitService: {
    listIgnoredDirectories: async () => [],
    invalidateBranchCache: vi.fn(),
    getChangedFilesWithSummary: async () => ({ files: [] }),
    getBranchQuickStatus: async () => ({ currentBranch: 'topic' }),
    getLocalBranchUpstreams: async () => new Map(),
    getMainBranch: async () => 'main',
    getRegisteredTargetBranch: () => undefined,
  },
}));

// Keep Parcel and the filesystem real. Inject only the lost batch and a
// transient pointer read failure, neither of which has a portable trigger.
let failPointer = false;
vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>();
  return {
    ...fs,
    readFileSync(path: string, encoding: BufferEncoding) {
      if (failPointer && basename(path) === 'commondir') {
        failPointer = false;
        throw new Error('EIO');
      }
      return fs.readFileSync(path, encoding);
    },
  };
});

let root: string;
let dropIgnore = false;
const streams: SubscribeCallback[] = [];
/** The ignore globs of each file stream not yet unsubscribed. */
const live = new Set<string[]>();
const delivered = new Set<string>();
vi.mock('@parcel/watcher', async (importOriginal) => {
  const parcel = await importOriginal<typeof import('@parcel/watcher')>();
  const subscribe: typeof parcel.subscribe = async (dir, callback, options) => {
    if (realpathSync(dir) !== root) return parcel.subscribe(dir, callback, options);
    const handle = await parcel.subscribe(
      dir,
      (error, events) => {
        const batch = events.filter(
          (event) => !dropIgnore || basename(event.path) !== '.gitignore'
        );
        for (const event of batch) delivered.add(basename(event.path));
        if (error || batch.length) callback(error, batch);
      },
      options
    );
    streams.push(callback);
    const ignored = (options?.ignore ?? []) as string[];
    live.add(ignored);
    return {
      unsubscribe: () => {
        live.delete(ignored);
        return handle.unsubscribe();
      },
    };
  };
  return { ...parcel, subscribe };
});

let temp: string;
function git(dir: string, ...args: string[]) {
  execFileSync(
    'git',
    ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { stdio: 'pipe' }
  );
}

beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'komla-watch-')));
  root = join(temp, 'linked');
  streams.length = 0;
  live.clear();
  delivered.clear();
  failPointer = dropIgnore = false;
  git(temp, 'init', '-b', 'main');
  git(temp, 'commit', '--allow-empty', '-m', 'base');
  git(temp, 'worktree', 'add', '-b', 'topic', root);
  mkdirSync(join(root, 'generated'));
  writeFileSync(join(root, '.gitignore'), 'generated/\n');
});

afterEach(async () => {
  service.onOriginRefsMoved = null;
  await service.stopAll();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});

const wait = { timeout: 8000, interval: 50 };

async function checkNewFile(name: string) {
  published.mockClear();
  writeFileSync(join(root, 'generated', name), 'changed');
  await vi.waitFor(() => {
    expect(delivered.has(name)).toBe(true);
    expect(published).toHaveBeenCalledWith('ws', expect.arrayContaining(['file']));
  }, wait);
}

/**
 * Waits until the only stream left follows the rules on disk. A new stream alone doesn't say so:
 * one can open for the rules before them, and be dropped again.
 */
async function rulesInstalled(rules: string) {
  await vi.waitFor(() => {
    expect(live.size).toBe(1);
    expect([...live][0].some((glob) => glob.includes('generated'))).toBe(rules !== '');
  }, wait);
}

it('delivers nested edits after repeated native ignore rule swaps', async () => {
  await service.startWatching('ws', root);
  for (const [index, rules] of ['', 'generated/\n', ''].entries()) {
    // macOS can report the write before this one again, just as this one happens.
    streams.at(-1)!(null, [{ type: 'update', path: join(root, '.gitignore') }]);
    writeFileSync(join(root, '.gitignore'), rules);
    await rulesInstalled(rules);
    if (!rules) await checkNewFile(`edit-${index}.txt`);
  }
}, 45000);

it('recovers a missed ignore edit and watches private HEAD and shared refs after discovery fails', async () => {
  failPointer = dropIgnore = true;
  const moved = vi.fn();
  service.onOriginRefsMoved = moved;
  await service.startWatching('ws', root);
  expect(failPointer).toBe(false);
  await vi.waitFor(() => expect(service.getDiagnostics().subscriptions.healthy).toBe(3), wait);
  writeFileSync(join(root, '.gitignore'), '');
  streams[0](new Error('Events were dropped by the kernel. File system must be re-scanned.'), []);
  await rulesInstalled('');
  await checkNewFile('recovered.txt');

  published.mockClear();
  git(root, 'checkout', '--detach');
  await vi.waitFor(
    () => expect(published).toHaveBeenCalledWith('ws', expect.arrayContaining(['git-head'])),
    wait
  );
  moved.mockClear();
  git(temp, 'update-ref', 'refs/remotes/origin/topic', 'HEAD');
  await vi.waitFor(() => expect(moved).toHaveBeenCalledWith(['ws']), wait);
}, 45000);
