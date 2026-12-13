import type * as protos from '../protos';
import { isGroundAltitudeValid } from './altitude';
import { approximateDistanceSquared } from './distance';
import { TRACK_GAP_MIN } from './live-track';
import { findIndexes, lerp, lerpLonDegree } from './math';

/**
 * Minimal parallel-array track fixes shared by parsers, elevation, airspaces, and storage.
 */
export interface TrackFixes {
  /** Latitude in decimal degrees. */
  lat: number[];
  /** Longitude in decimal degrees. */
  lon: number[];
  /** GPS altitude in meters. */
  alt: number[];
  /** Monotonically increasing timestamps in epoch seconds. */
  timeSec: number[];
  /** Optional ground elevation in meters (invalid points use `NO_GROUND_ALTITUDE` / `9999..10005`). */
  gndAlt?: number[];
}

/**
 * Single point snapshot returned by `sampleTrack()`.
 */
export interface TrackFix {
  /** Latitude in decimal degrees. */
  lat: number;
  /** Longitude in decimal degrees. */
  lon: number;
  /** GPS altitude in meters. */
  alt: number;
  /** Timestamp in epoch seconds. */
  timeSec: number;
  /** Validated ground elevation in meters, or `undefined` if unavailable/invalid. */
  gndAlt?: number;
  /** Horizontal ground speed in km/h. */
  vx?: number;
  /** Vertical speed (variometer) in m/s. */
  vz?: number;
}

/**
 * Precomputed spatial, temporal, and telemetry bounds for a track.
 */
export interface TrackBounds {
  /** Minimum GPS altitude in meters. */
  minAlt: number;
  /** Maximum GPS altitude in meters. */
  maxAlt: number;
  /** Minimum valid ground elevation in meters, if any valid ground altitude exists. */
  minGndAlt?: number;
  /** First fix timestamp in epoch seconds. */
  minTimeSec: number;
  /** Last fix timestamp in epoch seconds. */
  maxTimeSec: number;
  /** Minimum latitude in decimal degrees. */
  minLat: number;
  /** Maximum latitude in decimal degrees. */
  maxLat: number;
  /** Minimum longitude in decimal degrees. */
  minLon: number;
  /** Maximum longitude in decimal degrees. */
  maxLon: number;
  /**
   * Maximum distance in meters between any two consecutive fixes,
   * using the equirectangular approximation (`approximateDistanceSquared`) also used by `findClosestFix`.
   */
  maxDistance: number;
  /** Minimum horizontal speed in km/h (if `vx` is present). */
  minVx?: number;
  /** Maximum horizontal speed in km/h (if `vx` is present). */
  maxVx?: number;
  /** Minimum vertical speed in m/s (if `vz` is present). */
  minVz?: number;
  /** Maximum vertical speed in m/s (if `vz` is present). */
  maxVz?: number;
}

/**
 * Unified flight track representation (plain serializable object).
 * Safe for Redux, Immer, and Web Worker structured clone with zero rehydration.
 */
export interface Track extends TrackFixes, TrackBounds {
  /** Unique track identifier. */
  id: string;
  /** Display name of the pilot or track. */
  name: string;
  /** Whether this track originates from live tracking. */
  isLive: boolean;

  /** Horizontal ground speed in km/h (same length as `timeSec` when present). */
  vx?: number[];
  /** Vertical speed in m/s (same length as `timeSec` when present). */
  vz?: number[];
  /** Heading in degrees (same length as `timeSec` when present). */
  heading?: number[];
  /** Filtered camera look-at latitude (same length as `timeSec` when present). */
  lookAtLat?: number[];
  /** Filtered camera look-at longitude (same length as `timeSec` when present). */
  lookAtLon?: number[];

  /** Whether the track has been post-processed on the server (recorded tracks). */
  isPostProcessed?: boolean;
  /** Intersected airspaces along the track (recorded tracks). */
  airspaces?: protos.Airspaces;

  /** Per-fix live tracking bit flags (live tracks). */
  flags?: number[];
  /** Sparse map from fix index to extra live metadata (live tracks). */
  extra?: Record<number, protos.LiveExtra>;
  /** Latest timestamp (sec) of an outlier fix pruned in the active segment (live tracks). */
  lastOutlierFixSec?: number;
}

/**
 * Narrowed `Track` type for live-tracking tracks where `flags` and `extra` are always present.
 */
export interface LiveTrack extends Track {
  isLive: true;
  flags: number[];
  extra: Record<number, protos.LiveExtra>;
}

/**
 * Computes spatial, temporal, ground-elevation, step-distance, and optional telemetry bounds in a single pass.
 *
 * `maxDistance` uses the allocation-free equirectangular approximation and a single `Math.sqrt`.
 *
 * @param track - Parallel coordinate/time arrays and optional `vx` / `vz` arrays.
 * @returns Computed `TrackBounds` object.
 */
export function computeTrackBounds(track: TrackFixes & { vx?: number[]; vz?: number[] }): TrackBounds {
  const { lat, lon, alt, timeSec, gndAlt, vx, vz } = track;
  const len = timeSec.length;
  if (len === 0) {
    return {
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
    };
  }

  let minAlt = alt[0];
  let maxAlt = alt[0];
  let minLat = lat[0];
  let maxLat = lat[0];
  let minLon = lon[0];
  let maxLon = lon[0];
  let maxDistanceSq = 0;

  const hasGndAlt = gndAlt != null && gndAlt.length === len;
  let minGndAlt = hasGndAlt && isGroundAltitudeValid(gndAlt[0]) ? gndAlt[0] : Infinity;

  const hasVx = vx != null && vx.length === len;
  let minVx = hasVx ? vx[0] : Infinity;
  let maxVx = hasVx ? vx[0] : -Infinity;

  const hasVz = vz != null && vz.length === len;
  let minVz = hasVz ? vz[0] : Infinity;
  let maxVz = hasVz ? vz[0] : -Infinity;

  for (let i = 1; i < len; i++) {
    const a = alt[i];
    if (a < minAlt) minAlt = a;
    if (a > maxAlt) maxAlt = a;

    const la = lat[i];
    if (la < minLat) minLat = la;
    if (la > maxLat) maxLat = la;

    const lo = lon[i];
    if (lo < minLon) minLon = lo;
    if (lo > maxLon) maxLon = lo;

    const distanceSq = approximateDistanceSquared(lat[i - 1], lon[i - 1], la, lo);
    if (distanceSq > maxDistanceSq) maxDistanceSq = distanceSq;

    if (hasGndAlt) {
      const g = gndAlt[i];
      if (isGroundAltitudeValid(g) && g < minGndAlt) {
        minGndAlt = g;
      }
    }
    if (hasVx) {
      const v = vx[i];
      if (v < minVx) minVx = v;
      if (v > maxVx) maxVx = v;
    }
    if (hasVz) {
      const v = vz[i];
      if (v < minVz) minVz = v;
      if (v > maxVz) maxVz = v;
    }
  }

  return {
    minAlt,
    maxAlt,
    minGndAlt: Number.isFinite(minGndAlt) ? minGndAlt : undefined,
    minTimeSec: timeSec[0],
    maxTimeSec: timeSec[len - 1],
    minLat,
    maxLat,
    minLon,
    maxLon,
    maxDistance: Math.sqrt(maxDistanceSq),
    minVx: hasVx ? minVx : undefined,
    maxVx: hasVx ? maxVx : undefined,
    minVz: hasVz ? minVz : undefined,
    maxVz: hasVz ? maxVz : undefined,
  };
}

/**
 * Resolves ground elevation between two bounding fix indices, handling `NO_GROUND_ALTITUDE` sentinels.
 */
function interpolateGndAltAtIndices(
  track: TrackFixes,
  beforeIndex: number,
  afterIndex: number,
  w: number,
  fallbackToAlt: boolean,
): number | undefined {
  if (!track.gndAlt || track.gndAlt.length !== track.timeSec.length) {
    return undefined;
  }
  const rawBefore = track.gndAlt[beforeIndex];
  const rawAfter = track.gndAlt[afterIndex];
  const validBefore = isGroundAltitudeValid(rawBefore);
  const validAfter = isGroundAltitudeValid(rawAfter);

  if (fallbackToAlt) {
    const gBefore = validBefore ? rawBefore : track.alt[beforeIndex];
    const gAfter = validAfter ? rawAfter : track.alt[afterIndex];
    return lerp(gBefore, gAfter, w);
  }

  if (validBefore && validAfter) {
    return lerp(rawBefore, rawAfter, w);
  }
  return undefined;
}

/**
 * Samples ground altitude at a given timestamp, safely handling `NO_GROUND_ALTITUDE` sentinel values.
 *
 * @param track - Track fixes containing `timeSec`, `alt`, and optional `gndAlt`.
 * Invalid sentinel endpoints are replaced with the flight `alt` before interpolating (prevents blending toward 9999).
 *
 * @param timeSec - Target timestamp in epoch seconds.
 * @returns Sampled ground elevation in meters, or `undefined` if `gndAlt` is unavailable.
 */
export function sampleTrackGndAlt(track: TrackFixes, timeSec: number): number | undefined {
  if (!track.gndAlt || track.gndAlt.length !== track.timeSec.length || track.timeSec.length === 0) {
    return undefined;
  }
  const { beforeIndex, afterIndex } = findIndexes(track.timeSec, timeSec);
  const t1 = track.timeSec[beforeIndex];
  const t2 = track.timeSec[afterIndex];
  const w = t1 === t2 ? 0 : (timeSec - t1) / (t2 - t1);
  return interpolateGndAltAtIndices(track, beforeIndex, afterIndex, w, true);
}

/**
 * Samples `{ lat, lon, alt }` at the given timestamp using a single binary search and scalar interpolation.
 *
 * @param track - Track fixes containing `timeSec`, `lat`, `lon`, and `alt`.
 * @param timeSec - Target timestamp in epoch seconds.
 * @returns Interpolated `{ lat, lon, alt }` position, or `undefined` if the track is empty.
 */
export function sampleTrackLatLonAlt(
  track: TrackFixes,
  timeSec: number,
): { lat: number; lon: number; alt: number } | undefined {
  if (track.timeSec.length === 0) {
    return undefined;
  }
  const { beforeIndex, afterIndex } = findIndexes(track.timeSec, timeSec);
  const t1 = track.timeSec[beforeIndex];
  const t2 = track.timeSec[afterIndex];
  const w = t1 === t2 ? 0 : (timeSec - t1) / (t2 - t1);
  return {
    lat: lerp(track.lat[beforeIndex], track.lat[afterIndex], w),
    lon: lerpLonDegree(track.lon[beforeIndex], track.lon[afterIndex], w),
    alt: lerp(track.alt[beforeIndex], track.alt[afterIndex], w),
  };
}

/**
 * Samples coordinates and available telemetry at the given timestamp using a single binary search.
 *
 * @param track - The track to sample.
 * @param timeSec - Target timestamp in epoch seconds.
 * @param fallbackGndToAlt - Whether invalid ground altitudes are replaced with the flight altitude before
 *   interpolating (see `sampleTrackGndAlt`). When `false`, `gndAlt` is `undefined` unless both endpoints are valid.
 * @returns Interpolated `TrackFix`, or `undefined` if the track is empty.
 */
export function sampleTrack(track: Track, timeSec: number, fallbackGndToAlt = true): TrackFix | undefined {
  const len = track.timeSec.length;
  if (len === 0) {
    return undefined;
  }

  const { beforeIndex, afterIndex } = findIndexes(track.timeSec, timeSec);
  const t1 = track.timeSec[beforeIndex];
  const t2 = track.timeSec[afterIndex];
  const w = t1 === t2 ? 0 : (timeSec - t1) / (t2 - t1);

  return {
    lat: lerp(track.lat[beforeIndex], track.lat[afterIndex], w),
    lon: lerpLonDegree(track.lon[beforeIndex], track.lon[afterIndex], w),
    alt: lerp(track.alt[beforeIndex], track.alt[afterIndex], w),
    timeSec,
    gndAlt: interpolateGndAltAtIndices(track, beforeIndex, afterIndex, w, fallbackGndToAlt),
    vx: track.vx?.length === len ? lerp(track.vx[beforeIndex], track.vx[afterIndex], w) : undefined,
    vz: track.vz?.length === len ? lerp(track.vz[beforeIndex], track.vz[afterIndex], w) : undefined,
  };
}

/**
 * Returns the starting index of the last segment in a track.
 * A track is split into segments when there is a gap strictly greater than `TRACK_GAP_MIN` minutes.
 *
 * @param timeSec - Array of fix timestamps in epoch seconds.
 * @returns The start index of the last segment (`0` if no gap exists).
 */
export function getLastSegmentStartIndex(timeSec: number[]): number {
  const maxGapSec = TRACK_GAP_MIN * 60;
  for (let i = timeSec.length - 1; i > 0; i--) {
    if (timeSec[i] - timeSec[i - 1] > maxGapSec) {
      return i;
    }
  }
  return 0;
}

/**
 * Slices an optional per-fix array, ignoring arrays whose length differs from the track.
 */
function sliceOptional(values: number[] | undefined, len: number, start: number): number[] | undefined {
  return values?.length === len ? values.slice(start) : undefined;
}

/**
 * Returns a copy of `track` from `startIndex` to the end, reindexing `extra` entries, dropping `gndAlt`
 * if no valid ground elevation remains, and recomputing all bounds (including `maxDistance`) for the slice.
 *
 * @param track - Source track to slice.
 * @param startIndex - Inclusive start index.
 * @returns Sliced track with updated bounds (or the original `track` if the slice covers the full range).
 */
export function sliceTrack<T extends Track>(track: T, startIndex: number): T {
  const len = track.timeSec.length;
  const start = Math.max(0, startIndex);
  if (start === 0) {
    return track;
  }

  const timeSec = track.timeSec.slice(start);
  const lat = track.lat.slice(start);
  const lon = track.lon.slice(start);
  const alt = track.alt.slice(start);
  const slicedGnd = sliceOptional(track.gndAlt, len, start);
  const vx = sliceOptional(track.vx, len, start);
  const vz = sliceOptional(track.vz, len, start);

  let extra: Record<number, protos.LiveExtra> | undefined;
  if (track.extra) {
    extra = {};
    for (const index in track.extra) {
      const srcIndex = Number(index);
      if (srcIndex >= start) {
        const item = track.extra[srcIndex];
        if (item) {
          extra[srcIndex - start] = item;
        }
      }
    }
  }

  const bounds = computeTrackBounds({ lat, lon, alt, timeSec, gndAlt: slicedGnd, vx, vz });

  return {
    ...track,
    ...bounds,
    lat,
    lon,
    alt,
    timeSec,
    gndAlt: bounds.minGndAlt != null ? slicedGnd : undefined,
    vx,
    vz,
    heading: sliceOptional(track.heading, len, start),
    lookAtLat: sliceOptional(track.lookAtLat, len, start),
    lookAtLon: sliceOptional(track.lookAtLon, len, start),
    // Live tracks require `flags`, which is empty when the tracker does not report any.
    flags: track.flags && (sliceOptional(track.flags, len, start) ?? []),
    extra,
  };
}

/**
 * Returns the active segment of a track (the last segment after any gap strictly greater than `TRACK_GAP_MIN`
 * minutes).
 *
 * @param track - Full track.
 * @returns Track representing only the last segment, or the original track if no gap exists.
 */
export function getActiveTrackSegment<T extends Track>(track: T): T {
  return sliceTrack(track, getLastSegmentStartIndex(track.timeSec));
}
