import { sampleTrack } from '@flyxc/common';
import { createSelector, lruMemoize } from '@reduxjs/toolkit';

import { selectTimeSec } from '../app-slice';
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
  [selectActiveTrack, selectTimeSec],
  (track, timeSec): ActiveDashboardData => {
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
    };
  },
  { memoize: lruMemoize },
);
