import { diffEncodeArray32bit, protos } from '@flyxc/common';
import { combineReducers, configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMockTrack } from '../selectors/test-helpers';
import { fetchTrack, reducer as trackReducer, removeTracksByGroupIds } from '../track-slice';
import { METADATA_FETCH_EVERY_SEC, METADATA_FETCH_FOR_MIN, setupMetadataSyncListener } from './metadata-sync';

function createTestStore() {
  const listenerMiddleware = createListenerMiddleware();
  setupMetadataSyncListener(listenerMiddleware.startListening as any);

  return configureStore({
    reducer: combineReducers({
      track: trackReducer,
    }) as any,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({ serializableCheck: false, immutableCheck: false }).prepend(listenerMiddleware.middleware),
  });
}

describe('metadata-sync listener', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('polls every 15s for non-post-processed tracks, applies metadata, and stops once fulfilled', async () => {
    const store = createTestStore();
    const unprocTrack = { ...createMockTrack('42-0', [1000, 1100], [1500, 1600]), isPostProcessed: false };
    delete unprocTrack.gndAlt;

    const gndAltBin = protos.GroundAltitudeGroup.toBinary({
      groundAltitudes: [{ altitudes: diffEncodeArray32bit([400, 450]), hasErrors: false }],
    });
    const metaTracksBin = protos.MetaTracks.toBinary({
      metaTrackGroupsBin: [
        protos.MetaTrackGroup.toBinary({ id: 42, numPostprocess: 1, groundAltitudeGroupBin: gndAltBin }),
      ],
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ status: 204 })
      .mockResolvedValueOnce({
        status: 200,
        arrayBuffer: async () => new Uint8Array(metaTracksBin).buffer,
      });
    vi.stubGlobal('fetch', fetchMock);

    store.dispatch(fetchTrack.fulfilled([unprocTrack], 'req-1', { url: '/test' }));

    // First poll at 15s -> 204 No Content
    await vi.advanceTimersByTimeAsync(METADATA_FETCH_EVERY_SEC * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/track/metadata.pbf?ids=42');

    // Second poll at 30s -> 200 OK patches ground altitude and clears pending group
    await vi.advanceTimersByTimeAsync(METADATA_FETCH_EVERY_SEC * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(store.getState().track.tracks.entities['42-0']?.gndAlt).toEqual([400, 450]);

    // No further polls once all groups are fulfilled
    await vi.advanceTimersByTimeAsync(METADATA_FETCH_EVERY_SEC * 1000 * 2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stops polling when tracks are removed or timeout expires', async () => {
    const store = createTestStore();
    const fetchMock = vi.fn().mockResolvedValue({ status: 204 });
    vi.stubGlobal('fetch', fetchMock);

    const track = { ...createMockTrack('99-0', [1000, 1100], [1500, 1600]), isPostProcessed: false };
    store.dispatch(fetchTrack.fulfilled([track], 'req-1', { url: '/test' }));
    store.dispatch(removeTracksByGroupIds([99]));

    await vi.advanceTimersByTimeAsync(METADATA_FETCH_EVERY_SEC * 1000 * 2);
    expect(fetchMock).not.toHaveBeenCalled();

    // Timeout expiry after METADATA_FETCH_FOR_MIN minutes stops polling
    store.dispatch(fetchTrack.fulfilled([track], 'req-2', { url: '/test' }));
    await vi.advanceTimersByTimeAsync(METADATA_FETCH_FOR_MIN * 60 * 1000 + METADATA_FETCH_EVERY_SEC * 1000);
    const callCountAfterExpiry = fetchMock.mock.calls.length;
    expect(callCountAfterExpiry).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(METADATA_FETCH_EVERY_SEC * 1000 * 2);
    expect(fetchMock).toHaveBeenCalledTimes(callCountAfterExpiry);
  });
});
