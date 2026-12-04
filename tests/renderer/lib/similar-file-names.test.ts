import { describe, expect, it } from 'vitest';

import { closestFileName, similarFileNames } from '../../../src/renderer/lib/similar-file-names';

const names = [
  'video-clipper-timeline-390x844-r1.png',
  'video-clipper-timeline-390x844-r2.png',
  'video-clipper-timeline-1280x800-r1.png',
  'styles.css',
  'README.md',
];

describe('similarFileNames', () => {
  it('finds a name a line wrap split with a space', () => {
    expect(similarFileNames('video-clipper-time line-390x844-r1.png', names)[0]).toBe(
      'video-clipper-timeline-390x844-r1.png'
    );
  });

  it('finds a name with a dropped, changed or swapped character, the closest first', () => {
    expect(similarFileNames('video-clipper-timeline-390x84-r1.png', names)).toEqual([
      'video-clipper-timeline-390x844-r1.png',
      'video-clipper-timeline-390x844-r2.png',
    ]);
    expect(similarFileNames('stlyes.css', names)).toEqual(['styles.css']);
    expect(similarFileNames('readme.MD', names)).toEqual(['README.md']);
  });

  it('finds the names an ellipsis cut the middle out of', () => {
    expect(similarFileNames('video-clipper…r1.png', names)).toEqual([
      'video-clipper-timeline-390x844-r1.png',
      'video-clipper-timeline-1280x800-r1.png',
    ]);
    expect(similarFileNames('video-clipper-...-r2.png', names)).toEqual([
      'video-clipper-timeline-390x844-r2.png',
    ]);
  });

  it('puts names of the same type first among equally close ones', () => {
    expect(similarFileNames('notes.txt', ['notes.tx', 'notes.txx'])).toEqual([
      'notes.tx',
      'notes.txx',
    ]);
    expect(similarFileNames('notes.md', ['notes.mx', 'notex.md'])).toEqual([
      'notex.md',
      'notes.mx',
    ]);
  });

  it('suggests nothing far off, nor the name itself', () => {
    expect(similarFileNames('index.ts', names)).toEqual([]);
    expect(similarFileNames('styles.css', names)).toEqual([]);
    expect(similarFileNames('a.md', ['b.md'])).toEqual([]);
  });

  it('names the one closest name, unless another is as close', () => {
    expect(closestFileName('video-clipper-timeline-390x84-r1.png', names)).toBe(
      'video-clipper-timeline-390x844-r1.png'
    );
    expect(closestFileName('video-clipper-timeline-390x844-r.png', names)).toBeUndefined();
    expect(closestFileName('video-clipper…r1.png', names)).toBeUndefined();
    expect(closestFileName('video-clipper-...-r2.png', names)).toBe(
      'video-clipper-timeline-390x844-r2.png'
    );
    expect(closestFileName('index.ts', names)).toBeUndefined();
  });

  it('names no file whose name has a character changed or swapped, as another real file has', () => {
    expect(closestFileName('migration_0003.sql', ['migration_0002.sql'])).toBeUndefined();
    expect(closestFileName('stlyes.css', names)).toBeUndefined();
    expect(similarFileNames('migration_0003.sql', ['migration_0002.sql'])).toEqual([
      'migration_0002.sql',
    ]);
  });
});
