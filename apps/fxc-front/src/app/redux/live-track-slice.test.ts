import type { LiveTrack } from '@flyxc/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  initLiveTracking,
  reducer,
  selectGeojson,
  selectLiveTrackTotal,
  setLiveData,
  updateTrackers,
} from './live-track-slice';

const { postMessage } = vi.hoisted(() => ({
  postMessage: vi.fn(),
}));

vi.mock('../workers/live-track?worker', () => ({
  default: class MockLiveTrackWorker {
    onmessage: ((msg: MessageEvent) => void) | null = null;
    postMessage = postMessage;
  },
}));

describe('live-track-slice', () => {
  afterEach(() => {
    postMessage.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('setLiveData updates tracks and geojson in a single action', () => {
    const track: LiveTrack = {
      id: '1',
      name: 'Pilot 1',
      isLive: true,
      timeSec: [100],
      lat: [45],
      lon: [6],
      alt: [1000],
      gndAlt: [500],
      minLat: 45,
      maxLat: 45,
      minLon: 6,
      maxLon: 6,
      minAlt: 1000,
      maxAlt: 1000,
      minGndAlt: 500,
      minTimeSec: 100,
      maxTimeSec: 100,
      maxDistance: 0,
      flags: [1],
      extra: {},
    };
    const geojson = { type: 'FeatureCollection', features: [{ type: 'Feature' }] };

    const state = reducer(undefined, setLiveData({ tracks: [track], geojson }));
    expect(selectLiveTrackTotal({ liveTrack: state } as any)).toBe(1);
    expect(selectGeojson({ liveTrack: state } as any)).toBe(geojson);
  });

  it('updateTrackers fetches buckets in parallel and transfers ArrayBuffers without cloning tracks', async () => {
    vi.stubGlobal('Worker', class {});
    const buffer1 = new ArrayBuffer(16);
    const buffer2 = new ArrayBuffer(8);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ status: 200, arrayBuffer: async () => buffer1 })
      .mockResolvedValueOnce({ status: 200, arrayBuffer: async () => buffer2 });
    vi.stubGlobal('fetch', fetchMock);

    const dispatch = vi.fn();
    initLiveTracking({ dispatch });

    const initialState = reducer(undefined, { type: '@@INIT' });
    const thunk = updateTrackers();
    await thunk(dispatch, () => ({ liveTrack: initialState }) as any, undefined);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toContain('bucket=h12');
    expect(fetchMock.mock.calls[1][0]).toContain('bucket=m20');

    expect(postMessage).toHaveBeenCalledTimes(1);
    const [payload, transfer] = postMessage.mock.calls[0];
    expect(payload).toEqual({
      buffers: [buffer1, buffer2],
      historySec: initialState.historySec,
      isIncremental: false,
    });
    expect('tracks' in payload).toBe(false);
    expect(transfer).toEqual([buffer1, buffer2]);
  });
});
