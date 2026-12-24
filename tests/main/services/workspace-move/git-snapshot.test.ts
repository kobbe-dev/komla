import { execFileSync } from 'child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  applyGitSnapshot,
  bundlePathIn,
  canApplyBundle,
  createGitSnapshot,
  dropGitSnapshot,
} from '../../../../src/main/services/workspace-move/git-snapshot';
import {
  localMachine,
  sshMachine,
  type MoveMachine,
} from '../../../../src/main/services/workspace-move/machines';
import { shellTransport } from './shell-transport';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
}

function status(cwd: string): string {
  return git(cwd, 'status', '--porcelain=v1', '--untracked-files=all');
}

// Built once and copied for each test: starting git 13 times over for every test was slow enough on
// Windows to time the setup out.
let template: string;
let root: string;
let source: string;
let target: string;
let local: string;

beforeAll(() => {
  template = mkdtempSync(join(tmpdir(), 'komla-move-git-template-'));
  const origin = join(template, 'origin.git');
  const from = join(template, 'source');
  const to = join(template, 'target');
  git(template, 'init', '--bare', '-b', 'main', origin);
  git(template, 'clone', '-c', 'core.autocrlf=false', origin, from);
  writeFileSync(join(from, 'README.md'), 'hello\n');
  writeFileSync(join(from, 'gone.txt'), 'to be deleted\n');
  writeFileSync(join(from, 'staged.txt'), 'one\n');
  writeFileSync(join(from, '.gitignore'), '.env\n');
  git(from, 'add', '.');
  git(from, 'commit', '-m', 'initial');
  git(from, 'push', 'origin', 'main');
  git(template, 'clone', '-c', 'core.autocrlf=false', origin, to);

  // The source's branch: a commit origin never saw, then changes of every kind.
  git(from, 'checkout', '-b', 'feature');
  writeFileSync(join(from, 'feature.txt'), 'committed but unpushed\n');
  git(from, 'add', 'feature.txt');
  git(from, 'commit', '-m', 'feature work');
  writeFileSync(join(from, 'README.md'), 'hello\nchanged, not staged\n');
  writeFileSync(join(from, 'staged.txt'), 'two\n');
  git(from, 'add', 'staged.txt');
  writeFileSync(join(from, 'staged.txt'), 'three\n');
  unlinkSync(join(from, 'gone.txt'));
  writeFileSync(join(from, 'untracked.txt'), 'new file\n');
  writeFileSync(join(from, '.env'), 'SECRET=1\n');

  // The target's new worktree branch, from origin's main.
  git(to, 'checkout', '-b', 'feature');
});

afterAll(() => {
  rmSync(template, { recursive: true, force: true, maxRetries: 5 });
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'komla-move-git-'));
  cpSync(template, root, { recursive: true, preserveTimestamps: true });
  source = join(root, 'source');
  target = join(root, 'target');
  local = join(root, 'local');
  mkdirSync(local);
  for (const clone of [source, target]) {
    git(clone, 'remote', 'set-url', 'origin', join(root, 'origin.git'));
  }
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const machines: Array<[string, () => MoveMachine]> = [
  ['this computer', () => localMachine()],
  ['an SSH host', () => sshMachine('host', shellTransport(env))],
];

describe.each(machines)('moving a worktree from and to %s', (_name, machine) => {
  it('carries the commits, the changes, what was staged and untracked files', async () => {
    const from = machine();
    const to = machine();
    const snapshot = await createGitSnapshot(from, source, 'move-1');
    const bundle = join(local, 'snapshot.bundle');
    await from.download(snapshot.bundlePath, bundle);
    const targetBundle = await bundlePathIn(to, target);
    await to.upload(bundle, targetBundle);
    expect(await canApplyBundle(to, target, targetBundle)).toBe(true);

    await applyGitSnapshot(to, target, targetBundle, snapshot);
    await dropGitSnapshot(from, source, snapshot);

    expect(git(target, 'rev-parse', 'HEAD')).toBe(git(source, 'rev-parse', 'HEAD'));
    expect(git(target, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature');
    expect(status(target)).toBe(status(source));
    expect(git(target, 'diff', '--cached')).toBe(git(source, 'diff', '--cached'));
    expect(git(target, 'diff')).toBe(git(source, 'diff'));
    expect(readFileSync(join(target, 'staged.txt'), 'utf8')).toBe('three\n');
    expect(readFileSync(join(target, 'untracked.txt'), 'utf8')).toBe('new file\n');
    expect(existsSync(join(target, 'gone.txt'))).toBe(false);
    // Ignored files stay behind, as a Secret file writes them on each computer.
    expect(existsSync(join(target, '.env'))).toBe(false);
    // Nothing of the move is left behind on either side.
    for (const repo of [source, target]) {
      expect(git(repo, 'for-each-ref', 'refs/komla')).toBe('');
      expect(existsSync(join(repo, '.git', 'komla-move.bundle'))).toBe(false);
      expect(existsSync(join(repo, '.git', 'komla-move-index'))).toBe(false);
    }
    // The source keeps its own changes, as they were.
    expect(readFileSync(join(source, '.env'), 'utf8')).toBe('SECRET=1\n');
  });

  it('preserves force-added ignored files in both index and working tree', async () => {
    const machine = localMachine();
    writeFileSync(join(source, '.gitignore'), 'forced.log\n');
    writeFileSync(join(source, 'forced.log'), 'important\n');
    git(source, 'add', '-f', 'forced.log');

    const snapshot = await createGitSnapshot(machine, source, 'move-forced');
    const targetBundle = await bundlePathIn(machine, target);
    await machine.upload(snapshot.bundlePath, targetBundle);
    await applyGitSnapshot(machine, target, targetBundle, snapshot);
    await dropGitSnapshot(machine, source, snapshot);

    expect(readFileSync(join(target, 'forced.log'), 'utf8')).toBe('important\n');
    expect(status(target)).toBe(status(source));
  });
});

describe('a target that lacks commits the bundle builds on', () => {
  it('fails the check, and takes a bundle with the whole history', async () => {
    const machine = localMachine();
    // A commit on origin the target never fetches, which the source's branch builds on.
    git(source, 'stash', '--include-untracked');
    git(source, 'checkout', 'main');
    writeFileSync(join(source, 'later.txt'), 'later\n');
    git(source, 'add', 'later.txt');
    git(source, 'commit', '-m', 'later');
    git(source, 'push', 'origin', 'main');
    git(source, 'checkout', 'feature');
    git(source, 'rebase', 'main');
    git(source, 'stash', 'pop', '--index');
    git(target, 'remote', 'remove', 'origin');

    const thin = await createGitSnapshot(machine, source, 'move-2');
    const targetBundle = await bundlePathIn(machine, target);
    await machine.upload(thin.bundlePath, targetBundle);
    expect(await canApplyBundle(machine, target, targetBundle)).toBe(false);
    await dropGitSnapshot(machine, source, thin);

    const full = await createGitSnapshot(machine, source, 'move-2', true);
    await machine.upload(full.bundlePath, targetBundle);
    expect(await canApplyBundle(machine, target, targetBundle)).toBe(true);
    await applyGitSnapshot(machine, target, targetBundle, full);
    expect(readFileSync(join(target, 'later.txt'), 'utf8')).toBe('later\n');
    expect(status(target)).toBe(status(source));
  });
});

describe('a worktree in the middle of a merge', () => {
  it('says to resolve the conflicts first', async () => {
    const machine = localMachine();
    git(source, 'stash', '--include-untracked');
    git(source, 'checkout', '-b', 'other', 'main');
    writeFileSync(join(source, 'README.md'), 'other\n');
    git(source, 'commit', '-am', 'other');
    git(source, 'checkout', 'feature');
    writeFileSync(join(source, 'README.md'), 'feature\n');
    git(source, 'commit', '-am', 'feature readme');
    expect(() => git(source, 'merge', 'other')).toThrow();

    await expect(createGitSnapshot(machine, source, 'move-3')).rejects.toThrow(
      /unresolved merge conflicts/
    );
  });
});
