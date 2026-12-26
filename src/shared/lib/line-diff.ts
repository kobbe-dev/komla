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

  let prefix = 0;
  const maxPrefix = Math.min(before.length, after.length);
  while (prefix < maxPrefix && before[prefix] === after[prefix]) prefix++;

  let suffix = 0;
  const maxSuffix = Math.min(before.length - prefix, after.length - prefix);
  while (
    suffix < maxSuffix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }

  const lines: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) lines.push({ type: 'same', text: before[i] });

  const midBefore = before.slice(prefix, before.length - suffix);
  const midAfter = after.slice(prefix, after.length - suffix);
  if (midBefore.length * midAfter.length > MAX_DIFF_CELLS) {
    for (const text of midBefore) lines.push({ type: 'removed', text });
    for (const text of midAfter) lines.push({ type: 'added', text });
  } else {
    // lengths[i][j]: the longest common subsequence of midBefore[i..] and midAfter[j..].
    const lengths = Array.from(
      { length: midBefore.length + 1 },
      () => new Uint32Array(midAfter.length + 1)
    );
    for (let i = midBefore.length - 1; i >= 0; i--) {
      for (let j = midAfter.length - 1; j >= 0; j--) {
        lengths[i][j] =
          midBefore[i] === midAfter[j]
            ? lengths[i + 1][j + 1] + 1
            : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midBefore.length && j < midAfter.length) {
      if (midBefore[i] === midAfter[j]) {
        lines.push({ type: 'same', text: midBefore[i] });
        i++;
        j++;
      } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
        lines.push({ type: 'removed', text: midBefore[i++] });
      } else {
        lines.push({ type: 'added', text: midAfter[j++] });
      }
    }
    while (i < midBefore.length) lines.push({ type: 'removed', text: midBefore[i++] });
    while (j < midAfter.length) lines.push({ type: 'added', text: midAfter[j++] });
  }

  for (let i = before.length - suffix; i < before.length; i++) {
    lines.push({ type: 'same', text: before[i] });
  }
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
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}
