import { randomUUID } from 'crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'fs';
import { lstat, readFile } from 'fs/promises';
import { basename, dirname, isAbsolute, join, resolve, relative, sep } from 'path';

import { BrowserWindow } from 'electron';
import ignore, { Ignore } from 'ignore';

import { IPC } from '../../shared/constants/ipc-channels';
import { sendIpcEvent } from '../lib/ipc-events';
import { publishWorkingTreeEvents } from '../lib/komla-events';
import { createLogger } from '../lib/logger';
import * as watcher from '../lib/parcel-watcher';
import { isCaseInsensitiveFileSystem } from '../lib/same-path';

import { localBranchesReadByBranchStatus } from './git/branch-status-refs';
import { gitService } from './git.service';
import {
  nextWatcherRetryMs,
  WorktreeSubscription,
  type SubscriptionGuard,
} from './worktree-subscription';

import type { FileChange, GitBranchQuickStatus, WorktreeDiff } from './git.service';
import type {
  LocalWorkspaceStatusSnapshot,
  WorkspaceStatusReceipt,
} from './workspace-status.service';
import type { LocalFileEvent, LocalWorktreeChange } from '../../shared/types';

const logger = createLogger('WorktreeWatcher');

// Change types for targeted cache invalidation.
// Note: git index changes (from `git add`, `git reset --mixed`, etc.) are intentionally
// not tracked. The UI diffs against HEAD, so staging-only changes don't affect displayed
// state. The meaningful side-effects of commands that touch the index (working tree changes,
// ref updates) are already covered by the 'file' and 'git-head'/'git-branch' types.
export type ChangeType = 'file' | 'git-head' | 'git-branch';

const GIT_HEAD_FILES = new Set([
  'HEAD',
  'ORIG_HEAD',
  'FETCH_HEAD',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_HEAD',
  'COMMIT_EDITMSG',
]);

const REFS_PATH_SEGMENTS = [
  '/refs/heads',
  '\\refs\\heads',
  '/refs/remotes',
  '\\refs\\remotes',
  '/refs/tags',
  '\\refs\\tags',
];

// Git-dir subtrees whose changes never need a refresh: object storage, reflogs (which mirror
// HEAD/ref updates already seen elsewhere), sibling worktrees' private state (their own
// HEAD/COMMIT_EDITMSG would otherwise be classified as a HEAD change for every worktree), and LFS
// objects.
const IGNORED_GIT_SUBDIRS = ['objects', 'logs', 'worktrees', 'lfs'];
// A directory without git has no ignore rules; keep out the dependency folders it likely holds.
const NON_GIT_IGNORED_GLOBS = ['**/node_modules/**', '**/.venv/**'];
// Each ignored path is checked against every watched path, so a tree with thousands of them
// keeps only this many.
const MAX_GIT_IGNORED_DIRECTORIES = 500;

function classifyGitChange(
  gitDir: string,
  eventPath: string
): {
  type: ChangeType;
  fileName: string;
  localBranch?: string;
  remote?: boolean;
} | null {
  const parts = relative(gitDir, eventPath).split(/[/\\]/);
  if (IGNORED_GIT_SUBDIRS.includes(parts[0])) return null;
  const fileName = eventPath.split(/[/\\]/).pop();
  if (!fileName) return null;
  if (parts[0] === 'refs' && parts[1] === 'remotes' && parts.length >= 4) {
    return { type: 'git-branch', fileName, remote: true };
  }
  if (GIT_HEAD_FILES.has(fileName)) return { type: 'git-head', fileName };
  if (parts.length > 2 && parts[0] === 'refs' && parts[1] === 'heads') {
    // Git writes a ref through `<ref>.lock` and renames it into place.
    const localBranch = parts
      .slice(2)
      .join('/')
      .replace(/\.lock$/, '');
    return { type: 'git-branch', fileName, localBranch };
  }
  if (fileName === 'packed-refs' || REFS_PATH_SEGMENTS.some((seg) => eventPath.includes(seg))) {
    return { type: 'git-branch', fileName };
  }
  return null;
}

/** Whether a git-dir change may have moved one of origin's remote-tracking refs. */
function movesOriginRef(gitDir: string, event: watcher.Event): boolean {
  const parts = relative(gitDir, event.path).split(/[/\\]/);
  return (
    // On the first fetch, inotify can report only the new parent directory
    // because Git populated it before Parcel installed the child watches.
    (parts[0] === 'refs' &&
      parts[1] === 'remotes' &&
      ((parts.length === 2 && event.type !== 'update') || parts[2] === 'origin')) ||
    (parts.length === 1 && parts[0] === 'packed-refs')
  );
}

/**
 * A branch name as the filesystem tells it apart: in one Unicode form, since macOS may report a
 * path decomposed, and case-insensitively on macOS and Windows.
 */
function branchKey(branch: string): string {
  const composed = branch.normalize('NFC');
  return isCaseInsensitiveFileSystem() ? composed.toLowerCase() : composed;
}

// Bound both the pending batch and the IPC payload. null means a full refresh, and
// dominates any more precise events received while a scan was running.
type FileEvents = Map<string, LocalFileEvent> | null;
const MAX_FILE_EVENTS = 512;

function addEvents(batch: FileEvents, events: Iterable<LocalFileEvent> | null): FileEvents {
  if (!batch || !events) return null;
  for (const event of events) {
    batch.set(event.type + ':' + event.path, event);
    if (batch.size > MAX_FILE_EVENTS) return null;
  }
  return batch;
}

// A write through a hard link can change a second tracked path without an event
// for it. Directory updates and paths lost before inspection are ambiguous too.
async function preciseFileChange(
  root: string,
  change?: LocalWorktreeChange
): Promise<LocalWorktreeChange | undefined> {
  if (change?.kind !== 'files') return change;
  try {
    const precise = await Promise.all(
      change.events.map(async ({ path, type }) => {
        if (type === 'delete') return true;
        const info = await lstat(join(root, path));
        return info.isFile() && info.nlink === 1;
      })
    );
    return precise.every(Boolean) ? change : undefined;
  } catch {
    return undefined;
  }
}

interface ScanResult {
  tree: WorktreeDiff;
  branch?: GitBranchQuickStatus;
  change?: LocalWorktreeChange;
}

interface WatcherEntry {
  subscription: WorktreeSubscription | null;
  gitSubscription: WorktreeSubscription | null;
  sharedGitDir: string | null; // commondir path if using a shared subscription
  /** The worktree's own git dir, which holds its HEAD. */
  gitDir: string | null;
  path: string;
  ignoreRules?: string;
  discoveryTimer?: NodeJS.Timeout;
  pendingChangeTypes: Set<ChangeType>;
  pendingActivity: boolean;
  pendingFiles: FileEvents;
  lastTree?: WorktreeDiff;
  scanning: boolean;
  rescan: boolean;
  retries: number;
  retryTimer?: NodeJS.Timeout;
  isGitRepo: boolean;
  lastActivityFingerprint: string | null;
  lastBranchStatus: GitBranchQuickStatus | null;
  /** Timestamp after which activity events should be processed (prevents startup noise) */
  ignoreActivityUntil: number;
  observationEpoch: string;
  observationSequence: number;
}

const LOCAL_OBSERVER_INSTANCE_ID = randomUUID();

interface SharedGitWatcher {
  // Pending while it is created, so worktrees that start at once share it.
  subscription: WorktreeSubscription;
  ready: Promise<void>;
  sessionIds: Set<string>;
}

class WorktreeWatcherService {
  private readonly fileRoots = new Set<string>();
  private readonly subscriptionStats = { failures: 0, retries: 0, recoveries: 0, droppedEvents: 0 };
  private readonly scans = { active: 0, peak: 0, count: 0, totalMs: 0, maxMs: 0 };
  private watchers: Map<string, WatcherEntry> = new Map();
  private sharedGitWatchers: Map<string, SharedGitWatcher> = new Map();
  private debounceTimers: Map<string, NodeJS.Timeout> = new Map();
  private debounceStartTimes: Map<string, number> = new Map();
  /** Pending sessions for shared git event notifications, keyed by git dir. */
  private pendingSharedNotifies: Map<string, Set<string>> = new Map();
  /** Debounce timers for shared git event notifications, keyed by git dir. */
  private sharedDebounceTimers: Map<string, NodeJS.Timeout> = new Map();
  private readonly DEBOUNCE_MS = 500;
  /** Maximum time to accumulate changes before forcing a notification (caps debounce during rapid activity). */
  private readonly MAX_DEBOUNCE_MS = 3000;
  /** Suppress activity events for this many ms after a watcher starts to avoid startup noise. */
  private readonly STARTUP_ACTIVITY_SUPPRESS_MS = 5000;
  /** Max concurrent notifyRenderer calls for shared git events to prevent subprocess bursts. */
  private readonly SHARED_EVENT_CONCURRENCY = 2;
  /** Slower debounce and cap while no window or remote device can show the result. */
  private readonly BACKGROUND_DEBOUNCE_MS = 5000;
  private readonly BACKGROUND_MAX_DEBOUNCE_MS = 30000;

  /**
   * True when nobody can currently see refresh results (all windows hidden or minimized and
   * no remote-control device connected). Set by the app; defaults to always-foreground.
   */
  isBackgroundOnly: () => boolean = () => false;

  /**
   * True when every window shows some other workspace, so only this one's sidebar card shows
   * the result. Its refreshes slow down as in the background. Set by the app.
   */
  isOffScreen: (sessionId: string) => boolean = () => false;

  /** Called when file activity is detected for a workspace (sessionId = workspaceId) */
  onActivity: ((workspaceId: string, activityAt: number) => void) | null = null;
  onObservation:
    | ((
        snapshot: LocalWorkspaceStatusSnapshot
      ) => Promise<Pick<WorkspaceStatusReceipt, 'disposition'> | void>)
    | null = null;
  /** Called when origin's remote-tracking refs may have moved in the workspaces' repository. */
  onOriginRefsMoved: ((workspaceIds: string[]) => void) | null = null;

  /**
   * Start watching a directory for file changes.
   * For git repos, also watches git internals for head/branch events.
   */
  async startWatching(
    sessionId: string,
    dirPath: string,
    initialChanges: ChangeType[] = []
  ): Promise<void> {
    logger.debug('Starting watcher', { sessionId, dirPath });

    // Bail early if the directory no longer exists (e.g. worktree was deleted)
    if (!existsSync(dirPath)) {
      logger.warn('Directory does not exist, skipping watcher', { sessionId, dirPath });
      return;
    }

    // Stop existing watcher if any
    const stopping = this.stopWatching(sessionId);

    const gitPath = join(dirPath, '.git');
    const isGitRepo = existsSync(gitPath);

    // Store placeholder entry BEFORE subscribing to avoid race condition
    // where events fire before the entry exists in the map
    const entry: WatcherEntry = {
      subscription: null,
      gitSubscription: null,
      sharedGitDir: null,
      gitDir: null,
      path: dirPath,
      pendingChangeTypes: new Set(initialChanges),
      pendingActivity: false,
      pendingFiles: initialChanges.length ? null : new Map(),
      scanning: true,
      rescan: false,
      retries: 0,
      isGitRepo,
      lastActivityFingerprint: null,
      lastBranchStatus: null,
      // Suppress activity briefly to avoid initial watcher noise (root dir, HEAD, etc)
      ignoreActivityUntil: Date.now() + this.STARTUP_ACTIVITY_SUPPRESS_MS,
      observationEpoch: randomUUID(),
      observationSequence: 0,
    };
    this.watchers.set(sessionId, entry);

    // A stop or restart while this start awaits replaces the entry; then release what it made.
    const superseded = (): boolean => this.watchers.get(sessionId) !== entry;
    try {
      await stopping;
      if (superseded()) return;
      // Watch the directory with gitignore-based OS-level filtering
      entry.subscription = new WorktreeSubscription(
        this.subscriptionStats,
        (guard, active) => this.subscribeToFiles(sessionId, dirPath, entry, guard, active),
        (reason) => {
          entry.pendingChangeTypes.add('file');
          // A dropped batch may include the .gitignore update itself. Preserve
          // the live stream when its rules still match the file on disk.
          if (reason === 'dropped' && this.readIgnoreRules(entry.path) !== entry.ignoreRules) {
            void entry.subscription?.connect();
          }
          if (reason !== 'swap' && entry.isGitRepo) entry.pendingChangeTypes.add('git-head');
          entry.pendingFiles = null;
          this.debouncedNotify(sessionId);
        }
      );
      await entry.subscription.connect();
      if (superseded()) {
        await this.releaseSubscriptions(sessionId, entry).catch(() => {});
        return;
      }

      if (!isGitRepo) {
        entry.scanning = false;
        if (entry.rescan || initialChanges.length) await this.notifyRenderer(sessionId);
        logger.debug('Started non-git file watcher', { sessionId, dirPath });
        return;
      }

      await this.setupGitWatchers(sessionId, entry);
      if (superseded()) {
        await this.releaseSubscriptions(sessionId, entry).catch(() => {});
        return;
      }
      entry.scanning = false;
      await this.notifyRenderer(sessionId, true);
    } catch (error) {
      // Clean up any subscriptions created before the failure to prevent leaks
      if (!superseded()) await this.stopWatching(sessionId).catch(() => {});
      else await this.releaseSubscriptions(sessionId, entry).catch(() => {});
      throw error;
    }
  }

  /**
   * Unsubscribes everything `entry` holds, and forgets it at once, so a start and a stop that
   * overlap never both release it. Rethrows the first failure once all are attempted.
   */
  private async releaseSubscriptions(sessionId: string, entry: WatcherEntry): Promise<void> {
    const { subscription, gitSubscription, sharedGitDir } = entry;
    entry.subscription = null;
    entry.gitSubscription = null;
    entry.sharedGitDir = null;
    const results = await Promise.allSettled([
      subscription?.stop(),
      gitSubscription?.stop(),
      sharedGitDir ? this.removeFromSharedGitWatcher(sharedGitDir, sessionId) : undefined,
    ]);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  // Parcel's inotify backend caches the directory tree by root path alone,
  // even when a replacement has different ignore rules. Give overlapping
  // subscriptions distinct paths to the same tree so previously ignored
  // directories receive watches. Reserve the path until unsubscribe settles.
  private async watchFileRoot(
    root: string,
    subscribe: (path: string) => Promise<watcher.AsyncSubscription>
  ): Promise<watcher.AsyncSubscription> {
    if (process.platform !== 'linux' || !existsSync('/proc/self/root')) return subscribe(root);
    let path = root;
    while (this.fileRoots.has(path)) path = '/proc/self/root' + path;
    this.fileRoots.add(path);
    try {
      const handle = await subscribe(path);
      return {
        unsubscribe: async () => {
          try {
            await handle.unsubscribe();
          } finally {
            this.fileRoots.delete(path);
          }
        },
      };
    } catch (error) {
      this.fileRoots.delete(path);
      throw error;
    }
  }

  /**
   * Create a file subscription for a workspace directory.
   * Builds @parcel/watcher ignore list from .gitignore for OS-level filtering.
   */
  private async subscribeToFiles(
    sessionId: string,
    dirPath: string,
    entry: WatcherEntry,
    guard: SubscriptionGuard,
    active: boolean
  ): Promise<watcher.AsyncSubscription & { fallback?: boolean }> {
    const rules = this.readIgnoreRules(dirPath);
    if (rules === undefined && active) throw new Error('Unable to read .gitignore');
    const ignoreFilter = ignore().add(rules ?? '');
    entry.ignoreRules = rules;
    // Resolve symlinks so relative() produces clean paths when the OS returns
    // real paths in file-change events (e.g. /tmp -> /private/tmp on macOS).
    const realDirPath = realpathSync(dirPath);
    const globbed = ignore();
    const ignoreGlobs = [
      ...this.gitignoreToWatcherGlobs(rules ?? '', globbed),
      ...(entry.isGitRepo
        ? await this.nestedIgnoredDirectories(dirPath, globbed)
        : NON_GIT_IGNORED_GLOBS),
    ];

    // Listing ignored directories may outlive the workspace. The subscription
    // has already been stopped, so its pending attempt will ignore this rejection.
    if (this.watchers.get(sessionId) !== entry) throw new Error('Watcher stopped');

    const handle = await this.watchFileRoot(realDirPath, (root) =>
      watcher.subscribe(
        root,
        guard((events) => {
          let changed = false;
          for (const event of events) {
            // Skip .git directory
            if (event.path.includes('/.git/') || event.path.includes('\\.git\\')) {
              continue;
            }

            const relativePath = relative(root, event.path);

            // Ignore root directory change events which can fire on startup
            if (!relativePath) {
              continue;
            }

            if (
              !isAbsolute(event.path) ||
              isAbsolute(relativePath) ||
              relativePath === '..' ||
              relativePath.startsWith('..' + sep)
            ) {
              entry.pendingFiles = null;
              changed = true;
              continue;
            }

            // If .gitignore changed, resubscribe with updated OS-level ignore patterns
            if (relativePath === '.gitignore') {
              void entry.subscription?.connect();
              entry.pendingFiles = null;
              changed = true;
              break;
            }

            if (ignoreFilter.ignores(relativePath)) continue;
            changed = true;
            const path = relativePath.split(sep).join('/');
            if (
              path.endsWith('/.gitignore') ||
              path === '.gitattributes' ||
              path.endsWith('/.gitattributes') ||
              path === '.git' ||
              !['update', 'create', 'delete'].includes(event.type)
            ) {
              entry.pendingFiles = null;
            } else {
              entry.pendingFiles = addEvents(entry.pendingFiles, [{ path, type: event.type }]);
            }
          }
          if (changed) {
            entry.pendingChangeTypes.add('file');
            entry.pendingActivity = true;
            this.debouncedNotify(sessionId);
          }
        }),
        { ignore: ignoreGlobs }
      )
    );
    if (rules === undefined) return { fallback: true, unsubscribe: () => handle.unsubscribe() };
    // No stream may have been listening while Git listed ignored directories
    // and Parcel installed watches. Never declare stale globs healthy.
    if (this.readIgnoreRules(dirPath) !== rules) {
      await handle.unsubscribe();
      throw new Error('.gitignore changed while subscribing');
    }
    return handle;
  }

  /**
   * Directories git ignores that the root .gitignore's globs miss: ignored by a nested
   * .gitignore, .git/info/exclude or the global excludes file, such as each package's
   * node_modules in a monorepo. Watching them costs memory per file.
   */
  private async nestedIgnoredDirectories(dirPath: string, globbed: Ignore): Promise<string[]> {
    try {
      const directories = await gitService.listIgnoredDirectories(dirPath);
      return directories
        .filter((directory) => !globbed.ignores(`${directory}/`))
        .slice(0, MAX_GIT_IGNORED_DIRECTORIES);
    } catch (error) {
      logger.debug('Failed to list git-ignored directories', { dirPath, error });
      return [];
    }
  }

  /**
   * Resolve the actual git directory path.
   * For regular repos, .git is a directory.
   * For worktrees, .git is a file containing "gitdir: /path/to/actual/git/dir"
   */
  private resolveGitDir(gitPath: string, workingDir: string): string {
    if (statSync(gitPath).isDirectory()) return gitPath;
    const match = readFileSync(gitPath, 'utf-8')
      .trim()
      .match(/^gitdir:\s*(.+)$/);
    if (!match) throw new Error('Invalid gitdir pointer');
    return resolve(workingDir, match[1]);
  }

  private commonGitDir(gitDir: string): string | undefined {
    const pointer = join(gitDir, 'commondir');
    // A linked worktree's private directory requires this pointer. For a
    // standalone repository or submodule its absence is normal.
    const linked = basename(dirname(gitDir)) === 'worktrees' && basename(gitDir) !== '.git';
    if (!linked && !existsSync(pointer)) return;
    const common = readFileSync(pointer, 'utf-8').trim();
    if (!common) throw new Error('Empty commondir pointer');
    return resolve(gitDir, common);
  }

  // Discovery can fail before a subscription exists. Retry just the missing
  // step so a commondir read failure never replaces a healthy private watcher.
  private async setupGitWatchers(sessionId: string, entry: WatcherEntry, delay = 0): Promise<void> {
    try {
      if (!entry.gitDir) {
        entry.gitDir = this.resolveGitDir(join(entry.path, '.git'), entry.path);
        entry.gitSubscription = this.createGitSubscription(entry.gitDir, sessionId);
        await entry.gitSubscription.connect();
        if (this.watchers.get(sessionId) !== entry) return;
      }

      const dir = this.commonGitDir(entry.gitDir);
      if (dir && dir !== entry.gitDir) {
        entry.sharedGitDir = dir;
        await this.addToSharedGitWatcher(dir, sessionId);
      }
    } catch (error) {
      if (this.watchers.get(sessionId) !== entry) return;
      this.subscriptionStats.failures++;
      const next = nextWatcherRetryMs(delay);
      logger.debug('Failed to discover Git watcher paths', { sessionId, error, next });
      entry.discoveryTimer = setTimeout(() => {
        if (this.watchers.get(sessionId) !== entry) return;
        entry.discoveryTimer = undefined;
        this.subscriptionStats.retries++;
        void this.setupGitWatchers(sessionId, entry, next);
      }, next);
      return;
    }
    if (delay && this.watchers.get(sessionId) === entry) {
      this.subscriptionStats.recoveries++;
      this.reconcileGit([sessionId]);
      this.onOriginRefsMoved?.([sessionId]);
    }
  }

  /**
   * Add a session to a shared commondir watcher, creating it if needed.
   */
  private async addToSharedGitWatcher(dir: string, sessionId: string): Promise<void> {
    const existing = this.sharedGitWatchers.get(dir);
    if (existing) {
      existing.sessionIds.add(sessionId);
      logger.debug('Joined shared git watcher', {
        sessionId,
        dir,
        subscribers: existing.sessionIds.size,
      });
      await existing.ready;
      return;
    }

    const sessionIds = new Set([sessionId]);
    const subscription = this.createGitSubscription(dir, sessionIds);
    // Register membership before even a synchronous native callback can run.
    const ready = Promise.resolve().then(() => subscription.connect());
    this.sharedGitWatchers.set(dir, { subscription, sessionIds, ready });
    await ready;
    logger.debug('Created shared git watcher', { sessionId, dir });
  }

  /**
   * Remove a session from a shared commondir watcher, unsubscribing if last.
   */
  private async removeFromSharedGitWatcher(dir: string, sessionId: string): Promise<void> {
    const shared = this.sharedGitWatchers.get(dir);
    if (!shared) return;

    shared.sessionIds.delete(sessionId);
    if (shared.sessionIds.size === 0) {
      this.sharedGitWatchers.delete(dir);
      await shared.subscription.stop();
      logger.debug('Removed shared git watcher (last subscriber)', { dir });
    }
  }

  private createGitSubscription(
    dir: string,
    subscribers: string | Set<string>
  ): WorktreeSubscription {
    const isShared = typeof subscribers !== 'string';
    const owner = isShared ? undefined : this.watchers.get(subscribers);
    const members = () => (isShared ? Array.from(subscribers) : [subscribers]);
    return new WorktreeSubscription(
      this.subscriptionStats,
      (guard) =>
        watcher.subscribe(
          dir,
          guard((events) => {
            const targets = members();
            // Whether the repository's worktrees share this watcher decides the refresh's pace,
            // however few of them a change concerns.
            const throttled = isShared && targets.length > 1;
            const movedBranches = new Set<string>();
            let refreshedAll = false;
            if (targets.length > 0 && events.some((event) => movesOriginRef(dir, event))) {
              this.onOriginRefsMoved?.(targets);
            }
            for (const event of events) {
              // Staging can change a rename or replacement without touching any files.
              // Invalidate reuse for the next refresh, without scheduling one for index writes.
              if (!isShared && relative(dir, event.path) === 'index' && owner) {
                owner.lastTree = undefined;
                owner.pendingFiles = null;
                continue;
              }
              const classified = classifyGitChange(dir, event.path);
              if (!classified) continue;
              // A shared commondir's HEAD files are the main checkout's: each worktree keeps its own
              // in its git dir. A fetch or commit there would otherwise refresh every worktree.
              if (isShared && classified.type === 'git-head') continue;
              if (classified.localBranch !== undefined) {
                movedBranches.add(branchKey(classified.localBranch));
                continue;
              }
              this.applyGitChange(
                dir,
                classified.type,
                classified.fileName,
                targets,
                throttled,
                classified.remote ? 'branch' : 'tree'
              );
              refreshedAll = true;
            }
            if (movedBranches.size && (!isShared || refreshedAll)) {
              // A remote update in the same delivery must not hide a local commit.
              this.applyGitChange(dir, 'git-branch', 'refs', targets, throttled, movedBranches);
            } else if (movedBranches.size) {
              void this.applyBranchMoves(dir, movedBranches, targets, throttled);
            }
          }),
          { ignore: IGNORED_GIT_SUBDIRS }
        ),
      () => {
        const targets = members();
        this.reconcileGit(targets, isShared ? dir : undefined);
        if (isShared || !owner?.sharedGitDir) this.onOriginRefsMoved?.(targets);
      }
    );
  }

  private reconcileGit(targets: string[], sharedDir?: string): void {
    for (const sid of targets) {
      const entry = this.watchers.get(sid);
      if (!entry) continue;
      entry.pendingFiles = null;
      entry.pendingChangeTypes.add('git-head');
      entry.pendingChangeTypes.add('git-branch');
    }
    if (sharedDir && targets.length > 1) this.debouncedSharedNotify(sharedDir, targets);
    else for (const sid of targets) this.debouncedNotify(sid);
  }

  /**
   * Refreshes the worktrees that moved local branches concern, so a commit refreshes its own
   * worktree rather than every worktree of the repository. A remote ref may be any worktree's
   * upstream, so it never comes here.
   */
  private async applyBranchMoves(
    dir: string,
    branches: Set<string>,
    sessionIds: string[],
    throttled: boolean
  ): Promise<void> {
    // Upstreams and the default branch are the repository's: read them once, in a worktree,
    // since git may refuse to run in a bare common dir.
    const entries = sessionIds.map((id) => this.watchers.get(id));
    const worktreePath = entries[0]?.path;
    const [upstreams, defaultBranch] = worktreePath
      ? await Promise.all([
          gitService
            .getLocalBranchUpstreams(worktreePath)
            .then(
              (byBranch) => new Map([...byBranch].map(([branch, ref]) => [branchKey(branch), ref]))
            )
            .catch(() => null),
          gitService.getMainBranch(worktreePath).catch(() => null),
        ])
      : [null, null];
    const concerned = await Promise.all(
      sessionIds.map((sessionId) =>
        this.branchImpact(sessionId, branches, upstreams, defaultBranch)
      )
    );
    // A workspace stopped meanwhile has nothing left to refresh.
    for (const impact of ['tree', 'branch'] as const) {
      const targets = sessionIds.filter(
        (id, i) => concerned[i] === impact && this.watchers.get(id) === entries[i]
      );
      if (targets.length) {
        this.applyGitChange(dir, 'git-branch', 'refs', targets, throttled, impact);
      }
    }
  }

  /** Read HEAD live. If we cannot identify a comparison-only move, scan the tree. */
  private async branchImpact(
    sessionId: string,
    branches: Set<string>,
    upstreams: Map<string, string> | null,
    defaultBranch: string | null
  ): Promise<'tree' | 'branch' | false> {
    const entry = this.watchers.get(sessionId);
    if (!entry?.gitDir || !upstreams || !defaultBranch) return 'tree';
    let head: string;
    try {
      // Read unabbreviated, so a tag sharing the branch's name can't turn it into `heads/<b>`.
      head = (await readFile(join(entry.gitDir, 'HEAD'), 'utf-8')).trim();
    } catch {
      return 'tree';
    }
    const checkedOutBranch = head.startsWith('ref: refs/heads/')
      ? head.slice('ref: refs/heads/'.length)
      : undefined;
    const reads = localBranchesReadByBranchStatus({
      checkedOutBranch,
      upstream: checkedOutBranch && upstreams.get(branchKey(checkedOutBranch)),
      targetBranch: gitService.getRegisteredTargetBranch(entry.path) ?? defaultBranch,
      defaultBranch,
    });
    if (checkedOutBranch && branches.has(branchKey(checkedOutBranch))) return 'tree';
    if (!reads.some((branch) => branches.has(branchKey(branch)))) return false;
    return checkedOutBranch && checkedOutBranch === entry.lastBranchStatus?.currentBranch
      ? 'branch'
      : 'tree';
  }

  private applyGitChange(
    dir: string,
    changeType: ChangeType,
    fileName: string,
    targets: string[],
    throttled: boolean,
    impact: 'tree' | 'branch' | Set<string>
  ): void {
    logger.debug('Git change detected', { dir, changeType, file: fileName });
    for (const sid of targets) {
      const e = this.watchers.get(sid);
      if (!e) continue;
      e.pendingChangeTypes.add(changeType);
      const current = e.lastBranchStatus?.currentBranch;
      // A ref name from rev-parse may be disambiguated when a tag has the same name.
      if (
        impact === 'tree' ||
        !current ||
        current === 'HEAD' ||
        current.startsWith('heads/') ||
        e.lastBranchStatus?.rebaseInProgress ||
        (impact instanceof Set && impact.has(branchKey(current)))
      ) {
        e.pendingFiles = null;
      }
      if (changeType === 'git-head') {
        e.pendingActivity = true;
      }
    }

    // Throttle shared-path notifications to prevent N×subprocess bursts.
    // Per-session watchers use the regular debounce path.
    if (throttled) {
      this.debouncedSharedNotify(dir, targets);
    } else {
      for (const sid of targets) {
        this.debouncedNotify(sid);
      }
    }
  }

  /**
   * Restart watching for a session and force an immediate full status push.
   * Used for manual "Refresh Git Status" to recover from stale file watchers.
   */
  async restartWatching(sessionId: string, dirPath: string): Promise<void> {
    logger.info('Restarting watcher', { sessionId, dirPath });
    // Only peers can keep an exhausted shared subscription alive across a
    // restart. A newly created watcher must keep its own failure budget.
    const dir = this.watchers.get(sessionId)?.sharedGitDir;
    const shared = dir ? this.sharedGitWatchers.get(dir) : undefined;
    if (shared && shared.sessionIds.size > 1) void shared.subscription.retryIfExhausted();
    // Push the initial scan itself so a restart can't race a second status read.
    await this.startWatching(sessionId, dirPath, ['file', 'git-head', 'git-branch']);
    if (!this.watchers.has(sessionId)) {
      logger.warn('Watcher entry missing after startWatching', { sessionId });
    }
  }

  /**
   * Start watchers for multiple workspaces at once.
   * Used on app startup to watch all workspaces outside the Trash.
   */
  async startAllWatchers(
    workspaces: Array<{ id: string; workingDirectory: string }>
  ): Promise<void> {
    const results = await Promise.allSettled(
      workspaces.map((ws) => this.startWatching(ws.id, ws.workingDirectory))
    );
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      if (result.status === 'rejected') {
        logger.error('Failed to start watcher for workspace', {
          sessionId: workspaces[i].id,
          error: result.reason,
        });
      }
    }
  }

  /**
   * Check if a session is already being watched.
   */
  isWatching(sessionId: string): boolean {
    return this.watchers.has(sessionId);
  }

  /**
   * Stop watching a specific session's directory.
   */
  async stopWatching(sessionId: string): Promise<void> {
    const entry = this.watchers.get(sessionId);
    if (entry) {
      // Removed first, so a start still subscribing knows to release what it makes.
      this.watchers.delete(sessionId);
      clearTimeout(entry.discoveryTimer);
      clearTimeout(entry.retryTimer);
    }

    // Clear any pending timers
    const timer = this.debounceTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.debounceTimers.delete(sessionId);
    }
    this.debounceStartTimes.delete(sessionId);

    // Clean up shared notification state for this session
    for (const [dir, pending] of this.pendingSharedNotifies) {
      pending.delete(sessionId);
      if (pending.size === 0) {
        this.pendingSharedNotifies.delete(dir);
        clearTimeout(this.sharedDebounceTimers.get(dir));
        this.sharedDebounceTimers.delete(dir);
        this.debounceStartTimes.delete(`shared:${dir}`);
      }
    }
    if (entry) await this.releaseSubscriptions(sessionId, entry);
  }

  /**
   * Stop all watchers. Call this on app shutdown.
   */
  async stopAll(): Promise<void> {
    // Clear shared debounce timers first to prevent firing during teardown
    for (const timer of this.sharedDebounceTimers.values()) {
      clearTimeout(timer);
    }
    this.sharedDebounceTimers.clear();
    this.debounceStartTimes.clear();
    this.pendingSharedNotifies.clear();

    const stopPromises: Promise<void>[] = [];
    for (const sessionId of this.watchers.keys()) {
      stopPromises.push(this.stopWatching(sessionId));
    }
    await Promise.all(stopPromises);
  }

  private readIgnoreRules(dirPath: string): string | undefined {
    try {
      const path = join(dirPath, '.gitignore');
      return existsSync(path) ? readFileSync(path, 'utf-8') : '';
    } catch (error) {
      logger.debug('Failed to load .gitignore', { error });
      return undefined;
    }
  }

  /**
   * Convert .gitignore patterns to @parcel/watcher glob patterns for OS-level filtering.
   * Skips negation patterns and any positive patterns that have negation overrides,
   * since @parcel/watcher can't represent negation — those are handled by the userspace filter.
   * Adds each pattern it converts to `globbed`.
   */
  private gitignoreToWatcherGlobs(content: string, globbed: Ignore): string[] {
    const globs: string[] = ['**/.git/**'];

    try {
      const lines = content.split('\n');
      const negatedBases = new Set<string>();
      const positivePatterns: string[] = [];

      for (let line of lines) {
        line = line.trim();
        if (!line || line.startsWith('#')) continue;

        if (line.startsWith('!')) {
          negatedBases.add(line.slice(1).replace(/\/$/, ''));
          continue;
        }

        positivePatterns.push(line);
      }

      for (const pattern of positivePatterns) {
        const isDirOnly = pattern.endsWith('/');
        const clean = pattern.replace(/^\//, '').replace(/\/$/, '');

        // Skip patterns with negation overrides — let userspace filter handle them
        const hasNegation = [...negatedBases].some(
          (neg) => neg.startsWith(clean + '/') || neg === clean
        );
        if (hasNegation) continue;
        globbed.add(pattern);

        // Gitignore: pattern with `/` in beginning or middle is anchored to repo root.
        // Pattern without `/` (except trailing) matches at any depth.
        const isAnchored = pattern.startsWith('/') || clean.includes('/');
        const prefix = isAnchored ? '' : '**/';

        // Always add directory glob to ignore contents
        globs.push(prefix + clean + '/**');
        // For non-directory patterns, also match as a file
        if (!isDirOnly) {
          globs.push(prefix + clean);
        }
      }
    } catch (error) {
      logger.debug('Failed to build watcher ignore globs', { error });
    }

    return globs;
  }

  /**
   * Debounced notification to renderer with adaptive cap.
   * Each new change resets the 500ms debounce, but a hard cap (MAX_DEBOUNCE_MS)
   * ensures notifications fire even during sustained rapid activity (e.g. agents writing files).
   */
  private debouncedNotify(sessionId: string): void {
    // Clear existing timer
    const existingTimer = this.debounceTimers.get(sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    // Track when the current burst started
    const now = Date.now();
    if (!this.debounceStartTimes.has(sessionId)) {
      this.debounceStartTimes.set(sessionId, now);
    }

    // Calculate delay: normal debounce but capped at MAX_DEBOUNCE_MS from burst start
    const delay = this.debounceDelay(sessionId, now, this.isOffScreen(sessionId));

    // If we've hit the cap, fire immediately
    if (delay === 0) {
      this.debounceTimers.delete(sessionId);
      this.debounceStartTimes.delete(sessionId);
      void this.notifyRenderer(sessionId);
      return;
    }

    // Set new timer
    const timer = setTimeout(() => {
      this.debounceTimers.delete(sessionId);
      this.debounceStartTimes.delete(sessionId);
      void this.notifyRenderer(sessionId);
    }, delay);

    this.debounceTimers.set(sessionId, timer);
  }

  /**
   * Debounced notification for shared git events (multiple worktrees of same repo).
   * Collects all affected sessions, then fires notifyRenderer in chunks of
   * SHARED_EVENT_CONCURRENCY to prevent N×subprocess bursts when a commit,
   * fetch, or branch operation updates the shared git directory.
   */
  private debouncedSharedNotify(dir: string, targets: string[]): void {
    // Accumulate sessions for this shared dir
    if (!this.pendingSharedNotifies.has(dir)) {
      this.pendingSharedNotifies.set(dir, new Set());
    }
    const pending = this.pendingSharedNotifies.get(dir)!;
    for (const sid of targets) {
      pending.add(sid);
    }

    // Clear existing timer for this dir
    const existingTimer = this.sharedDebounceTimers.get(dir);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    // Apply the same debounce/cap logic as debouncedNotify
    const now = Date.now();
    const burstKey = `shared:${dir}`;
    if (!this.debounceStartTimes.has(burstKey)) {
      this.debounceStartTimes.set(burstKey, now);
    }
    const delay = this.debounceDelay(burstKey, now);

    if (delay === 0) {
      void this.fireSharedNotify(dir);
      return;
    }

    const timer = setTimeout(() => void this.fireSharedNotify(dir), delay);
    this.sharedDebounceTimers.set(dir, timer);
  }

  private async fireSharedNotify(dir: string): Promise<void> {
    const timer = this.sharedDebounceTimers.get(dir);
    if (timer) clearTimeout(timer);
    this.sharedDebounceTimers.delete(dir);
    this.debounceStartTimes.delete(`shared:${dir}`);
    const sessions = Array.from(this.pendingSharedNotifies.get(dir) ?? []);
    this.pendingSharedNotifies.delete(dir);

    // Process in chunks to cap concurrent git subprocess spawning
    for (let i = 0; i < sessions.length; i += this.SHARED_EVENT_CONCURRENCY) {
      const chunk = sessions.slice(i, i + this.SHARED_EVENT_CONCURRENCY);
      await Promise.all(chunk.map((sid) => this.notifyRenderer(sid)));
    }
  }

  /** Debounce delay for a burst, capped from its start; longer while nobody is watching. */
  private debounceDelay(burstKey: string, now: number, offScreen = false): number {
    const background = offScreen || this.isBackgroundOnly();
    const debounceMs = background ? this.BACKGROUND_DEBOUNCE_MS : this.DEBOUNCE_MS;
    const maxDebounceMs = background ? this.BACKGROUND_MAX_DEBOUNCE_MS : this.MAX_DEBOUNCE_MS;
    const elapsed = now - this.debounceStartTimes.get(burstKey)!;
    return Math.min(debounceMs, Math.max(0, maxDebounceMs - elapsed));
  }

  /**
   * Run every pending (debounced) refresh now that someone can see it, e.g. when a
   * window is focused or shown or a remote device connects. No-op while background-only.
   */
  flushPendingNotifications(): void {
    if (this.isBackgroundOnly()) return;
    for (const sessionId of Array.from(this.debounceTimers.keys())) {
      if (!this.isOffScreen(sessionId)) this.runPendingNotification(sessionId);
    }
    for (const dir of Array.from(this.sharedDebounceTimers.keys())) {
      void this.fireSharedNotify(dir);
    }
  }

  /** Run a workspace's pending refresh now, e.g. when a window starts showing it. */
  flushPendingNotification(sessionId: string): void {
    if (!this.isBackgroundOnly()) this.runPendingNotification(sessionId);
  }

  private runPendingNotification(sessionId: string): void {
    const timer = this.debounceTimers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    this.debounceTimers.delete(sessionId);
    this.debounceStartTimes.delete(sessionId);
    void this.notifyRenderer(sessionId);
  }

  // Debounces that expire during a scan request one trailing pass. Leave their
  // types and activity pending until the current Git promise has settled.
  private async notifyRenderer(sessionId: string, initial = false): Promise<void> {
    const entry = this.watchers.get(sessionId);
    if (!entry || (!initial && !entry.pendingChangeTypes.size)) return;
    if (entry.scanning) {
      entry.rescan = true;
      return;
    }
    entry.scanning = true;
    try {
      do {
        entry.rescan = false;
        clearTimeout(entry.retryTimer);
        const started = performance.now();
        this.scans.peak = Math.max(this.scans.peak, ++this.scans.active);
        try {
          await this.scan(sessionId, entry, initial);
        } finally {
          const elapsed = performance.now() - started;
          this.scans.active--;
          this.scans.count++;
          this.scans.totalMs += elapsed;
          this.scans.maxMs = Math.max(this.scans.maxMs, elapsed);
        }
        initial = false;
      } while (entry.rescan && this.watchers.get(sessionId) === entry);
    } finally {
      entry.scanning = false;
    }
  }

  private scheduleRetry(sessionId: string, entry: WatcherEntry): void {
    if (entry.rescan) return;
    if (entry.retries >= 3) {
      // Leave the failed batch pending for the next real event.
      entry.retries = 0;
      return;
    }
    const delay = 1000 * 2 ** entry.retries;
    entry.retries++;
    entry.retryTimer = setTimeout(() => {
      if (this.watchers.get(sessionId) === entry) void this.notifyRenderer(sessionId);
    }, delay);
  }

  private async scan(sessionId: string, entry: WatcherEntry, initial: boolean): Promise<void> {
    const changeTypes = Array.from(entry.pendingChangeTypes);
    const shouldMarkActivity = entry.pendingActivity;
    const observationSequence = ++entry.observationSequence;
    const files = entry.pendingFiles;
    entry.pendingFiles = new Map();
    entry.pendingChangeTypes.clear();
    entry.pendingActivity = false;

    const restoreBatch = () => {
      for (const type of changeTypes) entry.pendingChangeTypes.add(type);
      entry.pendingActivity ||= shouldMarkActivity;
      entry.pendingFiles = addEvents(entry.pendingFiles, files?.values() ?? null);
    };
    const headChanged = changeTypes.includes('git-head');
    if (headChanged) gitService.invalidateBranchCache(entry.path);

    const fileChange: LocalWorktreeChange | undefined =
      files?.size && changeTypes.length === 1 && changeTypes[0] === 'file'
        ? { kind: 'files', events: [...files.values()] }
        : undefined;
    if (!entry.isGitRepo) {
      const change = await preciseFileChange(entry.path, fileChange);
      if (this.watchers.get(sessionId) !== entry) return;
      if (entry.rescan) return restoreBatch();
      return this.publishScan(
        sessionId,
        entry,
        observationSequence,
        changeTypes,
        shouldMarkActivity,
        change
      );
    }

    let result: ScanResult | undefined;
    try {
      result = await this.readSnapshot(
        sessionId,
        entry,
        changeTypes,
        fileChange,
        !initial && files !== null
      );
    } catch (error) {
      if (this.watchers.get(sessionId) !== entry) return;
      logger.debug('Failed to scan worktree', { sessionId, error });
      restoreBatch();
      if (initial && !changeTypes.length) {
        entry.pendingChangeTypes.add('file');
        entry.pendingFiles = null;
      }
      this.scheduleRetry(sessionId, entry);
      return;
    }
    if (this.watchers.get(sessionId) !== entry) return;
    entry.retries = 0;
    if (!result || entry.rescan) {
      restoreBatch();
      return;
    }
    entry.lastTree = result.tree;
    entry.lastBranchStatus = result.branch ?? null;
    await this.publishScan(
      sessionId,
      entry,
      observationSequence,
      changeTypes,
      shouldMarkActivity,
      result.change,
      result.tree,
      result.branch
    );
  }

  private async readSnapshot(
    sessionId: string,
    entry: WatcherEntry,
    changeTypes: ChangeType[],
    fileChange: LocalWorktreeChange | undefined,
    canReuseTree: boolean
  ): Promise<ScanResult | undefined> {
    let branch: GitBranchQuickStatus | undefined;
    const comparisonOnly =
      canReuseTree &&
      changeTypes.length === 1 &&
      changeTypes[0] === 'git-branch' &&
      !!entry.lastTree &&
      !!entry.lastBranchStatus?.currentBranch;
    if (comparisonOnly) {
      branch = await this.readBranchStatus(entry, true);
      if (this.watchers.get(sessionId) !== entry || entry.rescan) return;
      if (
        branch &&
        branch.currentBranch === entry.lastBranchStatus?.currentBranch &&
        entry.lastTree
      ) {
        return { tree: entry.lastTree, branch, change: { kind: 'branch' } };
      }
    }

    // A failed or superseded read must not leave the old tree eligible for reuse.
    entry.lastTree = undefined;
    const tree = await gitService.getChangedFilesWithSummary(entry.path, { fresh: true });
    if (this.watchers.get(sessionId) !== entry) return;
    if (
      entry.lastActivityFingerprint === null ||
      (Date.now() <= entry.ignoreActivityUntil && !entry.rescan)
    ) {
      entry.lastActivityFingerprint = this.buildActivityFingerprint(tree.files);
    }
    if (!entry.rescan && !comparisonOnly) {
      branch = await this.readBranchStatus(
        entry,
        changeTypes.includes('git-head') || changeTypes.includes('git-branch')
      );
    }
    if (entry.rescan || this.watchers.get(sessionId) !== entry) return;
    return { tree, branch, change: await preciseFileChange(entry.path, fileChange) };
  }

  private async readBranchStatus(
    entry: WatcherEntry,
    changed: boolean
  ): Promise<GitBranchQuickStatus | undefined> {
    if (!changed && (entry.lastBranchStatus || !this.onObservation)) {
      return entry.lastBranchStatus ?? undefined;
    }
    try {
      return await gitService.getBranchQuickStatus(entry.path);
    } catch (error) {
      logger.debug('Could not include branch status in watcher projection', {
        path: entry.path,
        error,
      });
      return undefined;
    }
  }

  private async publishScan(
    sessionId: string,
    entry: WatcherEntry,
    observationSequence: number,
    changeTypes: ChangeType[],
    shouldMarkActivity: boolean,
    localChange?: LocalWorktreeChange,
    pushedFileStatus?: WorktreeDiff,
    pushedGitStatus?: GitBranchQuickStatus
  ): Promise<void> {
    const activityAt =
      shouldMarkActivity && Date.now() > entry.ignoreActivityUntil
        ? pushedFileStatus
          ? this.deriveActivityTimestamp(entry, pushedFileStatus.files)
          : Date.now()
        : undefined;
    if (activityAt !== undefined) {
      // Isolate the callback so a throw can't abort the IPC send below. The
      // pre-refactor code happened to swallow throws from this callsite via a
      // surrounding try/catch on the git-status call — preserve that intent.
      try {
        this.onActivity?.(sessionId, activityAt);
      } catch (err) {
        logger.debug('onActivity callback threw', { sessionId, error: err });
      }
    }

    let observed = false;
    if (pushedFileStatus && pushedGitStatus) {
      observed = await this.publishObservation(
        sessionId,
        entry,
        pushedFileStatus,
        pushedGitStatus,
        localChange,
        observationSequence
      );
    }

    if (!changeTypes.length || this.watchers.get(sessionId) !== entry) return;
    publishWorkingTreeEvents(sessionId, changeTypes);
    const windows = BrowserWindow.getAllWindows();
    logger.debug('Notifying renderer of worktree change', {
      sessionId,
      changeTypes,
      windowCount: windows.length,
    });
    for (const window of windows) {
      if (!window.isDestroyed()) {
        sendIpcEvent(
          window.webContents,
          IPC.GIT_STATUS_WORKTREE_CHANGED,
          sessionId,
          changeTypes,
          activityAt,
          observed ? undefined : pushedFileStatus,
          observed ? undefined : pushedGitStatus,
          undefined,
          {
            observed,
            change: localChange,
            ...(pushedFileStatus?.untrackedExpansionLimited
              ? { untrackedExpansionLimited: true }
              : {}),
          }
        );
      }
    }
  }

  /**
   * Derive activity fingerprint from pre-computed file status data.
   * Avoids a separate `git status --porcelain` subprocess.
   */
  private deriveActivityTimestamp(entry: WatcherEntry, files: FileChange[]): number | undefined {
    const fingerprint = this.buildActivityFingerprint(files);

    if (fingerprint !== entry.lastActivityFingerprint) {
      entry.lastActivityFingerprint = fingerprint;
      return Date.now();
    }
    return undefined;
  }

  private async publishObservation(
    sessionId: string,
    entry: WatcherEntry,
    workingTree: WorktreeDiff,
    branch: GitBranchQuickStatus,
    localChange: LocalWorktreeChange | undefined,
    observationSequence: number
  ): Promise<boolean> {
    const observedAt = Date.now();
    try {
      const receipt = await this.onObservation?.({
        localChange,
        workspaceId: sessionId,
        source: {
          kind: 'local-watcher',
          instanceId: LOCAL_OBSERVER_INSTANCE_ID,
          epoch: entry.observationEpoch,
          sequence: observationSequence,
        },
        observedAt,
        workingTree,
        branch,
      });
      return receipt?.disposition === 'accepted';
    } catch (error) {
      logger.warn('Could not publish workspace observation', {
        sessionId,
        error,
      });
      return false;
    }
  }

  private buildActivityFingerprint(files: FileChange[]): string {
    return files
      .map(
        (file) => `${file.status}:${file.staged}:${file.path}:${file.additions}:${file.deletions}`
      )
      .join('\n');
  }

  getDiagnostics() {
    const health = { healthy: 0, degraded: 0, retryTimers: 0, exhausted: 0 };
    const count = (subscription: WorktreeSubscription | null) => {
      if (!subscription) return;
      if (subscription.healthy) health.healthy++;
      else health.degraded++;
      if (subscription.exhausted) health.exhausted++;
      if (subscription.retryScheduled) health.retryTimers++;
    };
    for (const entry of this.watchers.values()) {
      count(entry.subscription);
      count(entry.gitSubscription);
      if (entry.discoveryTimer) {
        health.degraded++;
        health.retryTimers++;
      }
    }
    let sharedGitSubscriberCount = 0;
    for (const shared of this.sharedGitWatchers.values()) {
      count(shared.subscription);
      sharedGitSubscriberCount += shared.sessionIds.size;
    }

    return {
      subscriptions: { ...health, ...this.subscriptionStats },
      scans: { ...this.scans },
      watcherCount: this.watchers.size,
      sharedGitWatcherCount: this.sharedGitWatchers.size,
      sharedGitSubscriberCount,
      debounceTimerCount: this.debounceTimers.size,
      sharedDebounceTimerCount: this.sharedDebounceTimers.size,
    };
  }
}

export const worktreeWatcherService = new WorktreeWatcherService();
