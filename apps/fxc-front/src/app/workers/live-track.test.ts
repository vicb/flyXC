import { differentialEncodeLiveTrack, protos } from '@flyxc/common';
import { describe, expect, it, vi } from 'vitest';

import * as liveTrackGeoJson from '../logic/live-track-geojson';
import { createLiveTrackMessageHandler } from './live-track';

function encodeGroup(tracks: Array<{ id: number; name: string; track: protos.LiveTrack }>): ArrayBuffer {
  const group = protos.LiveDifferentialTrackGroup.create({
    tracks: tracks.map(({ id, name, track }) => differentialEncodeLiveTrack(track, id, name)),
  });
  const bytes = protos.LiveDifferentialTrackGroup.toBinary(group);
  return new Uint8Array(bytes).buffer;
}

describe('createLiveTrackMessageHandler', () => {
  it('retains tracks in the worker, caches unchanged GeoJSON features, and drops expired tracks', () => {
    const spy = vi.spyOn(liveTrackGeoJson, 'trackToFeatures');
    try {
      const handle = createLiveTrackMessageHandler();

      const track1: protos.LiveTrack = {
        timeSec: [1000, 1060],
        lat: [45, 45.01],
        lon: [6, 6.01],
        alt: [1000, 1010],
        gndAlt: [500, 500],
        flags: [1, 1],
        extra: {},
      };
      const track2: protos.LiveTrack = {
        timeSec: [1000, 1060],
        lat: [46, 46.01],
        lon: [7, 7.01],
        alt: [1200, 1210],
        gndAlt: [600, 600],
        flags: [1, 1],
        extra: {},
      };

      // Full load computes features for both pilots.
      const res1 = handle(
        {
          buffers: [
            encodeGroup([
              { id: 1, name: 'Pilot 1', track: track1 },
              { id: 2, name: 'Pilot 2', track: track2 },
            ]),
          ],
          historySec: 3600,
          isIncremental: false,
        },
        1100,
      );
      expect(res1.tracks).toHaveLength(2);
      expect(res1.tracks[0].isLive).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2);

      // Incremental update with delta only for Pilot 1: Pilot 2's features are reused from cache.
      const delta1: protos.LiveTrack = {
        timeSec: [1120],
        lat: [45.02],
        lon: [6.02],
        alt: [1020],
        gndAlt: [500],
        flags: [1],
        extra: {},
      };
      spy.mockClear();
      const res2 = handle(
        {
          buffers: [encodeGroup([{ id: 1, name: 'Pilot 1', track: delta1 }])],
          historySec: 3600,
          isIncremental: true,
        },
        1200,
      );
      expect(res2.tracks).toHaveLength(2);
      expect(res2.tracks.find((t) => t.id === '1')?.timeSec).toEqual([1000, 1060, 1120]);
      expect(new Set(res2.geojson.features.map((f: any) => f.properties.pilotId ?? f.properties.id))).toEqual(
        new Set(['1', '2']),
      );
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0].id).toBe('1');
      // The unified track of the unchanged pilot is reused as-is (no new conversion nor bounds pass).
      expect(res2.tracks.find((t) => t.id === '2')).toBe(res1.tracks.find((t) => t.id === '2'));
      expect(res2.tracks.find((t) => t.id === '2')?.maxTimeSec).toBe(1060);

      // Advance time past Pilot 2's fixes (last fix at 1060) -> Pilot 2 is dropped, Pilot 1 is trimmed once.
      spy.mockClear();
      const res3 = handle(
        {
          buffers: [encodeGroup([])],
          historySec: 3600,
          isIncremental: true,
        },
        4700,
      );
      expect(res3.tracks.map((t) => t.id)).toEqual(['1']);
      expect(spy).toHaveBeenCalledTimes(1);

      // Subsequent empty incremental tick without trimming -> Pilot 1's features are reused from cache.
      spy.mockClear();
      const res4 = handle(
        {
          buffers: [encodeGroup([])],
          historySec: 3600,
          isIncremental: true,
        },
        4710,
      );
      expect(res4.tracks.map((t) => t.id)).toEqual(['1']);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('merges multiple disjoint/overlapping buckets sequentially on full load', () => {
    const handle = createLiveTrackMessageHandler();
    const bucketH24: protos.LiveTrack = {
      timeSec: [100, 200],
      lat: [45, 45.1],
      lon: [6, 6.1],
      alt: [1000, 1050],
      gndAlt: [500, 500],
      flags: [1, 1],
      extra: {},
    };
    const bucketH12: protos.LiveTrack = {
      timeSec: [200, 300],
      lat: [45.1, 45.2],
      lon: [6.1, 6.2],
      alt: [1050, 1100],
      gndAlt: [500, 500],
      flags: [1, 1],
      extra: {},
    };

    const res = handle(
      {
        buffers: [
          encodeGroup([{ id: 1, name: 'Pilot 1', track: bucketH24 }]),
          encodeGroup([{ id: 1, name: 'Pilot 1', track: bucketH12 }]),
        ],
        historySec: 2000,
        isIncremental: false,
      },
      1000,
    );

    expect(res.tracks).toHaveLength(1);
    expect(res.tracks[0].timeSec).toEqual([100, 200, 300]);
  });
});
