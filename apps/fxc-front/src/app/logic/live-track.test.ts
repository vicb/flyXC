import * as common from '@flyxc/common';
import {
  differentialEncodeLiveTrack,
  LiveTrackBucket,
  LiveTrackDurationSec,
  LiveTrackFlag,
  protos,
} from '@flyxc/common';
import { describe, expect, it, vi } from 'vitest';

import { getFetchParameters, updateLiveTracks } from './live-track';

function makeProto(id: number | string, track: protos.LiveTrack): protos.LiveTrack {
  return {
    ...track,
    ...(typeof id === 'string' ? { idStr: id } : { id }),
  };
}

describe('Update live tracks', () => {
  describe('Only incremental updates', () => {
    it('should merge updates', () => {
      const update1: protos.LiveTrack = {
        timeSec: [10, 20, 30],
        lat: [11, 21, 31],
        lon: [12, 22, 32],
        alt: [13, 23, 33],
        gndAlt: [0, 0, 0],
        flags: [1, 1, 1],
        extra: {},
      };

      const update2: protos.LiveTrack = {
        timeSec: [110, 120, 130],
        lat: [111, 121, 132],
        lon: [112, 122, 132],
        alt: [113, 123, 133],
        gndAlt: [0, 0, 0],
        flags: [2, 2, 2],
        extra: {},
      };

      const updates = protos.LiveDifferentialTrackGroup.create({
        tracks: [
          differentialEncodeLiveTrack(update1, 1, 'update1'),
          differentialEncodeLiveTrack(update2, 2, 'update2'),
        ],
      });

      expect(updateLiveTracks({}, [updates])).toEqual({
        '1': makeProto(1, { ...update1, name: 'update1' }),
        '2': makeProto(2, { ...update2, name: 'update2' }),
      });
    });
  });

  describe('Current and incremental tracks', () => {
    it('should merge updates', () => {
      const current1 = makeProto(1, {
        name: 'track1',
        timeSec: [100, 200, 300],
        lat: [11, 21, 31],
        lon: [12, 22, 32],
        alt: [13, 23, 33],
        gndAlt: [0, 0, 0],
        flags: [1, 1, 1],
        extra: {},
      });

      const update1: protos.LiveTrack = {
        timeSec: [250, 350, 450],
        lat: [110, 210, 310],
        lon: [120, 220, 320],
        alt: [130, 230, 330],
        gndAlt: [0, 0, 0],
        flags: [2, 2, 2],
        extra: { 0: { message: 'test' } },
      };

      const current2 = makeProto(2, {
        name: 'track2',
        timeSec: [10, 20, 30],
        lat: [11, 21, 32],
        lon: [12, 22, 32],
        alt: [13, 23, 33],
        gndAlt: [0, 0, 0],
        flags: [1, 1, 1],
        extra: {},
      });

      const update3: protos.LiveTrack = {
        timeSec: [110, 120, 130],
        lat: [111, 121, 132],
        lon: [112, 122, 132],
        alt: [113, 123, 133],
        gndAlt: [0, 0, 0],
        flags: [2, 2, 2],
        extra: {},
      };

      const updates = protos.LiveDifferentialTrackGroup.create({
        tracks: [differentialEncodeLiveTrack(update1, 1, 'track1'), differentialEncodeLiveTrack(update3, 3, 'track3')],
      });

      const current1TimeSec = current1.timeSec;
      const result = updateLiveTracks({ '1': current1, '2': current2 }, [updates]);
      // Updated pilots are replaced by new objects without mutating the previous arrays, others are kept as-is.
      expect(result['1']).not.toBe(current1);
      expect(current1.timeSec).toBe(current1TimeSec);
      expect(current1TimeSec).toEqual([100, 200, 300]);
      expect(result['2']).toBe(current2);
      expect(result).toEqual({
        '1': makeProto(1, {
          name: 'track1',
          timeSec: [100, 200, 250, 300, 350, 450],
          lat: [11, 21, 110, 31, 210, 310],
          lon: [12, 22, 120, 32, 220, 320],
          alt: [13, 23, 130, 33, 230, 330],
          gndAlt: [0, 0, 0, 0, 0, 0],
          flags: [1, 1, 2, 1, 2, 2],
          extra: { 2: { message: 'test' } },
        }),
        '2': current2,
        '3': makeProto(3, { ...update3, name: 'track3' }),
      });
    });

    it('should filter outliers on incremental update when lastOutlierFixSec is present and skip on subsequent updates', () => {
      const filterSpy = vi.spyOn(common, 'filterLiveTrackOutliers');

      // Current client track contains a cold-start glitch at Punjab (t=0) and 2 Bir points (t=60, t=120)
      const currentTrack = makeProto(1, {
        name: 'pilot1',
        lat: [31.5, 32.05, 32.051],
        lon: [75.1, 76.7, 76.701],
        alt: [1000, 1000, 1000],
        timeSec: [0, 60, 120],
        flags: [LiveTrackFlag.Valid, LiveTrackFlag.Valid, LiveTrackFlag.Valid],
        gndAlt: [0, 0, 0],
        extra: {},
      });

      // Server update brings 3 more Bir points (now 5 Bir points total vs 1 Punjab), reaches confidence,
      // and sets lastOutlierFixSec = 0
      const serverDelta: protos.LiveTrack = {
        lat: [32.052, 32.053, 32.054],
        lon: [76.702, 76.703, 76.704],
        alt: [1000, 1000, 1000],
        timeSec: [180, 240, 300],
        flags: [LiveTrackFlag.Valid, LiveTrackFlag.Valid, LiveTrackFlag.Valid],
        gndAlt: [0, 0, 0],
        extra: {},
        lastOutlierFixSec: 0,
      };

      const diffTrack = differentialEncodeLiveTrack(serverDelta, 1, 'pilot1');
      diffTrack.lastOutlierFixSec = 0;
      const updates = protos.LiveDifferentialTrackGroup.create({
        tracks: [diffTrack],
      });

      const updated = updateLiveTracks({ '1': currentTrack }, [updates]);
      expect(filterSpy).toHaveBeenCalledTimes(1);
      expect(updated['1'].timeSec).toEqual([60, 120, 180, 240, 300]);
      expect(updated['1'].lat[0]).toBeCloseTo(32.05);
      expect(updated['1'].lastOutlierFixSec).toBe(0);

      // Subsequent update arrives with matching lastOutlierFixSec = 0.
      // We include a point that filterLiveTrackOutliers would prune as an outlier (> 300 km/h spike).
      // Since lastOutlierFixSec is unchanged, the client skips filtering and retains the fix.
      const nextServerDelta: protos.LiveTrack = {
        lat: [31.5], // Punjab jump: 150 km away in 60s (> 300 km/h)
        lon: [75.1],
        alt: [1000],
        timeSec: [360],
        flags: [LiveTrackFlag.Valid],
        gndAlt: [0],
        extra: {},
        lastOutlierFixSec: 0,
      };
      const nextDiffTrack = differentialEncodeLiveTrack(nextServerDelta, 1, 'pilot1');
      nextDiffTrack.lastOutlierFixSec = 0;
      const nextUpdates = protos.LiveDifferentialTrackGroup.create({
        tracks: [nextDiffTrack],
      });

      const updated2 = updateLiveTracks({ '1': updated['1'] }, [nextUpdates]);
      // Assert that filterLiveTrackOutliers was NOT called again
      expect(filterSpy).toHaveBeenCalledTimes(1);
      expect(updated2['1'].timeSec).toEqual([60, 120, 180, 240, 300, 360]);
      // The spike is retained because filtering was skipped
      expect(updated2['1'].lat[5]).toBeCloseTo(31.5);
      expect(updated2['1'].lastOutlierFixSec).toBe(0);

      filterSpy.mockRestore();
    });

    it('merges multiple groups in order and simplifies each merged pilot once', () => {
      const simplifySpy = vi.spyOn(common, 'simplifyLiveTrack');
      const bucket = (timeSec: number[]): protos.LiveTrack => ({
        timeSec,
        lat: timeSec.map(() => 45),
        lon: timeSec.map(() => 6),
        alt: timeSec.map(() => 1000),
        gndAlt: timeSec.map(() => 0),
        flags: timeSec.map(() => 1),
        extra: {},
      });
      const groups = [
        [100, 200],
        [200, 300],
        [300, 400],
      ].map((timeSec) =>
        protos.LiveDifferentialTrackGroup.create({
          tracks: [differentialEncodeLiveTrack(bucket(timeSec), 1, 'pilot')],
        }),
      );

      const updated = updateLiveTracks({}, groups);
      expect(updated['1'].timeSec).toEqual([100, 200, 300, 400]);
      expect(simplifySpy).toHaveBeenCalledTimes(1);
      simplifySpy.mockRestore();
    });

    it('filters outliers once after merging all the groups when markers change across groups', () => {
      const filterSpy = vi.spyOn(common, 'filterLiveTrackOutliers');
      const bucket = (timeSec: number[], lastOutlierFixSec: number): protos.LiveTrack => ({
        timeSec,
        lat: timeSec.map(() => 45),
        lon: timeSec.map(() => 6),
        alt: timeSec.map(() => 1000),
        gndAlt: timeSec.map(() => 0),
        flags: timeSec.map(() => 1),
        extra: {},
        lastOutlierFixSec,
      });
      // Buckets written at different times carry different markers.
      const groups = [bucket([100, 200], 10), bucket([200, 300], 20), bucket([300, 400], 30)].map((track) =>
        protos.LiveDifferentialTrackGroup.create({ tracks: [differentialEncodeLiveTrack(track, 1, 'pilot')] }),
      );

      const updated = updateLiveTracks({}, groups);
      expect(updated['1'].timeSec).toEqual([100, 200, 300, 400]);
      expect(filterSpy).toHaveBeenCalledTimes(1);
      expect(filterSpy.mock.calls[0][0].timeSec).toEqual([100, 200, 300, 400]);
      // The marker of the newest group is acknowledged.
      expect(updated['1'].lastOutlierFixSec).toBe(30);
      filterSpy.mockRestore();
    });

    it('purges cached outlier bursts when signaled by server', () => {
      // Client has 2 valid points and 2 consecutive outlier spikes cached
      const cachedTrack = makeProto(1, {
        name: 'pilot1',
        lat: [32.05, 32.051, 31.5, 31.501], // 2 Bir, 2 Punjab spikes
        lon: [76.7, 76.701, 75.1, 75.101],
        alt: [1000, 1000, 1000, 1000],
        timeSec: [0, 60, 120, 180],
        flags: [LiveTrackFlag.Valid, LiveTrackFlag.Valid, LiveTrackFlag.Valid, LiveTrackFlag.Valid],
        gndAlt: [0, 0, 0, 0],
        extra: {},
      });

      const serverDelta: protos.LiveTrack = {
        lat: [32.052],
        lon: [76.702],
        alt: [1000],
        timeSec: [240],
        flags: [LiveTrackFlag.Valid],
        gndAlt: [0],
        extra: {},
        lastOutlierFixSec: 180,
      };

      const diffTrack = differentialEncodeLiveTrack(serverDelta, 1, 'pilot1');
      diffTrack.lastOutlierFixSec = 180;
      const updates = protos.LiveDifferentialTrackGroup.create({
        tracks: [diffTrack],
      });

      const updated = updateLiveTracks({ '1': cachedTrack }, [updates]);
      // Both cached Punjab outliers (120 and 180) are pruned despite total valid fixes < 5
      expect(updated['1'].timeSec).toEqual([0, 60, 240]);
      expect(updated['1'].lastOutlierFixSec).toBe(180);
    });

    it('purges cached cold-start outlier bursts and handles retention-trimmed client tracks', () => {
      // 1. Cold-start outliers at t=0, 30 followed by valid fixes at t=60, 120
      const cachedColdStart = makeProto(1, {
        name: 'pilot1',
        lat: [31.5, 31.501, 32.05],
        lon: [75.1, 75.101, 76.7],
        alt: [1000, 1000, 1000],
        timeSec: [0, 30, 60],
        flags: [LiveTrackFlag.Valid, LiveTrackFlag.Valid, LiveTrackFlag.Valid],
        gndAlt: [0, 0, 0],
        extra: {},
      });

      const delta1: protos.LiveTrack = {
        lat: [32.051],
        lon: [76.701],
        alt: [1000],
        timeSec: [120],
        flags: [LiveTrackFlag.Valid],
        gndAlt: [0],
        extra: {},
        lastOutlierFixSec: 30,
      };
      const diff1 = differentialEncodeLiveTrack(delta1, 1, 'pilot1');
      diff1.lastOutlierFixSec = 30;

      const updated1 = updateLiveTracks({ '1': cachedColdStart }, [
        protos.LiveDifferentialTrackGroup.create({ tracks: [diff1] }),
      ]);
      expect(updated1['1'].timeSec).toEqual([60, 120]);
      expect(updated1['1'].lastOutlierFixSec).toBe(30);

      // 2. Client retention trimmed earlier points so client track starts at t=5000
      const trimmedClientTrack = makeProto(2, {
        name: 'pilot2',
        lat: [32.05, 31.5], // valid at 5000, spike at 5060
        lon: [76.7, 75.1],
        alt: [1000, 1000],
        timeSec: [5000, 5060],
        flags: [LiveTrackFlag.Valid, LiveTrackFlag.Valid],
        gndAlt: [0, 0],
        extra: {},
      });
      const delta2: protos.LiveTrack = {
        lat: [32.051],
        lon: [76.701],
        alt: [1000],
        timeSec: [5120],
        flags: [LiveTrackFlag.Valid],
        gndAlt: [0],
        extra: {},
        lastOutlierFixSec: 5060,
      };
      const diff2 = differentialEncodeLiveTrack(delta2, 2, 'pilot2');
      diff2.lastOutlierFixSec = 5060;

      const updated2 = updateLiveTracks({ '2': trimmedClientTrack }, [
        protos.LiveDifferentialTrackGroup.create({ tracks: [diff2] }),
      ]);
      expect(updated2['2'].timeSec).toEqual([5000, 5120]);
      expect(updated2['2'].lastOutlierFixSec).toBe(5060);
    });

    it('acknowledges lastOutlierFixSec even when client track has no outliers to prune (avoiding infinite re-filtering)', () => {
      const filterSpy = vi.spyOn(common, 'filterLiveTrackOutliers');

      // Client track is already clean (never received the outlier)
      const cachedTrack = makeProto(1, {
        name: 'pilot1',
        lat: [32.05],
        lon: [76.7],
        alt: [1000],
        timeSec: [60],
        flags: [LiveTrackFlag.Valid],
        gndAlt: [0],
        extra: {},
      });

      // Server update arrives with lastOutlierFixSec = 0 (pruned server-side before sending)
      const serverDelta: protos.LiveTrack = {
        lat: [32.051],
        lon: [76.701],
        alt: [1000],
        timeSec: [120],
        flags: [LiveTrackFlag.Valid],
        gndAlt: [0],
        extra: {},
        lastOutlierFixSec: 0,
      };

      const diffTrack = differentialEncodeLiveTrack(serverDelta, 1, 'pilot1');
      diffTrack.lastOutlierFixSec = 0;
      const updates1 = protos.LiveDifferentialTrackGroup.create({
        tracks: [diffTrack],
      });

      const updated1 = updateLiveTracks({ '1': cachedTrack }, [updates1]);
      // Marker IS acknowledged even though nothing was pruned on client
      expect(updated1['1'].lastOutlierFixSec).toBe(0);
      expect(filterSpy).toHaveBeenCalledTimes(1);

      // Next incremental update with matching lastOutlierFixSec = 0 does NOT re-run filter
      const nextServerDelta: protos.LiveTrack = {
        lat: [32.052],
        lon: [76.702],
        alt: [1000],
        timeSec: [180],
        flags: [LiveTrackFlag.Valid],
        gndAlt: [0],
        extra: {},
        lastOutlierFixSec: 0,
      };

      const nextDiffTrack = differentialEncodeLiveTrack(nextServerDelta, 1, 'pilot1');
      nextDiffTrack.lastOutlierFixSec = 0;
      const updates2 = protos.LiveDifferentialTrackGroup.create({
        tracks: [nextDiffTrack],
      });

      const updated2 = updateLiveTracks({ '1': updated1['1'] }, [updates2]);
      // Filter was NOT called again
      expect(filterSpy).toHaveBeenCalledTimes(1);
      expect(updated2['1'].lastOutlierFixSec).toBe(0);

      filterSpy.mockRestore();
    });
  });

  describe('getFetchParameters', () => {
    it('should return incremental M5 when lastFetchAgeSec <= M5', () => {
      expect(getFetchParameters(100, LiveTrackDurationSec.H12)).toEqual({
        isIncremental: true,
        buckets: [LiveTrackBucket.M5],
      });
      expect(getFetchParameters(LiveTrackDurationSec.M5, LiveTrackDurationSec.H12)).toEqual({
        isIncremental: true,
        buckets: [LiveTrackBucket.M5],
      });
    });

    it('should return incremental M20 when lastFetchAgeSec <= M20 and > M5', () => {
      expect(getFetchParameters(600, LiveTrackDurationSec.H12)).toEqual({
        isIncremental: true,
        buckets: [LiveTrackBucket.M20],
      });
      expect(getFetchParameters(LiveTrackDurationSec.M20, LiveTrackDurationSec.H12)).toEqual({
        isIncremental: true,
        buckets: [LiveTrackBucket.M20],
      });
    });

    it('should return full H12 + M20 when historySec <= H12 and last fetch is old', () => {
      expect(getFetchParameters(3600, LiveTrackDurationSec.H12)).toEqual({
        isIncremental: false,
        buckets: [LiveTrackBucket.H12, LiveTrackBucket.M20],
      });
      expect(getFetchParameters(3600, 40 * 60)).toEqual({
        isIncremental: false,
        buckets: [LiveTrackBucket.H12, LiveTrackBucket.M20],
      });
    });

    it('should return H24 + H12 + M20 when historySec <= H24 and > H12 and last fetch is old', () => {
      expect(getFetchParameters(3600, LiveTrackDurationSec.H24)).toEqual({
        isIncremental: false,
        buckets: [LiveTrackBucket.H24, LiveTrackBucket.H12, LiveTrackBucket.M20],
      });
    });

    it('should return H48 + H24 + H12 + M20 when historySec > H24 and last fetch is old', () => {
      expect(getFetchParameters(3600, LiveTrackDurationSec.H48)).toEqual({
        isIncremental: false,
        buckets: [LiveTrackBucket.H48, LiveTrackBucket.H24, LiveTrackBucket.H12, LiveTrackBucket.M20],
      });
    });
  });
});
