import type { protos } from '@flyxc/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('live-track-slice', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('setLiveData updates tracks and geojson in a single action', async () => {
    const { reducer, setLiveData, selectGeojson, selectLiveTrackTotal } = await import('./live-track-slice');
    const track = {
      id: 1,
      name: 'Pilot 1',
      timeSec: [100],
      lat: [45],
      lon: [6],
      alt: [1000],
      gndAlt: [500],
      flags: [1],
      extra: {},
    } as unknown as protos.LiveTrack;
    const geojson = { type: 'FeatureCollection', features: [{ type: 'Feature' }] };

    const state = reducer(undefined, setLiveData({ tracks: [track], geojson }));
    expect(selectLiveTrackTotal({ liveTrack: state } as any)).toBe(1);
    expect(selectGeojson({ liveTrack: state } as any)).toBe(geojson);
  });

  it('updateTrackers transfers the ArrayBuffer without cloning tracks into the worker', async () => {
    const postMessage = vi.fn();
    vi.stubGlobal(
      'Worker',
      class {
        onmessage = null;
        postMessage = postMessage;
      },
    );
    const buffer = new ArrayBuffer(16);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        arrayBuffer: async () => buffer,
      })),
    );

    try {
      const { initLiveTracking, reducer, updateTrackers } = await import('./live-track-slice');
      const dispatch = vi.fn();
      initLiveTracking({ dispatch });

      const initialState = reducer(undefined, { type: '@@INIT' });
      const thunk = updateTrackers();
      await thunk(dispatch, () => ({ liveTrack: initialState }) as any, undefined);

      expect(postMessage).toHaveBeenCalledTimes(1);
      const [payload, transfer] = postMessage.mock.calls[0];
      expect(payload).toEqual({
        buffer,
        historySec: initialState.historySec,
        isIncremental: false,
      });
      expect('tracks' in payload).toBe(false);
      expect(transfer).toEqual([buffer]);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
