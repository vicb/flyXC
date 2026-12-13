import type { Track } from '@flyxc/common';
import { withComputedMetrics } from '@flyxc/common';
import { createSelector } from '@reduxjs/toolkit';

import { getUniqueContrastColor } from '../../styles/track';
import { selectActiveLiveTrack, selectSelectedLiveTrack } from '../live-track-slice';
import { selectAllTracks, selectCurrentTrack, selectTrackColors } from '../track-slice';

/**
 * Returns the currently selected track without active-segment slicing or telemetry enrichment.
 *
 * @returns The selected `LiveTrack` or recorded `Track`, or `undefined` if none is selected.
 */
export const selectRawSelectedTrack = createSelector(
  [selectSelectedLiveTrack, selectCurrentTrack],
  (liveTrack, track): Track | undefined => liveTrack ?? track,
);

/**
 * Returns the currently active track (active live track segment if selected, otherwise current recorded track)
 * without triggering derived metrics (`vx`/`vz`) computation.
 *
 * @returns The active Track, or undefined if no track is selected.
 */
export const selectActiveTrackWithoutMetrics = createSelector(
  [selectActiveLiveTrack, selectCurrentTrack],
  (liveTrack, track): Track | undefined => liveTrack ?? track,
);

/**
 * Returns the currently active track (active live track segment if selected, otherwise current recorded track),
 * with speed and vario lazily populated via {@link withComputedMetrics}.
 *
 * @returns The active Track, or undefined if no track is selected.
 */
export const selectActiveTrack = createSelector([selectActiveTrackWithoutMetrics], (active): Track | undefined =>
  active ? withComputedMetrics(active) : undefined,
);

/**
 * Returns the list of tracks currently in focus (either the active live track segment when live tracking
 * is selected, or all loaded recorded tracks), with derived metrics lazily populated via
 * {@link withComputedMetrics}.
 *
 * @returns Array of active Track objects.
 */
export const selectActiveTracks = createSelector(
  [selectActiveLiveTrack, selectAllTracks],
  (liveTrack, tracks): Track[] => (liveTrack ? [withComputedMetrics(liveTrack)] : tracks.map(withComputedMetrics)),
);

/**
 * Returns the identifier of the currently active track without computing segment slices or telemetry.
 *
 * @returns Track ID string, or undefined if no track is active.
 */
export const selectActiveTrackId = createSelector([selectRawSelectedTrack], (track): string | undefined => track?.id);

/**
 * Returns a lookup function resolving the display color for any Track.
 *
 * Live tracks use a deterministic contrast color derived from their ID;
 * recorded tracks use their assigned palette color (falling back to `'black'`).
 *
 * @returns A function `(track: Track) => string`.
 */
export const selectTrackColor = createSelector(
  [selectTrackColors],
  (colors) =>
    (track: Track): string =>
      track.isLive ? getUniqueContrastColor(track.id) : (colors[track.id] ?? 'black'),
);
