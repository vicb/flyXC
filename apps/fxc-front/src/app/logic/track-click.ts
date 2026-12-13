import type { Track } from '@flyxc/common';
import { findClosestFix, getActiveTrackSegment } from '@flyxc/common';

import { setTimeSec } from '../redux/app-slice';
import {
  selectActiveLiveTrack,
  selectCurrentLiveId,
  selectLiveTrackById,
  setCurrentLiveId,
} from '../redux/live-track-slice';
import type { AppDispatch, RootState } from '../redux/store';
import { selectAllTracks, setCurrentTrackId } from '../redux/track-slice';

/**
 * Scrubs the timeline to the closest fix within 10 km across `tracks` and selects that track.
 *
 * Dispatches `setTimeSec` before `setCurrentTrackId` / `setCurrentLiveId` so the timeline-sync listener
 * sees `timeSec` already inside the selected track's range and skips multi-day delta shifting.
 *
 * @param dispatch - Redux dispatch function.
 * @param tracks - Candidate recorded or live tracks to search.
 * @param lat - Clicked latitude in decimal degrees.
 * @param lon - Clicked longitude in decimal degrees.
 * @returns `true` if a fix within 10 km was found and dispatched, `false` otherwise.
 */
export function scrubToClosestTrackFix(dispatch: AppDispatch, tracks: Track[], lat: number, lon: number): boolean {
  const found = findClosestFix(tracks, lat, lon);
  if (found == null) {
    return false;
  }
  dispatch(setTimeSec(found.timeSec));
  dispatch(found.track.isLive ? setCurrentLiveId(found.track.id) : setCurrentTrackId(found.track.id));
  return true;
}

/**
 * Handles a map click uniformly across all recorded tracks and the active live track segment.
 *
 * If a fix within 10 km is found, scrubs to that fix and selects its track.
 * Otherwise, if a live track is currently selected, clears the live track selection.
 *
 * @param dispatch - Redux dispatch function.
 * @param state - Current Redux root state.
 * @param lat - Clicked latitude in decimal degrees.
 * @param lon - Clicked longitude in decimal degrees.
 */
export function handleMapClick(dispatch: AppDispatch, state: RootState, lat: number, lon: number): void {
  const activeLive = selectActiveLiveTrack(state);
  const tracks = selectAllTracks(state);
  const searchTracks = activeLive ? [...tracks, activeLive] : tracks;
  if (scrubToClosestTrackFix(dispatch, searchTracks, lat, lon)) {
    return;
  }
  if (selectCurrentLiveId(state) != null) {
    dispatch(setCurrentLiveId(undefined));
  }
}

/**
 * Selects a live track when its polyline is clicked, scrubbing to the clicked fix if coordinates
 * are provided and fall within 10 km of its active segment, or falling back to plain selection.
 *
 * @param dispatch - Redux dispatch function.
 * @param state - Current Redux root state.
 * @param liveTrackId - Identifier of the clicked live track.
 * @param lat - Optional clicked latitude in decimal degrees.
 * @param lon - Optional clicked longitude in decimal degrees.
 */
export function selectLiveTrackAt(
  dispatch: AppDispatch,
  state: RootState,
  liveTrackId: string,
  lat?: number,
  lon?: number,
): void {
  const track = selectLiveTrackById(state, liveTrackId);
  if (
    track &&
    lat != null &&
    lon != null &&
    scrubToClosestTrackFix(dispatch, [getActiveTrackSegment(track)], lat, lon)
  ) {
    return;
  }
  dispatch(setCurrentLiveId(liveTrackId));
}
