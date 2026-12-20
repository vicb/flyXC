import { describe, expect, it } from 'vitest';

import { createMockTrack } from '../redux/selectors/test-helpers';
import { ChartYAxis, getChartMaxY, getChartMinY } from './chart-types';

describe('chart-types bounds', () => {
  it('uses the fixed glide ratio axis', () => {
    const track = createMockTrack('a', [1, 2, 3], [1000, 1100, 900]);
    expect(getChartMinY([track], ChartYAxis.GlideRatio)).toBe(-1.8);
    expect(getChartMaxY([track], ChartYAxis.GlideRatio)).toBe(1.8);
    expect(getChartMinY([], ChartYAxis.GlideRatio)).toBe(-1.8);
  });

  it('derives the bounds of each mode from the tracks', () => {
    const track = createMockTrack('a', [1, 2, 3], [1000, 1100, 900]);
    expect(getChartMinY([track], ChartYAxis.Altitude)).toBe(900);
    expect(getChartMaxY([track], ChartYAxis.Altitude)).toBe(1100);
    expect(getChartMaxY([track], ChartYAxis.Speed)).toBe(10);
    expect(getChartMinY([track], ChartYAxis.Vario)).toBe(1);
  });
});
