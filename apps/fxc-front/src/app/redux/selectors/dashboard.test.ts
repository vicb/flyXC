import type { Track } from '@flyxc/common';
import { describe, expect, it, vi } from 'vitest';

import {
  selectActiveDashboardData,
  selectActivePilotColor,
  selectActivePilotName,
  selectHasActiveTrack,
} from './dashboard';
import { createBaseState, createMockLiveTrack } from './test-helpers';

// Glide ratio of fix i is 10.25 + i, the last fix has no glide ratio (Infinity). The raw wasm values differ.
vi.mock('../../logic/glide-ratio', () => ({
  computeGlideRatio: (track: Track) => ({
    gr: track.timeSec.map((_, i) => (i === track.timeSec.length - 1 ? Infinity : 10.25 + i)),
    averageGr: track.timeSec.map(() => 999),
    // The first two fixes are circling.
    circling: track.timeSec.map((_, i) => i <= 1),
  }),
}));

describe('dashboard selectors', () => {
  const { baseState } = createBaseState();

  it('returns recorded track name, color, and dashboard data when recorded track is active', () => {
    expect(selectHasActiveTrack(baseState)).toBe(true);
    expect(selectActivePilotName(baseState)).toBe('Pilot 1-0');
    expect(selectActivePilotColor(baseState)).toBe('#FF0000');

    const data = selectActiveDashboardData(baseState);
    expect(data.hasTrack).toBe(true);
    expect(data.alt).toBe(1800);
    expect(data.gndAlt).toBe(1600);
    expect(data.vz).toBe(1);
    expect(data.vx).toBe(10);
    expect(data.timeSec).toBe(1100);
  });

  describe('glide ratio', () => {
    const at = (timeSec: number, glideRatioReady: boolean) => ({
      ...baseState,
      app: { ...baseState.app, timeSec, glideRatioReady },
    });

    it('tells whether the pilot is circling', () => {
      expect(selectActiveDashboardData(at(1000, true)).circling).toBe(true);
      expect(selectActiveDashboardData(at(1200, true)).circling).toBe(false);
      expect(selectActiveDashboardData(at(1000, false)).circling).toBeUndefined();
    });

    it('shows the climb rate averaged over the whole circling, from its start', () => {
      // The circling climbs from 1500 m at 1000 s to 1800 m at 1100 s.
      expect(selectActiveDashboardData(at(1000, true)).circlingClimbRate).toBe(3);
      expect(selectActiveDashboardData(at(1100, true)).circlingClimbRate).toBe(3);
      expect(selectActiveDashboardData(at(1150, true)).circlingClimbRate).toBe(3);
    });

    it('has no circling climb rate when not circling', () => {
      expect(selectActiveDashboardData(at(1200, true)).circlingClimbRate).toBeUndefined();
      expect(selectActiveDashboardData(at(1100, false)).circlingClimbRate).toBeUndefined();
    });

    it('is undefined until the glide ratio module is ready', () => {
      expect(selectActiveDashboardData(at(1100, false)).gr).toBeUndefined();
    });

    it('is the raw wasm averaged glide ratio of the last fix at or before the current time', () => {
      expect(selectActiveDashboardData(at(1000, true)).gr).toBe(10.25);
      expect(selectActiveDashboardData(at(1150, true)).gr).toBe(11.25);
      expect(selectActiveDashboardData(at(1200, true)).gr).toBe(Infinity);
    });
  });

  it('only caches the dashboard data for the last timestamp', () => {
    const withTime = (timeSec: number) => ({ ...baseState, app: { ...baseState.app, timeSec } });
    selectActiveDashboardData.resetRecomputations();

    selectActiveDashboardData(withTime(1050));
    selectActiveDashboardData(withTime(1050));
    expect(selectActiveDashboardData.recomputations()).toBe(1);

    selectActiveDashboardData(withTime(1100));
    selectActiveDashboardData(withTime(1050));
    expect(selectActiveDashboardData.recomputations()).toBe(3);
  });

  it('returns live track name, color, and dashboard data when live track is selected', () => {
    const stateWithLive = {
      ...baseState,
      app: {
        ...baseState.app,
        timeSec: 2000,
      },
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };

    expect(selectHasActiveTrack(stateWithLive)).toBe(true);
    expect(selectActivePilotName(stateWithLive)).toBe('Live Pilot 42');
    expect(selectActivePilotColor(stateWithLive)).toBeDefined();

    const unnamedLive = { ...baseState.liveTrack.tracks.entities['42'], name: '' };
    const stateUnnamedLive = {
      ...stateWithLive,
      liveTrack: {
        ...stateWithLive.liveTrack,
        tracks: {
          ...stateWithLive.liveTrack.tracks,
          entities: { '42': unnamedLive },
        },
      },
    };
    expect(selectActivePilotName(stateUnnamedLive)).toBe('Pilot');

    const data = selectActiveDashboardData(stateWithLive);
    expect(data.hasTrack).toBe(true);
    expect(data.alt).toBe(2200);
    expect(data.gndAlt).toBe(1000);
    expect(data.vz).toBe(3);
    expect(data.vx).toBe(0);
    expect(data.timeSec).toBe(2000);
  });

  it('sanitizes NO_GROUND_ALTITUDE by falling back to alt and avoids blending with 9999', () => {
    const stateMidpoint = {
      ...baseState,
      app: {
        ...baseState.app,
        timeSec: 2050,
      },
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };

    const dataMid = selectActiveDashboardData(stateMidpoint);
    expect(dataMid.hasTrack).toBe(true);
    expect(dataMid.alt).toBe(2350);
    expect(dataMid.gndAlt).toBe(1750);

    const stateAtInvalid = {
      ...baseState,
      app: {
        ...baseState.app,
        timeSec: 2100,
      },
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };
    const dataAtInvalid = selectActiveDashboardData(stateAtInvalid);
    expect(dataAtInvalid.gndAlt).toBe(2500);
  });

  it('omits gndAlt when live track does not have ground altitudes', () => {
    const liveTrackNoGnd = createMockLiveTrack(99, [2000, 2100], [2200, 2500]);
    delete liveTrackNoGnd.gndAlt;

    const stateNoGnd = {
      ...baseState,
      app: {
        ...baseState.app,
        timeSec: 2000,
      },
      liveTrack: {
        ...baseState.liveTrack,
        tracks: {
          ids: ['99'],
          entities: { '99': liveTrackNoGnd },
        },
        currentLiveId: '99',
      },
    };

    const data = selectActiveDashboardData(stateNoGnd);
    expect(data.hasTrack).toBe(true);
    expect(data.alt).toBe(2200);
    expect(data.gndAlt).toBeUndefined();
  });

  it('samples dashboard data on the active segment when live track has gaps', () => {
    const liveTrackWithGap = createMockLiveTrack(
      99,
      [1000, 1100, 10000, 10100],
      [500, 600, 1500, 1600],
      [400, 500, 1200, 1300],
    );
    const state = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '99',
        tracks: {
          ids: ['99'],
          entities: { '99': liveTrackWithGap },
        },
      },
      app: {
        ...baseState.app,
        timeSec: 10050,
      },
    };

    const dash = selectActiveDashboardData(state);
    expect(dash.hasTrack).toBe(true);
    expect(dash.alt).toBe(1550);
    expect(dash.gndAlt).toBe(1250);
  });

  it('returns hasTrack: false when neither live nor recorded track is active', () => {
    const stateEmpty = {
      ...baseState,
      track: {
        tracks: { ids: [], entities: {} },
        currentTrackId: undefined,
        fetching: false,
      },
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: undefined,
      },
    };

    expect(selectHasActiveTrack(stateEmpty)).toBe(false);
    expect(selectActivePilotName(stateEmpty)).toBeUndefined();
    const data = selectActiveDashboardData(stateEmpty);
    expect(data.hasTrack).toBe(false);
  });
});
