/**
 * File system mocks for testing services that interact with the filesystem.
 *
 * Provides both simple mock functions and a virtual filesystem for more complex scenarios.
 *
 * Usage (virtual filesystem):
 * ```ts
 * import { createVirtualFs } from '../../mocks/fs'
 *
 * const vfs = createVirtualFs({
 *   '/home/.komla/config.json': JSON.stringify({ theme: 'dark' })
 * })
 * vi.mock('fs', () => vfs.mock)
 * ```
 */

import { vi } from 'vitest';

/**
 * Create basic fs mock functions.
 * Returns mocked functions that can be configured per-test.
 */
export function mockFs() {
  return {
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ''),
    writeFileSync: vi.fn(),
    mkdirSync: vi.fn(),
    rmSync: vi.fn(),
    renameSync: vi.fn(),
    copyFileSync: vi.fn(),
    cpSync: vi.fn(),
    unlinkSync: vi.fn(),
    statSync: vi.fn(() => ({
      isFile: () => true,
      isDirectory: () => false,
      size: 0,
      mtime: new Date(),
    })),
    readdirSync: vi.fn(() => []),
    accessSync: vi.fn(),
    chmodSync: vi.fn(),
    // Low-level file operations for atomic writes
    openSync: vi.fn(() => 42), // Return a mock file descriptor
    closeSync: vi.fn(),
    fsyncSync: vi.fn(),
    // Promises API (partial)
    promises: {
      readFile: vi.fn(() => Promise.resolve('')),
      writeFile: vi.fn(() => Promise.resolve()),
      readdir: vi.fn(() => Promise.resolve([])),
      mkdir: vi.fn(() => Promise.resolve()),
      rm: vi.fn(() => Promise.resolve()),
      stat: vi.fn(() =>
        Promise.resolve({
          isFile: () => true,
          isDirectory: () => false,
          size: 0,
          mtime: new Date(),
        })
      ),
      access: vi.fn(() => Promise.resolve()),
      rename: vi.fn(() => Promise.resolve()),
      copyFile: vi.fn(() => Promise.resolve()),
      unlink: vi.fn(() => Promise.resolve()),
      open: vi.fn(() =>
        Promise.resolve({
          writeFile: vi.fn(() => Promise.resolve()),
          sync: vi.fn(() => Promise.resolve()),
          close: vi.fn(() => Promise.resolve()),
        })
      ),
    },
  };
}

/**
 * The virtual filesystem keys paths as POSIX strings, the way tests write
 * fixtures. On Windows, code under test builds the same paths with `path.join`
 * and `path.resolve`, so `/mock/home` arrives as `\mock\home` or
 * `D:\mock\home`. Both are mapped back to the POSIX key there; elsewhere a
 * path is used as given. The host is read once, because tests pin
 * `process.platform` while the `path` module keeps the host's separators.
 */
const windowsHost = process.platform === 'win32';

export function toVirtualPath(path: string): string {
  if (!windowsHost) return path;
  return path.replace(/^[A-Za-z]:(?=[\\/])/, '').replace(/\\/g, '/');
}

/**
 * Virtual filesystem for more realistic testing.
 * Simulates file existence, reading, and writing in memory.
 */
export function createVirtualFs(initialFiles: Record<string, string | Buffer> = {}) {
  const files = new Map<string, string | Buffer>();
  const directories = new Set<string>();
  const fdToPath = new Map<number, string>();
  let nextFd = 42;

  // Initialize with provided files
  for (const [rawPath, content] of Object.entries(initialFiles)) {
    const path = toVirtualPath(rawPath);
    files.set(path, content);
    // Add parent directories
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      directories.add(parts.slice(0, i).join('/'));
    }
  }

  const existsSync = vi.fn((rawPath: string) => {
    const path = toVirtualPath(rawPath);
    return files.has(path) || directories.has(path);
  });

  const readFileSync = vi.fn((rawPath: string, encoding?: BufferEncoding) => {
    const path = toVirtualPath(rawPath);
    const content = files.get(path);
    if (content === undefined) {
      const error = new Error(`ENOENT: no such file or directory, open '${path}'`);
      (error as NodeJS.ErrnoException).code = 'ENOENT';
      throw error;
    }
    if (encoding === 'utf-8' || encoding === 'utf8') {
      return content.toString();
    }
    return content;
  });

  const writeFileSync = vi.fn((pathOrFd: string | number, data: string | Buffer) => {
    const path = typeof pathOrFd === 'number' ? fdToPath.get(pathOrFd) : toVirtualPath(pathOrFd);
    if (!path) {
      const error = new Error(`EBADF: bad file descriptor, write`);
      (error as NodeJS.ErrnoException).code = 'EBADF';
      throw error;
    }

    files.set(path, data);
    // Add parent directories
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      directories.add(parts.slice(0, i).join('/'));
    }
  });

  const mkdirSync = vi.fn((path: string) => {
    directories.add(toVirtualPath(path));
  });

  const rmSync = vi.fn((rawPath: string) => {
    const path = toVirtualPath(rawPath);
    files.delete(path);
    directories.delete(path);
  });

  const unlinkSync = vi.fn((rawPath: string) => {
    const path = toVirtualPath(rawPath);
    if (!files.has(path)) {
      const error = new Error(`ENOENT: no such file or directory, unlink '${path}'`);
      (error as NodeJS.ErrnoException).code = 'ENOENT';
      throw error;
    }
    files.delete(path);
  });

  const renameSync = vi.fn((rawOldPath: string, rawNewPath: string) => {
    const oldPath = toVirtualPath(rawOldPath);
    const newPath = toVirtualPath(rawNewPath);
    const content = files.get(oldPath);
    if (content === undefined) {
      const error = new Error(`ENOENT: no such file or directory, rename '${oldPath}'`);
      (error as NodeJS.ErrnoException).code = 'ENOENT';
      throw error;
    }
    files.delete(oldPath);
    files.set(newPath, content);
  });

  const copyFileSync = vi.fn((rawSrc: string, rawDest: string) => {
    const src = toVirtualPath(rawSrc);
    const dest = toVirtualPath(rawDest);
    const content = files.get(src);
    if (content === undefined) {
      const error = new Error(`ENOENT: no such file or directory, copyfile '${src}'`);
      (error as NodeJS.ErrnoException).code = 'ENOENT';
      throw error;
    }
    files.set(dest, content);
  });

  const readdirSync = vi.fn((rawDirPath: string) => {
    const dirPath = toVirtualPath(rawDirPath);
    const entries: string[] = [];
    const prefix = dirPath.endsWith('/') ? dirPath : dirPath + '/';

    for (const filePath of files.keys()) {
      if (filePath.startsWith(prefix)) {
        const relativePath = filePath.slice(prefix.length);
        const firstSegment = relativePath.split('/')[0];
        if (firstSegment && !entries.includes(firstSegment)) {
          entries.push(firstSegment);
        }
      }
    }

    for (const dir of directories) {
      if (dir.startsWith(prefix)) {
        const relativePath = dir.slice(prefix.length);
        const firstSegment = relativePath.split('/')[0];
        if (firstSegment && !entries.includes(firstSegment)) {
          entries.push(firstSegment);
        }
      }
    }

    return entries;
  });

  const statSync = vi.fn((rawPath: string) => {
    const path = toVirtualPath(rawPath);
    if (files.has(path)) {
      const content = files.get(path)!;
      return {
        isFile: () => true,
        isDirectory: () => false,
        size: typeof content === 'string' ? content.length : content.length,
        mtime: new Date(),
      };
    }
    if (directories.has(path)) {
      return {
        isFile: () => false,
        isDirectory: () => true,
        size: 0,
        mtime: new Date(),
      };
    }
    const error = new Error(`ENOENT: no such file or directory, stat '${path}'`);
    (error as NodeJS.ErrnoException).code = 'ENOENT';
    throw error;
  });

  // Low-level file operations for atomic writes
  const openSync = vi.fn((rawPath: string, flags?: string) => {
    const path = toVirtualPath(rawPath);
    if (flags?.includes('w')) {
      files.set(path, '');
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) {
        directories.add(parts.slice(0, i).join('/'));
      }
    }
    const fd = nextFd++;
    fdToPath.set(fd, path);
    return fd;
  });
  const closeSync = vi.fn((fd: number) => {
    fdToPath.delete(fd);
  });
  const fsyncSync = vi.fn();

  const mock = {
    existsSync,
    readFileSync,
    writeFileSync,
    mkdirSync,
    rmSync,
    renameSync,
    copyFileSync,
    cpSync: vi.fn(),
    unlinkSync,
    statSync,
    readdirSync,
    accessSync: vi.fn((rawPath: string) => {
      const path = toVirtualPath(rawPath);
      if (!files.has(path) && !directories.has(path)) {
        const error = new Error(`ENOENT: no such file or directory, access '${path}'`);
        (error as NodeJS.ErrnoException).code = 'ENOENT';
        throw error;
      }
    }),
    chmodSync: vi.fn(),
    openSync,
    closeSync,
    fsyncSync,
    promises: {
      readFile: vi.fn((path: string, encoding?: BufferEncoding) =>
        Promise.resolve(readFileSync(path, encoding))
      ),
      writeFile: vi.fn((path: string, data: string | Buffer) => {
        writeFileSync(path, data);
        return Promise.resolve();
      }),
      readdir: vi.fn((path: string) => Promise.resolve(readdirSync(path))),
      mkdir: vi.fn((path: string) => {
        mkdirSync(path);
        return Promise.resolve();
      }),
      rm: vi.fn((path: string) => {
        rmSync(path);
        return Promise.resolve();
      }),
      stat: vi.fn((path: string) => Promise.resolve(statSync(path))),
      access: vi.fn((rawPath: string) => {
        const path = toVirtualPath(rawPath);
        if (!files.has(path) && !directories.has(path)) {
          return Promise.reject(
            Object.assign(new Error(`ENOENT: no such file or directory, access '${path}'`), {
              code: 'ENOENT',
            })
          );
        }
        return Promise.resolve();
      }),
      rename: vi.fn((oldPath: string, newPath: string) => {
        renameSync(oldPath, newPath);
        return Promise.resolve();
      }),
      copyFile: vi.fn((src: string, dest: string) => {
        copyFileSync(src, dest);
        return Promise.resolve();
      }),
      unlink: vi.fn((path: string) => {
        unlinkSync(path);
        return Promise.resolve();
      }),
      open: vi.fn((rawPath: string, flags?: string) => {
        const path = toVirtualPath(rawPath);
        if (flags?.includes('w')) {
          files.set(path, '');
          const parts = path.split('/');
          for (let i = 1; i < parts.length; i++) {
            directories.add(parts.slice(0, i).join('/'));
          }
        }
        return Promise.resolve({
          writeFile: vi.fn((data: string | Buffer) => {
            files.set(path, data);
            return Promise.resolve();
          }),
          sync: vi.fn(() => Promise.resolve()),
          close: vi.fn(() => Promise.resolve()),
        });
      }),
    },
  };

  return {
    mock,
    // Utilities for test assertions
    getFile: (path: string) => files.get(toVirtualPath(path)),
    hasFile: (path: string) => files.has(toVirtualPath(path)),
    hasDirectory: (path: string) => directories.has(toVirtualPath(path)),
    setFile: (path: string, content: string | Buffer) => files.set(toVirtualPath(path), content),
    deleteFile: (path: string) => files.delete(toVirtualPath(path)),
    clear: () => {
      files.clear();
      directories.clear();
      fdToPath.clear();
      nextFd = 42;
    },
    getAllFiles: () => new Map(files),
    getAllDirectories: () => new Set(directories),
  };
}

export type VirtualFilesystem = ReturnType<typeof createVirtualFs>;
