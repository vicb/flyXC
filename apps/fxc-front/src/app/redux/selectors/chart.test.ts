import type { Track } from '@flyxc/common';
import { NO_GROUND_ALTITUDE } from '@flyxc/common';
import { describe, expect, it, vi } from 'vitest';

import { ChartYAxis, getChartMaxY, getChartMinY } from '../../components/chart-types';
import { selectIsMultiDay, selectOffsetSeconds, selectTrackTotal } from '../track-slice';
import {
  isTrackChartable,
  selectChartableTracks,
  selectChartMaxTimeSec,
  selectChartMaxY,
  selectChartMinTimeSec,
  selectChartMinY,
  selectChartTracks,
  selectHasChartTrack,
} from './chart';
import { createBaseState, createMockLiveTrack, createMockTrack } from './test-helpers';

vi.mock('../../logic/glide-ratio', () => ({
  computeGlideRatio: (track: Track) => ({ gr: track.timeSec.map(() => 7) }),
}));

describe('chart selectors', () => {
  const { liveTrack, baseState } = createBaseState();

  it('selects recorded tracks when no live track is selected', () => {
    const tracks = selectChartTracks(baseState);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].id).toBe('1-0');
    expect(tracks[0].alt).toEqual([1500, 1800, 1600]);
    expect(tracks[0].vx).toBeDefined();

    expect(selectChartMinTimeSec(baseState)).toBe(1000);
    expect(selectChartMaxTimeSec(baseState)).toBe(1200);
  });

  it('switches to live track when currentLiveId is set', () => {
    const stateWithLive = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };

    expect(selectHasChartTrack(stateWithLive)).toBe(true);

    const tracks = selectChartTracks(stateWithLive);
    expect(tracks).toHaveLength(1);
    expect(tracks[0].id).toBe('42');
    expect(tracks[0].name).toBe('Live Pilot 42');
    expect(tracks[0].alt).toEqual([2200, 2500, 2300]);
    expect(tracks[0].vx).toEqual([0, 0, 0]);
    expect(tracks[0].vz).toEqual([3, -2, -2]);
    expect(tracks[0].airspaces).toBeUndefined();
    // gndAlt preserves NO_GROUND_ALTITUDE sentinel in the array (sampled cleanly at render/read time)
    expect(tracks[0].gndAlt).toEqual([1000, NO_GROUND_ALTITUDE, 1200]);

    expect(selectChartMinTimeSec(stateWithLive)).toBe(2000);
    expect(selectChartMaxTimeSec(stateWithLive)).toBe(2200);

    const speedLiveState = { ...stateWithLive, app: { ...stateWithLive.app, chartYAxis: ChartYAxis.Speed } };
    expect(selectChartMinY(speedLiveState)).toBe(0);
    expect(selectChartMaxY(speedLiveState)).toBe(0);

    const varioLiveState = { ...stateWithLive, app: { ...stateWithLive.app, chartYAxis: ChartYAxis.Vario } };
    expect(selectChartMinY(varioLiveState)).toBe(-2);
    expect(selectChartMaxY(varioLiveState)).toBe(3);
  });

  it('shows chart when only live track exists and no recorded tracks are loaded', () => {
    const stateOnlyLive = {
      ...baseState,
      track: {
        tracks: { ids: [], entities: {} },
        currentTrackId: undefined,
        fetching: false,
      },
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };

    expect(selectTrackTotal(stateOnlyLive)).toBe(0);
    expect(selectHasChartTrack(stateOnlyLive)).toBe(true);
    expect(selectChartTracks(stateOnlyLive)).toHaveLength(1);
    expect(selectChartTracks(stateOnlyLive)[0].id).toBe('42');
  });

  it('hides chart when no recorded tracks and no live track is selected', () => {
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

    expect(selectHasChartTrack(stateEmpty)).toBe(false);
    expect(selectChartTracks(stateEmpty)).toHaveLength(0);
  });

  it('hides chart when the active live track segment has fewer than 2 fixes', () => {
    const singleFixLiveTrack = createMockLiveTrack(99, [1000], [500]);
    expect(isTrackChartable(singleFixLiveTrack)).toBe(false);
    expect(isTrackChartable(liveTrack)).toBe(true);
    expect(isTrackChartable(undefined)).toBe(false);
    expect(isTrackChartable(null)).toBe(false);

    const stateSingleFix = {
      ...baseState,
      track: {
        tracks: { ids: [], entities: {} },
        currentTrackId: undefined,
        fetching: false,
      },
      liveTrack: {
        ...baseState.liveTrack,
        tracks: {
          ids: ['99'],
          entities: { '99': singleFixLiveTrack },
        },
        currentLiveId: '99',
      },
    };

    expect(selectChartTracks(stateSingleFix)).toHaveLength(0);
    expect(selectHasChartTrack(stateSingleFix)).toBe(false);
  });

  it('hides chart when the active live track segment has only 1 fix following a long gap', () => {
    const gapLiveTrack = createMockLiveTrack(100, [1000, 1060, 1120, 10000], [500, 600, 700, 800]);
    const stateGap = {
      ...baseState,
      track: {
        tracks: { ids: [], entities: {} },
        currentTrackId: undefined,
        fetching: false,
      },
      liveTrack: {
        ...baseState.liveTrack,
        tracks: {
          ids: ['100'],
          entities: { '100': gapLiveTrack },
        },
        currentLiveId: '100',
      },
    };

    expect(selectChartTracks(stateGap)).toHaveLength(0);
    expect(selectHasChartTrack(stateGap)).toBe(false);
  });

  it('hides chart when live track has no altitude data', () => {
    const noAltLiveTrack = {
      ...createMockLiveTrack(101, [1000, 1060], [500, 600]),
      alt: [],
    };
    const stateNoAlt = {
      ...baseState,
      track: {
        tracks: { ids: [], entities: {} },
        currentTrackId: undefined,
        fetching: false,
      },
      liveTrack: {
        ...baseState.liveTrack,
        tracks: {
          ids: ['101'],
          entities: { '101': noAltLiveTrack },
        },
        currentLiveId: '101',
      },
    };

    expect(selectChartTracks(stateNoAlt)).toHaveLength(0);
    expect(selectHasChartTrack(stateNoAlt)).toBe(false);
  });

  it('hides chart when a 1-fix live track is selected even if recorded tracks exist in store', () => {
    const singleFixLiveTrack = createMockLiveTrack(99, [1000], [500]);
    const stateWithRtAndSingleLive = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        tracks: {
          ids: ['99'],
          entities: { '99': singleFixLiveTrack },
        },
        currentLiveId: '99',
      },
    };

    expect(selectChartTracks(stateWithRtAndSingleLive)).toHaveLength(0);
    expect(selectHasChartTrack(stateWithRtAndSingleLive)).toBe(false);
  });

  describe('multiple recorded tracks and time offsets', () => {
    const trackDay1 = createMockTrack('d1', [1000, 2000, 4000], [1000, 1500, 1200]);
    const trackDay2 = createMockTrack('d2', [100000, 102000, 105000], [1100, 1600, 1300]);

    it('handles single-day multiple recorded tracks with zero offsets', () => {
      const track1 = createMockTrack('t1', [1000, 2000, 3000], [1000, 1500, 1200]);
      const track2 = createMockTrack('t2', [1500, 2500, 3500], [1100, 1600, 1300]);
      const state: any = {
        ...baseState,
        track: {
          ...baseState.track,
          currentTrackId: 't1',
          tracks: {
            ids: ['t1', 't2'],
            entities: { t1: track1, t2: track2 },
          },
        },
      };

      expect(selectIsMultiDay(state)).toBe(false);
      expect(selectOffsetSeconds(state)).toEqual({ t1: 0, t2: 0 });
      expect(selectChartMinTimeSec(state)).toBe(1000);
      expect(selectChartMaxTimeSec(state)).toBe(3500);

      const cTracks = selectChartTracks(state);
      expect(cTracks).toHaveLength(2);
      expect(cTracks[0].offsetSeconds).toBe(0);
      expect(cTracks[1].offsetSeconds).toBe(0);
    });

    it('computes correct offsets when first track is selected in multi-day scenario', () => {
      const state: any = {
        ...baseState,
        track: {
          ...baseState.track,
          currentTrackId: 'd1',
          tracks: {
            ids: ['d1', 'd2'],
            entities: { d1: trackDay1, d2: trackDay2 },
          },
        },
      };

      expect(selectIsMultiDay(state)).toBe(true);
      const offsets = selectOffsetSeconds(state);
      expect(offsets.d1).toBe(0);
      expect(offsets.d2).toBe(99000);

      expect(selectChartMinTimeSec(state)).toBe(1000);
      expect(selectChartMaxTimeSec(state)).toBe(6000);

      const cTracks = selectChartTracks(state);
      expect(cTracks).toHaveLength(2);
      expect(cTracks[0].offsetSeconds).toBe(0);
      expect(cTracks[1].offsetSeconds).toBe(99000);
    });

    it('recomputes offsets relative to second track when switched', () => {
      const state: any = {
        ...baseState,
        track: {
          ...baseState.track,
          currentTrackId: 'd2',
          tracks: {
            ids: ['d1', 'd2'],
            entities: { d1: trackDay1, d2: trackDay2 },
          },
        },
      };

      expect(selectIsMultiDay(state)).toBe(true);
      const offsets = selectOffsetSeconds(state);
      expect(offsets.d1).toBe(-99000);
      expect(offsets.d2).toBe(0);

      expect(selectChartMinTimeSec(state)).toBe(100000);
      expect(selectChartMaxTimeSec(state)).toBe(105000);

      const cTracks = selectChartTracks(state);
      expect(cTracks[0].offsetSeconds).toBe(-99000);
      expect(cTracks[1].offsetSeconds).toBe(0);
    });

    it('does not produce NaN when currentTrackId is null/undefined', () => {
      const state: any = {
        ...baseState,
        track: {
          ...baseState.track,
          currentTrackId: undefined,
          tracks: {
            ids: ['d1', 'd2'],
            entities: { d1: trackDay1, d2: trackDay2 },
          },
        },
      };

      expect(selectIsMultiDay(state)).toBe(true);
      const offsets = selectOffsetSeconds(state);
      expect(offsets.d1).toBe(0);
      expect(offsets.d2).toBe(99000);
      expect(selectChartMinTimeSec(state)).toBe(1000);
      expect(selectChartMaxTimeSec(state)).toBe(6000);
    });

    it('keeps recorded track offsets valid when a live track is selected', () => {
      const state: any = {
        ...baseState,
        track: {
          ...baseState.track,
          currentTrackId: undefined,
          tracks: {
            ids: ['d1', 'd2'],
            entities: { d1: trackDay1, d2: trackDay2 },
          },
        },
        liveTrack: {
          ...baseState.liveTrack,
          currentLiveId: '42',
        },
      };

      const cTracks = selectChartTracks(state);
      expect(cTracks).toHaveLength(1);
      expect(cTracks[0].isLive).toBe(true);
      expect(selectChartMinTimeSec(state)).toBe(2000);
      expect(selectChartMaxTimeSec(state)).toBe(2200);

      const offsets = selectOffsetSeconds(state);
      expect(offsets.d1).toBe(0);
      expect(offsets.d2).toBe(99000);
    });

    it('renders only the last segment of a live track on the chart when there are gaps', () => {
      const liveTrackWithGap = createMockLiveTrack(
        99,
        [1000, 1100, 10000, 10100],
        [500, 600, 1500, 1600],
        [400, 500, 1200, 1300],
      );
      const state: any = {
        ...baseState,
        liveTrack: {
          ...baseState.liveTrack,
          currentLiveId: '99',
          tracks: {
            ids: ['99'],
            entities: { '99': liveTrackWithGap },
          },
        },
      };

      const cTracks = selectChartTracks(state);
      expect(cTracks).toHaveLength(1);
      expect(cTracks[0].timeSec).toEqual([10000, 10100]);
      expect(cTracks[0].alt).toEqual([1500, 1600]);
      expect(cTracks[0].minTimeSec).toBe(10000);
      expect(cTracks[0].maxTimeSec).toBe(10100);
      expect(selectChartMinTimeSec(state)).toBe(10000);
      expect(selectChartMaxTimeSec(state)).toBe(10100);
    });
  });

  describe('chart bounds', () => {
    it('includes the terrain in the altitude floor only for a single track', () => {
      const t1 = { ...createMockTrack('1-0', [0, 100], [1000, 1100]), minGndAlt: 0 };
      const t2 = { ...createMockTrack('1-1', [0, 100], [1050, 1150]), minGndAlt: 0 };
      expect(getChartMinY([t1], ChartYAxis.Altitude)).toBe(0);
      expect(getChartMinY([t1, t2], ChartYAxis.Altitude)).toBe(1000);
    });

    it('does not force the sea level into the altitude range', () => {
      const t = createMockTrack('1-0', [0, 100], [-400, -350]);
      expect(getChartMinY([t], ChartYAxis.Altitude)).toBe(-400);
      expect(getChartMaxY([t], ChartYAxis.Altitude)).toBe(-350);
    });

    it('computes chartMinY ignoring NO_GROUND_ALTITUDE for live tracks', () => {
      const live = createMockLiveTrack(42, [2000, 2100], [2200, 2500], [1000, NO_GROUND_ALTITUDE]);
      const stateWithLive: any = {
        ...baseState,
        liveTrack: {
          ...baseState.liveTrack,
          currentLiveId: '42',
          tracks: {
            ids: ['42'],
            entities: { '42': live },
          },
        },
      };

      expect(selectChartMinY(stateWithLive)).toBe(1000);
      expect(selectChartMaxY(stateWithLive)).toBe(2500);
    });

    it('excludes unchartable recorded tracks from time and Y bounds', () => {
      const chartableTrack = createMockTrack('valid-1', [1000, 1100, 1200], [1500, 1800, 1600]);
      const extremeSingleFixTrack: Track = {
        ...createMockTrack('extreme-single', [50000], [9999]),
        minTimeSec: 50000,
        maxTimeSec: 50000,
        minAlt: 9999,
        maxAlt: 9999,
        minVx: 200,
        maxVx: 200,
        minVz: -10,
        maxVz: 10,
      };
      const noAltTrack: Track = {
        ...createMockTrack('no-alt', [100, 200], []),
        minTimeSec: 100,
        maxTimeSec: 200,
        minAlt: 0,
        maxAlt: 0,
        minVx: 0,
        maxVx: 0,
        minVz: 0,
        maxVz: 0,
      };

      const state: any = {
        ...baseState,
        track: {
          tracks: {
            ids: ['valid-1', 'extreme-single', 'no-alt'],
            entities: {
              'valid-1': chartableTrack,
              'extreme-single': extremeSingleFixTrack,
              'no-alt': noAltTrack,
            },
          },
          currentTrackId: 'valid-1',
          fetching: false,
        },
        liveTrack: {
          ...baseState.liveTrack,
          currentLiveId: undefined,
        },
      };

      expect(isTrackChartable(chartableTrack)).toBe(true);
      expect(isTrackChartable(extremeSingleFixTrack)).toBe(false);
      expect(isTrackChartable(noAltTrack)).toBe(false);

      expect(selectChartableTracks(state)).toEqual([chartableTrack]);
      expect(selectChartTracks(state)).toHaveLength(1);
      expect(selectChartTracks(state)[0].id).toBe('valid-1');

      expect(selectChartMinTimeSec(state)).toBe(1000);
      expect(selectChartMaxTimeSec(state)).toBe(1200);

      const altState = { ...state, app: { ...state.app, chartYAxis: ChartYAxis.Altitude } };
      expect(selectChartMinY(altState)).toBe(1500);
      expect(selectChartMaxY(altState)).toBe(1800);

      const speedState = { ...state, app: { ...state.app, chartYAxis: ChartYAxis.Speed } };
      expect(selectChartMinY(speedState)).toBe(10);
      expect(selectChartMaxY(speedState)).toBe(10);

      const varioState = { ...state, app: { ...state.app, chartYAxis: ChartYAxis.Vario } };
      expect(selectChartMinY(varioState)).toBe(1);
      expect(selectChartMaxY(varioState)).toBe(1);
    });
  });

  describe('glide ratio', () => {
    const glideState = (chartYAxis: ChartYAxis, glideRatioReady: boolean, state = baseState) => ({
      ...state,
      app: { ...state.app, chartYAxis, glideRatioReady },
    });

    it('adds gr series only when GlideRatio axis and wasm ready', () => {
      expect(selectChartTracks(glideState(ChartYAxis.Altitude, true))[0].gr).toBeUndefined();
      expect(selectChartTracks(glideState(ChartYAxis.GlideRatio, false))[0].gr).toBeUndefined();
      const tracks = selectChartTracks(glideState(ChartYAxis.GlideRatio, true));
      expect(tracks[0].gr).toEqual([7, 7, 7]);
    });

    it('uses the fixed glide ratio axis bounds', () => {
      expect(selectChartMinY(glideState(ChartYAxis.GlideRatio, true))).toBe(-1.8);
      expect(selectChartMaxY(glideState(ChartYAxis.GlideRatio, true))).toBe(1.8);
    });

    it('keeps one series per track with offsets', () => {
      const d1 = createMockTrack(
        'd1',
        Array.from({ length: 10 }, (_, i) => 1000 + i * 100),
        Array(10).fill(1000),
      );
      const d2 = createMockTrack(
        'd2',
        Array.from({ length: 20 }, (_, i) => 100000 + i * 100),
        Array(20).fill(1000),
      );
      const state = glideState(ChartYAxis.GlideRatio, true, {
        ...baseState,
        track: { ...baseState.track, currentTrackId: 'd1', tracks: { ids: ['d1', 'd2'], entities: { d1, d2 } } },
      });
      const tracks = selectChartTracks(state);
      expect(tracks[1].offsetSeconds).not.toBe(0);
      for (const t of tracks) {
        expect(t.gr?.length).toBe(t.timeSec.length);
      }
    });
  });
});
