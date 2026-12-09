import { existsSync, promises as fs } from 'fs';

import { describe, expect, it, vi } from 'vitest';

import { readLocalDisks } from '../../../../src/main/services/resource-usage/local-disks';

describe('readLocalDisks', () => {
  it('reads each disk once and leaves out folders that are gone', async () => {
    const disks = await readLocalDisks([process.cwd(), process.cwd(), '/no/such/folder/here']);
    expect(disks).toHaveLength(1);
    const [disk] = disks;
    expect(disk.totalBytes).toBeGreaterThan(0);
    expect(disk.freeBytes).toBeLessThanOrEqual(disk.totalBytes);
    expect(process.cwd().startsWith(disk.mountPoint)).toBe(true);
  });

  it.runIf(process.platform === 'linux' && existsSync('/dev/shm'))(
    'leaves out RAM disks, whose size is a share of memory',
    async () => {
      expect(await readLocalDisks(['/dev/shm'])).toEqual([]);
    }
  );

  it('reads around a folder whose read has not returned, and keeps its late answer', async () => {
    const hung = '/mnt/hung/workspace';
    const unknown = '/mnt/unknown/workspace';
    const cwd = process.cwd();
    await readLocalDisks([cwd]);
    const realRealpath = fs.realpath.bind(fs);
    let answer: ((path: string) => void) | undefined;
    // The hung folder's first read waits until answered; later ones read the folder it answers.
    const realpath = vi
      .spyOn(fs, 'realpath')
      .mockImplementation(((folder: string) =>
        folder === hung && !answer
          ? new Promise<string>((resolve) => (answer = resolve))
          : realRealpath(folder === hung ? cwd : folder)) as typeof fs.realpath);
    const readsOf = (folder: string) => realpath.mock.calls.filter(([f]) => f === folder).length;
    vi.useFakeTimers();
    try {
      const first = readLocalDisks([hung, cwd]);
      // On macOS the read first stats the data volume, real I/O the fake clock doesn't wait for.
      await vi.waitFor(() => expect(answer).toBeDefined());
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await first).toHaveLength(1);

      // The hung folder isn't read again, nor one that could be on its mount; others still are.
      expect(await readLocalDisks([hung, unknown, cwd])).toHaveLength(1);
      expect(readsOf(hung)).toBe(1);
      expect(readsOf(unknown)).toBe(0);
      expect(readsOf(cwd)).toBe(2);

      // Once it answers it's read again, after the rest, as it was slow.
      vi.useRealTimers();
      answer!(cwd);
      // Its read goes on to stat the folder for real.
      await new Promise((resolve) => setTimeout(resolve, 100));
      realpath.mockClear();
      expect(await readLocalDisks([hung, cwd])).toHaveLength(1);
      expect(realpath.mock.calls.map(([folder]) => folder)).toEqual([cwd, hung]);
    } finally {
      vi.useRealTimers();
      realpath.mockRestore();
    }
  });
});
