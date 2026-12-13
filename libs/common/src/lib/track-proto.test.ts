import { describe, expect, it } from 'vitest';

import type { LiveTrack as LiveTrackProto } from '../protos/live-track';
import * as protos from '../protos/track';
import { getLastMessage, isEmergencyTrack, LiveTrackFlag, NO_GROUND_ALTITUDE } from './live-track';
import { diffEncodeArray32bit } from './math';
import {
  addAirspaces,
  addGroundAltitude,
  computeGroundSpeed,
  computeVerticalSpeed,
  diffEncodeAirspaces,
  diffEncodeTrack,
  liveProtoToTrack,
  metaGroupsToTracks,
  protoToTrack,
  withComputedMetrics,
} from './track-proto';

describe('computeGroundSpeed', () => {
  it('handles empty and single-point inputs', () => {
    expect(computeGroundSpeed([], [], [], 60)).toEqual({
      maxVx: 0,
      minVx: 0,
      vx: [],
    });
    expect(computeGroundSpeed([45], [5], [10], 60)).toEqual({
      maxVx: 0,
      minVx: 0,
      vx: [0],
    });
  });

  it('computes correct speed for a 2-point track', () => {
    // Two coordinates along equator 0.001 deg lon apart ~ 111m
    const lat = [0, 0];
    const lon = [0, 0.001];
    const times = [0, 10]; // 10s -> ~11.1m/s -> ~40 km/h
    const { maxVx, minVx, vx } = computeGroundSpeed(lat, lon, times, 20);
    expect(vx.length).toBe(2);
    expect(vx[0]).toBeCloseTo(40, 0);
    expect(vx[1]).toBeCloseTo(40, 0);
    expect(minVx).toBeCloseTo(40, 0);
    expect(maxVx).toBeCloseTo(40, 0);
  });

  it('computes 0 km/h for stationary tracks', () => {
    const lat = [45, 45, 45, 45];
    const lon = [6, 6, 6, 6];
    const times = [0, 10, 20, 30];
    const { maxVx, minVx, vx } = computeGroundSpeed(lat, lon, times, 60);
    expect(vx).toEqual([0, 0, 0, 0]);
    expect(minVx).toBe(0);
    expect(maxVx).toBe(0);
  });

  it('handles duplicate timestamps without returning NaN or Infinity', () => {
    const lat = [45, 45.001, 45.001, 45.002];
    const lon = [6, 6, 6, 6];
    const times = [0, 10, 10, 20];
    const { vx } = computeGroundSpeed(lat, lon, times, 60);
    expect(vx.every((val) => Number.isFinite(val))).toBe(true);
  });

  it('smooths speeds over the specified sliding window', () => {
    // Stationary for 30s, then moving for 30s
    const lat = [0, 0, 0, 0, 0, 0, 0];
    const lon = [0, 0, 0, 0, 0.001, 0.002, 0.003];
    const times = [0, 10, 20, 30, 40, 50, 60];
    const { vx } = computeGroundSpeed(lat, lon, times, 40);
    // Initial stationary fix
    expect(vx[0]).toBe(0);
    // Transition point is smoothed
    expect(vx[3]).toBeGreaterThan(0);
    // Moving speed at t=60
    expect(vx[6]).toBeGreaterThan(0);
  });

  it('keeps non-zero speed at the last fix for sparse intervals (> windowSec)', () => {
    const lat = [0, 0, 0];
    const lon = [0, 0.001, 0.002];
    const times = [2000, 2100, 2200];
    const { vx } = computeGroundSpeed(lat, lon, times, 60);
    expect(vx[0]).toBeCloseTo(4, 0);
    expect(vx[1]).toBeCloseTo(4, 0);
    expect(vx[2]).toBeCloseTo(4, 0);
  });
});

describe('computeVerticalSpeed', () => {
  it('computes 0 m/s for level flight', () => {
    const alt = [1000, 1000, 1000, 1000];
    const times = [0, 10, 20, 30];
    const { maxVz, minVz, vz } = computeVerticalSpeed(alt, times);
    expect(vz).toEqual([0, 0, 0, 0]);
    expect(minVz).toBe(0);
    expect(maxVz).toBe(0);
  });

  it('computes correct vertical speed for steady climb', () => {
    // Climbing 20m every 10s = 2 m/s
    const alt = [1000, 1020, 1040, 1060, 1080];
    const times = [0, 10, 20, 30, 40];
    const { maxVz, minVz, vz } = computeVerticalSpeed(alt, times);
    expect(vz).toEqual([2, 2, 2, 2, 2]);
    expect(minVz).toBe(2);
    expect(maxVz).toBe(2);
  });

  it('computes correct negative vertical speed for descent', () => {
    // Sinking 30m every 10s = -3 m/s
    const alt = [1000, 970, 940, 910];
    const times = [0, 10, 20, 30];
    const { maxVz, minVz, vz } = computeVerticalSpeed(alt, times);
    expect(vz).toEqual([-3, -3, -3, -3]);
    expect(minVz).toBe(-3);
    expect(maxVz).toBe(-3);
  });

  it('handles empty input gracefully', () => {
    const { maxVz, minVz, vz } = computeVerticalSpeed([], []);
    expect(vz).toEqual([]);
    expect(minVz).toBe(0);
    expect(maxVz).toBe(0);
  });

  it('keeps non-zero vario at the last fix for sparse intervals (> windowSec)', () => {
    const alt = [2200, 2500, 2300];
    const times = [2000, 2100, 2200];
    const { vz } = computeVerticalSpeed(alt, times, 60);
    expect(vz).toEqual([3, -2, -2]);
  });
});

describe('protoToTrack, addGroundAltitude, addAirspaces, metaGroupsToTracks', () => {
  it('converts a differential protos.Track into a unified Track with isLive=false and gndAlt=undefined', () => {
    const rawTrack = protos.Track.create({
      pilot: 'Jane Doe',
      lat: [45.0, 45.001],
      lon: [6.0, 6.001],
      alt: [1000, 1020],
      timeSec: [1000, 1010],
    });
    const track = protoToTrack('42-0', diffEncodeTrack(rawTrack), true);

    expect(track.id).toBe('42-0');
    expect(track.name).toBe('Jane Doe');
    expect(track.isLive).toBe(false);
    expect(track.isPostProcessed).toBe(true);
    expect(track.gndAlt).toBeUndefined();
    expect(track.minGndAlt).toBeUndefined();
    expect(track.minTimeSec).toBe(1000);
    expect(track.maxTimeSec).toBe(1010);
    expect(track.minAlt).toBe(1000);
    expect(track.maxAlt).toBe(1020);
    expect(track.vx).toBeUndefined();
    expect(track.vz).toBeUndefined();
    expect(track.heading).toBeUndefined();
    expect(track.lookAtLat).toBeUndefined();
    expect(track.lookAtLon).toBeUndefined();
  });

  it('attaches ground altitude and airspaces and updates minGndAlt', () => {
    const rawTrack = protos.Track.create({
      pilot: 'Jane Doe',
      lat: [45.0, 45.001],
      lon: [6.0, 6.001],
      alt: [1000, 1020],
      timeSec: [1000, 1010],
    });
    const trackGroupBin = protos.TrackGroup.toBinary({ tracks: [diffEncodeTrack(rawTrack)] });
    const groundAltitudeGroupBin = protos.GroundAltitudeGroup.toBinary({
      groundAltitudes: [{ altitudes: diffEncodeArray32bit([450, 420]), hasErrors: false }],
    });
    const airspacesGroupBin = protos.AirspacesGroup.toBinary({
      airspaces: [
        diffEncodeAirspaces(
          protos.Airspaces.create({
            startSec: [1000],
            endSec: [1010],
            name: ['TMA'],
            top: [2000],
            bottom: [500],
            flags: [0],
            into: [true],
            icaoClass: [3],
            type: [1],
            activity: [0],
          }),
        ),
      ],
    });

    const tracks = metaGroupsToTracks([
      protos.MetaTrackGroup.create({
        id: 7,
        numPostprocess: 1,
        trackGroupBin,
        groundAltitudeGroupBin,
        airspacesGroupBin,
      }),
    ]);

    expect(tracks).toHaveLength(1);
    expect(tracks[0].id).toBe('7-0');
    expect(tracks[0].gndAlt).toEqual([450, 420]);
    expect(tracks[0].minGndAlt).toBe(420);
    expect(tracks[0].airspaces?.name).toEqual(['TMA']);

    // Direct addGroundAltitude ignores mismatched lengths
    const partial = protoToTrack('8-0', diffEncodeTrack(rawTrack), false);
    addGroundAltitude(partial, protos.GroundAltitude.create({ altitudes: [100], hasErrors: false }));
    expect(partial.gndAlt).toBeUndefined();

    // Ground altitudes without any valid value are dropped
    addGroundAltitude(
      partial,
      protos.GroundAltitude.create({
        altitudes: diffEncodeArray32bit(partial.lat.map(() => NO_GROUND_ALTITUDE)),
        hasErrors: true,
      }),
    );
    expect(partial.gndAlt).toBeUndefined();
    expect(partial.minGndAlt).toBeUndefined();

    addAirspaces(
      partial,
      diffEncodeAirspaces(
        protos.Airspaces.create({
          startSec: [1000],
          endSec: [1010],
          name: ['CTR'],
          top: [1500],
          bottom: [0],
          flags: [0],
          into: [false],
          icaoClass: [3],
          type: [0],
          activity: [0],
        }),
      ),
    );
    expect(partial.airspaces?.name).toEqual(['CTR']);
  });
});

describe('withComputedMetrics', () => {
  it('lazily computes vx, vz, and speed bounds for recorded and live tracks and caches by reference', () => {
    const rawTrack = protos.Track.create({
      pilot: 'Jane Doe',
      lat: [45.0, 45.001, 45.002],
      lon: [6.0, 6.001, 6.002],
      alt: [1000, 1100, 1200],
      timeSec: [1000, 1100, 1200],
    });
    const recorded = protoToTrack('42-0', diffEncodeTrack(rawTrack), true);
    const enrichedRecorded = withComputedMetrics(recorded);
    expect(enrichedRecorded).not.toBe(recorded);
    expect(enrichedRecorded.vx).toHaveLength(3);
    expect(enrichedRecorded.vz).toEqual([1, 1, 1]);
    expect(enrichedRecorded.minVz).toBe(1);
    expect(enrichedRecorded.maxVz).toBe(1);
    expect(withComputedMetrics(recorded)).toBe(enrichedRecorded);

    // A new track reference with updated alt (e.g. after spike filtering) recomputes vz while reusing vx.
    const refiltered = { ...recorded, alt: [1000, 1200, 1400] };
    const enrichedRefiltered = withComputedMetrics(refiltered);
    expect(enrichedRefiltered).not.toBe(enrichedRecorded);
    expect(enrichedRefiltered.vx).toBe(enrichedRecorded.vx);
    expect(enrichedRefiltered.vz).toEqual([2, 2, 2]);

    // Attaching metadata without changing lat/lon/alt/timeSec reuses both cached vx and vz arrays.
    const withGndAlt = { ...refiltered, gndAlt: [500, 500, 500] };
    const enrichedWithGndAlt = withComputedMetrics(withGndAlt);
    expect(enrichedWithGndAlt.vx).toBe(enrichedRefiltered.vx);
    expect(enrichedWithGndAlt.vz).toBe(enrichedRefiltered.vz);

    // Replacing only the timestamps recomputes both vx and vz.
    const slower = { ...withGndAlt, timeSec: [1000, 1200, 1400] };
    const enrichedSlower = withComputedMetrics(slower);
    expect(enrichedSlower.vx).not.toBe(enrichedWithGndAlt.vx);
    expect(enrichedSlower.vx![1]).toBeCloseTo(enrichedWithGndAlt.vx![1] / 2, 6);
    expect(enrichedSlower.vz).toEqual([1, 1, 1]);

    // Works identically for live tracks.
    const live = liveProtoToTrack({
      id: 99,
      name: 'Live Pilot',
      lat: [45.0, 45.001, 45.002],
      lon: [6.0, 6.001, 6.002],
      alt: [2000, 2300, 2100],
      gndAlt: [1000, 1000, 1000],
      timeSec: [2000, 2100, 2200],
      flags: [0, 0, 0],
      extra: {},
    });
    const enrichedLive = withComputedMetrics(live);
    expect(enrichedLive.vx).toHaveLength(3);
    expect(enrichedLive.vz).toEqual([3, -2, -2]);
    expect(enrichedLive.minVz).toBe(-2);
    expect(enrichedLive.maxVz).toBe(3);
    expect(withComputedMetrics(live)).toBe(enrichedLive);
  });

  it('returns tracks with fewer than 2 fixes or already populated vx/vz unchanged', () => {
    const single = liveProtoToTrack({
      id: 1,
      name: 'Single',
      lat: [45.0],
      lon: [6.0],
      alt: [1000],
      gndAlt: [500],
      timeSec: [1000],
      flags: [0],
      extra: {},
    });
    expect(withComputedMetrics(single)).toBe(single);

    const precomputed = {
      ...single,
      lat: [45.0, 45.1],
      alt: [1000, 1100],
      timeSec: [1000, 1100],
      vx: [1, 1],
      vz: [1, 1],
    };
    expect(withComputedMetrics(precomputed)).toBe(precomputed);
  });

  it('reuses cached speed/vario arrays when metadata is attached to a copy of the track (Immer-style)', () => {
    const track = protoToTrack(
      '1-0',
      protos.Track.create({
        pilot: 'Pilot',
        lat: [4500000, 4501000],
        lon: [600000, 600000],
        alt: [1000, 1100],
        timeSec: [1000, 1020],
      }),
      false,
    );

    const first = withComputedMetrics(track);
    expect(first.gndAlt).toBeUndefined();

    // Reducers mutate an Immer draft which yields a new track object sharing the unchanged arrays.
    const withGnd = { ...track };
    addGroundAltitude(withGnd, protos.GroundAltitude.create({ altitudes: [500, 100] }));
    const afterGnd = withComputedMetrics(withGnd);
    expect(afterGnd).not.toBe(first);
    expect(afterGnd.gndAlt).toEqual([500, 600]);
    expect(afterGnd.minGndAlt).toBe(500);
    expect(afterGnd.vx).toBe(first.vx);

    const withAsp = { ...withGnd };
    addAirspaces(
      withAsp,
      protos.Airspaces.create({
        startSec: [1000],
        endSec: [1020],
        name: ['CTR'],
        category: ['CTR'],
        top: [2000],
        bottom: [0],
        flags: [0],
      }),
    );
    const afterAsp = withComputedMetrics(withAsp);
    expect(afterAsp).not.toBe(afterGnd);
    expect(afterAsp.airspaces?.name).toEqual(['CTR']);
    expect(afterAsp.vz).toBe(first.vz);
  });
});

describe('liveProtoToTrack', () => {
  it('converts protos.LiveTrack to unified LiveTrack with bounds and zero-copy arrays', () => {
    const gndAlt = [500, NO_GROUND_ALTITUDE];
    const proto: LiveTrackProto = {
      id: 42,
      name: 'Live Pilot',
      lat: [45.0, 45.1],
      lon: [6.0, 6.1],
      alt: [1200, 1400],
      gndAlt,
      timeSec: [1000, 1060],
      flags: [LiveTrackFlag.Valid, LiveTrackFlag.Valid | LiveTrackFlag.Emergency],
      extra: { 1: { speed: 35, message: 'SOS' } },
      lastOutlierFixSec: 900,
    };

    const unified = liveProtoToTrack(proto);
    expect(unified.id).toBe('42');
    expect(unified.name).toBe('Live Pilot');
    expect(unified.isLive).toBe(true);
    expect(unified.lat).toBe(proto.lat);
    expect(unified.gndAlt).toBe(gndAlt);
    expect(unified.minGndAlt).toBe(500);
    expect(unified.minAlt).toBe(1200);
    expect(unified.maxAlt).toBe(1400);
    expect(unified.minTimeSec).toBe(1000);
    expect(unified.maxTimeSec).toBe(1060);
    expect(unified.maxDistance).toBeGreaterThan(0);
    expect(unified.lastOutlierFixSec).toBe(900);
    expect(isEmergencyTrack(unified)).toBe(true);
    expect(getLastMessage(unified)).toEqual({ timeSec: 1060, text: 'SOS' });
  });

  it('drops gndAlt when all ground altitudes are invalid sentinels or the length mismatches', () => {
    const proto: LiveTrackProto = {
      idStr: 'aviant-9',
      lat: [45.0, 45.1],
      lon: [6.0, 6.1],
      alt: [1200, 1400],
      gndAlt: [NO_GROUND_ALTITUDE, 10001],
      timeSec: [1000, 1060],
      flags: [0, 0],
      extra: {},
    };

    const unified = liveProtoToTrack(proto);
    expect(unified.id).toBe('aviant-9');
    expect(unified.name).toBe('');
    expect(unified.gndAlt).toBeUndefined();
    expect(unified.minGndAlt).toBeUndefined();

    expect(liveProtoToTrack({ ...proto, gndAlt: [500] }).gndAlt).toBeUndefined();
  });
});
