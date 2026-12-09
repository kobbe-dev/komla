import { promises as fs } from 'fs';
import path from 'path';

import { diskName, MACOS_DATA_VOLUME } from './process-snapshot';

import type { DiskSpace } from '../../../shared/types/resource-usage';

// statfs types of RAM disks, such as the tmpfs /tmp many Linux systems have. Their size is a
// share of memory, which resource usage shows already, so a small one isn't a nearly full disk.
const RAM_DISK_TYPES = new Set([0x01021994 /* tmpfs */, 0x858458f6 /* ramfs */]);
// A folder on a network mount whose server is gone can take this long, or forever, to read.
const FOLDER_TIMEOUT_MS = 2_000;

interface FolderDisk extends DiskSpace {
  device: number;
}

// Each read that hasn't returned, as of a folder on a network mount whose server is gone, holds
// one of the few threads Node reads files with. So a folder isn't read again until its read
// returns, and past this many, none is: each serves its last reading instead.
const MAX_UNANSWERED = 2;
const unanswered = new Set<string>();
// Folders whose last read took too long, read after the rest so they hold up no other.
const slow = new Set<string>();
// Folders whose last read returned in time. While a read hasn't returned, only these are read,
// as any other could be on the same mount.
const answered = new Set<string>();
const lastReadings = new Map<string, FolderDisk | null>();

/** The folder a path's disk is mounted at: the highest one up from it still on that disk. */
async function mountPointOf(folder: string, device: number): Promise<string> {
  let mountPoint = folder;
  for (;;) {
    const parent = path.dirname(mountPoint);
    if (parent === mountPoint) return mountPoint;
    try {
      if ((await fs.stat(parent)).dev !== device) return mountPoint;
    } catch {
      return mountPoint;
    }
    mountPoint = parent;
  }
}

/**
 * macOS's data volume. /Users and /private/var are linked into it from the sealed root, so
 * walking up from them stops at /Users rather than at its mount point.
 */
async function macosDataDevice(): Promise<number | null> {
  if (process.platform !== 'darwin') return null;
  try {
    return (await fs.stat(MACOS_DATA_VOLUME)).dev;
  } catch {
    return null;
  }
}

async function readFolder(folder: string, dataDevice: number | null): Promise<FolderDisk | null> {
  const real = await fs.realpath(folder);
  const { dev } = await fs.stat(real);
  const { type, blocks, bavail, bsize } = await fs.statfs(real);
  const totalBytes = blocks * bsize;
  if (totalBytes <= 0) return null;
  if (process.platform === 'linux' && RAM_DISK_TYPES.has(type)) return null;
  const mountPoint = dev === dataDevice ? '/' : diskName(await mountPointOf(real, dev));
  return { device: dev, mountPoint, totalBytes, freeBytes: bavail * bsize };
}

/** A folder's disk, or null when it's gone or can't be read; undefined if it didn't answer. */
async function readFolderInTime(
  folder: string,
  dataDevice: number | null
): Promise<FolderDisk | null | undefined> {
  const read = readFolder(folder, dataDevice).catch(() => null);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), FOLDER_TIMEOUT_MS);
    timer.unref?.();
  });
  const disk = await Promise.race([read, timeout]).finally(() => clearTimeout(timer));
  if (disk === undefined) {
    unanswered.add(folder);
    slow.add(folder);
    answered.delete(folder);
    // A late answer is still the folder's latest reading.
    void read.then((late) => {
      lastReadings.set(folder, late);
      unanswered.delete(folder);
    });
  } else {
    slow.delete(folder);
    answered.add(folder);
    lastReadings.set(folder, disk);
  }
  return disk;
}

function mayRead(folder: string): boolean {
  if (unanswered.has(folder) || unanswered.size >= MAX_UNANSWERED) return false;
  return unanswered.size === 0 || answered.has(folder);
}

/**
 * The space on each disk that holds one of these folders, once per disk. A folder that's gone,
 * can't be read or is on a RAM disk is left out. statfs makes no process, so this is cheap to
 * read often.
 */
export function readLocalDisks(folders: readonly string[]): Promise<DiskSpace[]> {
  // One read at a time, so two can't each start a read that never returns.
  const read = reading.then(() => readDisks(folders));
  reading = read.catch(() => undefined);
  return read;
}

let reading: Promise<unknown> = Promise.resolve();

async function readDisks(folders: readonly string[]): Promise<DiskSpace[]> {
  const dataDevice = await macosDataDevice();
  const disks = new Map<string, DiskSpace>();
  const devices = new Set<number>();
  const ordered = [...new Set(folders)].sort((a, b) => Number(slow.has(a)) - Number(slow.has(b)));
  // One folder at a time, so a mount that stops answering holds a thread for one folder on it.
  for (const folder of ordered) {
    const read = mayRead(folder) ? await readFolderInTime(folder, dataDevice) : undefined;
    const disk = read === undefined ? lastReadings.get(folder) : read;
    if (!disk || devices.has(disk.device) || disks.has(disk.mountPoint)) continue;
    devices.add(disk.device);
    const { device: _device, ...space } = disk;
    disks.set(disk.mountPoint, space);
  }
  return [...disks.values()];
}
