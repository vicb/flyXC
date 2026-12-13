import { describe, expect, it } from 'vitest';

import { NO_GROUND_ALTITUDE } from './altitude';
import type { LiveTrack, Track } from './track';
import {
  computeTrackBounds,
  getActiveTrackSegment,
  getLastSegmentStartIndex,
  sampleTrack,
  sampleTrackGndAlt,
  sampleTrackLatLonAlt,
  sliceTrack,
} from './track';

function makeTrack(overrides: Partial<Track> = {}): Track {
  const lat = overrides.lat ?? [45.0, 45.2];
  const lon = overrides.lon ?? [6.0, 6.2];
  const alt = overrides.alt ?? [1000, 1200];
  const timeSec = overrides.timeSec ?? [100, 200];
  const gndAlt = 'gndAlt' in overrides ? overrides.gndAlt : [500, 700];
  const vx = 'vx' in overrides ? overrides.vx : [20, 40];
  const vz = 'vz' in overrides ? overrides.vz : [2, 4];
  const bounds = computeTrackBounds({ lat, lon, alt, timeSec, gndAlt, vx, vz });
  return {
    id: '1-0',
    name: 'Test Pilot',
    isLive: false,
    ...bounds,
    lat,
    lon,
    alt,
    timeSec,
    gndAlt,
    vx,
    vz,
    ...overrides,
  };
}

describe('computeTrackBounds', () => {
  it('returns zeroed/undefined bounds for an empty track', () => {
    expect(computeTrackBounds({ lat: [], lon: [], alt: [], timeSec: [] })).toEqual({
      minAlt: 0,
      maxAlt: 0,
      minGndAlt: undefined,
      minTimeSec: 0,
      maxTimeSec: 0,
      minLat: 0,
      maxLat: 0,
      minLon: 0,
      maxLon: 0,
      maxDistance: 0,
      minVx: undefined,
      maxVx: undefined,
      minVz: undefined,
      maxVz: undefined,
    });
  });

  it('computes spatial, temporal, ground, and telemetry bounds in a single pass', () => {
    const bounds = computeTrackBounds({
      lat: [45.0, 45.1, 45.05],
      lon: [6.0, 6.2, 6.1],
      alt: [1200, 1500, 1100],
      timeSec: [1000, 1060, 1120],
      gndAlt: [NO_GROUND_ALTITUDE, 450, 10001],
      vx: [30, 50, 40],
      vz: [-1.5, 2.5, 0],
    });
    expect(bounds.minAlt).toBe(1100);
    expect(bounds.maxAlt).toBe(1500);
    expect(bounds.minGndAlt).toBe(450);
    expect(bounds.minTimeSec).toBe(1000);
    expect(bounds.maxTimeSec).toBe(1120);
    expect(bounds.minLat).toBe(45.0);
    expect(bounds.maxLat).toBe(45.1);
    expect(bounds.minLon).toBe(6.0);
    expect(bounds.maxLon).toBe(6.2);
    // Largest step is the first one (0.1 deg lat, 0.2 deg lon at ~45.05 deg): ~19.24 km.
    expect(bounds.maxDistance).toBeCloseTo(19_238.6, 0);
    expect(bounds.minVx).toBe(30);
    expect(bounds.maxVx).toBe(50);
    expect(bounds.minVz).toBe(-1.5);
    expect(bounds.maxVz).toBe(2.5);
  });

  it('leaves minGndAlt undefined when all ground altitudes are invalid sentinels', () => {
    const bounds = computeTrackBounds({
      lat: [45.0, 45.1],
      lon: [6.0, 6.1],
      alt: [1000, 1100],
      timeSec: [100, 200],
      gndAlt: [NO_GROUND_ALTITUDE, 10005],
    });
    expect(bounds.minGndAlt).toBeUndefined();
  });
});

describe('sampleTrack and sampleTrackGndAlt', () => {
  it('returns undefined for empty tracks', () => {
    const empty = makeTrack({
      lat: [],
      lon: [],
      alt: [],
      timeSec: [],
      gndAlt: undefined,
      vx: undefined,
      vz: undefined,
    });
    expect(sampleTrack(empty, 150)).toBeUndefined();
    expect(sampleTrackGndAlt(empty, 150)).toBeUndefined();
    expect(sampleTrackLatLonAlt(empty, 150)).toBeUndefined();
  });

  it('interpolates lat, lon, alt via sampleTrackLatLonAlt', () => {
    const track = makeTrack();
    expect(sampleTrackLatLonAlt(track, 150)).toEqual({ lat: 45.1, lon: 6.1, alt: 1100 });
  });

  it('clamps before start and after end, and handles single-fix tracks', () => {
    const single = makeTrack({
      lat: [45.0],
      lon: [6.0],
      alt: [1000],
      timeSec: [100],
      gndAlt: [500],
      vx: [20],
      vz: [1],
    });
    expect(sampleTrack(single, 50)).toMatchObject({ lat: 45.0, lon: 6.0, alt: 1000, gndAlt: 500, vx: 20, vz: 1 });
    expect(sampleTrack(single, 200)).toMatchObject({ lat: 45.0, lon: 6.0, alt: 1000, gndAlt: 500, vx: 20, vz: 1 });

    const track = makeTrack();
    expect(sampleTrack(track, 50)).toMatchObject({ lat: 45.0, lon: 6.0, alt: 1000, gndAlt: 500, vx: 20, vz: 2 });
    expect(sampleTrack(track, 300)).toMatchObject({ lat: 45.2, lon: 6.2, alt: 1200, gndAlt: 700, vx: 40, vz: 4 });
  });

  it('interpolates midpoint coordinates, ground altitude, and telemetry', () => {
    const track = makeTrack();
    const fix = sampleTrack(track, 150);
    expect(fix?.lat).toBeCloseTo(45.1, 6);
    expect(fix?.lon).toBeCloseTo(6.1, 6);
    expect(fix?.alt).toBeCloseTo(1100, 6);
    expect(fix?.gndAlt).toBeCloseTo(600, 6);
    expect(fix?.vx).toBeCloseTo(30, 6);
    expect(fix?.vz).toBeCloseTo(3, 6);
  });

  it('ignores telemetry arrays whose length does not match timeSec', () => {
    const fix = sampleTrack(makeTrack({ gndAlt: [500], vx: [20, 40, 60], vz: [2] }), 150);
    expect(fix?.gndAlt).toBeUndefined();
    expect(fix?.vx).toBeUndefined();
    expect(fix?.vz).toBeUndefined();
  });

  it('handles partial NO_GROUND_ALTITUDE / error sentinels without blending toward 9999', () => {
    const track = makeTrack({
      alt: [2200, 2500, 2300],
      timeSec: [2000, 2100, 2200],
      lat: [45.0, 45.1, 45.2],
      lon: [6.0, 6.1, 6.2],
      gndAlt: [1000, NO_GROUND_ALTITUDE, 10005],
      vx: undefined,
      vz: undefined,
    });

    // Falling back to alt: invalid endpoint 2100 falls back to alt=2500, midpoint is (1000+2500)/2 = 1750
    expect(sampleTrackGndAlt(track, 2050)).toBe(1750);
    expect(sampleTrack(track, 2050)?.gndAlt).toBe(1750);
    expect(sampleTrackGndAlt(track, 2100)).toBe(2500);

    // Without fallback: an invalid endpoint yields undefined
    expect(sampleTrack(track, 2050, false)?.gndAlt).toBeUndefined();
    expect(sampleTrack(track, 2000, false)?.gndAlt).toBe(1000);
    expect(sampleTrack(track, 2100, false)?.gndAlt).toBeUndefined();
  });

  it('returns undefined when gndAlt is absent', () => {
    const track = makeTrack({ gndAlt: undefined });
    expect(sampleTrackGndAlt(track, 150)).toBeUndefined();
    expect(sampleTrack(track, 150)?.gndAlt).toBeUndefined();
  });

  it('interpolates lon across the antimeridian along the shortest arc', () => {
    const track = makeTrack({
      timeSec: [100, 200],
      lat: [0, 0],
      lon: [179.9, -179.9],
      alt: [1000, 1000],
      gndAlt: undefined,
    });
    expect(sampleTrackLatLonAlt(track, 150)?.lon).toBeCloseTo(-180, 6);
    expect(sampleTrackLatLonAlt(track, 175)?.lon).toBeCloseTo(-179.95, 6);
    const fix = sampleTrack(track, 150);
    expect(fix?.lon).toBeCloseTo(-180, 6);
  });
});

describe('getLastSegmentStartIndex', () => {
  it('returns 0 when track has no gaps or is empty', () => {
    expect(getLastSegmentStartIndex([])).toBe(0);
    expect(getLastSegmentStartIndex([100, 200, 300])).toBe(0);
  });

  it('returns the index after the last gap exceeding TRACK_GAP_MIN minutes', () => {
    expect(getLastSegmentStartIndex([100, 200, 5000, 5100, 9000, 9100])).toBe(4);
  });
});

describe('sliceTrack and getActiveTrackSegment', () => {
  it('returns the original track reference when no slicing is needed', () => {
    const track = makeTrack();
    expect(sliceTrack(track, 0)).toBe(track);
    expect(getActiveTrackSegment(track)).toBe(track);
  });

  it('slices all parallel arrays, reindexes extra, drops all-invalid gndAlt, and recomputes bounds', () => {
    const track: LiveTrack = {
      ...makeTrack({
        id: '42',
        isLive: true,
        lat: [45.0, 45.1, 45.3, 45.4],
        lon: [6.0, 6.1, 6.3, 6.4],
        alt: [1000, 1100, 1200, 1300],
        timeSec: [100, 200, 5000, 5100],
        gndAlt: [500, 600, NO_GROUND_ALTITUDE, NO_GROUND_ALTITUDE],
        vx: undefined,
        vz: undefined,
      }),
      isLive: true,
      flags: [1, 2, 3, 4],
      extra: {
        0: { message: 'dropped' },
        2: { speed: 30, message: 'reindexed 0' },
        3: { speed: 45 },
      },
    };

    const active = getActiveTrackSegment(track);
    expect(active.timeSec).toEqual([5000, 5100]);
    expect(active.lat).toEqual([45.3, 45.4]);
    expect(active.lon).toEqual([6.3, 6.4]);
    expect(active.alt).toEqual([1200, 1300]);
    expect(active.gndAlt).toBeUndefined();
    expect(active.flags).toEqual([3, 4]);
    expect(active.extra).toEqual({
      0: { speed: 30, message: 'reindexed 0' },
      1: { speed: 45 },
    });
    expect(active.minTimeSec).toBe(5000);
    expect(active.maxTimeSec).toBe(5100);
    expect(active.minAlt).toBe(1200);
    expect(active.maxAlt).toBe(1300);

    // Live tracks without flags keep an empty array.
    expect(getActiveTrackSegment({ ...track, flags: [] }).flags).toEqual([]);
    expect(getActiveTrackSegment(makeTrack({ timeSec: [100, 5000] })).flags).toBeUndefined();
  });

  it('returns empty arrays when slicing past the end', () => {
    const track = makeTrack();
    const empty = sliceTrack(track, 2);
    expect(empty.timeSec).toEqual([]);
    expect(empty.minTimeSec).toBe(0);
    expect(empty.maxAlt).toBe(0);
  });
});
