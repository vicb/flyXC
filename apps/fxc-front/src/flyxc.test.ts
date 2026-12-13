import { describe, expect, it, vi } from 'vitest';

import { createMockTrack } from './app/redux/selectors/test-helpers';
import { store } from './app/redux/store';
import { MapsElement } from './flyxc';

describe('MapsElement stateChanged', () => {
  it('synchronizes view properties without dispatching actions during stateChanged', () => {
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    const el = new MapsElement();
    const track1 = createMockTrack('d1', [1000, 2000, 4000], [1000, 1500, 1200]);

    const state: any = {
      app: {
        timeSec: 500,
        loadingApi: false,
        chartYAxis: 0,
      },
      track: {
        currentTrackId: 'd1',
        tracks: {
          ids: ['d1'],
          entities: { d1: track1 },
        },
        fetching: false,
      },
      liveTrack: {
        currentLiveId: undefined,
        tracks: { ids: [], entities: {} },
      },
      units: {},
      airspace: { showClasses: [], showTypes: [] },
      planner: { enabled: false },
    };

    el.stateChanged(state);

    expect(dispatchSpy).not.toHaveBeenCalled();
    dispatchSpy.mockRestore();
  });
});
