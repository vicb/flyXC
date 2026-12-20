import { describe, expect, it } from 'vitest';

import { DistanceUnit } from '../logic/units';
import { ChartLines, linearScale, slopeScale } from './chart-y-scale';

describe('linearScale', () => {
  it('maps values linearly from the top', () => {
    expect(linearScale.toFraction(2000, 1000, 2000)).toBe(0);
    expect(linearScale.toFraction(1500, 1000, 2000)).toBe(0.5);
    expect(linearScale.toFraction(1000, 1000, 1000)).toBe(0.5);
  });

  it('draws finite values and leaves gaps elsewhere', () => {
    expect(linearScale.isDrawn(12)).toBe(true);
    expect(linearScale.isDrawn(-3)).toBe(true);
    expect(linearScale.isDrawn(NaN)).toBe(false);
    expect(linearScale.isDrawn(Infinity)).toBe(false);
    expect(linearScale.requiresSeries).toBe(false);
  });

  it('interpolates between finite values', () => {
    expect(linearScale.canInterpolate(-1, 2)).toBe(true);
    expect(linearScale.canInterpolate(1, NaN)).toBe(false);
  });

  it('formats ticks with the unit', () => {
    expect(linearScale.formatTick(1500, DistanceUnit.Meters)).toBe('1500m');
    expect(linearScale.centerTickLabels).toBe(false);
  });
});

describe('slopeScale', () => {
  it('uses a fixed -1.8 to 1.8 axis', () => {
    expect(slopeScale.domain).toEqual([-1.8, 1.8]);
    expect(linearScale.domain).toBeUndefined();
  });

  it('uses a power of the slope with level flight at the center, climbs above, glides below', () => {
    expect(slopeScale.toFraction(Infinity, -1.8, 1.8)).toBeCloseTo(0.5, 5);
    expect(slopeScale.toFraction(-Infinity, -1.8, 1.8)).toBeCloseTo(0.5, 5);
    expect(slopeScale.toFraction(-1.8, -1.8, 1.8)).toBeCloseTo(0, 5);
    expect(slopeScale.toFraction(1.8, -1.8, 1.8)).toBeCloseTo(1, 5);
    // (1 - (1.8 / 10) ** 0.75) / 2
    expect(slopeScale.toFraction(-10, -1.8, 1.8)).toBeCloseTo(0.3618, 3);
    expect(slopeScale.toFraction(10, -1.8, 1.8)).toBeCloseTo(0.6382, 3);
    // Steeper than the edges: on the edges.
    expect(slopeScale.toFraction(1.5, -1.8, 1.8)).toBeCloseTo(1, 5);
  });

  it('draws glide ratios and no glide ratio, and leaves gaps when not flying', () => {
    expect(slopeScale.isDrawn(12)).toBe(true);
    expect(slopeScale.isDrawn(-12)).toBe(true);
    expect(slopeScale.isDrawn(Infinity)).toBe(true);
    expect(slopeScale.isDrawn(NaN)).toBe(false);
    expect(slopeScale.requiresSeries).toBe(true);
  });

  it('only interpolates between finite values of the same sign', () => {
    expect(slopeScale.canInterpolate(5, 10)).toBe(true);
    expect(slopeScale.canInterpolate(5, -10)).toBe(false);
    expect(slopeScale.canInterpolate(5, Infinity)).toBe(false);
  });

  it('has fixed ticks labelled ↑N:1 (climb) or ↓N:1 (glide), level flight labelled ∞', () => {
    expect(slopeScale.ticks(-1.8, 1.8)).toEqual([-2, -3, -5, -10, Infinity, 10, 5, 3, 2]);
    expect(slopeScale.formatTick(Infinity, DistanceUnit.Meters)).toBe('∞');
    expect(slopeScale.formatTick(2, DistanceUnit.Meters)).toBe('↓2:1');
    expect(slopeScale.formatTick(-10, DistanceUnit.Meters)).toBe('↑10:1');
    expect(slopeScale.centerTickLabels).toBe(true);
  });
});

describe('ChartLines', () => {
  it('splits the lines on gaps', () => {
    const lines = new ChartLines();
    lines.add([0, 1]);
    lines.add([1, 2]);
    lines.gap();
    lines.add([3, 4]);
    lines.add([4, 5]);
    expect(lines.finish()).toEqual([
      [
        [0, 1],
        [1, 2],
      ],
      [
        [3, 4],
        [4, 5],
      ],
    ]);
  });

  it('drops single points', () => {
    const lines = new ChartLines();
    lines.add([0, 1]);
    lines.gap();
    expect(lines.finish()).toEqual([]);
  });

  it('completes a single point line with an end point', () => {
    const lines = new ChartLines();
    lines.add([5, 1]);
    lines.completeSinglePoint([5, 2]);
    expect(lines.finish()).toEqual([
      [
        [5, 1],
        [5, 2],
      ],
    ]);
  });
});
