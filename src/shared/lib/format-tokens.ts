/**
 * A token count as people read it: 950, 34.2K, 200K, 1M, 1.5M. One decimal below 100 of a unit,
 * dropped when it's zero.
 */
export function formatTokens(count: number): string {
  const units: [number, string][] = [
    [1_000_000, 'M'],
    [1_000, 'K'],
  ];
  for (const [size, suffix] of units) {
    if (count < size) continue;
    const value = count / size;
    const rounded = value < 100 ? Math.round(value * 10) / 10 : Math.round(value);
    // 999.96K rounds up to 1000K, which reads better as the next unit.
    if (suffix === 'K' && rounded >= 1000) return formatTokens(1_000_000);
    return `${rounded}${suffix}`;
  }
  return String(Math.round(count));
}
