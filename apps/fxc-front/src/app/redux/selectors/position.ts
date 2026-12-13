import type { LatLonAlt, Track, TrackFixes } from '@flyxc/common';
import { sampleTrackLatLonAlt } from '@flyxc/common';
import { createSelector } from '@reduxjs/toolkit';

import { selectActiveTrackWithoutMetrics } from './active-track';

const toLookAtFixes = (track?: Track): TrackFixes | undefined =>
  track && track.lookAtLat && track.lookAtLon
    ? { timeSec: track.timeSec, lat: track.lookAtLat, lon: track.lookAtLon, alt: track.alt }
    : track;

/**
 * Returns a sampling function that computes the latitude, longitude, and altitude of the active track
 * at a given timestamp without triggering telemetry computation.
 *
 * @returns A function `(timeSec) => LatLonAlt | undefined`.
 */
export const selectTrackLatLonAlt = createSelector(
  [selectActiveTrackWithoutMetrics],
  (activeTrack) =>
    (timeSec: number): LatLonAlt | undefined =>
      activeTrack ? sampleTrackLatLonAlt(activeTrack, timeSec) : undefined,
);

/**
 * Returns a function that computes the 3D camera lookAt coordinates at a given timestamp for the active track
 * (falling back to {@link sampleTrackLatLonAlt} when filtered `lookAtLat`/`lookAtLon` are absent, such as on live tracks)
 * without triggering telemetry computation.
 *
 * @returns A function `(timeSec) => LatLonAlt | undefined`.
 */
export const selectLookAtLatLonAlt = createSelector([selectActiveTrackWithoutMetrics], (activeTrack) => {
  const fixes = toLookAtFixes(activeTrack);
  return (timeSec: number): LatLonAlt | undefined => (fixes ? sampleTrackLatLonAlt(fixes, timeSec) : undefined);
});
