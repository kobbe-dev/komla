import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { attentionAsk, attentionLabel, attentionMessageIsLabel } from '../attention';

describe('remote workspace attention', () => {
  it("asks with the agent's message, or says what kind of wait it is", () => {
    const base = { source: 'custom-hook', updatedAt: 123 };
    expect(
      attentionAsk({
        ...base,
        kind: 'input-required',
        message: ' Allow Bash? ',
      })
    ).toBe('Allow Bash?');
    expect(attentionAsk({ ...base, kind: 'input-required' })).toBe('Needs input');
    expect(attentionAsk({ ...base, kind: 'turn-complete' })).toBe('Ready for review');
    expect(attentionAsk({ ...base, kind: 'error', message: '  ' })).toBe('Failed');
  });

  it('uses marked custom titles as the badge label for every kind', () => {
    const attention = {
      kind: 'error' as const,
      source: 'komla:custom-title:custom-hook',
      updatedAt: 123,
      message: 'Tests failed',
    };

    expect(attentionLabel(attention)).toBe('Tests failed');
    expect(attentionMessageIsLabel(attention)).toBe(true);
  });

  it('keeps ordinary lifecycle detail out of non-generic labels', () => {
    const attention = {
      kind: 'error' as const,
      source: 'custom-hook',
      updatedAt: 123,
      message: 'Three tests failed',
    };

    expect(attentionLabel(attention)).toBe('Error');
    expect(attentionMessageIsLabel(attention)).toBe(false);
  });

  it('clamps a long ask, such as a custom title, to two lines', () => {
    const styles = readFileSync(fileURLToPath(new URL('../styles.css', import.meta.url)), 'utf8');
    const askRule = styles.match(/\.workspace-ask\s*\{([^}]*)\}/)?.[1] ?? '';

    expect(askRule).toContain('overflow: hidden');
    expect(askRule).toContain('-webkit-line-clamp: 2');
  });
});
