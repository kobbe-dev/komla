export type DiffLine = { type: 'same' | 'added' | 'removed'; text: string };

/** Lines beyond which a diff isn't worked out line by line, which takes their product in time. */
const MAX_DIFF_CELLS = 400_000;

/**
 * The lines of `newText` against `oldText`: kept, added or removed, by their longest common
 * subsequence. A null `oldText`, a new file, is all added; texts too long to compare show as
 * the old text removed and the new added.
 */
export function diffLines(oldText: string | null, newText: string): DiffLine[] {
  const after = splitLines(newText);
  if (oldText === null) return after.map((text) => ({ type: 'added', text }));
  const before = splitLines(oldText);
  if (before.length * after.length > MAX_DIFF_CELLS) {
    return [
      ...before.map((text): DiffLine => ({ type: 'removed', text })),
      ...after.map((text): DiffLine => ({ type: 'added', text })),
    ];
  }
  // lengths[i][j]: the longest common subsequence of before[i..] and after[j..].
  const lengths = Array.from(
    { length: before.length + 1 },
    () => new Uint32Array(after.length + 1)
  );
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i][j] =
        before[i] === after[j]
          ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      lines.push({ type: 'same', text: before[i] });
      i++;
      j++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      lines.push({ type: 'removed', text: before[i++] });
    } else {
      lines.push({ type: 'added', text: after[j++] });
    }
  }
  while (i < before.length) lines.push({ type: 'removed', text: before[i++] });
  while (j < after.length) lines.push({ type: 'added', text: after[j++] });
  return lines;
}

/**
 * The changed lines with `context` kept lines around each change; a run of kept lines left out
 * becomes one null.
 */
export function withContext(lines: DiffLine[], context = 3): (DiffLine | null)[] {
  const near = Array.from({ length: lines.length }, () => false);
  lines.forEach((line, index) => {
    if (line.type === 'same') return;
    for (
      let k = Math.max(0, index - context);
      k <= Math.min(lines.length - 1, index + context);
      k++
    ) {
      near[k] = true;
    }
  });
  const result: (DiffLine | null)[] = [];
  lines.forEach((line, index) => {
    if (near[index]) result.push(line);
    else if (result.at(-1) !== null) result.push(null);
  });
  return result;
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}
