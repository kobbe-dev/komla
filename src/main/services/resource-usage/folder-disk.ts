// Reads the disk a folder is on. It runs in the disk reader's utility process (see
// local-disks.ts), never in the main process: a read of a folder on a network share whose server
// is gone, a sleeping disk or a file an antivirus holds can take forever, and in the main process
// it would hold one of the worker threads node-pty writes every keystroke with.
import { promises as fs } from 'fs';
import path from 'path';

import { diskName, MACOS_DATA_VOLUME } from './process-snapshot';

import type { DiskSpace } from '../../../shared/types/resource-usage';

// statfs types of RAM disks, such as the tmpfs /tmp many Linux systems have. Their size is a
// share of memory, which resource usage shows already, so a small one isn't a nearly full disk.
const RAM_DISK_TYPES = new Set([0x01021994 /* tmpfs */, 0x858458f6 /* ramfs */]);

export interface FolderDisk extends DiskSpace {
  device: number;
}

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

let dataDevice: Promise<number | null> | undefined;

/**
 * macOS's data volume. /Users and /private/var are linked into it from the sealed root, so
 * walking up from them stops at /Users rather than at its mount point.
 */
function macosDataDevice(): Promise<number | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  dataDevice ??= fs.stat(MACOS_DATA_VOLUME).then(
    (stats) => stats.dev,
    () => null
  );
  return dataDevice;
}

/** A folder's disk, or null when it's gone, can't be read or is a RAM disk. */
export async function readFolderDisk(folder: string): Promise<FolderDisk | null> {
  try {
    const real = await fs.realpath(folder);
    const { dev } = await fs.stat(real);
    const { type, blocks, bavail, bsize } = await fs.statfs(real);
    const totalBytes = blocks * bsize;
    if (totalBytes <= 0) return null;
    if (process.platform === 'linux' && RAM_DISK_TYPES.has(type)) return null;
    const mountPoint =
      dev === (await macosDataDevice()) ? '/' : diskName(await mountPointOf(real, dev));
    return { device: dev, mountPoint, totalBytes, freeBytes: bavail * bsize };
  } catch {
    return null;
  }
}
