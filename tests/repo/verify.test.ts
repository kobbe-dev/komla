import { execFileSync, spawnSync } from 'child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { describe, expect, it } from 'vitest';

// @ts-expect-error -- a plain ES module script without type declarations
import { checksFor, resolveBase, shouldFix } from '../../scripts/verify.mjs';

const WORKSPACES = ['packages/remote-protocol', 'packages/sdk', 'remote-web'];
const check = (...files: string[]): { run: string[]; manual: string[] } =>
  checksFor(files, WORKSPACES);

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

function initRepo(dir: string, branch = 'main'): string {
  git(dir, 'init', '-b', branch);
  writeFileSync(join(dir, 'file.txt'), 'init\n');
  git(dir, 'add', 'file.txt');
  git(dir, 'commit', '-m', 'init');
  return git(dir, 'rev-parse', 'HEAD');
}

function commitFile(dir: string, name: string, content: string, message: string): string {
  writeFileSync(join(dir, name), content);
  git(dir, 'add', name);
  git(dir, 'commit', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
}

describe('verify', () => {
  it('runs nothing for prose alone', () => {
    expect(check('AGENTS.md', 'docs/CLI.md')).toEqual({ run: [], manual: [] });
  });

  it('formats, lints and tests a src/ change, as CI does', () => {
    expect(check('src/main/index.ts').run).toEqual([
      'npm run format:check',
      'npm run lint',
      'npm test',
    ]);
  });

  it('checks Rust formatting and clippy for native/, and npm test runs its tests', () => {
    expect(check('native/src/main.rs').run).toEqual([
      'npm run format:native:check',
      'npm run lint:native',
      'npm test',
    ]);
  });

  // The root typecheck and tests import the workspaces' sources too.
  it("runs a workspace's own tests and the root tests for a change inside it", () => {
    expect(check('remote-web/web/app.ts').run).toEqual([
      'npm test',
      'npm --prefix remote-web test',
    ]);
    expect(check('packages/sdk/src/index.ts').run).toEqual([
      'npm test',
      'npm --prefix packages/sdk test',
    ]);
  });

  it('treats markdown that tests read as code', () => {
    expect(check('REVIEW.md').run).toEqual(['npm test']);
    expect(check('resources/skills/komla-appearance-instructions.md').run).toEqual(['npm test']);
  });

  it('runs npm test for root tooling, and checks the formatting of tests too', () => {
    expect(check('scripts/test.sh').run).toEqual(['npm test']);
    expect(check('tests/main/quit.test.ts').run).toEqual(['npm run format:check', 'npm test']);
  });

  it('runs only the tests a change reaches with --quick, and asks for a full run after', () => {
    const { run, manual } = checksFor(['src/main/index.ts'], WORKSPACES, 'abc123');
    expect(run).not.toContain('npm test');
    expect(run.indexOf('bash scripts/link-deps.sh')).toBeLessThan(run.indexOf('npm run typecheck'));
    expect(run).toContain('bash scripts/link-deps.sh');
    expect(run).toContain('npx vitest run tests/repo');
    expect(run).toContain('npx vitest run --passWithNoTests --changed abc123');
    expect(manual).toEqual(['npm run verify, without --quick, before finishing']);
    expect(checksFor(['native/src/main.rs'], WORKSPACES, 'abc123').run).toContain(
      'npm run test:native'
    );
    expect(checksFor(['AGENTS.md'], WORKSPACES, 'abc123')).toEqual({ run: [], manual: [] });
  });

  it('leaves the end-to-end suite to run by hand', () => {
    // npm test still runs, as tests/repo checks how e2e tests launch the app.
    const { run, manual } = check('e2e/git-diff.test.ts');
    expect(run).toEqual(['npm test']);
    expect(manual).toHaveLength(1);
    expect(check('package-lock.json').manual).toHaveLength(1);
  });

  it('points to a screenshot of the app for a change to what it shows', () => {
    const { manual } = check('src/renderer/App.tsx');
    expect(manual).toHaveLength(2);
    expect(manual[1]).toContain('npm run app:screenshot');
    expect(check('src/main/index.ts').manual).toEqual([]);
  });

  it('auto-formats instead of format:check when fix is enabled', () => {
    expect(checksFor(['src/main/index.ts'], WORKSPACES, undefined, { fix: true }).run).toEqual([
      'npm run format',
      'npm run lint',
      'npm test',
    ]);
    expect(
      checksFor(['tests/main/quit.test.ts'], WORKSPACES, undefined, { fix: true }).run
    ).toEqual(['npm run format', 'npm test']);
    expect(checksFor(['native/src/main.rs'], WORKSPACES, undefined, { fix: true }).run).toEqual([
      'npm run format:native',
      'npm run lint:native',
      'npm test',
    ]);
    expect(checksFor(['src/main/index.ts'], WORKSPACES, 'abc123', { fix: true }).run).toContain(
      'npm run format'
    );
  });

  it('auto-formats locally, keeps strict checks in CI, and honors --fix / --check / --no-fix', () => {
    expect(shouldFix([], {})).toBe(true);
    expect(shouldFix([], { CI: '' })).toBe(true);
    expect(shouldFix([], { CI: '0' })).toBe(true);
    expect(shouldFix([], { CI: 'false' })).toBe(true);
    expect(shouldFix([], { CI: 'true' })).toBe(false);
    expect(shouldFix([], { CI: '1' })).toBe(false);
    expect(shouldFix(['--fix'], { CI: 'true' })).toBe(true);
    expect(shouldFix(['--check'], {})).toBe(false);
    expect(shouldFix(['--no-fix'], {})).toBe(false);
    expect(shouldFix(['--fix', '--no-fix'], {})).toBe(false);
  });

  it('picks origin/main in a worktree when local main is stale behind origin/main', () => {
    const dir = mkdtempSync(join(tmpdir(), 'komla-verify-wt-'));
    try {
      const repo = join(dir, 'repo');
      const wt = join(dir, 'wt');
      git(dir, 'init', '-b', 'main', repo);
      const baseCommit = commitFile(repo, 'a.txt', '1\n', 'base');
      const newerOrigin = commitFile(repo, 'b.txt', '2\n', 'newer on origin/main');
      git(repo, 'update-ref', 'refs/remotes/origin/main', newerOrigin);
      git(repo, 'reset', '--hard', baseCommit);
      git(repo, 'worktree', 'add', '-b', 'feat', wt, 'origin/main');
      commitFile(wt, 'c.txt', '3\n', 'feature commit');

      expect(resolveBase([], wt)).toEqual({ base: 'origin/main', mergeBase: newerOrigin });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('picks local main in a worktree when local main is ahead of origin/main', () => {
    const dir = mkdtempSync(join(tmpdir(), 'komla-verify-wt-'));
    try {
      const repo = join(dir, 'repo');
      const wt = join(dir, 'wt');
      git(dir, 'init', '-b', 'main', repo);
      const oldOrigin = commitFile(repo, 'a.txt', '1\n', 'old origin');
      git(repo, 'update-ref', 'refs/remotes/origin/main', oldOrigin);
      const localMain = commitFile(repo, 'b.txt', '2\n', 'local main');
      git(repo, 'worktree', 'add', '-b', 'feat', wt, 'main');
      commitFile(wt, 'c.txt', '3\n', 'feature commit');

      expect(resolveBase([], wt)).toEqual({ base: 'main', mergeBase: localMain });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves origin/main when local main is missing, and skips unrelated main branches', () => {
    const dir = mkdtempSync(join(tmpdir(), 'komla-verify-missing-'));
    try {
      const originCommit = initRepo(dir, 'feat');
      git(dir, 'update-ref', 'refs/remotes/origin/main', originCommit);
      commitFile(dir, 'feat.txt', 'x\n', 'feat');

      expect(resolveBase([], dir)).toEqual({ base: 'origin/main', mergeBase: originCommit });

      // Add an unrelated orphan `main` branch — resolveBase should skip it without exit-128.
      git(dir, 'checkout', '--orphan', 'main');
      git(dir, 'rm', '-rf', '.');
      commitFile(dir, 'orphan.txt', 'o\n', 'orphan');
      git(dir, 'checkout', 'feat');

      expect(resolveBase([], dir)).toEqual({ base: 'origin/main', mergeBase: originCommit });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles explicit --base / --base=<ref> and reports clear errors without git exit-128', () => {
    const dir = mkdtempSync(join(tmpdir(), 'komla-verify-base-'));
    try {
      const first = initRepo(dir, 'trunk');
      commitFile(dir, 'b.txt', '2\n', 'second');

      expect(() => resolveBase([], dir)).toThrow(
        'verify: found neither main nor origin/main; pass --base <ref>.'
      );
      expect(resolveBase(['--base', first], dir)).toEqual({ base: first, mergeBase: first });
      expect(resolveBase([`--base=${first}`], dir)).toEqual({ base: first, mergeBase: first });
      expect(() => resolveBase(['--base', 'nonexistent-ref'], dir)).toThrow(
        'verify: base ref "nonexistent-ref" does not exist or is not a commit.'
      );
      expect(() => resolveBase(['--base'], dir)).toThrow(
        'verify: --base needs a ref, such as --base origin/main.'
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits with code 2 and a clear message for an invalid --base ref on the CLI', () => {
    const result = spawnSync(
      process.execPath,
      [join(__dirname, '../../scripts/verify.mjs'), '--dry-run', '--base', 'no-such-ref-xyz'],
      { encoding: 'utf8' }
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('verify: base ref "no-such-ref-xyz" does not exist');
  });

  it('runs from a path through a symlink', () => {
    const dir = mkdtempSync(join(tmpdir(), 'komla-verify-'));
    try {
      const link = join(dir, 'checkout');
      symlinkSync(join(__dirname, '../..'), link, 'junction');
      const output = execFileSync(
        process.execPath,
        [join(link, 'scripts/verify.mjs'), '--dry-run', '--base', 'HEAD'],
        { encoding: 'utf8' }
      );
      expect(output).toContain('changed file(s) since HEAD');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
