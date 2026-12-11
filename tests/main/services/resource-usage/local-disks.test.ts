import { existsSync } from 'fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ utilityProcess: { fork: vi.fn() } }));

import {
  readFolderDisk,
  type FolderDisk,
} from '../../../../src/main/services/resource-usage/folder-disk';
import {
  LocalDiskReader,
  type DiskReaderProcess,
  type DiskReaderRequest,
  type DiskReaderResponse,
} from '../../../../src/main/services/resource-usage/local-disks';

const GB = 1024 ** 3;

describe('readFolderDisk', () => {
  it('reads the disk a folder is on', async () => {
    const disk = await readFolderDisk(process.cwd());
    expect(disk).not.toBeNull();
    expect(disk!.totalBytes).toBeGreaterThan(0);
    expect(disk!.freeBytes).toBeLessThanOrEqual(disk!.totalBytes);
    expect(process.cwd().startsWith(disk!.mountPoint)).toBe(true);
  });

  it('gives null for a folder that is gone', async () => {
    expect(await readFolderDisk('/no/such/folder/here')).toBeNull();
  });

  it.runIf(process.platform === 'linux' && existsSync('/dev/shm'))(
    'leaves out RAM disks, whose size is a share of memory',
    async () => {
      expect(await readFolderDisk('/dev/shm')).toBeNull();
    }
  );
});

function disk(device: number, mountPoint: string): FolderDisk {
  return { device, mountPoint, totalBytes: 500 * GB, freeBytes: 100 * GB };
}

/** A disk reader process that answers each folder as `answer` says, in this process. */
class FakeProcess implements DiskReaderProcess {
  readonly reads: string[] = [];
  exitRequested = false;
  killed = false;
  exited = false;
  /** Whether it exits when told to; a process with a read hanging in it may not. */
  exitsWhenTold = true;
  private messageListeners: ((response: DiskReaderResponse) => void)[] = [];
  private exitListeners: (() => void)[] = [];

  constructor(
    private readonly answer: (folder: string) => Promise<FolderDisk | null>,
    startsUp = true
  ) {
    if (startsUp) queueMicrotask(() => this.ready());
  }

  ready(): void {
    this.send({ type: 'ready' });
  }

  post(request: DiskReaderRequest): void {
    if (this.exited) throw new Error('gone');
    if (request.type === 'exit') {
      this.exitRequested = true;
      if (this.exitsWhenTold) queueMicrotask(() => this.exit());
      return;
    }
    this.reads.push(request.folder);
    void this.answer(request.folder).then((disk) => this.send({ id: request.id, disk }));
  }

  onMessage(listener: (response: DiskReaderResponse) => void): void {
    this.messageListeners.push(listener);
  }

  onExit(listener: () => void): void {
    this.exitListeners.push(listener);
  }

  kill(): void {
    this.killed = true;
  }

  exit(): void {
    if (this.exited) return;
    this.exited = true;
    for (const listener of this.exitListeners) listener();
  }

  private send(response: DiskReaderResponse): void {
    if (!this.exited) for (const listener of this.messageListeners) listener(response);
  }
}

describe('LocalDiskReader', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(
    answer: (folder: string) => Promise<FolderDisk | null>,
    { exitsWhenTold = true, startsUp = true } = {}
  ) {
    const processes: FakeProcess[] = [];
    const spawn = vi.fn(() => {
      const process = new FakeProcess(answer, startsUp);
      process.exitsWhenTold = exitsWhenTold;
      processes.push(process);
      return process;
    });
    const logger = { warn: vi.fn() };
    const reader = new LocalDiskReader(spawn, {
      startTimeoutMs: 10_000,
      folderTimeoutMs: 2_000,
      lateAnswerMs: 60_000,
      exitGraceMs: 5_000,
      idleMs: 15_000,
      retryStartMs: 60_000,
      slowRetryMs: 60_000,
      now: () => Date.now(),
      logger,
    });
    const readsSince = (count: number) => processes.flatMap((p) => p.reads).slice(count);
    const readCount = () => processes.flatMap((p) => p.reads).length;
    return { reader, spawn, processes, logger, readsSince, readCount };
  }

  const mountPoints = (disks: { mountPoint: string }[]) => disks.map((d) => d.mountPoint);

  it('reads each disk once in one process, and lets it exit once idle', async () => {
    vi.useFakeTimers();
    const { reader, spawn, processes } = setup(async (folder) =>
      folder === '/gone' ? null : disk(folder.startsWith('/a') ? 1 : 2, folder.slice(0, 2))
    );

    expect(await reader.read(['/a/one', '/a/two', '/a/one', '/b/three', '/gone'])).toEqual([
      { mountPoint: '/a', totalBytes: 500 * GB, freeBytes: 100 * GB },
      { mountPoint: '/b', totalBytes: 500 * GB, freeBytes: 100 * GB },
    ]);
    expect(processes[0].reads).toEqual(['/a/one', '/a/two', '/b/three', '/gone']);
    await reader.read(['/a/one']);
    expect(spawn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(processes[0].exitRequested).toBe(true);
    expect(processes[0].killed).toBe(false);
    await reader.read(['/a/one']);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('reads around a slow folder, and keeps its late answer', async () => {
    vi.useFakeTimers();
    let answerSlow: ((disk: FolderDisk) => void) | undefined;
    let slow = false;
    const { reader, processes, readsSince, readCount } = setup((folder) =>
      folder === '/slow' && slow
        ? new Promise((resolve) => (answerSlow = resolve))
        : Promise.resolve(disk(folder === '/slow' ? 3 : 1, folder))
    );
    expect(await reader.read(['/slow', '/here'])).toHaveLength(2);

    slow = true;
    const first = reader.read(['/slow', '/here']);
    await vi.waitFor(() => expect(answerSlow).toBeDefined());
    const slowProcess = processes[0];
    await vi.advanceTimersByTimeAsync(2_000);
    // It serves its last reading, and the other is read in a new process.
    expect(mountPoints(await first)).toEqual(['/slow', '/here']);
    expect(processes).toHaveLength(2);
    expect(processes[1].reads).toEqual(['/here']);
    // Its process keeps going, so it can still answer.
    expect(slowProcess.exitRequested).toBe(false);

    // Until it answers it isn't read, nor any folder that could be on its mount.
    let count = readCount();
    expect(mountPoints(await reader.read(['/slow', '/unknown', '/here']))).toEqual([
      '/here',
      '/slow',
    ]);
    expect(readsSince(count)).toEqual(['/here']);

    // Its late answer is its latest reading, and its process is done.
    answerSlow!(disk(3, '/slow-late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(slowProcess.exitRequested).toBe(true);
    expect(mountPoints(await reader.read(['/here']))).toEqual(['/here']);
    slow = false;
    count = readCount();
    // It's read again a while later, after the rest, as it was slow.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mountPoints(await reader.read(['/slow', '/here']))).toEqual(['/here', '/slow']);
    expect(readsSince(count)).toEqual(['/here', '/slow']);
  });

  it('prefers a fresh low-space reading over a timed-out folder on the same disk', async () => {
    vi.useFakeTimers();
    let slow = false;
    const { reader } = setup(async (folder) => {
      if (!slow) return disk(1, '/');
      if (folder === '/a') return new Promise<never>(() => undefined);
      return { ...disk(1, '/'), freeBytes: GB };
    });
    await reader.read(['/a', '/b']);
    slow = true;
    const read = reader.read(['/a', '/b']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await read).toEqual([{ mountPoint: '/', freeBytes: GB, totalBytes: 500 * GB }]);
  });

  it('keeps a newer hung read tracked when an older reader finally exits', async () => {
    vi.useFakeTimers();
    let answer!: (value: FolderDisk) => void;
    const { reader, processes, readCount } = setup(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
      { exitsWhenTold: false }
    );
    const first = reader.read(['/slow']);
    await vi.advanceTimersByTimeAsync(2000);
    await first;
    answer(disk(1, '/late'));
    await vi.advanceTimersByTimeAsync(60000);
    const second = reader.read(['/slow']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(mountPoints(await second)).toEqual(['/late']);
    processes[0].exit();
    await vi.advanceTimersByTimeAsync(60000);
    const third = reader.read(['/slow']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(mountPoints(await third)).toEqual(['/late']);
    expect(readCount()).toBe(2);
  });

  it('ignores a late startup signal after a startup timeout', async () => {
    vi.useFakeTimers();
    const { reader, processes, spawn } = setup(async () => null, {
      startsUp: false,
      exitsWhenTold: false,
    });
    const first = reader.read(['/slow']);
    await vi.advanceTimersByTimeAsync(10000);
    await first;
    processes[0].ready();
    const second = reader.read(['/slow']);
    await vi.advanceTimersByTimeAsync(10000);
    await second;
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('kills the process of a read that never returns, and reads the folder once it is gone', async () => {
    vi.useFakeTimers();
    let hangs = false;
    const { reader, processes, readsSince, readCount } = setup(
      (folder) =>
        folder === '/hung' && hangs
          ? new Promise(() => undefined)
          : Promise.resolve(disk(folder === '/hung' ? 3 : 1, folder)),
      { exitsWhenTold: false }
    );
    await reader.read(['/hung', '/here']);
    hangs = true;
    const first = reader.read(['/hung', '/here']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mountPoints(await first)).toEqual(['/hung', '/here']);
    const hung = processes[0];

    await vi.advanceTimersByTimeAsync(60_000);
    expect(hung.exitRequested).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(hung.killed).toBe(true);
    // A process the OS hasn't ended yet still holds the folder's read.
    let count = readCount();
    await reader.read(['/hung', '/here']);
    expect(readsSince(count)).toEqual(['/here']);

    hung.exit();
    hangs = false;
    count = readCount();
    expect(mountPoints(await reader.read(['/hung', '/here']))).toEqual(['/here', '/hung']);
    expect(readsSince(count)).toEqual(['/here', '/hung']);
  });

  it('serves last readings, starting no process, while two hang', async () => {
    vi.useFakeTimers();
    let hangs = false;
    const { reader, spawn } = setup(
      (folder) =>
        hangs && folder !== '/here'
          ? new Promise(() => undefined)
          : Promise.resolve(disk(folder.length, folder)),
      { exitsWhenTold: false }
    );
    await reader.read(['/one', '/three', '/here']);
    hangs = true;

    const read = reader.read(['/one', '/three', '/here']);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await read).toHaveLength(3);
    const spawned = spawn.mock.calls.length;

    await vi.advanceTimersByTimeAsync(120_000);
    expect(await reader.read(['/one', '/three', '/here'])).toHaveLength(3);
    expect(spawn).toHaveBeenCalledTimes(spawned);
  });

  it('gives up on a process that never starts, and starts another only a while later', async () => {
    vi.useFakeTimers();
    const { reader, spawn, processes, logger } = setup(async (folder) => disk(1, folder), {
      startsUp: false,
    });
    // With no reading yet, as on launch, a pass waits for the process to start.
    const read = reader.read(['/one', '/two']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await read).toEqual([]);
    expect(processes[0].reads).toEqual([]);
    expect(processes[0].exitRequested).toBe(true);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    await reader.read(['/one']);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    const again = reader.read(['/one']);
    await vi.advanceTimersByTimeAsync(10_000);
    await again;
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('waits on a process slow to start no longer than on a folder, once there are readings', async () => {
    vi.useFakeTimers();
    const { reader, spawn, processes, logger } = setup(async (folder) => disk(1, folder), {
      startsUp: false,
    });
    const first = reader.read(['/one']);
    await vi.waitFor(() => expect(processes).toHaveLength(1));
    processes[0].ready();
    expect(mountPoints(await first)).toEqual(['/one']);
    await vi.advanceTimersByTimeAsync(15_000);

    const read = reader.read(['/one', '/two']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mountPoints(await read)).toEqual(['/one']);
    expect(spawn).toHaveBeenCalledTimes(2);
    // It goes on starting, and the next pass reads with it.
    processes[1].ready();
    expect(mountPoints(await reader.read(['/one', '/two']))).toEqual(['/one']);
    expect(processes[1].reads).toEqual(['/one', '/two']);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('takes no exit of a process it gave up on for a crash', async () => {
    vi.useFakeTimers();
    let hangs = false;
    const { reader, spawn, processes, logger } = setup((folder) =>
      folder === '/hung' && hangs
        ? new Promise(() => undefined)
        : Promise.resolve(disk(folder === '/hung' ? 3 : 1, folder))
    );
    await reader.read(['/hung', '/here']);
    hangs = true;
    const read = reader.read(['/hung', '/here']);
    await vi.advanceTimersByTimeAsync(2_000);
    await read;
    processes[0].exit();
    await vi.advanceTimersByTimeAsync(15_000);
    await reader.read(['/here']);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it("doesn't start a process for each folder after one crashes", async () => {
    vi.useFakeTimers();
    const crashing: FakeProcess[] = [];
    const { reader, spawn, logger } = setup((folder) => {
      if (folder === '/crash') {
        queueMicrotask(() => crashing.at(-1)!.exit());
        return new Promise(() => undefined);
      }
      return Promise.resolve(disk(1, folder));
    });
    spawn.mockImplementation(() => {
      const process = new FakeProcess(async (folder) => {
        if (folder === '/crash') queueMicrotask(() => process.exit());
        return folder === '/crash' ? new Promise(() => undefined) : disk(1, folder);
      });
      crashing.push(process);
      return process;
    });
    expect(await reader.read(['/crash', '/one', '/two'])).toEqual([]);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('starts no process once stopped', async () => {
    vi.useFakeTimers();
    const { reader, spawn, processes } = setup(async (folder) => disk(1, folder));
    await reader.read(['/one']);
    reader.stop();
    expect(processes[0].exitRequested).toBe(true);
    expect(mountPoints(await reader.read(['/one']))).toEqual(['/one']);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
