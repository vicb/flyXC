import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as app from './app/redux/app-slice';
import { createMockLiveTrack, createMockTrack } from './app/redux/selectors/test-helpers';
import { store } from './app/redux/store';
import { MapsElement } from './flyxc';

describe('MapsElement stateChanged multi-day track switching', () => {
  // Day 1: 1000..4000
  const trackDay1 = createMockTrack('d1', [1000, 2000, 4000], [1000, 1500, 1200]);
  // Day 2: 100000..105000 (starts 99000s > 12h later)
  const trackDay2 = createMockTrack('d2', [100000, 102000, 105000], [1100, 1600, 1300]);

  let el: MapsElement;

  beforeEach(() => {
    el = new MapsElement();
  });

  it('adjusts time by track-start delta when switching tracks without pre-set time', () => {
    const dispatchSpy = vi.spyOn(store, 'dispatch');

    // Simulate el having previously selected d1
    (el as any).lastSelectedTrackId = 'd1';

    const state: any = {
      app: {
        timeSec: 2500, // On Day 1 (1500s into Day 1 track)
        loadingApi: false,
        chartYAxis: 0,
      },
      track: {
        currentTrackId: 'd2', // Switching to Day 2 track
        tracks: {
          ids: ['d1', 'd2'],
          entities: { d1: trackDay1, d2: trackDay2 },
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

    // Delta is 100000 - 1000 = 99000. Target time: 2500 + 99000 = 101500
    expect(dispatchSpy).toHaveBeenCalledWith(app.setTimeSec(101500));

    dispatchSpy.mockRestore();
  });

  it('does not add delta when time was already pre-set on the selected track', () => {
    const dispatchSpy = vi.spyOn(store, 'dispatch');

    // Simulate el having previously selected d1
    (el as any).lastSelectedTrackId = 'd1';

    const state: any = {
      app: {
        timeSec: 102500, // Caller already set timeSec on Day 2 track!
        loadingApi: false,
        chartYAxis: 0,
      },
      track: {
        currentTrackId: 'd2', // Switching to Day 2 track
        tracks: {
          ids: ['d1', 'd2'],
          entities: { d1: trackDay1, d2: trackDay2 },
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

    // Because 102500 is within d2's [100000, 105000], no extra delta should be added
    expect(dispatchSpy).not.toHaveBeenCalledWith(app.setTimeSec(102500 + 99000));
    // And since 102500 is already within min/max, no setTimeSec dispatch is needed
    expect(dispatchSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: app.setTimeSec.type }));

    dispatchSpy.mockRestore();
  });

  it('sets and preserves single-fix live track timestamp across subsequent state updates', () => {
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    const singleFixLive = createMockLiveTrack(55, [50000], [1800]);

    const state: any = {
      app: { timeSec: 1000, loadingApi: false, chartYAxis: 0 },
      track: { currentTrackId: undefined, tracks: { ids: [], entities: {} }, fetching: false },
      liveTrack: {
        currentLiveId: '55',
        tracks: { ids: ['55'], entities: { '55': singleFixLive } },
      },
      units: {},
      airspace: { showClasses: [], showTypes: [] },
      planner: { enabled: false },
    };

    el.stateChanged(state);
    expect(dispatchSpy).toHaveBeenCalledWith(app.setTimeSec(50000));

    // Subsequent update with timeSec=50000 must not clamp to maxTimeSec=1 when chart has 0 tracks
    dispatchSpy.mockClear();
    el.stateChanged({ ...state, app: { ...state.app, timeSec: 50000 } });
    expect(dispatchSpy).not.toHaveBeenCalled();

    dispatchSpy.mockRestore();
  });
});
