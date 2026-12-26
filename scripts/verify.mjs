#!/usr/bin/env node
// Runs the checks that CI would run for the files this branch changed: the committed changes since
// it left main, the uncommitted ones and new untracked files. `npm run verify` runs it;
// `--dry-run` only lists the checks, and `--base <ref>` compares with a ref other than main.
// `--quick`, for while you build, runs only the tests that import what changed.
// Locally (when CI is unset), formatting auto-fixes (`npm run format` / `npm run format:native`);
// in CI, or with `--check` / `--no-fix`, it only checks formatting (`--fix` forces auto-fix).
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
 * With `fix`, formatting runs in write mode (`npm run format` / `npm run format:native`) instead
 * of strict check mode.
 */
export function checksFor(files, workspaces, quickSince, { fix = false } = {}) {
  const run = [];
  const manual = [];
  const add = (command) => {
    if (!run.includes(command)) run.push(command);
  };
  const code = files.filter((file) => !isProse(file));
  const touches = (prefix) => code.some((file) => file.startsWith(prefix));

  if (touches('src/') || touches('tests/')) {
    add(fix ? 'npm run format' : 'npm run format:check');
  }
  if (touches('src/')) add('npm run lint');
  if (touches('native/')) {
    add(fix ? 'npm run format:native' : 'npm run format:native:check');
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

/**
 * Whether verify should auto-format instead of only checking formatting.
 * Local runs (CI unset) auto-format by default; CI, `--check`, and `--no-fix` keep strict checks;
 * `--fix` explicitly enables auto-formatting.
 */
export function shouldFix(argv, env = process.env) {
  if (argv.includes('--no-fix') || argv.includes('--check')) return false;
  if (argv.includes('--fix')) return true;
  const ci = env.CI;
  return !(ci && ci !== '0' && ci !== 'false');
}

function gitTry(args, cwd = ROOT) {
  const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
  });
  return {
    ok: result.status === 0,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim(),
    status: result.status ?? 1,
  };
}

function parseBaseArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base') {
      const ref = argv[i + 1];
      if (!ref || ref.startsWith('-')) {
        throw new Error('verify: --base needs a ref, such as --base origin/main.');
      }
      return ref;
    }
    if (arg.startsWith('--base=')) {
      const ref = arg.slice('--base='.length);
      if (!ref || ref.startsWith('-')) {
        throw new Error('verify: --base needs a ref, such as --base origin/main.');
      }
      return ref;
    }
  }
  return undefined;
}

function pickCloserCandidate(a, b, cwd) {
  if (a.mergeBase === b.mergeBase) return a;
  if (gitTry(['merge-base', '--is-ancestor', a.mergeBase, b.mergeBase], cwd).ok) return b;
  if (gitTry(['merge-base', '--is-ancestor', b.mergeBase, a.mergeBase], cwd).ok) return a;
  const distA = Number(gitTry(['rev-list', '--count', `${a.mergeBase}..HEAD`], cwd).stdout);
  const distB = Number(gitTry(['rev-list', '--count', `${b.mergeBase}..HEAD`], cwd).stdout);
  if (Number.isFinite(distA) && Number.isFinite(distB) && distB < distA) return b;
  return a;
}

/**
 * Resolves the base ref and its merge-base with HEAD.
 * Honors `--base <ref>` / `--base=<ref>`; otherwise checks `main` and `origin/main` (falling back
 * to `origin/HEAD` if neither works) and, when both exist and differ in a worktree, picks the one
 * whose merge-base is closer to HEAD. Throws a human-readable `verify: ...` error on failure.
 */
export function resolveBase(argv, cwd = ROOT) {
  const explicitRef = parseBaseArg(argv);
  if (explicitRef) {
    if (!gitTry(['rev-parse', '--verify', '--quiet', `${explicitRef}^{commit}`], cwd).ok) {
      throw new Error(`verify: base ref "${explicitRef}" does not exist or is not a commit.`);
    }
    const mb = gitTry(['merge-base', explicitRef, 'HEAD'], cwd);
    if (!mb.ok || !mb.stdout) {
      throw new Error(
        `verify: no common ancestor between "${explicitRef}" and HEAD (is this a shallow clone or unrelated branch?).`
      );
    }
    return { base: explicitRef, mergeBase: mb.stdout };
  }

  const headExists = gitTry(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], cwd).ok;
  if (!headExists) {
    throw new Error(
      'verify: HEAD does not point to a commit yet; pass --base <ref> after creating an initial commit.'
    );
  }

  const candidates = [];
  const existingWithoutMergeBase = [];
  for (const ref of ['main', 'origin/main']) {
    if (!gitTry(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd).ok) continue;
    const mb = gitTry(['merge-base', ref, 'HEAD'], cwd);
    if (mb.ok && mb.stdout) {
      candidates.push({ base: ref, mergeBase: mb.stdout });
    } else {
      existingWithoutMergeBase.push(ref);
    }
  }

  if (candidates.length === 0) {
    const originHead = gitTry(['rev-parse', '--verify', '--quiet', 'origin/HEAD^{commit}'], cwd);
    if (originHead.ok) {
      const sym = gitTry(['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'], cwd);
      const label = sym.ok && sym.stdout ? sym.stdout : 'origin/HEAD';
      const mb = gitTry(['merge-base', 'origin/HEAD', 'HEAD'], cwd);
      if (mb.ok && mb.stdout) {
        return { base: label, mergeBase: mb.stdout };
      }
      existingWithoutMergeBase.push(label);
    }
    if (existingWithoutMergeBase.length > 0) {
      throw new Error(
        `verify: found ${existingWithoutMergeBase.join(' and ')} but no common ancestor with HEAD; pass --base <ref>.`
      );
    }
    throw new Error('verify: found neither main nor origin/main; pass --base <ref>.');
  }

  return candidates.length === 2
    ? pickCloserCandidate(candidates[0], candidates[1], cwd)
    : candidates[0];
}

function main(argv) {
  clearOuterKomla();
  let base;
  let mergeBase;
  try {
    ({ base, mergeBase } = resolveBase(argv, ROOT));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  const files = changedFiles(mergeBase);
  const quickSince = argv.includes('--quick') ? mergeBase : undefined;
  const fix = shouldFix(argv, process.env);
  const { run, manual } = checksFor(files, workspaceDirs(), quickSince, { fix });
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
