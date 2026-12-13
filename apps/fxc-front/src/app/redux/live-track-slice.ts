import type { LatLonAlt, LiveTrack } from '@flyxc/common';
import {
  getActiveTrackSegment,
  getLastMessage,
  isEmergencyTrack,
  isGroundAltitudeValid,
  LiveTrackDurationSec,
} from '@flyxc/common';
import type { EntityState, PayloadAction } from '@reduxjs/toolkit';
import { createAction, createAsyncThunk, createEntityAdapter, createSelector, createSlice } from '@reduxjs/toolkit';

import { isMobile } from '../logic/browser';
import { getFetchParameters } from '../logic/live-track';
import type { Response } from '../workers/live-track';
import LiveTrackWorker from '../workers/live-track?worker';
import type { RootState } from './store';

// Refresh live tracks every.
const REFRESH_INTERVAL_SEC = isMobile() ? 2 * 60 : 60;
/** Local storage key for the return URL (must be kept in sync with device-form.ts). */
export const RETURN_URL_KEY = 'url.tracking.return';

const liveTrackAdapter = createEntityAdapter<LiveTrack>();

export const liveTrackSelectors = liveTrackAdapter.getSelectors((state: RootState) => state.liveTrack.tracks);
export const {
  selectIds: selectLiveTrackIds,
  selectEntities: selectLiveTrackEntities,
  selectAll: selectAllLiveTracks,
  selectTotal: selectLiveTrackTotal,
  selectById: selectLiveTrackById,
} = liveTrackSelectors;

export type LiveTrackState = {
  tracks: EntityState<LiveTrack, string>;
  // Fetch timestamp of the current data.
  fetchMillis: number;
  geojson: any;
  currentLiveId?: string;
  displayLabels: boolean;
  // Whether the map should be centered on the current location.
  // Only used when the live modal is opened.
  centerOnLocation: boolean;
  historySec: number;
};

const initialState: LiveTrackState = {
  fetchMillis: 0,
  tracks: liveTrackAdapter.getInitialState(),
  geojson: { type: 'FeatureCollection', features: [] },
  displayLabels: true,
  centerOnLocation: false,
  historySec: LiveTrackDurationSec.H12,
};

let refreshTimer: NodeJS.Timeout | number | undefined;

const liveTrackSlice = createSlice({
  name: 'liveTrack',
  initialState,
  reducers: {
    setCenterOnLocation: (state, action: PayloadAction<boolean>) => {
      state.centerOnLocation = action.payload;
    },
    setDisplayLabels: (state, action: PayloadAction<boolean>) => {
      state.displayLabels = action.payload;
    },
    setLiveData: (state, action: PayloadAction<Response>) => {
      liveTrackAdapter.setAll(state.tracks, action.payload.tracks);
      state.geojson = action.payload.geojson;
    },
    setFetchMillis: (state, action: PayloadAction<number>) => {
      state.fetchMillis = action.payload;
    },
    startRefreshTimer: () => {
      if (!refreshTimer && appStore) {
        refreshTimer = setInterval(() => appStore?.dispatch(updateTrackers() as any), REFRESH_INTERVAL_SEC * 1000);
      }
    },
    stopRefreshTimer: () => {
      if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = undefined;
      }
    },
    setReturnUrl: (_state, _action: PayloadAction<string>) => {
      // Intentionally empty: side-effect is handled by the storage-sync listener middleware.
    },
    setCurrentLiveId: (state, action: PayloadAction<string | undefined>) => {
      state.currentLiveId = action.payload;
    },
    setHistorySec: (state, action: PayloadAction<number>) => {
      state.historySec = action.payload;
    },
  },
  selectors: {
    selectCurrentLiveId: (state) => state.currentLiveId,
    selectDisplayLabels: (state) => state.displayLabels,
    selectCenterOnLocation: (state) => state.centerOnLocation,
    selectHistorySec: (state) => state.historySec,
    selectFetchMillis: (state) => state.fetchMillis,
    selectGeojson: (state) => state.geojson,
  },
  extraReducers: (builder) => {
    // Automatically clear live track selection when a recorded track is selected,
    // enforcing store-level mutual exclusion between recorded and live tracks.
    builder.addCase(createAction<string | undefined>('track/setCurrentTrackId'), (state, action) => {
      if (action.payload != null) {
        state.currentLiveId = undefined;
      }
    });
  },
});

let appStore: { dispatch: (action: any) => void } | undefined;
let trackWorker: Worker | undefined;

/**
 * Initializes live tracking, setting up the background worker for track processing
 * and visibility change listeners.
 *
 * @param store - The Redux store or dispatch provider.
 */
export function initLiveTracking(store: { dispatch: (action: any) => void }): void {
  appStore = store;
  if (typeof Worker !== 'undefined') {
    if (!trackWorker) {
      trackWorker = new LiveTrackWorker();
    }
    trackWorker.onmessage = (msg: MessageEvent<Response>) => {
      store.dispatch(liveTrackSlice.actions.setLiveData(msg.data));
    };
    handleVisibility();
    document.addEventListener('visibilitychange', () => handleVisibility());
  }
}

/**
 * Async thunk to fetch live tracking updates from the API server and pass them
 * to the web worker for decoding and GeoJSON feature generation.
 */
export const updateTrackers = createAsyncThunk('liveTrack/fetch', async (_: undefined, api) => {
  try {
    const state = (api.getState() as RootState).liveTrack;
    const nowMs = Date.now();
    const lastFetchAgeSec = (nowMs - state.fetchMillis) / 1000;
    const { buckets, isIncremental } = getFetchParameters(lastFetchAgeSec, state.historySec);
    const responses = await Promise.all(
      buckets.map((bucket) => fetch(`${import.meta.env.VITE_API_SERVER}/api/live/tracks.pbf?bucket=${bucket}`)),
    );
    if (responses.every((res) => res.status === 200)) {
      const buffers = await Promise.all(responses.map((res) => res.arrayBuffer()));
      trackWorker?.postMessage(
        {
          buffers,
          historySec: state.historySec,
          isIncremental,
        },
        buffers,
      );
      api.dispatch(liveTrackSlice.actions.setFetchMillis(nowMs));
    } else {
      responses.forEach((res) => res.body?.cancel?.());
    }
  } catch (e) {
    console.error(e);
  }
});

/**
 * Starts or stops live tracking updates according to document visibility.
 *
 * Pauses periodic polling when the tab is hidden to save bandwidth and battery.
 *
 * @param store - Optional Redux store reference.
 */
export function handleVisibility(store?: { dispatch: (action: any) => void }): void {
  if (store) {
    appStore = store;
  }
  if (!appStore) {
    return;
  }
  const visible = document.visibilityState == 'visible';
  if (visible) {
    appStore.dispatch(updateTrackers() as any);
    appStore.dispatch(liveTrackSlice.actions.startRefreshTimer());
  } else {
    appStore.dispatch(liveTrackSlice.actions.stopRefreshTimer());
  }
}

export const reducer = liveTrackSlice.reducer;
export const {
  setReturnUrl,
  setCurrentLiveId,
  setDisplayLabels,
  setCenterOnLocation,
  setFetchMillis,
  setHistorySec,
  setLiveData,
} = liveTrackSlice.actions;

export const {
  selectCurrentLiveId,
  selectDisplayLabels,
  selectCenterOnLocation,
  selectHistorySec,
  selectFetchMillis,
  selectGeojson,
} = liveTrackSlice.selectors;

export type LivePilot = {
  id: string;
  name: string;
  position: LatLonAlt;
  gndAlt?: number;
  speed?: number;
  timeSec: number;
  // Last message along the track.
  message?: {
    text: string;
    timeSec: number;
  };
  // Whether there is an emergency.
  isEmergency: boolean;
};

export const getLivePilots = createSelector(liveTrackSelectors.selectAll, (tracks): LivePilot[] => {
  const pilots: LivePilot[] = [];
  for (const track of tracks) {
    const lastIndex = track.timeSec.length - 1;
    if (lastIndex < 0) {
      continue;
    }
    const rawGnd = track.gndAlt?.[lastIndex];
    const extra = track.extra[lastIndex];
    pilots.push({
      id: track.id,
      name: track.name,
      position: {
        lat: track.lat[lastIndex],
        lon: track.lon[lastIndex],
        alt: track.alt[lastIndex],
      },
      gndAlt: isGroundAltitudeValid(rawGnd) ? rawGnd : undefined,
      speed: extra?.speed,
      timeSec: track.timeSec[lastIndex],
      isEmergency: isEmergencyTrack(track),
      message: getLastMessage(track),
    });
  }
  return pilots;
});

/**
 * Selects the full selected `LiveTrack` entity based on `currentLiveId` (before active-segment slicing).
 *
 * @returns The selected `LiveTrack`, or `undefined` if none is selected.
 */
export const selectSelectedLiveTrack = createSelector(
  [selectCurrentLiveId, selectLiveTrackEntities],
  (id, entities): LiveTrack | undefined => (id && entities ? entities[id] : undefined),
);

/**
 * Returns the active segment of the selected live track (the last segment after any gap > TRACK_GAP_MIN).
 *
 * If the track contains gaps, earlier segments are drawn as dashed lines on the map and only
 * the last segment is considered active (shown on the elevation chart and followed by the moving dot).
 *
 * @returns A LiveTrack for the active segment, or undefined if none is selected.
 */
export const selectActiveLiveTrack = createSelector([selectSelectedLiveTrack], (track): LiveTrack | undefined =>
  track ? getActiveTrackSegment(track) : undefined,
);

/**
 * Whether a live track is currently selected.
 */
export const selectIsLiveTrackSelected = createSelector([selectSelectedLiveTrack], (track): boolean => track != null);
