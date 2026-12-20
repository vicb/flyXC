import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { Track } from '@flyxc/common';
import { computeTrack } from 'glide-ratio';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { createMockTrack } from '../redux/selectors/test-helpers';
import { computeGlideRatio, loadGlideRatio } from './glide-ratio';

const METERS_PER_DEG_LAT = 111_320;

/** Builds a track from per-fix arrays, using the selector mock for the other fields. */
function makeTrack(lat: number[], lon: number[], alt: number[], timeSec: number[]): Track {
  return { ...createMockTrack('t', timeSec, alt), lat, lon };
}

/** Straight descent north: ~111 m per fix, losing `sinkPerFix` m per fix (1 s apart). */
function straightDescent(n: number, sinkPerFix: number): Track {
  const idx = Array.from({ length: n }, (_, i) => i);
  return makeTrack(
    idx.map((i) => 46 + i * 0.001),
    idx.map(() => 6),
    idx.map((i) => 2000 - i * sinkPerFix),
    idx.map((i) => i + 1),
  );
}

/**
 * Straight flight, a 6 deg/s turn, then straight flight again, at 25 m/s (1 fix per second).
 *
 * @param beforeSec - Duration of the first straight leg.
 * @param turnSec - Duration of the turn.
 * @param afterSec - Duration of the last straight leg.
 * @param sinkBefore - Altitude lost per second before and during the turn.
 * @param sinkAfter - Altitude lost per second after the turn.
 */
function thermalTrack(
  beforeSec: number,
  turnSec: number,
  afterSec: number,
  sinkBefore: number,
  sinkAfter: number,
): Track {
  let lat = 46;
  let lon = 6;
  let trk = 0;
  let alt = 2000;
  const lats: number[] = [];
  const lons: number[] = [];
  const alts: number[] = [];
  const times: number[] = [];
  for (let t = 1; t <= beforeSec + turnSec + afterSec; t++) {
    if (t > beforeSec && t <= beforeSec + turnSec) {
      trk = (trk + 6) % 360;
    }
    const rad = (trk * Math.PI) / 180;
    lat += (25 * Math.cos(rad)) / METERS_PER_DEG_LAT;
    lon += (25 * Math.sin(rad)) / (METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
    alt -= t <= beforeSec + turnSec ? sinkBefore : sinkAfter;
    lats.push(lat);
    lons.push(lon);
    alts.push(alt);
    times.push(t);
  }
  return makeTrack(lats, lons, alts, times);
}

describe('glide-ratio before load', () => {
  it('returns undefined before load', () => {
    expect(computeGlideRatio(straightDescent(60, 10))).toBeUndefined();
  });
});

describe('glide-ratio', () => {
  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const wasmPath = require.resolve('glide-ratio/glide_ratio_bg.wasm');
    await loadGlideRatio(readFileSync(wasmPath));
  });

  it('plots the glide ratio averaged over the profile window', () => {
    // Glide 10:1 for 60 s, then 20:1: the averaged series lags behind the instantaneous one.
    const n = 90;
    const idx = Array.from({ length: n }, (_, i) => i);
    let alt = 2000;
    const alts = idx.map((i) => (alt -= i < 60 ? 11.132 : 5.566));
    const track = makeTrack(
      idx.map((i) => 46 + i * 0.001),
      idx.map(() => 6),
      alts,
      idx.map((i) => i + 1),
    );
    const out = computeTrack(
      Float64Array.from(track.lat),
      Float64Array.from(track.lon),
      Float64Array.from(track.alt),
      Float64Array.from(track.timeSec),
      'paraglider',
    );
    const expected = out.averageGr[n - 1];
    const instantaneous = out.gr[n - 1];
    out.free();
    expect(Math.abs(expected - instantaneous)).toBeGreaterThan(0.5);
    expect(computeGlideRatio(track)?.gr[n - 1]).toBe(expected);
  });

  it('exposes the raw averaged glide ratio computed by the wasm', () => {
    // Climbing: the wasm reports a negative glide ratio.
    const track = straightDescent(150, -2);
    const out = computeTrack(
      Float64Array.from(track.lat),
      Float64Array.from(track.lon),
      Float64Array.from(track.alt),
      Float64Array.from(track.timeSec),
      'paraglider',
    );
    const expected = Array.from(out.averageGr);
    out.free();
    const series = computeGlideRatio(track);
    expect(series?.averageGr).toEqual(expected);
    expect(series?.averageGr[149]).toBeLessThan(0);
    expect(series?.gr[149]).toBe(expected[149]);
  });

  it('shows the glide ratio of each leg around a thermal', () => {
    // 10:1 before the turn, 5:1 after it.
    const series = computeGlideRatio(thermalTrack(120, 60, 120, 2.5, 5));
    const gr = series?.gr ?? [];
    expect(gr[100]).toBeGreaterThan(9.5);
    expect(gr[100]).toBeLessThan(10.5);
    // Circling: the wasm freezes the averaged glide ratio, it is drawn as having no glide ratio.
    expect(gr[150]).toBe(Infinity);
    expect(series?.circling[150]).toBe(true);
    expect(series?.circling[100]).toBe(false);
    expect(gr[299]).toBeGreaterThan(4.7);
    expect(gr[299]).toBeLessThan(5.3);
  });

  it('marks a motionless track as all gaps', () => {
    const n = 150;
    const track = makeTrack(
      Array(n).fill(46),
      Array(n).fill(6),
      Array(n).fill(2000),
      Array.from({ length: n }, (_, i) => i + 1),
    );
    const series = computeGlideRatio(track);
    expect(series?.gr).toHaveLength(n);
    expect(series?.gr.every((v) => Number.isNaN(v))).toBe(true);
  });

  it('keeps flat glides as computed by the wasm, beyond 100:1', () => {
    const series = computeGlideRatio(straightDescent(150, 0.6));
    expect(series?.gr[149]).toBeGreaterThan(100);
    expect(series?.gr[149]).toBe(series?.averageGr[149]);
  });

  it('shows glides flatter than 200:1 as having no glide ratio (wasm-glide-ratio reports them invalid)', () => {
    const series = computeGlideRatio(straightDescent(150, 0.4));
    expect(series?.gr[149]).toBe(Infinity);
  });

  it('keeps negative glide ratios (climbing) as computed by the wasm', () => {
    const series = computeGlideRatio(straightDescent(150, -2));
    expect(series?.gr[149]).toBeLessThan(-40);
    expect(series?.gr[149]).toBeGreaterThan(-70);
    for (const climbRate of [-0.6, -80]) {
      const climb = computeGlideRatio(straightDescent(150, climbRate));
      expect(climb?.gr[149]).toBe(climb?.averageGr[149]);
    }
  });

  it('keeps steep glides as computed by the wasm, below 2:1', () => {
    const series = computeGlideRatio(straightDescent(150, 80));
    expect(series?.gr[149]).toBeLessThan(2);
    expect(series?.gr[149]).toBe(series?.averageGr[149]);
  });

  it('returns the cached series for the same arrays', () => {
    const track = straightDescent(60, 10);
    expect(computeGlideRatio(track)).toBe(computeGlideRatio({ ...track }));
  });

  it('recomputes when lat changes', () => {
    const track = straightDescent(60, 10);
    const first = computeGlideRatio(track);
    const longer = straightDescent(61, 10);
    const second = computeGlideRatio(longer);
    expect(second).not.toBe(first);
    expect(second?.gr.length).toBe(61);
  });

  it('handles duplicate and non-increasing timestamps', () => {
    const track = straightDescent(10, 10);
    const timeSec = [1, 2, 2, 3, 2, 4, 5, 6, 7, 8];
    const series = computeGlideRatio({ ...track, timeSec });
    expect(series?.gr.length).toBe(timeSec.length);
  });

  it('returns undefined instead of throwing when the wasm rejects the track', () => {
    const track = straightDescent(10, 10);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(computeGlideRatio({ ...track, lon: track.lon.slice(1) })).toBeUndefined();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('does not compute again a track that the wasm rejected', () => {
    const track = straightDescent(10, 10);
    const rejected = { ...track, lon: track.lon.slice(1) };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    computeGlideRatio(rejected);
    computeGlideRatio(rejected);
    expect(computeGlideRatio(rejected)).toBeUndefined();
    expect(consoleError).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('returns undefined for tracks with fewer than 2 fixes', () => {
    expect(computeGlideRatio(straightDescent(1, 10))).toBeUndefined();
  });
});
