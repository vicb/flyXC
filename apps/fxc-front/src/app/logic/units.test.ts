import { describe, expect, it } from 'vitest';

import { formatGlideRatio } from './units';

describe('formatGlideRatio', () => {
  it('uses an arrow instead of the sign', () => {
    expect(formatGlideRatio(12.44, 1)).toBe('↓12.4:1');
    expect(formatGlideRatio(-8, 1)).toBe('↑8.0:1');
    expect(formatGlideRatio(5)).toBe('↓5:1');
  });

  it('formats no glide ratio as ∞', () => {
    expect(formatGlideRatio(Infinity, 1)).toBe('∞');
    expect(formatGlideRatio(-Infinity)).toBe('∞');
  });
});
