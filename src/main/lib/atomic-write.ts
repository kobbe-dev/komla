import { randomBytes } from 'crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from 'fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'fs/promises';
import { basename, dirname, join } from 'path';

/**
 * On Windows, fsync can fail with EPERM when antivirus software (e.g. Windows Defender)
 * is scanning the file. Since the data has already been written, we can safely ignore
 * this error — fsync is a durability optimization, not a correctness requirement.
 */
function isWindowsFsyncError(error: unknown): boolean {
  return (
    process.platform === 'win32' &&
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'EPERM'
  );
}

/**
 * Atomically write a file using write-to-temp + rename pattern.
 * This prevents data corruption if the app crashes during a write.
 *
 * Pattern:
 * 1. Write to {path}.{random}.tmp
 * 2. fsync to flush to disk
 * 3. rename temp → target (atomic on POSIX/NTFS)
 * 4. On error, delete temp file
 *
 * `tempFolder` is where the temp file goes, on the same volume; beside the file by default.
 */
export function writeFileAtomicSync(
  filePath: string,
  data: string,
  mode?: number,
  beforeCommit?: () => void,
  tempFolder?: string
): void {
  const base = tempFolder === undefined ? filePath : join(tempFolder, basename(filePath));
  const tempPath = `${base}.${randomBytes(6).toString('hex')}.tmp`;

  try {
    // Ensure parent directory exists in case it was deleted while app is running
    mkdirSync(dirname(filePath), { recursive: true });

    // Open temp file once and write through the same fd to avoid reopen races
    const fd = mode === undefined ? openSync(tempPath, 'w') : openSync(tempPath, 'w', mode);
    try {
      writeFileSync(fd, data, 'utf-8');
      fsyncSync(fd);
    } catch (fsyncError) {
      if (!isWindowsFsyncError(fsyncError)) {
        throw fsyncError;
      }
    } finally {
      closeSync(fd);
    }

    // Revalidate guarded replacements after the potentially slow write/fsync and
    // immediately before the atomic rename.
    beforeCommit?.();

    // Atomic rename
    renameSync(tempPath, filePath);
  } catch (error) {
    // Clean up temp file on error
    try {
      if (existsSync(tempPath)) {
        unlinkSync(tempPath);
      }
    } catch {
      // Ignore cleanup errors
    }
    throw error;
  }
}

/**
 * Async version of atomic file write. `beforeCommit` runs just before the rename, with nothing in
 * between; the file stays as it was when it throws.
 */
export async function writeFileAtomic(
  filePath: string,
  data: string,
  mode?: number,
  beforeCommit?: () => void
): Promise<void> {
  const tempPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;

  try {
    // Ensure parent directory exists in case it was deleted while app is running
    await mkdir(dirname(filePath), { recursive: true });

    // Open temp file once and write through the same handle to avoid reopen races
    const handle = mode === undefined ? await open(tempPath, 'w') : await open(tempPath, 'w', mode);
    try {
      await handle.writeFile(data, 'utf-8');
      await handle.sync();
    } catch (fsyncError) {
      if (!isWindowsFsyncError(fsyncError)) {
        throw fsyncError;
      }
    } finally {
      await handle.close();
    }

    // Atomic rename
    if (beforeCommit) {
      beforeCommit();
      renameSync(tempPath, filePath);
    } else {
      await rename(tempPath, filePath);
    }
  } catch (error) {
    // Clean up temp file on error
    try {
      await unlink(tempPath);
    } catch {
      // Ignore cleanup errors (file may not exist)
    }
    throw error;
  }
}

/** The temporary names the writes above use: `{name}.{12 hex digits}.tmp`. */
const TEMP_FILE_PATTERN = /\.[0-9a-f]{12}\.tmp$/;

/** The folders in Komla's data folder, besides itself, that the writes above write into. */
const WRITTEN_FOLDERS = ['settings', 'notes'];

/**
 * Deletes temporary files that writes cut short by a crash left in Komla's data folder.
 *
 * It looks only where Komla writes, never in worktrees, repositories or other folders holding the
 * user's files, whose `.tmp` files aren't Komla's to delete. It doesn't follow links: one that
 * leads back to a folder above it would keep it going for good. Files newer than this process are
 * left, as they may be writes under way.
 */
export async function cleanupTmpFiles(
  komlaPath: string,
  startedAt: number = performance.timeOrigin
): Promise<void> {
  await deleteTempFiles(komlaPath, startedAt, false);
  for (const folder of WRITTEN_FOLDERS) {
    await deleteTempFiles(join(komlaPath, folder), startedAt, true);
  }
}

async function deleteTempFiles(
  directory: string,
  startedAt: number,
  recursive: boolean
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return; // Not there, or not readable
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    // A link is neither a directory nor a file here.
    if (entry.isDirectory()) {
      if (recursive) await deleteTempFiles(path, startedAt, recursive);
    } else if (entry.isFile() && TEMP_FILE_PATTERN.test(entry.name)) {
      try {
        if ((await lstat(path)).mtimeMs < startedAt) await unlink(path);
      } catch {
        // Gone already, or not deletable
      }
    }
  }
}
