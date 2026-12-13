import { clamp } from '@flyxc/common';
import { isAnyOf } from '@reduxjs/toolkit';

import { selectTimeSec, setTimeSec } from '../app-slice';
import { selectActiveLiveTrack, setCurrentLiveId, setLiveData } from '../live-track-slice';
import { selectActiveTrackId } from '../selectors/active-track';
import { selectChartableTracks, selectChartMaxTimeSec, selectChartMinTimeSec } from '../selectors/chart';
import type { AppStartListening, RootState } from '../store';
import {
  fetchTrack,
  removeTracksByGroupIds,
  selectCurrentTrackId,
  selectIsMultiDay,
  selectTrackEntities,
  selectTrackTotal,
  setCurrentTrackId,
} from '../track-slice';

/**
 * Computes the updated timeline timestamp (`timeSec`) after a track selection, load, or update,
 * or returns `undefined` if `timeSec` does not need to change.
 *
 * @param prevState - Root state prior to the action.
 * @param state - Root state after the action.
 * @returns The target `timeSec` to dispatch, or `undefined` if no update is required.
 */
function computeSyncedTimeSec(prevState: RootState, state: RootState): number | undefined {
  const selectedLive = selectActiveLiveTrack(state);
  const activeIdChanged = selectActiveTrackId(state) !== selectActiveTrackId(prevState);
  const timeSec = selectTimeSec(state);
  let targetTimeSec = timeSec;

  if (selectedLive && selectedLive.timeSec.length > 0) {
    const { minTimeSec, maxTimeSec } = selectedLive;
    // A single-fix segment has `minTimeSec === maxTimeSec`: both branches then select its only fix.
    if (activeIdChanged) {
      if (timeSec < minTimeSec || timeSec > maxTimeSec) {
        targetTimeSec = maxTimeSec;
      }
    } else {
      targetTimeSec = clamp(timeSec, minTimeSec, maxTimeSec);
    }
  } else if (selectChartableTracks(state).length > 0) {
    const minTimeSec = selectChartMinTimeSec(state);
    const maxTimeSec = selectChartMaxTimeSec(state);
    if (activeIdChanged) {
      const prevTrackId = selectCurrentTrackId(prevState);
      const currentTrackId = selectCurrentTrackId(state);
      const trackEntities = selectTrackEntities(state);
      const prevTrack = prevTrackId ? trackEntities[prevTrackId] : undefined;
      const currentTrack = currentTrackId ? trackEntities[currentTrackId] : undefined;

      if (selectIsMultiDay(state) && prevTrack && currentTrack) {
        // If the caller has already set the timestamp within the selected track's range
        // (e.g. clicking directly on the track fix on the map), do not add the track-start delta.
        const isTimePreSet = timeSec >= currentTrack.minTimeSec && timeSec <= currentTrack.maxTimeSec;
        const delta = isTimePreSet ? 0 : currentTrack.minTimeSec - prevTrack.minTimeSec;
        targetTimeSec = clamp(timeSec + delta, minTimeSec, maxTimeSec);
      } else if (timeSec < minTimeSec || timeSec > maxTimeSec) {
        targetTimeSec = currentTrack?.minTimeSec ?? minTimeSec;
      }
    } else {
      targetTimeSec = clamp(timeSec, minTimeSec, maxTimeSec);
    }
  }

  return targetTimeSec !== timeSec ? targetTimeSec : undefined;
}

/**
 * Registers listeners that keep `app.timeSec` synchronized whenever tracks or live tracks
 * are selected, loaded, updated, or removed.
 *
 * When the first recorded tracks are loaded (no recorded track in the store before `fetchTrack.fulfilled`),
 * the first loaded track is selected and `timeSec` is moved to its start. Running after the reducer guarantees
 * that the selected track exists in the store, and checking the original state handles concurrent fetches.
 *
 * @param startListening - The typed `startListening` function from the Redux store.
 */
export function setupTimelineSyncListener(startListening: AppStartListening): void {
  startListening({
    actionCreator: fetchTrack.fulfilled,
    effect: (action, listenerApi) => {
      const firstTrack = action.payload[0];
      if (firstTrack == null || selectTrackTotal(listenerApi.getOriginalState()) > 0) {
        return;
      }
      // Set the time first so that the selection does not trigger a multi-day delta shift.
      listenerApi.dispatch(setTimeSec(firstTrack.minTimeSec));
      listenerApi.dispatch(setCurrentTrackId(firstTrack.id));
    },
  });

  startListening({
    matcher: isAnyOf(setCurrentLiveId, setLiveData, setCurrentTrackId, removeTracksByGroupIds, fetchTrack.fulfilled),
    effect: (_action, listenerApi) => {
      const targetTimeSec = computeSyncedTimeSec(listenerApi.getOriginalState(), listenerApi.getState());
      if (targetTimeSec != null) {
        listenerApi.dispatch(setTimeSec(targetTimeSec));
      }
    },
  });
}
