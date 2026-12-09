import { describe, expect, it } from 'vitest';

import { diffLines, withContext } from '../../../src/shared/lib/line-diff';

describe('diffLines', () => {
  it('marks every line of a new file added', () => {
    expect(diffLines(null, 'a\nb\n')).toEqual([
      { type: 'added', text: 'a' },
      { type: 'added', text: 'b' },
    ]);
  });

  it('keeps the lines both share and marks the rest', () => {
    expect(diffLines('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'removed', text: 'b' },
      { type: 'added', text: 'B' },
      { type: 'same', text: 'c' },
      { type: 'added', text: 'd' },
    ]);
  });
});

describe('withContext', () => {
  it('keeps the lines near a change and folds each run of the others into one gap', () => {
    const lines = diffLines(
      ['1', '2', '3', '4', '5', '6', '7', '8'].join('\n'),
      ['1', '2', '3', '4', 'five', '6', '7', '8'].join('\n')
    );
    expect(withContext(lines, 1)).toEqual([
      null,
      { type: 'same', text: '4' },
      { type: 'removed', text: '5' },
      { type: 'added', text: 'five' },
      { type: 'same', text: '6' },
      null,
    ]);
  });
});
