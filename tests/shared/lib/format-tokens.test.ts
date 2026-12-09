import { describe, expect, it } from 'vitest';

import { formatTokens } from '../../../src/shared/lib/format-tokens';

describe('formatTokens', () => {
  it.each([
    [0, '0'],
    [950, '950'],
    [1_000, '1K'],
    [34_215, '34.2K'],
    [99_960, '100K'],
    [200_000, '200K'],
    [999_960, '1M'],
    [1_000_000, '1M'],
    [1_480_000, '1.5M'],
  ])('shows %i as %s', (count, text) => {
    expect(formatTokens(count)).toBe(text);
  });
});
