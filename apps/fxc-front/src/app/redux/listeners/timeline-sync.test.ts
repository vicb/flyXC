import { combineReducers, configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { describe, expect, it } from 'vitest';

import { reducer as appReducer, setTimeSec } from '../app-slice';
import { reducer as liveTrackReducer, setCurrentLiveId, setLiveData } from '../live-track-slice';
import { createMockLiveTrack, createMockTrack } from '../selectors/test-helpers';
import type { RootState } from '../store';
import { fetchTrack, reducer as trackReducer, setCurrentTrackId } from '../track-slice';
import { setupTimelineSyncListener } from './timeline-sync';

function createTestStore(initialTimeSec = 1000) {
  const listenerMiddleware = createListenerMiddleware();
  setupTimelineSyncListener(listenerMiddleware.startListening as any);

  return configureStore({
    reducer: combineReducers({
      app: appReducer,
      track: trackReducer,
      liveTrack: liveTrackReducer,
    }) as any,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({ serializableCheck: false, immutableCheck: false }).prepend(listenerMiddleware.middleware),
    preloadedState: {
      app: {
        chartYAxis: 0,
        loadingApi: false,
        timeSec: initialTimeSec,
        view3d: false,
        pwaInstallCancelled: false,
      },
    } as Partial<RootState>,
  });
}

describe('timeline-sync listener', () => {
  // Day 1: 1000..4000
  const trackDay1 = createMockTrack('d1', [1000, 2000, 4000], [1000, 1500, 1200]);
  // Day 2: 100000..105000 (starts 99000s > 12h later)
  const trackDay2 = createMockTrack('d2', [100000, 102000, 105000], [1100, 1600, 1300]);

  it('adjusts time by track-start delta when switching multi-day tracks without pre-set time', () => {
    const store = createTestStore(2500);
    store.dispatch(fetchTrack.fulfilled([trackDay1, trackDay2], 'req-1', { url: '/test' }));
    store.dispatch(setCurrentTrackId('d1'));
    store.dispatch(setTimeSec(2500));

    store.dispatch(setCurrentTrackId('d2'));

    // Delta is 100000 - 1000 = 99000. Target time: 2500 + 99000 = 101500
    expect(store.getState().app.timeSec).toBe(101500);
  });

  it('does not add delta when time was already pre-set on the selected track', () => {
    const store = createTestStore(2500);
    store.dispatch(fetchTrack.fulfilled([trackDay1, trackDay2], 'req-1', { url: '/test' }));
    store.dispatch(setCurrentTrackId('d1'));

    // Caller sets timeSec within d2's range before selecting d2
    store.dispatch(setTimeSec(102500));
    store.dispatch(setCurrentTrackId('d2'));

    expect(store.getState().app.timeSec).toBe(102500);
  });

  it('selects the first loaded track once it is in the store and moves time to its start', () => {
    const store = createTestStore(500);
    store.dispatch(setCurrentLiveId('55'));
    store.dispatch(fetchTrack.fulfilled([trackDay2, trackDay1], 'req-1', { url: '/test' }));

    expect(store.getState().track.currentTrackId).toBe('d2');
    expect(store.getState().liveTrack.currentLiveId).toBeUndefined();
    expect(store.getState().app.timeSec).toBe(100000);

    // Subsequent (or concurrent) loads do not change the selection.
    const otherTrack = createMockTrack('o1', [200000, 201000], [900, 950]);
    store.dispatch(fetchTrack.fulfilled([otherTrack], 'req-2', { url: '/test2' }));
    expect(store.getState().track.currentTrackId).toBe('d2');
    expect(store.getState().app.timeSec).toBe(100000);
  });

  it('sets and preserves single-fix live track timestamp across subsequent live updates', () => {
    const store = createTestStore(1000);
    const singleFixLive = createMockLiveTrack(55, [50000], [1800]);
    store.dispatch(setLiveData({ tracks: [singleFixLive], geojson: { type: 'FeatureCollection', features: [] } }));

    store.dispatch(setCurrentLiveId('55'));
    expect(store.getState().app.timeSec).toBe(50000);

    // Subsequent live update while selected must not clamp timeSec to 1
    store.dispatch(setLiveData({ tracks: [singleFixLive], geojson: { type: 'FeatureCollection', features: [] } }));
    expect(store.getState().app.timeSec).toBe(50000);

    // Newer single fix advances timeSec to the new fix's timestamp
    const newerSingleFixLive = createMockLiveTrack(55, [50120], [1850]);
    store.dispatch(setLiveData({ tracks: [newerSingleFixLive], geojson: { type: 'FeatureCollection', features: [] } }));
    expect(store.getState().app.timeSec).toBe(50120);
  });

  it('clamps timeSec when active live track range shrinks via setLiveData', () => {
    const store = createTestStore(1000);
    const live1 = createMockLiveTrack(42, [2000, 2100, 2200], [1500, 1600, 1700]);
    store.dispatch(setLiveData({ tracks: [live1], geojson: { type: 'FeatureCollection', features: [] } }));
    store.dispatch(setCurrentLiveId('42'));
    expect(store.getState().app.timeSec).toBe(2200);

    // Subsequent update has maxTimeSec=2150 -> clamps 2200 down to 2150
    const live2 = createMockLiveTrack(42, [2000, 2100, 2150], [1500, 1600, 1650]);
    store.dispatch(setLiveData({ tracks: [live2], geojson: { type: 'FeatureCollection', features: [] } }));
    expect(store.getState().app.timeSec).toBe(2150);
  });
});
