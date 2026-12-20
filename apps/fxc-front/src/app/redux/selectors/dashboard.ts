import type { Track } from '@flyxc/common';
import { findIndexes, sampleTrack } from '@flyxc/common';
import { createSelector, lruMemoize } from '@reduxjs/toolkit';

import { computeGlideRatio } from '../../logic/glide-ratio';
import { selectGlideRatioReady, selectTimeSec } from '../app-slice';
import { selectActiveTrack, selectRawSelectedTrack, selectTrackColor } from './active-track';

/**
 * Real-time telemetry data sampled for the active track at the current application timestamp.
 */
export interface ActiveDashboardData {
  /** Whether an active track exists. */
  hasTrack: boolean;
  /** Current flight altitude in meters. */
  alt: number;
  /** Ground altitude at current position in meters (if available). */
  gndAlt?: number;
  /** Vertical speed (vario) in m/s. */
  vz?: number;
  /** Horizontal speed in km/h. */
  vx?: number;
  /** Timestamp of the sample in seconds. */
  timeSec: number;
  /**
   * Averaged glide ratio at the last fix at or before `timeSec` (see `GlideRatioSeries.gr`): positive when gliding,
   * negative when climbing, `Infinity` without a glide ratio, `NaN` when not flying, `undefined` when not computed.
   */
  gr?: number;
  /** Whether the pilot is circling at the last fix at or before `timeSec`, `undefined` when not computed. */
  circling?: boolean;
  /**
   * Climb rate in m/s averaged over the whole current circling (the same value from its start to its end),
   * `undefined` when not circling or when the circling is a single fix.
   */
  circlingClimbRate?: number;
}

/**
 * Whether there is any active track (live or recorded) selected.
 */
export const selectHasActiveTrack = createSelector([selectRawSelectedTrack], (track): boolean => track != null);

/**
 * Returns the name of the pilot for the currently active track.
 *
 * For live tracks, defaults to `'Pilot'` if no name is specified.
 */
export const selectActivePilotName = createSelector([selectRawSelectedTrack], (track): string | undefined => {
  if (track == null) {
    return undefined;
  }
  return track.isLive ? track.name || 'Pilot' : track.name;
});

/**
 * Returns the display color for the currently active track.
 */
export const selectActivePilotColor = createSelector(
  [selectRawSelectedTrack, selectTrackColor],
  (track, getColor): string => (track ? getColor(track) : 'black'),
);

/**
 * Samples telemetry data (altitude, ground altitude, speed, vario) at the current app timestamp
 * for the active track.
 *
 * Uses a single entry cache: the default `weakMapMemoize` would keep one entry per `timeSec` for as long as
 * the track lives (i.e. growing unbounded during playback).
 */
export const selectActiveDashboardData = createSelector(
  [selectActiveTrack, selectTimeSec, selectGlideRatioReady],
  (track, timeSec, glideRatioReady): ActiveDashboardData => {
    if (track == null) {
      return { hasTrack: false, alt: 0, timeSec };
    }
    const fix = sampleTrack(track, timeSec);
    if (fix == null) {
      return { hasTrack: true, alt: 0, timeSec };
    }
    return {
      hasTrack: true,
      alt: fix.alt,
      gndAlt: fix.gndAlt,
      vz: fix.vz,
      vx: fix.vx,
      timeSec,
      ...(glideRatioReady ? sampleGlideRatio(track, timeSec) : {}),
    };
  },
  { memoize: lruMemoize },
);

/**
 * Returns the averaged glide ratio, the circling state and the circling climb rate of the last fix at or before
 * `timeSec`.
 */
function sampleGlideRatio(
  track: Track,
  timeSec: number,
): Pick<ActiveDashboardData, 'gr' | 'circling' | 'circlingClimbRate'> {
  const series = computeGlideRatio(track);
  if (series == null || track.timeSec.length === 0) {
    return {};
  }
  const index = findIndexes(track.timeSec, timeSec).beforeIndex;
  const circling = series.circling[index];
  return {
    gr: series.gr[index],
    circling,
    circlingClimbRate: circling ? circlingClimbRate(track, series.circling, index) : undefined,
  };
}

/**
 * Returns the climb rate in m/s averaged over the whole circling that includes the fix `index`, from its first to its
 * last fix, `undefined` when the circling is a single fix.
 */
function circlingClimbRate(track: Track, circling: boolean[], index: number): number | undefined {
  let start = index;
  while (start > 0 && circling[start - 1]) {
    start--;
  }
  let end = index;
  while (end + 1 < circling.length && circling[end + 1]) {
    end++;
  }
  const durationSec = track.timeSec[end] - track.timeSec[start];
  return durationSec > 0 ? (track.alt[end] - track.alt[start]) / durationSec : undefined;
}
