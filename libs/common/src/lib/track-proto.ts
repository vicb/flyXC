import { getDistance } from 'geolib';

import type * as liveProtos from '../protos/live-track';
import * as protos from '../protos/track';
import { isGroundAltitudeValid } from './altitude';
import { getLiveTrackId } from './live-track';
import { diffDecodeArray, diffEncodeArray32bit } from './math';
import type { LiveTrack, Track } from './track';
import { computeTrackBounds } from './track';

export type Point = {
  x: number;
  y: number;
};

export type LatLonAlt = {
  alt: number;
  lat: number;
  lon: number;
};

export type LatLon = Omit<LatLonAlt, 'alt'>;

// Creates a recorded track id from the datastore id and the group index.
export function createTrackId(groupId: number, groupIndex: number): string {
  return `${groupId}-${groupIndex}`;
}

// Extract the group id from the track id.
export function extractGroupId(trackId: string): number {
  const match = trackId.match(/^(\d+)-/);
  return match ? Number(match[1]) : -1;
}

/**
 * Converts a differential `protos.Track` into a unified `Track` with computed bounds.
 *
 * Speed and vertical speed (`vx`/`vz`) are computed lazily on demand via {@link withComputedMetrics}.
 *
 * @param id - Track identifier (`${groupId}-${groupIndex}`).
 * @param differentialTrack - Differential-encoded track proto.
 * @param isPostProcessed - Whether server post-processing has completed.
 * @returns A populated unified `Track`.
 */
export function protoToTrack(id: string, differentialTrack: protos.Track, isPostProcessed: boolean): Track {
  const track = diffDecodeTrack(differentialTrack);
  const bounds = computeTrackBounds(track);

  return {
    id,
    name: track.pilot,
    isLive: false,
    lat: track.lat,
    lon: track.lon,
    alt: track.alt,
    // gndAlt is populated once server metadata is attached.
    gndAlt: undefined,
    timeSec: track.timeSec,
    ...bounds,
    isPostProcessed,
  };
}

/**
 * Converts a protobuf `LiveTrack` into a unified `LiveTrack` with precomputed bounds.
 *
 * Zero-copy: the unified track shares the coordinate, time, flag, and extra containers with `proto`,
 * so `proto` must not be mutated in place afterwards.
 * `gndAlt` is kept (including invalid sentinels) only when at least one fix has a valid ground altitude.
 *
 * @param proto - Decoded (non-differential) protobuf live track.
 * @returns Unified `LiveTrack` object.
 */
export function liveProtoToTrack(proto: liveProtos.LiveTrack): LiveTrack {
  const { lat, lon, alt, timeSec } = proto;
  const rawGnd = proto.gndAlt?.length === lat.length ? proto.gndAlt : undefined;
  const bounds = computeTrackBounds({ lat, lon, alt, timeSec, gndAlt: rawGnd });

  return {
    id: getLiveTrackId(proto),
    name: proto.name ?? '',
    isLive: true,
    ...bounds,
    lat,
    lon,
    alt,
    timeSec,
    gndAlt: bounds.minGndAlt != null ? rawGnd : undefined,
    flags: proto.flags ?? [],
    extra: proto.extra ?? {},
    lastOutlierFixSec: proto.lastOutlierFixSec,
  };
}

// Enriched track keyed by the source `Track` object.
const metricsCache = new WeakMap<Track, Track>();
// Ground speed keyed by the `lat` array, entries are only valid for the same `lon` and `timeSec` arrays.
const groundSpeedCache = new WeakMap<number[], { lon: number[]; timeSec: number[]; result: GroundSpeedResult }>();
// Vertical speed keyed by the `alt` array, entries are only valid for the same `timeSec` array.
// `alt` is replaced on its own by the worker spike filtering: the ground speed is then reused.
const verticalSpeedCache = new WeakMap<number[], { timeSec: number[]; result: VerticalSpeedResult }>();

/**
 * Lazily computes and attaches horizontal ground speed (`vx`), vertical speed (`vz`),
 * and speed bounds (`minVx`, `maxVx`, `minVz`, `maxVz`) to any `Track` (recorded or live) with at least 2 fixes.
 *
 * Results are cached per `Track` object reference in a `WeakMap`, with per-array `WeakMap` sub-caches for
 * `groundSpeedCache` (keyed by `lat`, checking `lon` and `timeSec`) and `verticalSpeedCache` (keyed by `alt`,
 * checking `timeSec`):
 * - Repeated calls for the same `Track` return the cached object in O(1) time with zero allocations.
 * - Updating only `alt` (e.g. worker spike filtering) reuses the cached ground speed while recomputing `vz`.
 * - Attaching metadata (e.g. `gndAlt`/`airspaces`) reuses both cached speed and vario arrays.
 * - Tracks with fewer than 2 fixes or already populated `vx` and `vz` are returned unchanged.
 *
 * Tracks must be treated as immutable once passed to this function: the coordinate, altitude, and time arrays
 * must never be mutated in place (create new arrays/objects instead, as Redux/Immer does).
 *
 * @param track - The track to enrich with speed and vario telemetry.
 * @returns The enriched `Track` (or the original `track` if already populated or `< 2` fixes).
 */
export function withComputedMetrics<T extends Track>(track: T): T {
  if ((track.vx != null && track.vz != null) || track.timeSec.length < 2) {
    return track;
  }

  const cached = metricsCache.get(track);
  if (cached) {
    return cached as T;
  }

  const { lat, lon, alt, timeSec } = track;

  const gsEntry = groundSpeedCache.get(lat);
  let gs: GroundSpeedResult;
  if (gsEntry?.lon === lon && gsEntry.timeSec === timeSec) {
    gs = gsEntry.result;
  } else {
    gs = computeGroundSpeed(lat, lon, timeSec);
    groundSpeedCache.set(lat, { lon, timeSec, result: gs });
  }

  const vsEntry = verticalSpeedCache.get(alt);
  let vs: VerticalSpeedResult;
  if (vsEntry?.timeSec === timeSec) {
    vs = vsEntry.result;
  } else {
    vs = computeVerticalSpeed(alt, timeSec);
    verticalSpeedCache.set(alt, { timeSec, result: vs });
  }

  const enriched: T = {
    ...track,
    vx: gs.vx,
    minVx: gs.minVx,
    maxVx: gs.maxVx,
    vz: vs.vz,
    minVz: vs.minVz,
    maxVz: vs.maxVz,
  };
  metricsCache.set(track, enriched);
  return enriched;
}

/**
 * Result of the vertical speed computation.
 */
export type VerticalSpeedResult = {
  maxVz: number;
  minVz: number;
  vz: number[];
};

/**
 * Computes smoothed vertical speed (m/s) using a centered sliding window.
 *
 * Optimizations:
 * - Since the sum of consecutive altitude deltas is a telescoping sum
 *   (sum = alt[lastIndex] - alt[firstIndex]), it computes windowed vertical speed directly
 *   from `alt` and `timeSec` without allocating or populating an intermediate `distZ` array.
 * - Computes `minVz` and `maxVz` concurrently in the same pass.
 *
 * @param alt - Array of altitudes in meters.
 * @param timeSec - Monotonically increasing timestamps in seconds.
 * @param windowSec - Duration of the smoothing window in seconds (defaults to 60s).
 * @returns Object containing the smoothed `vz` array, `minVz`, and `maxVz`.
 */
export function computeVerticalSpeed(alt: number[], timeSec: number[], windowSec = 60): VerticalSpeedResult {
  const len = alt.length;
  if (len === 0) {
    return { maxVz: 0, minVz: 0, vz: [] };
  }

  const vz = new Array<number>(len);
  let minVz = Infinity;
  let maxVz = -Infinity;

  const lookAheadSec = Math.round(windowSec / 2);
  let firstIndex = 0;
  let lastIndex = 0;

  for (let index = 0; index < len; index++) {
    const windowStart = timeSec[index] - lookAheadSec;
    const windowEnd = windowStart + windowSec;

    // Add samples to the end of the window.
    while (lastIndex < len - 1 && timeSec[lastIndex] < windowEnd) {
      lastIndex++;
    }

    // Remove samples from the beginning of the window that fall before windowStart.
    // Keep at least one segment [lastIndex - 1, lastIndex] so sparse tracks still yield a slope.
    while (firstIndex < lastIndex - 1 && timeSec[firstIndex] < windowStart) {
      firstIndex++;
    }

    const deltaSec = timeSec[lastIndex] - timeSec[firstIndex];
    const speed = deltaSec === 0 ? 0 : (alt[lastIndex] - alt[firstIndex]) / deltaSec;
    vz[index] = speed;

    if (speed < minVz) {
      minVz = speed;
    }
    if (speed > maxVz) {
      maxVz = speed;
    }
  }

  return { maxVz, minVz, vz };
}

/**
 * Decodes and attaches ground altitude data to a `Track` in place, updating `minGndAlt`.
 *
 * Only call this on a track that has not been enriched by {@link withComputedMetrics} yet (e.g. freshly decoded
 * in {@link metaGroupsToTracks}) or on an Immer draft (the reducer produces a new `Track` object, which naturally
 * bypasses the per-object metrics cache). Mutating an already enriched track would leave a stale cache entry.
 *
 * @param track - Target track to mutate.
 * @param gndAlt - Differential-encoded `GroundAltitude` proto (ignored when its length does not match the track).
 */
export function addGroundAltitude(track: Track, gndAlt: protos.GroundAltitude): void {
  const { altitudes } = gndAlt;
  if (Array.isArray(altitudes) && altitudes.length == track.lat.length) {
    const decoded = diffDecodeArray(altitudes);
    let minGnd = Infinity;
    for (let i = 0; i < decoded.length; i++) {
      if (isGroundAltitudeValid(decoded[i]) && decoded[i] < minGnd) {
        minGnd = decoded[i];
      }
    }
    // Drop ground altitudes without any valid value (as `liveProtoToTrack` and `sliceTrack` do).
    const hasGndAlt = Number.isFinite(minGnd);
    track.gndAlt = hasGndAlt ? decoded : undefined;
    track.minGndAlt = hasGndAlt ? minGnd : undefined;
  }
}

/**
 * Decodes and attaches airspace intersections to a `Track` in place.
 *
 * Same calling constraints as {@link addGroundAltitude}: only call on a not-yet-enriched track or an Immer draft.
 *
 * @param track - Target track to mutate.
 * @param airspaces - Differential-encoded `Airspaces` proto.
 */
export function addAirspaces(track: Track, airspaces: protos.Airspaces): void {
  track.airspaces = diffDecodeAirspaces(airspaces);
}

/**
 * Decodes an array of `protos.MetaTrackGroup` into unified `Track` instances.
 *
 * @param metaGroups - Encoded metadata track groups from the server or datastore.
 * @returns Array of decoded `Track` objects.
 */
export function metaGroupsToTracks(metaGroups: protos.MetaTrackGroup[]): Track[] {
  const tracks: Track[] = [];

  metaGroups.forEach((metaGroup: protos.MetaTrackGroup) => {
    const groupTracks: Track[] = [];
    // Decode the TrackGroup proto and create unified tracks.
    if (metaGroup.trackGroupBin) {
      const trackGroup = protos.TrackGroup.fromBinary(metaGroup.trackGroupBin);
      trackGroup.tracks.forEach((protoTrack, i) => {
        groupTracks.push(protoToTrack(createTrackId(metaGroup.id, i), protoTrack, metaGroup.numPostprocess > 0));
      });
    }
    // Add the ground altitude to the tracks if available.
    if (metaGroup.groundAltitudeGroupBin) {
      const altGroup = protos.GroundAltitudeGroup.fromBinary(metaGroup.groundAltitudeGroupBin);
      altGroup.groundAltitudes.forEach((gndAlt, i: number) => {
        addGroundAltitude(groupTracks[i], gndAlt);
      });
    }
    // Add the airspaces to the tracks if available.
    if (metaGroup.airspacesGroupBin) {
      const airspacesGroup = protos.AirspacesGroup.fromBinary(metaGroup.airspacesGroupBin);
      airspacesGroup.airspaces.forEach((airspaces, i: number) => {
        addAirspaces(groupTracks[i], airspaces);
      });
    }
    tracks.push(...groupTracks);
  });
  return tracks;
}

// Differential encoding of airspaces.
export function diffEncodeAirspaces(asp: protos.Airspaces): protos.Airspaces {
  // Use signed values as the end times are not ordered.
  return {
    ...asp,
    startSec: diffEncodeArray32bit(asp.startSec),
    endSec: diffEncodeArray32bit(asp.endSec),
  };
}

// Differential encoding of a track.
export function diffEncodeTrack(track: protos.Track): protos.Track {
  const lon = diffEncodeArray32bit(track.lon, 1e5);
  const lat = diffEncodeArray32bit(track.lat, 1e5);
  const timeSec = diffEncodeArray32bit(track.timeSec, 1, false);
  const alt = diffEncodeArray32bit(track.alt);

  return { ...track, lat, lon, alt, timeSec };
}

// Differential decoding of a track.
export function diffDecodeTrack(track: protos.Track): protos.Track {
  const lon = diffDecodeArray(track.lon, 1e5);
  const lat = diffDecodeArray(track.lat, 1e5);
  const timeSec = diffDecodeArray(track.timeSec);
  const alt = diffDecodeArray(track.alt);

  return { ...track, lat, lon, alt, timeSec };
}

// Differential decoding of airspaces.
export function diffDecodeAirspaces(asp: protos.Airspaces): protos.Airspaces {
  return {
    ...asp,
    startSec: diffDecodeArray(asp.startSec),
    endSec: diffDecodeArray(asp.endSec),
  };
}

/**
 * Result of the ground speed computation.
 */
export type GroundSpeedResult = {
  maxVx: number;
  minVx: number;
  vx: number[];
};

/**
 * Computes smoothed horizontal ground speed (km/h) using a centered sliding window.
 *
 * Optimizations:
 * - Uses a cumulative distance array so the ground distance over any window is simply
 *   `cumDist[lastIndex] - cumDist[firstIndex]`, eliminating running-sum float precision drift.
 * - Reuses two scratch coordinate objects (`prevCoord`, `currCoord`) to avoid per-fix heap allocations.
 * - Computes speed directly in km/h (* 3.6), avoiding an extra array allocation from `.map()`.
 * - Computes `minVx` and `maxVx` concurrently without separate array traversals.
 *
 * @param lat - Array of latitudes in degrees.
 * @param lon - Array of longitudes in degrees.
 * @param timeSec - Monotonically increasing timestamps in seconds.
 * @param windowSec - Duration of the smoothing window in seconds (defaults to 60s).
 * @returns Object containing smoothed `vx` in km/h and speed bounds.
 */
export function computeGroundSpeed(lat: number[], lon: number[], timeSec: number[], windowSec = 60): GroundSpeedResult {
  const len = lat.length;
  if (len === 0) {
    return {
      maxVx: 0,
      minVx: 0,
      vx: [],
    };
  }

  const cumDist = new Array<number>(len);
  cumDist[0] = 0;

  const prevCoord = { lat: lat[0], lon: lon[0] };
  const currCoord = { lat: 0, lon: 0 };
  for (let i = 1; i < len; i++) {
    currCoord.lat = lat[i];
    currCoord.lon = lon[i];
    cumDist[i] = cumDist[i - 1] + getDistance(prevCoord, currCoord);
    prevCoord.lat = currCoord.lat;
    prevCoord.lon = currCoord.lon;
  }

  const vx = new Array<number>(len);
  let minVx = Infinity;
  let maxVx = -Infinity;

  const lookAheadSec = Math.round(windowSec / 2);
  let firstIndex = 0;
  let lastIndex = 0;

  for (let index = 0; index < len; index++) {
    const windowStart = timeSec[index] - lookAheadSec;
    const windowEnd = windowStart + windowSec;

    // Add samples to the end of the window.
    while (lastIndex < len - 1 && timeSec[lastIndex] < windowEnd) {
      lastIndex++;
    }

    // Remove samples from the beginning of the window that fall before windowStart.
    // Keep at least one segment [lastIndex - 1, lastIndex] so sparse tracks still yield a speed.
    while (firstIndex < lastIndex - 1 && timeSec[firstIndex] < windowStart) {
      firstIndex++;
    }

    const deltaSec = timeSec[lastIndex] - timeSec[firstIndex];
    const speedKmH = deltaSec === 0 ? 0 : ((cumDist[lastIndex] - cumDist[firstIndex]) * 3.6) / deltaSec;
    vx[index] = speedKmH;

    if (speedKmH < minVx) {
      minVx = speedKmH;
    }
    if (speedKmH > maxVx) {
      maxVx = speedKmH;
    }
  }

  return { maxVx, minVx, vx };
}
