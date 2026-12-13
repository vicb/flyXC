import type { LatLon, Track } from '@flyxc/common';
import {
  addAirspaces,
  addGroundAltitude,
  createTrackId,
  extractGroupId,
  metaGroupsToTracks,
  protos,
} from '@flyxc/common';
import type { EntityState, PayloadAction } from '@reduxjs/toolkit';
import { createAction, createAsyncThunk, createEntityAdapter, createSelector, createSlice } from '@reduxjs/toolkit';

import { addUrlParamValue, ParamNames } from '../logic/history';
import * as msg from '../logic/messages';
import { getUniqueColor } from '../styles/track';
import type { Response } from '../workers/track';
import TrackWorker from '../workers/track?worker';
import { setEnabled, setRoute } from './planner-slice';
import type { AppDispatch, AppThunk, RootState } from './store';

const trackAdapter = createEntityAdapter<Track>({
  sortComparer: (a, b) => a.timeSec[0] - b.timeSec[0],
});

export type TrackState = {
  currentTrackId?: string;
  fetching: boolean;
  tracks: EntityState<Track, string>;
  displayLabels: boolean;
  // Whether to move the map to see the pilot.
  lockOnPilot: boolean;
  // Domain of the loaded tracks
  domain: string;
  // Whether we are done loading tracks
  loaded: boolean;
};

const initialState: TrackState = {
  currentTrackId: undefined,
  fetching: false,
  tracks: trackAdapter.getInitialState(),
  displayLabels: false,
  lockOnPilot: localStorage.getItem('track.lock-pilot') !== 'false',
  domain: '',
  loaded: false,
};

// Lazily created worker for client side track processing.
let trackWorker: Worker | undefined;

function getTrackWorker(dispatch: AppDispatch): Worker {
  if (!trackWorker) {
    trackWorker = new TrackWorker();
    trackWorker.onmessage = (msg: MessageEvent<Response>) => {
      dispatch(trackSlice.actions.patchTrack(msg.data));
    };
  }
  return trackWorker;
}

type FetchTrackParams = {
  url: string;
  options?: RequestInit;
};

// Fetches a track group and an optional route.
//
// Triggers the track worker for spike filtering, heading, and camera lookAt computation.
// The first track is selected by the timeline-sync listener once the tracks are in the store.
//
// Returns the tracks.
export const fetchTrack = createAsyncThunk('track/fetch', async (params: FetchTrackParams, api) => {
  const response = await fetch(params.url, params.options);
  const metaTracksAndRoute = await response.arrayBuffer();
  const { metaTrackGroups, route } = protos.MetaTrackGroupsAndRoute.fromBinary(new Uint8Array(metaTracksAndRoute));
  const tracks = metaGroupsToTracks(metaTrackGroups);

  for (const group of metaTrackGroups) {
    if (group.domain != null && group.domain != '') {
      api.dispatch(setTrackDomain(group.domain));
      break;
    }
  }

  if (route && route.alt.length > 0) {
    const coords = [];
    for (let i = 0; i < route.alt.length; i++) {
      coords.push(new google.maps.LatLng(route.lat[i], route.lon[i]));
    }
    api.dispatch(setRoute(google.maps.geometry.encoding.encodePath(coords)));
    api.dispatch(setEnabled(true));
  }

  for (const track of tracks) {
    const groupId = extractGroupId(track.id);
    addUrlParamValue(ParamNames.groupId, String(groupId));
    // Trigger the worker post-processing (pass only the Request fields).
    getTrackWorker(api.dispatch as AppDispatch).postMessage({
      id: track.id,
      lat: track.lat,
      lon: track.lon,
      alt: track.alt,
      timeSec: track.timeSec,
    });
  }
  return tracks;
});

const trackSlice = createSlice({
  name: 'track',
  initialState,
  reducers: {
    setDisplayLabels: (state, action: PayloadAction<boolean>) => {
      state.displayLabels = action.payload;
    },
    setLockOnPilot: (state, action: PayloadAction<boolean>) => {
      state.lockOnPilot = action.payload;
    },
    removeTracksByGroupIds: (state, action: PayloadAction<number[]>) => {
      const groupIds = new Set(action.payload);
      const trackIds = state.tracks.ids.filter((id) => groupIds.has(extractGroupId(String(id))));
      trackAdapter.removeMany(state.tracks, trackIds);
      if (state.tracks.ids.length == 0) {
        state.currentTrackId = undefined;
      } else if (state.currentTrackId != null) {
        if (state.tracks.ids.indexOf(state.currentTrackId) == -1) {
          state.currentTrackId = String(state.tracks.ids[0]);
        }
      }
    },
    setCurrentTrackId: (state, action: PayloadAction<string | undefined>) => {
      state.currentTrackId = action.payload;
    },
    setTrackLoaded: (state, action: PayloadAction<boolean>) => {
      state.loaded = action.payload;
    },
    setTrackDomain: (state, action: PayloadAction<string>) => {
      state.domain = action.payload;
    },
    patchTrack: (state, action: PayloadAction<Partial<Track> & Pick<Track, 'id'>>) => {
      const update = action.payload;
      trackAdapter.updateOne(state.tracks, {
        id: update.id,
        changes: update,
      });
    },
    applyServerMetadata: (state, action: PayloadAction<protos.MetaTrackGroup[]>) => {
      for (const metaGroup of action.payload) {
        const groupId = metaGroup.id;
        if (metaGroup.groundAltitudeGroupBin) {
          const gndAltitudes = protos.GroundAltitudeGroup.fromBinary(metaGroup.groundAltitudeGroupBin).groundAltitudes;
          gndAltitudes.forEach((gndAlt, index) => {
            const track = state.tracks.entities[createTrackId(groupId, index)];
            if (track != null) {
              addGroundAltitude(track, gndAlt);
            }
          });
        }
        if (metaGroup.airspacesGroupBin) {
          const airspaces = protos.AirspacesGroup.fromBinary(metaGroup.airspacesGroupBin).airspaces;
          airspaces.forEach((asp, index) => {
            const track = state.tracks.entities[createTrackId(groupId, index)];
            if (track != null) {
              addAirspaces(track, asp);
            }
          });
        }
      }
    },
  },
  extraReducers: (builder) => {
    // Automatically clear recorded track selection when a live track is selected,
    // enforcing store-level mutual exclusion between recorded and live tracks.
    builder
      .addCase(createAction<string | undefined>('liveTrack/setCurrentLiveId'), (state, action) => {
        if (action.payload != null) {
          state.currentTrackId = undefined;
        }
      })
      .addCase(fetchTrack.pending, (state) => {
        state.fetching = true;
      })
      .addCase(fetchTrack.fulfilled, (state, action: PayloadAction<Track[]>) => {
        state.fetching = false;
        trackAdapter.addMany(state.tracks, action);

        const groupIds = new Set<number>();
        for (const track of action.payload) {
          groupIds.add(extractGroupId(track.id));
        }
        // Only emit the message after the reducer is done to avoid reentrancy.
        Promise.resolve().then(() => msg.trackGroupsAdded.emit(Array.from(groupIds)));
      })
      .addCase(fetchTrack.rejected, (state) => {
        state.fetching = false;
      });
  },
  selectors: {
    selectCurrentTrackId: (state) => state.currentTrackId,
    selectFetching: (state) => state.fetching,
    selectDisplayLabels: (state) => state.displayLabels,
    selectLockOnPilot: (state) => state.lockOnPilot,
    selectDomain: (state) => state.domain,
    selectLoaded: (state) => state.loaded,
  },
});

export const reducer = trackSlice.reducer;
export const {
  applyServerMetadata,
  removeTracksByGroupIds,
  setCurrentTrackId,
  setDisplayLabels,
  setLockOnPilot,
  setTrackDomain,
  setTrackLoaded,
} = trackSlice.actions;

export const {
  selectCurrentTrackId,
  selectFetching,
  selectDisplayLabels,
  selectLockOnPilot,
  selectDomain,
  selectLoaded,
} = trackSlice.selectors;

/**
 * Selects the next recorded track in the list.
 *
 * If no recorded track is currently selected, selects the first track.
 * Dispatches setCurrentTrackId only if there is at least one recorded track,
 * which clears any live track selection. If no recorded tracks exist,
 * does not dispatch or change selection.
 */
export const selectNextTrack = (): AppThunk => (dispatch, getState) => {
  const state = getState().track;
  if (state.tracks.ids.length > 0) {
    if (state.currentTrackId == null) {
      dispatch(setCurrentTrackId(String(state.tracks.ids[0])));
    } else {
      const index = state.tracks.ids.indexOf(state.currentTrackId);
      dispatch(setCurrentTrackId(String(state.tracks.ids[(index + 1) % state.tracks.ids.length])));
    }
  }
};

export const trackAdapterSelector = trackAdapter.getSelectors((state: RootState) => state.track.tracks);
export const {
  selectIds: selectTrackIds,
  selectEntities: selectTrackEntities,
  selectAll: selectAllTracks,
  selectTotal: selectTrackTotal,
  selectById: selectTrackById,
} = trackAdapterSelector;

/**
 * Selects the currently selected Track object, or undefined if none is selected.
 */
export const selectCurrentTrack = createSelector(
  [selectCurrentTrackId, selectTrackEntities],
  (trackId, entities): Track | undefined => (trackId && entities ? entities[trackId] : undefined),
);

/**
 * Returns a Set of group IDs present across all loaded tracks.
 */
export const selectGroupIds = createSelector(
  [selectTrackIds],
  (ids): Set<number> => new Set(ids.map((trackId) => extractGroupId(String(trackId)))),
);

/**
 * True if loaded tracks' start times are more than 12h apart.
 */
export const selectIsMultiDay = createSelector([selectAllTracks], (tracks): boolean => {
  if (tracks.length === 0) {
    return false;
  }
  let minStart = Infinity;
  let maxStart = -Infinity;
  for (const t of tracks) {
    if (t.minTimeSec < minStart) minStart = t.minTimeSec;
    if (t.minTimeSec > maxStart) maxStart = t.minTimeSec;
  }
  return maxStart - minStart > 12 * 3600;
});

/**
 * Offsets to subtract from each track timestamp to normalize multi-day tracks to the start of the current track.
 */
export const selectOffsetSeconds = createSelector(
  [selectAllTracks, selectCurrentTrack, selectIsMultiDay],
  (tracks, currentTrack, isMultiDay): { [id: string]: number } => {
    const offsets: { [id: string]: number } = {};
    if (tracks.length > 0) {
      const referenceTrack = currentTrack ?? tracks[0];
      const start = referenceTrack.minTimeSec;
      for (const track of tracks) {
        offsets[track.id] = isMultiDay ? track.minTimeSec - start : 0;
      }
    }
    return offsets;
  },
);

export const selectMaxAlt = createSelector([selectAllTracks], (tracks): number => {
  if (tracks.length === 0) {
    return 0;
  }
  let max = -Infinity;
  for (const t of tracks) {
    if (t.maxAlt > max) {
      max = t.maxAlt;
    }
  }
  return max;
});

/**
 * Returns the geographical bounding box of all loaded tracks, or null if no tracks are loaded.
 */
export const selectTracksExtent = createSelector([selectAllTracks], (tracks): { ne: LatLon; sw: LatLon } | null => {
  if (tracks.length === 0) {
    return null;
  }
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  for (const t of tracks) {
    if (t.minLat < minLat) minLat = t.minLat;
    if (t.minLon < minLon) minLon = t.minLon;
    if (t.maxLat > maxLat) maxLat = t.maxLat;
    if (t.maxLon > maxLon) maxLon = t.maxLon;
  }
  return {
    ne: { lat: maxLat, lon: maxLon },
    sw: { lat: minLat, lon: minLon },
  };
});

/**
 * Maps each track ID to a distinct display color.
 */
export const selectTrackColors = createSelector([selectTrackIds], (ids): { [id: string]: string } => {
  const colors: { [id: string]: string } = {};
  ids.forEach((id, i) => {
    colors[id] = getUniqueColor(String(i), 1);
  });
  return colors;
});
