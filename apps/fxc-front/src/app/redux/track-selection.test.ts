import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reducer as appReducer, updateAppTime } from './app-slice';
import { reducer as liveTrackReducer, setCurrentLiveId } from './live-track-slice';
import { createMockTrack } from './selectors/test-helpers';
import {
  fetchTrack,
  reducer as trackReducer,
  removeTracksByGroupIds,
  selectMaxAlt,
  selectNextTrack,
  setCurrentTrackId,
} from './track-slice';

describe('track selection mutual exclusion and time sync', () => {
  let store: ReturnType<typeof createTestStore>;

  function createTestStore() {
    return configureStore({
      reducer: {
        app: appReducer,
        track: trackReducer,
        liveTrack: liveTrackReducer,
      },
    });
  }

  beforeEach(() => {
    store = createTestStore();
  });

  it('clears recorded track selection when a live track is selected', () => {
    store.dispatch(setCurrentTrackId('track-1'));
    expect(store.getState().track.currentTrackId).toBe('track-1');

    store.dispatch(setCurrentLiveId('live-1'));
    expect(store.getState().liveTrack.currentLiveId).toBe('live-1');
    expect(store.getState().track.currentTrackId).toBeUndefined();
  });

  it('clears live track selection when a recorded track is selected', () => {
    store.dispatch(setCurrentLiveId('live-1'));
    expect(store.getState().liveTrack.currentLiveId).toBe('live-1');

    store.dispatch(setCurrentTrackId('track-1'));
    expect(store.getState().track.currentTrackId).toBe('track-1');
    expect(store.getState().liveTrack.currentLiveId).toBeUndefined();
  });

  it('only removes the tracks of the given groups', () => {
    const tracks = ['12-0', '12-1', '123-0', '1-0'].map((id) => createMockTrack(id, [1000, 1100], [1500, 1800]));
    store.dispatch(fetchTrack.fulfilled(tracks, 'req-1', { url: '/test' }));

    store.dispatch(removeTracksByGroupIds([12]));
    expect(store.getState().track.tracks.ids).toEqual(['123-0', '1-0']);
  });

  it('does not unselect currentLiveId when selectNextTrack is dispatched and no recorded tracks exist', () => {
    store.dispatch(removeTracksByGroupIds([1, 2]));
    store.dispatch(setCurrentLiveId('live-42'));
    expect(store.getState().liveTrack.currentLiveId).toBe('live-42');

    store.dispatch(selectNextTrack() as any);
    expect(store.getState().liveTrack.currentLiveId).toBe('live-42');
    expect(store.getState().track.currentTrackId).toBeUndefined();
  });

  it('unselects currentLiveId when selectNextTrack successfully selects a recorded track', () => {
    const track = createMockTrack('1-0', [1000, 1100, 1200], [1500, 1800, 1600]);
    store.dispatch(fetchTrack.fulfilled([track], 'req-1', { url: '/test' }));
    store.dispatch(setCurrentLiveId('live-42'));
    expect(store.getState().liveTrack.currentLiveId).toBe('live-42');

    store.dispatch(selectNextTrack() as any);
    expect(store.getState().track.currentTrackId).toBe(track.id);
    expect(store.getState().liveTrack.currentLiveId).toBeUndefined();
  });

  it('does not overwrite app time when a live track is selected', () => {
    const testStore: any = {
      getState: () => ({
        track: { tracks: { ids: [] } },
        liveTrack: { currentLiveId: 'live-42' },
        app: { timeSec: 12345 },
      }),
      dispatch: vi.fn(),
    };

    updateAppTime(testStore);
    expect(testStore.dispatch).not.toHaveBeenCalled();
  });

  it('updates app time to current clock time when no recorded and no live tracks are selected', () => {
    const testStore: any = {
      getState: () => ({
        track: { tracks: { ids: [] } },
        liveTrack: { currentLiveId: undefined },
        app: { timeSec: 12345 },
      }),
      dispatch: vi.fn(),
    };

    updateAppTime(testStore);
    expect(testStore.dispatch).toHaveBeenCalled();
  });

  it('selectMaxAlt returns negative maxAlt when all tracks are below sea level and 0 when empty', () => {
    expect(selectMaxAlt(store.getState() as any)).toBe(0);

    const belowSeaLevel = createMockTrack('1-0', [1000, 1100], [-300, -150]);
    store.dispatch(fetchTrack.fulfilled([belowSeaLevel], 'req-1', { url: '/test' }));
    expect(selectMaxAlt(store.getState() as any)).toBe(-150);
  });
});
