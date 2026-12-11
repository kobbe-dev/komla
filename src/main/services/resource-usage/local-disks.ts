import { join } from 'path';

import { utilityProcess } from 'electron';

import { createLogger, type Logger } from '../../lib/logger';
import { MAIN_BUNDLE_DIR } from '../../lib/module-path';

import type { FolderDisk } from './folder-disk';
import type { DiskSpace } from '../../../shared/types/resource-usage';

export type DiskReaderRequest = { type: 'read'; id: number; folder: string } | { type: 'exit' };
export type DiskReaderResponse = { type: 'ready' } | { id: number; disk: FolderDisk | null };

/** The disk reader's utility process, as the main process talks to it. */
export interface DiskReaderProcess {
  post(request: DiskReaderRequest): void;
  onMessage(listener: (response: DiskReaderResponse) => void): void;
  /** Calls back once the process has exited, as it may not for a while after it's told to. */
  onExit(listener: () => void): void;
  kill(): void;
}

export interface LocalDiskReaderOptions {
  /** How long a new process may take to start before it's given up on. */
  startTimeoutMs?: number;
  /** How long a folder may take to read. A folder on a network mount can take forever. */
  folderTimeoutMs?: number;
  /** How long a process whose read took too long may still answer before it's told to exit. */
  lateAnswerMs?: number;
  /** How long a process told to exit has before it's killed. */
  exitGraceMs?: number;
  /** How long the process stays up after a read, for the next. */
  idleMs?: number;
  /** How long after the process failed to start, or crashed, another is started. */
  retryStartMs?: number;
  /** How long after a folder's read took too long it's read again. */
  slowRetryMs?: number;
  now?: () => number;
  logger?: Pick<Logger, 'warn'>;
}

// Each process with a read that hasn't returned holds a few threads of its own, and the OS may
// not end it until the read returns. Past this many, none is started: each folder serves its last
// reading instead.
const MAX_UNANSWERED = 2;

/** A pass that can't read now, as the process hasn't started: the rest serve their last reading. */
const NOT_STARTED = Symbol('not started');

interface Reader {
  process: DiskReaderProcess;
  ready: Promise<boolean>;
  pending: Map<number, (disk: FolderDisk | null | undefined) => void>;
  /** Told to exit, or given up on as a read hangs in it: its exit isn't a crash. */
  retired: boolean;
  givenUp: boolean;
  startTimer: ReturnType<typeof setTimeout> | undefined;
  exited: boolean;
}

/**
 * Reads the disks of folders on this computer in a utility process, never in the main process.
 * Node reads files on a small pool of worker threads, and node-pty writes every keystroke to a
 * terminal on the main process's pool (see lib/worker-pool-size.ts): a read of a folder on a
 * network share whose server is gone, a sleeping disk or a file an antivirus holds can hold a
 * thread for minutes or forever, and enough of them would freeze typing in every terminal.
 *
 * A folder that doesn't answer in time serves its last reading, and the rest are read in a new
 * process. The one it hangs in may still answer for a while, then is told to exit and killed.
 */
export class LocalDiskReader {
  private readonly startTimeoutMs: number;
  private readonly folderTimeoutMs: number;
  private readonly lateAnswerMs: number;
  private readonly exitGraceMs: number;
  private readonly idleMs: number;
  private readonly retryStartMs: number;
  private readonly slowRetryMs: number;
  private readonly now: () => number;
  private readonly logger: Pick<Logger, 'warn'> | undefined;

  private reader: Reader | null = null;
  private readonly live = new Set<Reader>();
  private nextId = 0;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private reading: Promise<unknown> = Promise.resolve();
  private startFailedAt: number | undefined;
  private stopped = false;
  // Folders whose read hasn't returned, until it does or the process it hangs in has exited.
  private readonly unanswered = new Set<string>();
  // Folders whose last read took too long, by when: read again only after a while, as each such
  // read holds up a pass and a process, and after the rest so they hold up no other.
  private readonly slow = new Map<string, number>();
  // Folders whose last read returned in time. While a read hasn't returned, only these are read,
  // as any other could be on the same mount.
  private readonly answered = new Set<string>();
  private readonly lastReadings = new Map<string, FolderDisk | null>();

  constructor(
    private readonly spawn: () => DiskReaderProcess,
    options: LocalDiskReaderOptions = {}
  ) {
    this.startTimeoutMs = options.startTimeoutMs ?? 10_000;
    this.folderTimeoutMs = options.folderTimeoutMs ?? 2_000;
    this.lateAnswerMs = options.lateAnswerMs ?? 60_000;
    this.exitGraceMs = options.exitGraceMs ?? 5_000;
    this.idleMs = options.idleMs ?? 15_000;
    this.retryStartMs = options.retryStartMs ?? 60_000;
    this.slowRetryMs = options.slowRetryMs ?? 60_000;
    this.now = options.now ?? Date.now;
    this.logger = options.logger;
  }

  /**
   * The space on each disk that holds one of these folders, once per disk. A folder that's gone,
   * can't be read or is on a RAM disk is left out, and one that doesn't answer in time gives its
   * last reading.
   */
  read(folders: readonly string[]): Promise<DiskSpace[]> {
    // One pass at a time, so two can't each start a read that never returns.
    const read = this.reading.then(() => this.readDisks(folders));
    this.reading = read.catch(() => undefined);
    return read;
  }

  /** Stops every process for good, as when Komla quits; reads then serve last readings. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.idleTimer);
    for (const reader of this.live) this.retire(reader);
  }

  private async readDisks(folders: readonly string[]): Promise<DiskSpace[]> {
    clearTimeout(this.idleTimer);
    const disks = new Map<string, DiskSpace>();
    const devices = new Set<number>();
    const ordered = [...new Set(folders)].sort(
      (a, b) => Number(this.slow.has(a)) - Number(this.slow.has(b))
    );
    const freshDevices = new Set<number>();
    const freshMounts = new Set<string>();
    const cached = new Set<string>();
    let started = true;
    try {
      // One folder at a time, so a mount that stops answering holds up one folder on it.
      for (const folder of ordered) {
        const answer =
          started && this.mayRead(folder) ? await this.readFolderInTime(folder) : undefined;
        if (answer === NOT_STARTED) started = false;
        if (answer === undefined || answer === NOT_STARTED) cached.add(folder);
        else if (answer) {
          freshDevices.add(answer.device);
          freshMounts.add(answer.mountPoint);
        }
      }
      // Keep the folder order, but a timed-out folder must never mask a fresh
      // warning from another folder on the same disk.
      for (const folder of ordered) {
        const disk = this.lastReadings.get(folder);
        if (!disk || devices.has(disk.device) || disks.has(disk.mountPoint)) continue;
        if (
          cached.has(folder) &&
          (freshDevices.has(disk.device) || freshMounts.has(disk.mountPoint))
        )
          continue;
        devices.add(disk.device);
        const { device: _device, ...space } = disk;
        disks.set(disk.mountPoint, space);
      }
    } finally {
      const reader = this.reader;
      if (reader && !this.stopped) {
        this.idleTimer = setTimeout(
          () => this.reader === reader && this.retire(reader),
          this.idleMs
        );
        this.idleTimer.unref?.();
      }
    }
    return [...disks.values()];
  }

  private mayRead(folder: string): boolean {
    if (this.unanswered.has(folder) || this.unanswered.size >= MAX_UNANSWERED) return false;
    const slowSince = this.slow.get(folder);
    if (slowSince !== undefined && this.now() - slowSince < this.slowRetryMs) return false;
    return this.unanswered.size === 0 || this.answered.has(folder);
  }

  /** A folder's disk, or null when it's gone or can't be read; undefined if it didn't answer. */
  private async readFolderInTime(
    folder: string
  ): Promise<FolderDisk | null | undefined | typeof NOT_STARTED> {
    const reader = this.reader ?? this.start();
    // A process that's slow to start holds up a pass no longer than a folder may, unless no
    // folder has a reading yet, as on launch.
    const startWait = this.lastReadings.size === 0 ? this.startTimeoutMs : this.folderTimeoutMs;
    if (!reader || !(await this.inTime(reader.ready, false, startWait))) return NOT_STARTED;
    const id = ++this.nextId;
    const answer = await this.inTime(
      new Promise<FolderDisk | null | undefined>((resolve) => {
        reader.pending.set(id, resolve);
        try {
          reader.process.post({ type: 'read', id, folder });
        } catch {
          // It's gone, though it hasn't said so yet.
          reader.pending.delete(id);
          this.failStart('it could not be reached');
          this.retire(reader);
          resolve(undefined);
        }
      }),
      'timeout' as const
    );
    if (answer === 'timeout') {
      this.unanswered.add(folder);
      this.slow.set(folder, this.now());
      this.answered.delete(folder);
      // The rest are read in a new process, while this one may still answer for a while.
      reader.givenUp = true;
      if (this.reader === reader) this.reader = null;
      const giveUp = setTimeout(() => this.retire(reader), this.lateAnswerMs);
      giveUp.unref?.();
      reader.pending.set(id, (late) => {
        clearTimeout(giveUp);
        this.retire(reader);
        // The first of a reply or exit settles this read. An old process exiting
        // after a late reply must not clear a newer read of the same folder.
        this.unanswered.delete(folder);
        if (late === undefined) return;
        // A late answer is still the folder's latest reading.
        this.lastReadings.set(folder, late);
      });
      // Its read is over once the process it hangs in is gone.
      if (reader.exited) this.unanswered.delete(folder);

      return undefined;
    }
    if (answer !== undefined) {
      this.slow.delete(folder);
      this.answered.add(folder);
      this.lastReadings.set(folder, answer);
    }
    return answer;
  }

  /** What a promise gives if it settles in time, a folder's by default, or `late`. */
  private async inTime<T, L>(
    promise: Promise<T>,
    late: L,
    ms = this.folderTimeoutMs
  ): Promise<T | L> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<L>((resolve) => {
      timer = setTimeout(() => resolve(late), ms);
      timer.unref?.();
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  private start(): Reader | null {
    if (this.stopped) return null;
    // A process that didn't start, or crashed, isn't started again for a while.
    if (this.startFailedAt !== undefined && this.now() - this.startFailedAt < this.retryStartMs) {
      return null;
    }
    let child: DiskReaderProcess;
    try {
      child = this.spawn();
    } catch (error) {
      this.failStart(error instanceof Error ? error.message : String(error));
      return null;
    }
    let resolveReady: (ready: boolean) => void = () => undefined;
    const reader: Reader = {
      process: child,
      ready: new Promise<boolean>((resolve) => (resolveReady = resolve)),
      pending: new Map(),
      retired: false,
      givenUp: false,
      exited: false,
      startTimer: undefined,
    };
    const startTimer = setTimeout(() => {
      resolveReady(false);
      this.failStart('it did not start in time');
      this.retire(reader);
    }, this.startTimeoutMs);
    startTimer.unref?.();
    reader.startTimer = startTimer;
    child.onMessage((response) => {
      if (!('id' in response)) {
        if (reader.retired || reader.exited) return;
        clearTimeout(startTimer);
        this.startFailedAt = undefined;
        resolveReady(true);
        return;
      }
      const resolve = reader.pending.get(response.id);
      reader.pending.delete(response.id);
      resolve?.(response.disk);
    });
    child.onExit(() => {
      reader.exited = true;
      clearTimeout(startTimer);
      resolveReady(false);
      this.live.delete(reader);
      if (this.reader === reader) this.reader = null;
      if (!reader.retired && !reader.givenUp) this.failStart('it exited');
      for (const resolve of reader.pending.values()) resolve(undefined);
      reader.pending.clear();
    });
    this.live.add(reader);
    this.reader = reader;
    return reader;
  }

  private failStart(reason: string): void {
    this.startFailedAt = this.now();
    this.logger?.warn('Disk reader failed; local disks show their last readings', { reason });
  }

  /** Tells a process to exit, and kills it if it hasn't in time. */
  private retire(reader: Reader): void {
    if (this.reader === reader) this.reader = null;
    if (reader.retired || reader.exited) return;
    reader.retired = true;
    clearTimeout(reader.startTimer);
    try {
      reader.process.post({ type: 'exit' });
    } catch {
      // It's gone already.
    }
    const killTimer = setTimeout(() => {
      if (!reader.exited) reader.process.kill();
    }, this.exitGraceMs);
    killTimer.unref?.();
  }
}

function forkDiskReader(): DiskReaderProcess {
  const child = utilityProcess.fork(join(MAIN_BUNDLE_DIR, './workers/disk-reader.worker.js'), [], {
    serviceName: 'Komla Disk Reader',
  });
  // Electron emits this on a fatal V8 error, before 'exit'. Without a listener the EventEmitter
  // would throw it in the main process.
  child.on('error', () => undefined);
  return {
    post: (request) => child.postMessage(request),
    onMessage: (listener) => child.on('message', listener),
    onExit: (listener) => child.once('exit', () => listener()),
    kill: () => {
      child.kill();
    },
  };
}

let logger: Logger | undefined;

export const localDiskReader = new LocalDiskReader(forkDiskReader, {
  // Made when first needed, as a logger reads Electron's app, which tests of its users lack.
  logger: { warn: (message, data) => (logger ??= createLogger('LocalDisks')).warn(message, data) },
});

/** The space on each disk that holds one of these folders, once per disk. */
export function readLocalDisks(folders: readonly string[]): Promise<DiskSpace[]> {
  return localDiskReader.read(folders);
}
