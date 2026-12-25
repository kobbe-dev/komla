import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  cleanupTmpFiles,
  writeFileAtomic,
  writeFileAtomicSync,
} from '../../../src/main/lib/atomic-write';

const TEMP = 'a.json.0123456789ab.tmp';
/** Later than every file these tests write. */
const LATER = Date.now() + 3_600_000;

describe('cleanupTmpFiles', () => {
  let root: string;
  let komla: string;

  const write = (...path: string[]): string => {
    const file = join(root, ...path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'content');
    return file;
  };
  /** A folder link, which on Windows needs no privilege as a junction. */
  const link = (target: string, path: string): void => symlinkSync(target, path, 'junction');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'komla-tmp-files-'));
    komla = join(root, 'komla');
    mkdirSync(komla);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("deletes the leftovers of Komla's own writes, and nothing else beside them", async () => {
    const leftovers = [
      write('komla', TEMP),
      write('komla', 'settings', TEMP),
      write('komla', 'notes', 'workspace', TEMP),
    ];
    const kept = [
      write('komla', 'a.json'),
      write('komla', 'mine.tmp'),
      write('komla', 'settings', 'a.json'),
    ];

    await cleanupTmpFiles(komla, LATER);

    expect(leftovers.filter(existsSync)).toEqual([]);
    expect(kept.filter(existsSync)).toEqual(kept);
  });

  it("leaves the user's files in worktrees and other folders alone, whatever their name", async () => {
    const kept = ['worktrees', 'repos', 'scratch', 'local-copies', 'plugins'].flatMap((folder) => [
      write('komla', folder, 'project', 'data.tmp'),
      write('komla', folder, 'project', TEMP),
    ]);

    await cleanupTmpFiles(komla, LATER);

    expect(kept.filter(existsSync)).toEqual(kept);
  });

  it('ends where a link leads back to a folder above it, and leaves what links lead to alone', async () => {
    const nested = write('komla', 'settings', 'presets', TEMP);
    const outside = write('outside', TEMP);
    link(join(komla, 'settings'), join(komla, 'settings', 'presets', 'back'));
    link(komla, join(komla, 'settings', 'presets', 'root'));
    link(join(root, 'outside'), join(komla, 'settings', 'linked'));

    await cleanupTmpFiles(komla, LATER);

    expect(existsSync(nested)).toBe(false);
    expect(existsSync(outside)).toBe(true);
  });

  it('leaves files written since Komla started, as their write may be under way', async () => {
    const file = write('komla', TEMP);

    await cleanupTmpFiles(komla, Date.now() - 60_000);

    expect(existsSync(file)).toBe(true);
  });

  it('does nothing where there is no data folder yet', async () => {
    await expect(cleanupTmpFiles(join(root, 'missing'), LATER)).resolves.toBeUndefined();
  });
});

describe('writeFileAtomic with beforeCommit', () => {
  it('leaves the file and no temporary one when a later write made it out of date', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'komla-before-commit-'));
    try {
      const file = join(dir, 'a.json');
      writeFileAtomicSync(file, 'newer');

      await expect(
        writeFileAtomic(file, 'older', undefined, () => {
          throw new Error('out of date');
        })
      ).rejects.toThrow('out of date');

      expect(readFileSync(file, 'utf-8')).toBe('newer');
      expect(readdirSync(dir)).toEqual(['a.json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
