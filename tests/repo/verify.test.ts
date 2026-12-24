import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { describe, expect, it } from 'vitest';

// @ts-expect-error -- a plain ES module script without type declarations
import { checksFor } from '../../scripts/verify.mjs';

const WORKSPACES = ['packages/remote-protocol', 'packages/sdk', 'remote-web'];
const check = (...files: string[]): { run: string[]; manual: string[] } =>
  checksFor(files, WORKSPACES);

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
