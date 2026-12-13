import type * as protos from '../protos';
import { isGroundAltitudeValid } from './altitude';
import { TRACK_GAP_MIN } from './live-track';
import { findIndexes, lerp, lerpAngleDegree, lerpLonDegree } from './math';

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
 * Single point snapshot returned on demand by `getTrackFix()` or `sampleTrack()`.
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
  /** Heading in degrees. */
  heading?: number;
  /** Filtered camera look-at latitude in decimal degrees. */
  lookAtLat?: number;
  /** Filtered camera look-at longitude in decimal degrees. */
  lookAtLon?: number;
  /** Bitwise live-tracking flags. */
  flags?: number;
  /** Optional text message attached to this fix. */
  message?: string;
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
  /** Maximum distance in meters between any two consecutive fixes (when precomputed). */
  maxDistance?: number;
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
 * Computes spatial, temporal, ground-elevation, and optional telemetry bounds in a single pass
 * (without computing `maxDistance`).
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
    minVx: hasVx ? minVx : undefined,
    maxVx: hasVx ? maxVx : undefined,
    minVz: hasVz ? minVz : undefined,
    maxVz: hasVz ? maxVz : undefined,
  };
}

/**
 * Returns a single fix snapshot at the given index, converting invalid ground-altitude sentinels to `undefined`.
 *
 * @param track - The track to read from.
 * @param index - Zero-based fix index.
 * @returns The `TrackFix` at `index`, or `undefined` if out of bounds.
 */
export function getTrackFix(track: Track, index: number): TrackFix | undefined {
  if (index < 0 || index >= track.timeSec.length) {
    return undefined;
  }

  const rawGnd = track.gndAlt?.[index];
  return {
    lat: track.lat[index],
    lon: track.lon[index],
    alt: track.alt[index],
    timeSec: track.timeSec[index],
    gndAlt: isGroundAltitudeValid(rawGnd) ? rawGnd : undefined,
    vx: track.vx?.[index] ?? track.extra?.[index]?.speed,
    vz: track.vz?.[index],
    heading: track.heading?.[index],
    lookAtLat: track.lookAtLat?.[index],
    lookAtLon: track.lookAtLon?.[index],
    flags: track.flags?.[index],
    message: track.extra?.[index]?.message,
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

  if (beforeIndex === afterIndex) {
    return validBefore ? rawBefore : undefined;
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
 * @param timeSec - Target timestamp in epoch seconds.
 * @param fallbackToAlt - When `true`, replaces invalid sentinel endpoints with flight `alt` before interpolating (prevents blending toward 9999).
 * @returns Sampled ground elevation in meters, or `undefined` if ground elevation is unavailable.
 */
export function sampleTrackGndAlt(track: TrackFixes, timeSec: number, fallbackToAlt = true): number | undefined {
  if (!track.gndAlt || track.gndAlt.length !== track.timeSec.length || track.timeSec.length === 0) {
    return undefined;
  }
  const { beforeIndex, afterIndex } = findIndexes(track.timeSec, timeSec);
  const t1 = track.timeSec[beforeIndex];
  const t2 = track.timeSec[afterIndex];
  const w = t1 === t2 ? 0 : (timeSec - t1) / (t2 - t1);
  return interpolateGndAltAtIndices(track, beforeIndex, afterIndex, w, fallbackToAlt);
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
 * @param opts - Sampling options (`fallbackGndToAlt` defaults to `true`).
 * @returns Interpolated `TrackFix`, or `undefined` if the track is empty.
 */
export function sampleTrack(
  track: Track,
  timeSec: number,
  opts?: { fallbackGndToAlt?: boolean },
): TrackFix | undefined {
  const len = track.timeSec.length;
  if (len === 0) {
    return undefined;
  }

  const { beforeIndex, afterIndex } = findIndexes(track.timeSec, timeSec);
  const t1 = track.timeSec[beforeIndex];
  const t2 = track.timeSec[afterIndex];
  const w = t1 === t2 ? 0 : (timeSec - t1) / (t2 - t1);
  const fallbackGndToAlt = opts?.fallbackGndToAlt ?? true;

  const lat = lerp(track.lat[beforeIndex], track.lat[afterIndex], w);
  const lon = lerpLonDegree(track.lon[beforeIndex], track.lon[afterIndex], w);
  const alt = lerp(track.alt[beforeIndex], track.alt[afterIndex], w);
  const gndAlt = interpolateGndAltAtIndices(track, beforeIndex, afterIndex, w, fallbackGndToAlt);

  const vx = track.vx && track.vx.length === len ? lerp(track.vx[beforeIndex], track.vx[afterIndex], w) : undefined;
  const vz = track.vz && track.vz.length === len ? lerp(track.vz[beforeIndex], track.vz[afterIndex], w) : undefined;
  const heading =
    track.heading && track.heading.length === len
      ? lerpAngleDegree(track.heading[beforeIndex], track.heading[afterIndex], w)
      : undefined;
  const lookAtLat =
    track.lookAtLat && track.lookAtLat.length === len
      ? lerp(track.lookAtLat[beforeIndex], track.lookAtLat[afterIndex], w)
      : undefined;
  const lookAtLon =
    track.lookAtLon && track.lookAtLon.length === len
      ? lerpLonDegree(track.lookAtLon[beforeIndex], track.lookAtLon[afterIndex], w)
      : undefined;

  return {
    lat,
    lon,
    alt,
    timeSec,
    gndAlt,
    vx,
    vz,
    heading,
    lookAtLat,
    lookAtLon,
  };
}

/**
 * Returns the starting index of the last segment in a track.
 * A track is split into segments when there is a gap strictly greater than `gapMin` minutes.
 *
 * @param timeSec - Array of fix timestamps in epoch seconds.
 * @param gapMin - Maximum gap duration in minutes before starting a new segment (defaults to `TRACK_GAP_MIN`).
 * @returns The start index of the last segment (`0` if no gap exists).
 */
export function getLastSegmentStartIndex(timeSec: number[], gapMin = TRACK_GAP_MIN): number {
  const maxGapSec = gapMin * 60;
  for (let i = timeSec.length - 1; i > 0; i--) {
    if (timeSec[i] - timeSec[i - 1] > maxGapSec) {
      return i;
    }
  }
  return 0;
}

/**
 * Returns a copy of `track` sliced to `[startIndex, endIndex)`, reindexing `extra` entries, dropping `gndAlt`
 * if no valid ground elevation remains, and recomputing bounds (`maxDistance` is preserved from `track` as a valid upper bound).
 *
 * @param track - Source track to slice.
 * @param startIndex - Inclusive start index.
 * @param endIndex - Exclusive end index (defaults to `track.timeSec.length`).
 * @returns Sliced track with updated bounds (or the original `track` if the slice covers the full range).
 */
export function sliceTrack<T extends Track>(track: T, startIndex: number, endIndex = track.timeSec.length): T {
  const len = track.timeSec.length;
  const start = Math.max(0, startIndex);
  const end = Math.min(len, endIndex);
  if (start === 0 && end === len) {
    return track;
  }

  const timeSec = start >= end ? [] : track.timeSec.slice(start, end);
  const lat = start >= end ? [] : track.lat.slice(start, end);
  const lon = start >= end ? [] : track.lon.slice(start, end);
  const alt = start >= end ? [] : track.alt.slice(start, end);

  const slicedGnd = track.gndAlt?.length === len && start < end ? track.gndAlt.slice(start, end) : undefined;

  const vx = track.vx?.length === len ? (start >= end ? [] : track.vx.slice(start, end)) : undefined;
  const vz = track.vz?.length === len ? (start >= end ? [] : track.vz.slice(start, end)) : undefined;
  const heading = track.heading?.length === len ? (start >= end ? [] : track.heading.slice(start, end)) : undefined;
  const lookAtLat =
    track.lookAtLat?.length === len ? (start >= end ? [] : track.lookAtLat.slice(start, end)) : undefined;
  const lookAtLon =
    track.lookAtLon?.length === len ? (start >= end ? [] : track.lookAtLon.slice(start, end)) : undefined;
  const flags = track.flags?.length === len ? (start >= end ? [] : track.flags.slice(start, end)) : undefined;

  let extra: Record<number, protos.LiveExtra> | undefined;
  if (track.extra) {
    extra = {};
    if (start < end) {
      for (const index in track.extra) {
        const srcIndex = Number(index);
        if (srcIndex >= start && srcIndex < end) {
          const item = track.extra[srcIndex];
          if (item) {
            extra[srcIndex - start] = item;
          }
        }
      }
    }
  }

  const bounds = computeTrackBounds({ lat, lon, alt, timeSec, gndAlt: slicedGnd, vx, vz });
  const gndAlt = bounds.minGndAlt != null ? slicedGnd : undefined;

  return {
    ...track,
    ...bounds,
    lat,
    lon,
    alt,
    timeSec,
    gndAlt,
    vx,
    vz,
    heading,
    lookAtLat,
    lookAtLon,
    flags,
    extra,
  };
}

/**
 * Returns the active segment of a track (the last segment after any gap strictly greater than `gapMin` minutes).
 *
 * @param track - Full track.
 * @param gapMin - Maximum gap duration in minutes (defaults to `TRACK_GAP_MIN`).
 * @returns Track representing only the last segment, or the original track if no gap exists.
 */
export function getActiveTrackSegment<T extends Track>(track: T, gapMin = TRACK_GAP_MIN): T {
  if (track.timeSec.length === 0) {
    return track;
  }
  return sliceTrack(track, getLastSegmentStartIndex(track.timeSec, gapMin));
}
