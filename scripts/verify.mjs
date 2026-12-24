#!/usr/bin/env node
// Runs the checks that CI would run for the files this branch changed: the committed changes since
// it left main, the uncommitted ones and new untracked files. `npm run verify` runs it;
// `--dry-run` only lists the checks, and `--base <ref>` compares with a ref other than main.
// `--quick`, for while you build, runs only the tests that import what changed.
// The end-to-end suite is too slow to run here, so a change that needs it is only reported.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { clearOuterKomla } from './outer-komla-env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Prose that no check reads. A change to only these needs nothing run. REVIEW.md and the skills
 * Komla ships are read by tests, so they count as code.
 */
const isProse = (file) =>
  /\.(md|txt)$/i.test(file) && file !== 'REVIEW.md' && !file.startsWith('resources/');

/**
 * What to run for a set of changed paths, relative to the root with `/` separators: `run` holds
 * commands in the order to run them, `manual` the slower checks to run by hand. With `quickSince`,
 * a commit, npm test gives way to the tests that import a file changed since then and tests/repo,
 * which reads files rather than importing them, as some others do: only a full run has them all.
 */
export function checksFor(files, workspaces, quickSince) {
  const run = [];
  const manual = [];
  const add = (command) => {
    if (!run.includes(command)) run.push(command);
  };
  const code = files.filter((file) => !isProse(file));
  const touches = (prefix) => code.some((file) => file.startsWith(prefix));

  if (touches('src/') || touches('tests/')) add('npm run format:check');
  if (touches('src/')) add('npm run lint');
  if (touches('native/')) {
    add('npm run format:native:check');
    add('npm run lint:native');
  }
  // The root typecheck and tests import the workspaces' sources, and tests/repo reads e2e/, so
  // npm test runs for any change that isn't prose.
  if (code.length > 0 && !quickSince) add('npm test');
  if (code.length > 0 && quickSince) {
    // As npm test does first, so the checks below find this lockfile's node_modules.
    add('bash scripts/link-deps.sh');
    add('npm run typecheck');
    add('npx vitest run tests/repo');
    add(`npx vitest run --passWithNoTests --changed ${quickSince}`);
    if (touches('native/')) add('npm run test:native');
    manual.push('npm run verify, without --quick, before finishing');
  }
  for (const dir of workspaces) {
    if (touches(`${dir}/`)) add(`npm --prefix ${dir} test`);
  }
  if (touches('e2e/') || touches('src/renderer/') || touches('src/preload/')) {
    manual.push('npm run test:e2e (see e2e/README.md before landing a new or changed e2e test)');
  }
  if (touches('src/renderer/') || touches('src/preload/')) {
    manual.push(
      'npm run app:screenshot -- --workspace, to see the change in the built app; ' +
        '--click <name> and --steps <file> get to a view (--help)'
    );
  }
  if (touches('package-lock.json')) {
    manual.push('npm run test:e2e: a dependency update can pass npm test and still break the app');
  }
  return { run, manual };
}

/** A git command's output lines. Paths come out unquoted, even with characters beyond ASCII. */
function git(...args) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function changedFiles(mergeBase) {
  return [
    ...new Set([
      // Both sides of a move: the checks for where a file came from still apply.
      ...git('diff', '--name-only', '--no-renames', mergeBase),
      ...git('ls-files', '--others', '--exclude-standard'),
    ]),
  ].sort();
}

function workspaceDirs() {
  const { workspaces } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  return workspaces.flatMap((pattern) =>
    pattern.endsWith('/*')
      ? git('ls-files', `${pattern.slice(0, -2)}/*/package.json`).map((path) => dirname(path))
      : [pattern]
  );
}

/** The ref this branch is compared with: `--base <ref>`, else main, else origin/main. */
function baseRef(argv) {
  const index = argv.indexOf('--base');
  if (index >= 0) {
    const ref = argv[index + 1];
    if (!ref || ref.startsWith('-')) {
      console.error('verify: --base needs a ref, such as --base origin/main.');
      process.exit(2);
    }
    return ref;
  }
  for (const ref of ['main', 'origin/main']) {
    const found = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: ROOT });
    if (found.status === 0) return ref;
  }
  console.error('verify: found neither main nor origin/main; pass --base <ref>.');
  process.exit(2);
}

function main(argv) {
  clearOuterKomla();
  const base = baseRef(argv);
  const [mergeBase] = git('merge-base', base, 'HEAD');
  const files = changedFiles(mergeBase);
  const quickSince = argv.includes('--quick') ? mergeBase : undefined;
  const { run, manual } = checksFor(files, workspaceDirs(), quickSince);
  console.log(`verify: ${files.length} changed file(s) since ${base}.`);
  if (run.length === 0) console.log('verify: nothing to run for these changes.');
  for (const command of run) {
    console.log(`\nverify: ${command}`);
    if (argv.includes('--dry-run')) continue;
    const result = spawnSync(command, { cwd: ROOT, stdio: 'inherit', shell: true });
    if (result.status !== 0) {
      console.error(`\nverify: failed: ${command}`);
      process.exit(result.status ?? 1);
    }
  }
  for (const check of manual) console.log(`\nverify: still to run by hand: ${check}`);
}

// Compared through realpath, so a symlinked checkout or another drive-letter case still runs.
if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  main(process.argv.slice(2));
}
