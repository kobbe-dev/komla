/**
 * Carries a worktree's branch and uncommitted changes from one machine to another as a Git
 * bundle. The bundle holds two commits on top of HEAD: one of the working tree, untracked files
 * included (ignored ones aren't), and one of the index, so what was staged stays staged.
 */
import type { MoveMachine } from './machines';

const SNAPSHOT_REF_PREFIX = 'refs/komla/move';
// commit-tree needs a name and email, which a host's git may not be configured with.
const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Komla',
  GIT_AUTHOR_EMAIL: 'komla@localhost',
  GIT_COMMITTER_NAME: 'Komla',
  GIT_COMMITTER_EMAIL: 'komla@localhost',
};

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** A commit or tree id git printed on the source, which may be an SSH host, checked as one. */
function objectId(output: string): string {
  if (!OBJECT_ID.test(output))
    throw new Error(`Git gave an unexpected object id: ${output.slice(0, 80)}`);
  return output;
}

export interface GitSnapshot {
  head: string;
  /** A commit of the working tree, on top of `head`. */
  worktree: string;
  /** A commit of the index, on top of `head`. */
  index: string;
  /** The bundle with both, on the source machine, in its git folder. */
  bundlePath: string;
  refs: { worktree: string; index: string };
}

function joinPath(machine: MoveMachine, folder: string, name: string): string {
  return machine.posix ? `${folder.replace(/\/+$/, '')}/${name}` : `${folder}\\${name}`;
}

/** Why a worktree can't be carried as it is, in words for the user, or undefined. */
function unmergedMessage(error: unknown): string | undefined {
  const text = error instanceof Error ? error.message : String(error);
  if (/unmerged|needs merge|error building trees/i.test(text)) {
    return 'It has unresolved merge conflicts. Resolve or abort them, then move it.';
  }
  return undefined;
}

/**
 * Why the worktree at `cwd` can't be carried as it is, in words for the user, or undefined. Asked
 * before the workspace stops, so a move refused here leaves it running.
 */
export async function snapshotBlocker(
  machine: MoveMachine,
  cwd: string,
  branchName: string
): Promise<string | undefined> {
  await machine.git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const unmerged = await machine.git(cwd, ['ls-files', '--unmerged']);
  if (unmerged) return unmergedMessage(new Error('unmerged'));
  // The new workspace's branch takes this HEAD, so it must be that branch: not a rebase, bisect or
  // another branch checked out since.
  const checkedOut = await machine
    .git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    .catch(() => '');
  if (checkedOut !== branchName) {
    return checkedOut
      ? `It has ${checkedOut} checked out, not its branch ${branchName}. Check out ${branchName}, then move it.`
      : `It isn't on its branch ${branchName}, as during a rebase or bisect. Finish that, then move it.`;
  }
  return undefined;
}

/**
 * Snapshots the worktree at `cwd` and writes the bundle into its git folder. Commits on origin
 * aren't in it, as the target fetches them; `full` puts the whole history in, for a target that
 * lacks some of them.
 */
export async function createGitSnapshot(
  machine: MoveMachine,
  cwd: string,
  moveId: string,
  full = false
): Promise<GitSnapshot> {
  const git = (args: string[], env?: Record<string, string>) => machine.git(cwd, args, env);
  const head = objectId(await git(['rev-parse', '--verify', 'HEAD^{commit}']));
  const gitDir = await git(['rev-parse', '--absolute-git-dir']);
  const indexTree = objectId(
    await git(['write-tree']).catch((error: unknown) => {
      const message = unmergedMessage(error);
      throw message ? new Error(message) : error;
    })
  );
  const scratchIndex = joinPath(machine, gitDir, 'komla-move-index');
  const withScratch = { GIT_INDEX_FILE: scratchIndex };
  let worktreeTree: string;
  try {
    // Seed from the current index so force-added ignored files stay in the working-tree snapshot.
    await git(['read-tree', indexTree], withScratch);
    await git(['add', '-A', '--', '.'], withScratch);
    worktreeTree = objectId(await git(['write-tree'], withScratch));
  } finally {
    await machine.remove(scratchIndex).catch(() => {});
  }
  const commit = async (tree: string, message: string) =>
    objectId(await git(['commit-tree', tree, '-p', head, '-m', message], SNAPSHOT_IDENTITY));
  const worktree = await commit(worktreeTree, 'Komla move: working tree');
  const index = await commit(indexTree, 'Komla move: index');
  const refs = {
    worktree: `${SNAPSHOT_REF_PREFIX}/${moveId}/worktree`,
    index: `${SNAPSHOT_REF_PREFIX}/${moveId}/index`,
  };
  await git(['update-ref', refs.worktree, worktree]);
  await git(['update-ref', refs.index, index]);
  const bundlePath = joinPath(machine, gitDir, 'komla-move.bundle');
  await git([
    'bundle',
    'create',
    bundlePath,
    refs.worktree,
    refs.index,
    ...(full ? [] : ['--not', '--remotes']),
  ]);
  return { head, worktree, index, bundlePath, refs };
}

/** Removes the snapshot's refs and bundle from the source. */
export async function dropGitSnapshot(
  machine: MoveMachine,
  cwd: string,
  snapshot: GitSnapshot
): Promise<void> {
  await machine.git(cwd, ['update-ref', '-d', snapshot.refs.worktree]).catch(() => {});
  await machine.git(cwd, ['update-ref', '-d', snapshot.refs.index]).catch(() => {});
  await machine.remove(snapshot.bundlePath).catch(() => {});
}

/** Where a bundle goes in the target worktree's git folder. */
export async function bundlePathIn(machine: MoveMachine, cwd: string): Promise<string> {
  const gitDir = await machine.git(cwd, ['rev-parse', '--absolute-git-dir']);
  return joinPath(machine, gitDir, 'komla-move.bundle');
}

/**
 * Whether the target can take the bundle: it has every commit the bundle builds on. It fetches
 * origin first, as the bundle leaves out what was on origin.
 */
export async function canApplyBundle(
  machine: MoveMachine,
  cwd: string,
  bundlePath: string
): Promise<boolean> {
  await machine.git(cwd, ['fetch', '--quiet', 'origin']).catch(() => {});
  return machine
    .git(cwd, ['bundle', 'verify', '--quiet', bundlePath])
    .then(() => true)
    .catch(() => false);
}

/**
 * Puts the snapshot in the freshly created worktree at `cwd`: its branch moves to the source's
 * HEAD, the working tree becomes the source's, and the index what the source had staged.
 */
export async function applyGitSnapshot(
  machine: MoveMachine,
  cwd: string,
  bundlePath: string,
  snapshot: Pick<GitSnapshot, 'head' | 'worktree' | 'index' | 'refs'>
): Promise<void> {
  const git = (args: string[]) => machine.git(cwd, args);
  try {
    await git([
      'fetch',
      '--quiet',
      '--no-tags',
      bundlePath,
      `+${snapshot.refs.worktree}:${snapshot.refs.worktree}`,
      `+${snapshot.refs.index}:${snapshot.refs.index}`,
    ]);
    await git(['reset', '--quiet', '--hard', snapshot.head]);
    // From HEAD's files to the working tree's, adding, changing and deleting files as it goes.
    await git(['read-tree', '-u', '--reset', `${snapshot.worktree}^{tree}`]);
    // The index alone, so files the source hadn't added are untracked again.
    await git(['read-tree', `${snapshot.index}^{tree}`]);
  } finally {
    await git(['update-ref', '-d', snapshot.refs.worktree]).catch(() => {});
    await git(['update-ref', '-d', snapshot.refs.index]).catch(() => {});
    await machine.remove(bundlePath).catch(() => {});
  }
}
