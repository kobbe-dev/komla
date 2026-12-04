/**
 * Close matches for a file name that isn't there, as a terminal garbles one: a line wrap that
 * splits it with a space or drops a character, a typo, or an ellipsis that cuts out its middle.
 */

const MAX_EDITS = 3;

// An ellipsis an agent or a terminal cuts a long name short with.
const ELLIPSIS = /…|\.{3}/;

/** The name as compared: lower case, without the spaces and line breaks a wrap puts in. */
function normalize(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '');
}

/** The extension, with its dot, or '' for none. */
function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

/** Edit distance with swapped neighbours as one edit, giving up past `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = Array.from({ length: b.length + 1 }, () => 0);
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, before[j - 2] + 1);
      }
      row.push(value);
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return max + 1;
    before = previous;
    previous = row;
  }
  return previous[b.length];
}

/** How far `candidate` is from `wanted`, or undefined when too far to have been meant. */
function nameDistance(wanted: string, candidate: string): number | undefined {
  const want = normalize(wanted);
  const have = normalize(candidate);
  if (want === have) return 0;
  const cut = want.split(ELLIPSIS);
  if (cut.length === 2) {
    const [start, end] = cut;
    return start.length + end.length > 0 &&
      have.length >= start.length + end.length &&
      have.startsWith(start) &&
      have.endsWith(end)
      ? 0
      : undefined;
  }
  // A garble is a few edits: one for every five characters, none for a name too short to tell
  // from others, and at most three, past which a long name's neighbours look alike.
  const max = Math.min(MAX_EDITS, Math.floor(Math.min(want.length, have.length) / 5));
  if (max === 0) return undefined;
  const distance = editDistance(want, have, max);
  return distance <= max ? distance : undefined;
}

interface ScoredName {
  name: string;
  distance: number;
  otherType: number;
  index: number;
}

/** The names close enough to `wanted`, the closest first, and of those the ones of its type. */
function scoredNames(wanted: string, candidates: readonly string[]): ScoredName[] {
  const wantedExtension = extension(wanted).toLowerCase();
  return candidates
    .filter((name) => name !== wanted)
    .flatMap((name, index) => {
      const distance = nameDistance(wanted, name);
      if (distance === undefined) return [];
      const otherType = extension(name).toLowerCase() === wantedExtension ? 0 : 1;
      return [{ name, distance, otherType, index }];
    })
    .sort((a, b) => a.distance - b.distance || a.otherType - b.otherType || a.index - b.index);
}

/**
 * The names of `candidates` that `wanted` may have meant, the closest first, and of those the
 * ones of its type first. The name itself, when there, is no suggestion.
 */
export function similarFileNames(wanted: string, candidates: readonly string[]): string[] {
  return scoredNames(wanted, candidates).map(({ name }) => name);
}

/**
 * Whether `candidate` differs from `wanted` only by characters dropped or added, as a terminal
 * garbles a name, and not by one changed or swapped, as two real files' names do: v1 and v2.
 */
function onlyDroppedOrAdded(wanted: string, candidate: string, distance: number): boolean {
  // An ellipsis fits with no edit, whatever it cut out.
  if (distance === 0) return true;
  return Math.abs(normalize(wanted).length - normalize(candidate).length) === distance;
}

/**
 * The one name of `candidates` that `wanted` surely meant: closer than any other, and differing
 * from it only by characters a terminal dropped or added, or the only one an ellipsis fits.
 * Undefined when none is, or two are as close.
 */
export function closestFileName(wanted: string, candidates: readonly string[]): string | undefined {
  const [first, second] = scoredNames(wanted, candidates);
  if (!first || second?.distance === first.distance) return undefined;
  return onlyDroppedOrAdded(wanted, first.name, first.distance) ? first.name : undefined;
}
