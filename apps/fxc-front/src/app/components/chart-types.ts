import type { Track } from '@flyxc/common';

import { GLIDE_RATIO_DOMAIN } from './chart-y-scale';

/**
 * Metrics that can be displayed on the chart's primary Y-axis.
 */
export const ChartYAxis = {
  /** Altitude profile (in meters, formatted according to user preferences). */
  Altitude: 0,
  /** Horizontal ground speed profile. */
  Speed: 1,
  /** Vertical speed (variometer) profile. */
  Vario: 2,
  /** Glide ratio profile (computed by the lazily loaded glide ratio wasm). */
  GlideRatio: 3,
} as const;

/** Y-axis mode type for `<chart-element>`. */
export type ChartYAxis = (typeof ChartYAxis)[keyof typeof ChartYAxis];

/**
 * Generic track representation rendered by `<chart-element>`.
 *
 * Extends the unified {@link Track} with display color and multi-day time offset.
 */
export type ChartTrack = Track & {
  /** Visual color used to render the track line. */
  color?: string;
  /** Time offset in seconds applied when synchronizing multiple tracks. */
  offsetSeconds?: number;
  /** Glide ratio per fix (see `GlideRatioSeries.gr`), present in glide ratio mode once the wasm is loaded. */
  gr?: number[];
};

/**
 * Returns the minimum Y value across `tracks` for the given chart mode.
 *
 * The glide ratio axis is fixed (`GLIDE_RATIO_DOMAIN`). Otherwise uses the precomputed track bounds (speed/vario
 * bounds are present once metrics are computed). The terrain (`minGndAlt`) is only included for a single track in altitude mode, the only case where
 * `<chart-element>` draws it.
 *
 * @param tracks - Tracks displayed on the chart.
 * @param yAxis - Chart Y-axis mode.
 * @returns Minimum Y value (`0` when there are no tracks).
 */
export function getChartMinY(tracks: readonly Track[], yAxis: ChartYAxis): number {
  if (yAxis === ChartYAxis.GlideRatio) {
    return GLIDE_RATIO_DOMAIN[0];
  }
  if (tracks.length === 0) {
    return 0;
  }
  const includeGnd = tracks.length === 1;
  let min = Infinity;
  for (const t of tracks) {
    let val: number;
    switch (yAxis) {
      case ChartYAxis.Speed:
        val = t.minVx ?? 0;
        break;
      case ChartYAxis.Vario:
        val = t.minVz ?? 0;
        break;
      default:
        val = includeGnd && t.minGndAlt != null && t.minGndAlt < t.minAlt ? t.minGndAlt : t.minAlt;
    }
    if (val < min) min = val;
  }
  return min;
}

/**
 * Returns the maximum Y value across `tracks` for the given chart mode.
 *
 * The glide ratio axis is fixed (`GLIDE_RATIO_DOMAIN`).
 *
 * @param tracks - Tracks displayed on the chart.
 * @param yAxis - Chart Y-axis mode.
 * @returns Maximum Y value (`1` when there are no tracks).
 */
export function getChartMaxY(tracks: readonly Track[], yAxis: ChartYAxis): number {
  if (yAxis === ChartYAxis.GlideRatio) {
    return GLIDE_RATIO_DOMAIN[1];
  }
  if (tracks.length === 0) {
    return 1;
  }
  let max = -Infinity;
  for (const t of tracks) {
    let val: number;
    switch (yAxis) {
      case ChartYAxis.Speed:
        val = t.maxVx ?? 1;
        break;
      case ChartYAxis.Vario:
        val = t.maxVz ?? 1;
        break;
      default:
        val = t.maxAlt;
    }
    if (val > max) max = val;
  }
  return max;
}

/**
 * Returns the earliest offset-adjusted start time across `tracks`.
 *
 * @param tracks - Tracks displayed on the chart.
 * @returns Minimum timestamp in seconds (`0` when there are no tracks).
 */
export function getChartMinTimeSec(tracks: readonly ChartTrack[]): number {
  if (tracks.length === 0) {
    return 0;
  }
  let min = Infinity;
  for (const t of tracks) {
    const start = t.minTimeSec - (t.offsetSeconds ?? 0);
    if (start < min) min = start;
  }
  return min;
}

/**
 * Returns the latest offset-adjusted end time across `tracks`.
 *
 * @param tracks - Tracks displayed on the chart.
 * @returns Maximum timestamp in seconds (`1` when there are no tracks).
 */
export function getChartMaxTimeSec(tracks: readonly ChartTrack[]): number {
  if (tracks.length === 0) {
    return 1;
  }
  let max = -Infinity;
  for (const t of tracks) {
    const end = t.maxTimeSec - (t.offsetSeconds ?? 0);
    if (end > max) max = end;
  }
  return max;
}
