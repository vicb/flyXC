import type { Track } from '@flyxc/common';
import { createSelector } from '@reduxjs/toolkit';

import type { ChartTrack } from '../../components/chart-types';
import { getChartMaxTimeSec, getChartMaxY, getChartMinTimeSec, getChartMinY } from '../../components/chart-types';
import { computeGlideRatio } from '../../logic/glide-ratio';
import { ChartYAxis, selectChartYAxis, selectGlideRatioReady } from '../app-slice';
import { selectOffsetSeconds } from '../track-slice';
import { selectActiveTracks, selectTrackColor } from './active-track';

/**
 * Whether a track has sufficient fixes and altitude data to be displayed on the elevation chart.
 *
 * @param track - The track to evaluate.
 * @returns True if the track has at least 2 timestamp fixes and 2 altitude points, false otherwise.
 */
export function isTrackChartable<T extends Track>(track?: T | null): track is T {
  return track != null && track.timeSec.length >= 2 && track.alt.length >= 2;
}

/**
 * Returns only the active tracks that are chartable (at least 2 fixes and 2 altitude points).
 */
export const selectChartableTracks = createSelector([selectActiveTracks], (tracks): Track[] =>
  tracks.filter(isTrackChartable),
);

/**
 * Whether the chart displays the glide ratio and its wasm is loaded.
 */
const selectShowGlideRatio = createSelector(
  [selectChartYAxis, selectGlideRatioReady],
  (yAxis, ready): boolean => yAxis === ChartYAxis.GlideRatio && ready,
);

/**
 * Returns the tracks to be displayed on the elevation chart.
 *
 * Works uniformly across live and recorded tracks using `selectChartableTracks`.
 * The glide ratio series (`gr`) is added only in glide ratio mode once the wasm is loaded.
 */
export const selectChartTracks = createSelector(
  [selectChartableTracks, selectTrackColor, selectOffsetSeconds, selectShowGlideRatio],
  (tracks, getColor, offsets, showGlideRatio): ChartTrack[] =>
    tracks.map((t) => {
      const glideRatio = showGlideRatio ? computeGlideRatio(t) : undefined;
      return {
        ...t,
        color: getColor(t),
        offsetSeconds: t.isLive ? 0 : (offsets[t.id] ?? 0),
        ...(glideRatio && { gr: glideRatio.gr }),
      };
    }),
);

/**
 * Whether any track (recorded or live) is available to display on the elevation chart.
 */
export const selectHasChartTrack = createSelector([selectChartableTracks], (tracks): boolean => tracks.length > 0);

/**
 * Returns the minimum timestamp in seconds for the elevation chart X axis.
 */
export const selectChartMinTimeSec = createSelector([selectChartTracks], getChartMinTimeSec);

/**
 * Returns the maximum timestamp in seconds for the elevation chart X axis.
 */
export const selectChartMaxTimeSec = createSelector([selectChartTracks], getChartMaxTimeSec);

/**
 * Returns the minimum Y value for the current chart mode.
 */
export const selectChartMinY = createSelector([selectChartableTracks, selectChartYAxis], getChartMinY);

/**
 * Returns the maximum Y value for the current chart mode.
 */
export const selectChartMaxY = createSelector([selectChartableTracks, selectChartYAxis], getChartMaxY);
