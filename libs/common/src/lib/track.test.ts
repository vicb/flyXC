import { describe, expect, it } from 'vitest';

import { NO_GROUND_ALTITUDE } from './altitude';
import type { LiveTrack, Track } from './track';
import {
  computeTrackBounds,
  getActiveTrackSegment,
  getLastSegmentStartIndex,
  getTrackFix,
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

describe('getTrackFix', () => {
  it('returns undefined for out-of-bounds indices', () => {
    const track = makeTrack();
    expect(getTrackFix(track, -1)).toBeUndefined();
    expect(getTrackFix(track, 2)).toBeUndefined();
  });

  it('returns fix snapshot with sentinel gndAlt sanitized to undefined and live extra fields', () => {
    const track: LiveTrack = {
      ...makeTrack({
        isLive: true,
        gndAlt: [500, NO_GROUND_ALTITUDE],
        vx: undefined,
        vz: undefined,
      }),
      isLive: true,
      flags: [1, 2],
      extra: { 1: { speed: 42, message: 'Landing OK' } },
    };

    expect(getTrackFix(track, 0)).toEqual({
      lat: 45.0,
      lon: 6.0,
      alt: 1000,
      timeSec: 100,
      gndAlt: 500,
      vx: undefined,
      vz: undefined,
      heading: undefined,
      lookAtLat: undefined,
      lookAtLon: undefined,
      flags: 1,
      message: undefined,
    });

    expect(getTrackFix(track, 1)).toEqual({
      lat: 45.2,
      lon: 6.2,
      alt: 1200,
      timeSec: 200,
      gndAlt: undefined,
      vx: 42,
      vz: undefined,
      heading: undefined,
      lookAtLat: undefined,
      lookAtLon: undefined,
      flags: 2,
      message: 'Landing OK',
    });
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
    const track = makeTrack({
      heading: [100, 200],
      lookAtLat: [44.0, 44.2],
      lookAtLon: [5.0, 5.2],
    });
    const fix = sampleTrack(track, 150);
    expect(fix?.lat).toBeCloseTo(45.1, 6);
    expect(fix?.lon).toBeCloseTo(6.1, 6);
    expect(fix?.alt).toBeCloseTo(1100, 6);
    expect(fix?.gndAlt).toBeCloseTo(600, 6);
    expect(fix?.vx).toBeCloseTo(30, 6);
    expect(fix?.vz).toBeCloseTo(3, 6);
    expect(fix?.heading).toBeCloseTo(150, 6);
    expect(fix?.lookAtLat).toBeCloseTo(44.1, 6);
    expect(fix?.lookAtLon).toBeCloseTo(5.1, 6);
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

    // With fallbackToAlt=true: invalid endpoint 2100 falls back to alt=2500, midpoint is (1000+2500)/2 = 1750
    expect(sampleTrackGndAlt(track, 2050, true)).toBe(1750);
    expect(sampleTrack(track, 2050, { fallbackGndToAlt: true })?.gndAlt).toBe(1750);
    expect(sampleTrackGndAlt(track, 2100, true)).toBe(2500);

    // With fallbackToAlt=false: invalid endpoint yields undefined
    expect(sampleTrackGndAlt(track, 2050, false)).toBeUndefined();
    expect(sampleTrackGndAlt(track, 2000, false)).toBe(1000);
    expect(sampleTrackGndAlt(track, 2100, false)).toBeUndefined();
    expect(sampleTrack(track, 2050, { fallbackGndToAlt: false })?.gndAlt).toBeUndefined();
  });

  it('returns undefined when gndAlt is absent', () => {
    const track = makeTrack({ gndAlt: undefined });
    expect(sampleTrackGndAlt(track, 150)).toBeUndefined();
    expect(sampleTrack(track, 150)?.gndAlt).toBeUndefined();
  });

  it('interpolates heading across the 360-degree wrap-around boundary', () => {
    const track = makeTrack({
      timeSec: [100, 200],
      lat: [45, 45.1],
      lon: [6, 6.1],
      alt: [1000, 1100],
      gndAlt: undefined,
      heading: [350, 10],
    });
    expect(sampleTrack(track, 150)?.heading).toBe(0);
    expect(sampleTrack(track, 125)?.heading).toBe(355);
  });

  it('interpolates lon and lookAtLon across the antimeridian along the shortest arc', () => {
    const track = makeTrack({
      timeSec: [100, 200],
      lat: [0, 0],
      lon: [179.9, -179.9],
      lookAtLat: [0, 0],
      lookAtLon: [179.9, -179.9],
      alt: [1000, 1000],
      gndAlt: undefined,
    });
    expect(sampleTrackLatLonAlt(track, 150)?.lon).toBeCloseTo(-180, 6);
    expect(sampleTrackLatLonAlt(track, 175)?.lon).toBeCloseTo(-179.95, 6);
    const fix = sampleTrack(track, 150);
    expect(fix?.lon).toBeCloseTo(-180, 6);
    expect(fix?.lookAtLon).toBeCloseTo(-180, 6);
  });
});

describe('getLastSegmentStartIndex', () => {
  it('returns 0 when track has no gaps or is empty', () => {
    expect(getLastSegmentStartIndex([])).toBe(0);
    expect(getLastSegmentStartIndex([100, 200, 300], 60)).toBe(0);
  });

  it('returns the index after the last gap exceeding gapMin minutes', () => {
    expect(getLastSegmentStartIndex([100, 200, 5000, 5100, 9000, 9100], 60)).toBe(4);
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

    const active = getActiveTrackSegment(track, 60);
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
  });

  it('returns empty arrays when slice range is empty', () => {
    const track = makeTrack();
    const empty = sliceTrack(track, 2, 2);
    expect(empty.timeSec).toEqual([]);
    expect(empty.minTimeSec).toBe(0);
    expect(empty.maxAlt).toBe(0);
  });
});
