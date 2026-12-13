import { getDistance } from 'geolib';
import { describe, expect, it } from 'vitest';

import { approximateDistanceSquared, findClosestFix } from './distance';
import type { Track } from './track';
import { computeTrackBounds } from './track';

describe('approximateDistanceSquared', () => {
  it('returns 0 for identical coordinates', () => {
    expect(approximateDistanceSquared(45.0, 6.0, 45.0, 6.0)).toBe(0);
  });

  it('matches geodesic distance squared within 0.5% for short distances (~1.5 km)', () => {
    const lat1 = 32.05;
    const lon1 = 76.7;
    const lat2 = 32.06;
    const lon2 = 76.71;

    const geolibDist = getDistance({ lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 });
    const approxDistSq = approximateDistanceSquared(lat1, lon1, lat2, lon2);
    const approxDist = Math.sqrt(approxDistSq);

    expect(approxDist).toBeCloseTo(geolibDist, -1); // within 10 meters
    const relativeError = Math.abs(approxDist - geolibDist) / geolibDist;
    expect(relativeError).toBeLessThan(0.003); // < 0.3% error
  });

  it('matches geodesic distance squared within 1% for medium distances (~50 km)', () => {
    const lat1 = 45.0;
    const lon1 = 6.0;
    const lat2 = 45.3;
    const lon2 = 6.4;

    const geolibDist = getDistance({ lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 });
    const approxDistSq = approximateDistanceSquared(lat1, lon1, lat2, lon2);
    const approxDist = Math.sqrt(approxDistSq);

    const relativeError = Math.abs(approxDist - geolibDist) / geolibDist;
    expect(relativeError).toBeLessThan(0.01); // < 1% error
  });

  it('correctly handles antimeridian / dateline crossings', () => {
    const lat1 = 0.0;
    const lon1 = 179.99;
    const lat2 = 0.0;
    const lon2 = -179.99;

    const geolibDist = getDistance({ lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 });
    const approxDistSq = approximateDistanceSquared(lat1, lon1, lat2, lon2);
    const approxDist = Math.sqrt(approxDistSq);

    expect(approxDist).toBeCloseTo(geolibDist, -1);
    const relativeError = Math.abs(approxDist - geolibDist) / geolibDist;
    expect(relativeError).toBeLessThan(0.01);
  });
});

function createTestTrack(id: string, isLive: boolean, lat: number[], lon: number[], timeSec: number[]): Track {
  const alt = timeSec.map(() => 1000);
  const bounds = computeTrackBounds({ lat, lon, alt, timeSec });
  return {
    id,
    name: `Pilot ${id}`,
    isLive,
    ...bounds,
    lat,
    lon,
    alt,
    timeSec,
  };
}

describe('findClosestFix', () => {
  it('returns undefined when tracks are empty or beyond 10km', () => {
    expect(findClosestFix([], 45.0, 6.0)).toBeUndefined();
    const far = createTestTrack('1-0', false, [46.0, 46.1], [7.0, 7.1], [100, 200]);
    expect(findClosestFix([far], 45.0, 6.0)).toBeUndefined();
  });

  it('finds the closest fix across both recorded and live tracks', () => {
    const recorded = createTestTrack('1-0', false, [45.0, 45.05], [6.0, 6.05], [100, 200]);
    const live = createTestTrack('42', true, [45.01, 45.001], [6.01, 6.001], [300, 400]);

    const found = findClosestFix([recorded, live], 45.0011, 6.0011);
    expect(found).toEqual({ track: live, timeSec: 400 });
  });

  it('handles stationary tracks where maxDistance is 0 without infinite loop', () => {
    const stationary = createTestTrack('99', true, [45.5, 45.5], [6.5, 6.5], [100, 200]);
    expect(stationary.maxDistance).toBe(0);
    expect(findClosestFix([stationary], 45.0, 6.0)).toBeUndefined();
    expect(findClosestFix([stationary], 45.5001, 6.5001)).toEqual({ track: stationary, timeSec: 100 });
  });

  it('skips distant tracks via bounding-box fast reject without scanning their fixes', () => {
    const distant = createTestTrack('distant', true, [10.0, 10.1], [20.0, 20.1], [100, 200]);
    // Replace lat[0] getter to throw if accessed, proving bbox rejection skipped the inner loop.
    Object.defineProperty(distant.lat, 0, {
      get() {
        throw new Error('Distant track fixes should not be scanned');
      },
    });
    const near = createTestTrack('near', false, [45.0, 45.001], [6.0, 6.001], [300, 400]);

    expect(findClosestFix([distant, near], 45.0011, 6.0011)).toEqual({ track: near, timeSec: 400 });
  });

  it('finds fixes across the antimeridian and near the poles without false bbox rejection', () => {
    const antimeridianTrack = createTestTrack('am', true, [0.0, 0.0], [179.98, 179.99], [100, 200]);
    expect(findClosestFix([antimeridianTrack], 0.0, -179.99)).toEqual({ track: antimeridianTrack, timeSec: 200 });

    const polarTrack = createTestTrack('pole', true, [89.999, 89.999], [0, 10], [300, 400]);
    expect(findClosestFix([polarTrack], 89.999, 180)).toEqual({ track: polarTrack, timeSec: 400 });
  });
});
