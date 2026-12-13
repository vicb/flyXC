import type { LiveDifferentialTrack, LiveExtra } from '../protos/live-track';
import { LiveTrack } from '../protos/live-track';
import {
  isGroundAltitudeValid,
  MAX_GROUND_ALTITUDE_ERROR,
  nextGroundAltitudeError,
  NO_GROUND_ALTITUDE,
  shouldFetchGroundAltitude,
} from './altitude';
import { Comparison, diffDecodeArray, diffEncodeArray32bit, findFirstIndex } from './math';

export {
  isGroundAltitudeValid,
  MAX_GROUND_ALTITUDE_ERROR,
  nextGroundAltitudeError,
  NO_GROUND_ALTITUDE,
  shouldFetchGroundAltitude,
};
export { Comparison, findFirstIndex } from './math';

// Number of bits reserved for device names.
const DEVICE_TYPE_NUM_BITS = 5;
// 0 is unused
const MAX_NUM_DEVICES = 2 ** DEVICE_TYPE_NUM_BITS - 1;
const DEVICE_TYPE_BITMASK = 2 ** DEVICE_TYPE_NUM_BITS - 1;

/**
 * Durations in seconds for live track query groups and retention windows.
 */
export const LiveTrackDurationSec = {
  M5: 5 * 60,
  M20: 20 * 60,
  PartnersM30: 30 * 60,
  UfoH1: 3600,
  H12: 12 * 3600,
  H24: 24 * 3600,
  H48: 48 * 3600,
  Max: 48 * 3600,
} as const;

/**
 * Bucket identifiers for public live-track endpoints (`?bucket=...`).
 */
export const LiveTrackBucket = {
  M5: 'm5',
  M20: 'm20',
  H12: 'h12',
  H24: 'h24',
  H48: 'h48',
} as const;
export type LiveTrackBucket = (typeof LiveTrackBucket)[keyof typeof LiveTrackBucket];

/**
 * Age bounds in seconds (`[now - maxAgeSec, now - minAgeSec]`) for each public bucket.
 * `H24` and `H48` are disjoint historical slices with a 2h overlap to cover 60m refreshes plus server/HTTP cache TTLs.
 */
export const LiveTrackBucketWindowSec: Readonly<Record<LiveTrackBucket, { minAgeSec: number; maxAgeSec: number }>> = {
  [LiveTrackBucket.M5]: { minAgeSec: 0, maxAgeSec: LiveTrackDurationSec.M5 },
  [LiveTrackBucket.M20]: { minAgeSec: 0, maxAgeSec: LiveTrackDurationSec.M20 },
  [LiveTrackBucket.H12]: { minAgeSec: 0, maxAgeSec: LiveTrackDurationSec.H12 },
  [LiveTrackBucket.H24]: { minAgeSec: 10 * 3600, maxAgeSec: LiveTrackDurationSec.H24 },
  [LiveTrackBucket.H48]: { minAgeSec: 22 * 3600, maxAgeSec: LiveTrackDurationSec.H48 },
};

/**
 * Minimum track point intervals for each segment of live tracks.
 */
export enum LiveTrackPointIntervalSec {
  Recent = 5,
  H6ToH12 = 60,
  H12ToH24 = 3 * 60,
  AfterH24 = 6 * 60,
}

/** Maximum duration in seconds of tracker points to fetch. */
export const TRACKERS_MAX_FETCH_DURATION_SEC = 24 * 3600;

/** Age threshold in seconds for a track point to be considered old. */
export const LIVE_AGE_OLD_SEC = 6 * 3600;

/** Minimum interval in seconds between kept points for old segments. */
export const LIVE_OLD_INTERVAL_SEC = 3 * 60;

/** Interval in seconds between live track refresh cycles. */
export const LIVE_REFRESH_SEC = 60;

/** Timeout in seconds for fetching tracker updates, leaving margin to complete database transactions. */
export const LIVE_FETCH_TIMEOUT_SEC = LIVE_REFRESH_SEC - 20;

/** Maximum time gap in minutes before a track is split into separate segments. */
export const TRACK_GAP_MIN = 60;

/** Interval in seconds between exports to partner platforms. */
export const EXPORT_UPDATE_SEC = 5 * 60;

/** Supported tracker provider identifiers. */
export const trackerNames = [
  'inreach',
  'spot',
  'skylines',
  'flyme',
  'flymaster',
  'ogn',
  'zoleo',
  'xcontest',
  'meshbir',
] as const;

if (trackerNames.length > MAX_NUM_DEVICES - 1) {
  throw new Error('Too many devices');
}

/** Identifier type for supported tracking devices. */
export type TrackerNames = (typeof trackerNames)[number];

/** Human-readable display names for supported tracking devices. */
export const trackerDisplayNames: Readonly<Record<TrackerNames, string>> = {
  inreach: 'InReach',
  spot: 'Spot',
  skylines: 'Skylines',
  flyme: 'FlyMe (XCGlobe)',
  flymaster: 'Flymaster',
  ogn: 'OGN',
  zoleo: 'zoleo',
  xcontest: 'XContest',
  meshbir: 'Bircom',
};

/** Mapping from tracker provider name to internal numeric ID. */
export const trackerIdByName: Record<TrackerNames, number> = {} as any;

/** Mapping from internal numeric ID to tracker provider name. */
export const trackerNameById: Record<number, TrackerNames> = {} as any;

trackerNames.forEach((name, index) => {
  trackerNameById[index + 1] = name;
  trackerIdByName[name] = index + 1;
});

/** Supported Unregistered Flying Object (UFO) fleet names. */
export const ufoFleetNames = ['aviant'] as const;

/** Identifier type for supported UFO fleet names. */
export type UfoFleetNames = (typeof ufoFleetNames)[number];

if (ufoFleetNames.length > MAX_NUM_DEVICES - 1) {
  throw new Error('Too many devices');
}

/** Human-readable display names for UFO fleets. */
export const ufoFleetDisplayNames: Readonly<Record<UfoFleetNames, string>> = {
  aviant: 'Aviant drone',
};

/** Mapping from UFO fleet name to internal numeric ID. */
export const ufoFleetIdByName: Record<UfoFleetNames, number> = {} as any;

/** Mapping from internal numeric ID to UFO fleet name. */
export const ufoFleetNameById: Record<number, UfoFleetNames> = {} as any;

ufoFleetNames.forEach((name, index) => {
  if (name in trackerIdByName) {
    throw new Error(`${name} is a tracker`);
  }
  ufoFleetNameById[index + 1] = name;
  ufoFleetIdByName[name] = index + 1;
});

/**
 * Bit flags associated with a live track fix, encoding validity, emergency status, low battery, and device type.
 */
export enum LiveTrackFlag {
  DeviceTypeMask = DEVICE_TYPE_BITMASK,
  Valid = 1 << 6,
  Emergency = 1 << 7,
  LowBat = 1 << 8,
  IsUfo = 1 << 9,
}

/**
 * Checks whether the fix flags indicate a valid position fix.
 *
 * @param flags - The fix bit flags.
 * @returns True if the fix is valid.
 */
export function isValidFix(flags: number): boolean {
  return (flags & LiveTrackFlag.Valid) != 0;
}

/**
 * Checks whether the fix flags indicate an emergency (SOS / Need Help) state.
 *
 * @param flags - The fix bit flags.
 * @returns True if the fix is marked as emergency.
 */
export function isEmergencyFix(flags: number): boolean {
  return (flags & LiveTrackFlag.Emergency) != 0;
}

/**
 * Checks whether any fix in the track is marked with an emergency flag.
 *
 * @param track - Any track object containing `flags` (protobuf or unified live track).
 * @returns True if at least one fix is marked as emergency.
 */
export function isEmergencyTrack(track: Pick<LiveTrack, 'flags'>): boolean {
  return track.flags.some((f) => isEmergencyFix(f));
}

/**
 * Checks whether the fix flags indicate a low battery warning.
 *
 * @param flags - The fix bit flags.
 * @returns True if the low battery flag is set.
 */
export function isLowBatFix(flags: number): boolean {
  return (flags & LiveTrackFlag.LowBat) != 0;
}

/**
 * Checks whether the fix flags indicate a UFO (Unregistered Flying Object) vehicle.
 *
 * @param flags - The fix bit flags.
 * @returns True if the UFO flag is set.
 */
export function isUfo(flags: number): boolean {
  return (flags & LiveTrackFlag.IsUfo) != 0;
}

/**
 * Retrieves the device or fleet identifier name from fix flags.
 *
 * @param flags - The fix bit flags.
 * @returns The tracker or UFO fleet name.
 */
export function getTrackerName(flags: number): TrackerNames | UfoFleetNames {
  return flags & LiveTrackFlag.IsUfo
    ? ufoFleetNameById[flags & LiveTrackFlag.DeviceTypeMask]
    : trackerNameById[flags & LiveTrackFlag.DeviceTypeMask];
}

/**
 * Retrieves the human-readable display name for the tracker or UFO fleet from fix flags.
 *
 * @param flags - The fix bit flags.
 * @returns The human-readable tracker or fleet display name.
 */
export function getTrackerDisplayName(flags: number): string {
  return flags & LiveTrackFlag.IsUfo
    ? ufoFleetDisplayNames[getTrackerName(flags) as UfoFleetNames]
    : trackerDisplayNames[getTrackerName(flags) as TrackerNames];
}

/**
 * Retrieves any message attached to a fix at the given index.
 *
 * @param track - Any track object containing `extra` (protobuf or unified live track).
 * @param index - Index of the fix.
 * @returns The message string if present, or undefined.
 */
export function getFixMessage(track: Pick<LiveTrack, 'extra'>, index: number): string | undefined {
  return track.extra[index]?.message;
}

/**
 * Retrieves the speed attached to a fix at the given index.
 *
 * @param track - Any track object containing `extra` (protobuf or unified live track).
 * @param index - Index of the fix.
 * @returns The speed in km/h if present, or 0.
 */
export function getFixSpeed(track: Pick<LiveTrack, 'extra'>, index: number): number {
  return track.extra[index]?.speed ?? 0;
}

/**
 * Finds the latest message attached to any fix in the track.
 *
 * @param track - Any track object containing `extra` and `timeSec` (protobuf or unified live track).
 * @returns Object containing the message text and timestamp, or undefined if no messages exist.
 */
export function getLastMessage(
  track: Pick<LiveTrack, 'extra' | 'timeSec'>,
): { timeSec: number; text: string } | undefined {
  let lastIndex = -1;
  let lastText: string | undefined;
  for (const key in track.extra) {
    const index = Number(key);
    const text = track.extra[index]?.message;
    if (text && index > lastIndex) {
      lastIndex = index;
      lastText = text;
    }
  }
  return lastText != null ? { timeSec: track.timeSec[lastIndex], text: lastText } : undefined;
}

/**
 * Encodes fix attributes into a single bitmask integer.
 *
 * @param value - The fix properties (validity, emergency, low battery, and device name).
 * @returns Encoded bitmask flags integer.
 */
export function getTrackerFlags(value: {
  valid: boolean;
  emergency?: boolean | null;
  lowBat?: boolean | null;
  device: TrackerNames | UfoFleetNames;
}): number {
  let flags = 0;
  if (value.valid === true) {
    flags |= LiveTrackFlag.Valid;
  }
  if (value.emergency === true) {
    flags |= LiveTrackFlag.Emergency;
  }
  if (value.lowBat === true) {
    flags |= LiveTrackFlag.LowBat;
  }
  if (value.device in ufoFleetIdByName) {
    flags |= LiveTrackFlag.IsUfo | ufoFleetIdByName[value.device as UfoFleetNames];
  } else {
    flags |= trackerIdByName[value.device as TrackerNames];
  }
  return flags;
}

function ensureGndAlt(track: LiveTrack): void {
  if (track.gndAlt?.length !== track.lat.length) {
    track.gndAlt = Array(track.lat.length).fill(NO_GROUND_ALTITUDE);
  }
}

/**
 * Returns a copy of `track` sliced to `[startIndex, endIndex)`, reindexing `extra` entries.
 */
export function sliceLiveTrack(track: LiveTrack, startIndex: number, endIndex = track.timeSec.length): LiveTrack {
  const len = track.timeSec.length;
  const start = Math.max(0, startIndex);
  const end = Math.min(len, endIndex);
  if (start === 0 && end === len) {
    return track;
  }
  if (start >= end) {
    return LiveTrack.create({
      name: track.name,
      id: track.id,
      idStr: track.idStr,
      lastOutlierFixSec: track.lastOutlierFixSec,
    });
  }
  const extra: { [key: number]: LiveExtra } = {};
  if (track.extra) {
    for (const index in track.extra) {
      const srcIndex = Number(index);
      if (srcIndex >= start && srcIndex < end) {
        const item = track.extra[srcIndex];
        if (item) {
          extra[srcIndex - start] = { ...item };
        }
      }
    }
  }
  return {
    ...track,
    timeSec: track.timeSec.slice(start, end),
    lat: track.lat.slice(start, end),
    lon: track.lon.slice(start, end),
    alt: track.alt.slice(start, end),
    gndAlt: track.gndAlt?.length === len ? track.gndAlt.slice(start, end) : track.gndAlt,
    flags: track.flags?.length === len ? track.flags.slice(start, end) : track.flags,
    extra,
  };
}

/**
 * Returns a copy of `track` keeping fixes with `fromSec <= timeSec` (and `timeSec <= toSec` when provided).
 */
export function sliceLiveTrackByTime(track: LiveTrack, fromSec: number, toSec?: number): LiveTrack {
  const len = track.timeSec.length;
  if (len === 0) {
    return track;
  }

  ensureGndAlt(track);

  if (fromSec > track.timeSec[len - 1] || (toSec != null && toSec < track.timeSec[0])) {
    return sliceLiveTrack(track, 0, 0);
  }

  const startIndex = fromSec <= track.timeSec[0] ? 0 : findFirstIndex(track.timeSec, fromSec, Comparison.GREATER_EQUAL);
  const endIndex =
    toSec == null || toSec >= track.timeSec[len - 1] ? len : findFirstIndex(track.timeSec, toSec, Comparison.GREATER);
  return sliceLiveTrack(track, startIndex, endIndex);
}

/**
 * Deletes all fixes strictly before timeSec from the live track.
 *
 * @param track - The live track to trim.
 * @param timeSec - The cutoff timestamp in seconds. Fixes with timeSec < this value are removed.
 * @returns The trimmed track, or the original track if no fixes are strictly before timeSec.
 */
export function removeBeforeFromLiveTrack(track: LiveTrack, timeSec: number): LiveTrack {
  return sliceLiveTrackByTime(track, timeSec);
}

/**
 * Checks whether a fix at the given index must always be preserved.
 *
 * Emergency fixes and fixes carrying a message are never removed, neither by simplification
 * nor by outlier filtering, so that SOS / "I'm OK" messages (often sent without a GPS lock
 * or with a bad position) are never lost.
 *
 * @param track - The live track.
 * @param index - Index of the fix to check.
 * @returns True if the fix must be preserved.
 */
export function isProtectedFix(track: Pick<LiveTrack, 'flags' | 'extra'>, index: number): boolean {
  if (isEmergencyFix(track.flags[index])) {
    return true;
  }
  return Boolean(track.extra?.[index]?.message);
}

/**
 * Checks whether a fix at the given index can be simplified (removed).
 *
 * Some points should never be removed:
 * - The first and last point of a track - unless a UFO,
 * - Protected fixes (emergency, messages) - see `isProtectedFix`.
 *
 * `start` and `end` indexes could be passed to operate on a portion of the track only.
 *
 * @param track - The live track.
 * @param index - Index of the fix to check.
 * @param start - Starting boundary index (default 0).
 * @param end - Ending boundary index (default last fix index).
 * @returns True if the fix can be simplified.
 */
export function IsSimplifiableFix(track: LiveTrack, index: number, start = 0, end = track.timeSec.length - 1): boolean {
  const flags = track.flags[index];
  if ((!isUfo(flags) && index === start) || index === end) {
    return false;
  }
  return !isProtectedFix(track, index);
}

/**
 * Removes simplifiable points that are less than `intervalSec` apart.
 *
 * Notes:
 * - Points from startSec inclusive are simplified.
 * - The track is simplified in place.
 *
 * Performance notes:
 * This function is invoked in the hot path across thousands of pilot tracks every minute (e.g. 4 times per
 * pilot per tick in the fetcher). It is optimized to:
 * 1. Avoid object allocations in boundary lookups (factored findLastIndexLessOrEqual instead of findIndexes()).
 * 2. Avoid array allocations and mutations when no points are removed (in-place .length truncation).
 * 3. Prevent V8 object de-optimization by checking if extra is populated before accessing/deleting keys.
 *
 * @param track - The live track to simplify in place.
 * @param intervalSec - Minimum interval between kept fixes in seconds.
 * @param time - Optional time range boundaries ({ fromSec, toSec }).
 */
export function simplifyLiveTrack(
  track: LiveTrack,
  intervalSec: number,
  time?: { fromSec?: number; toSec?: number },
): void {
  const len = track.timeSec.length;

  ensureGndAlt(track);

  // Fast path: tracks with 0 or 1 fix can never be simplified (boundary fixes are always preserved).
  if (len <= 1) {
    return;
  }

  const timeSecs = track.timeSec;
  const lastTime = timeSecs[len - 1];

  let startIndex = 0;
  if (time?.fromSec != null) {
    const fromSec = time.fromSec;
    if (fromSec > lastTime) {
      return;
    }
    const idx = findFirstIndex(timeSecs, fromSec, Comparison.GREATER) - 1;
    startIndex = Math.max(0, idx);
  }

  let simplifyUntilIndex = len - 1;
  if (time?.toSec != null) {
    const idx = findFirstIndex(timeSecs, time.toSec, Comparison.GREATER) - 1;
    if (idx < 0) {
      return;
    }
    simplifyUntilIndex = idx;
  }

  // If the target interval is out of range or only targets the last point (which is never simplifiable), exit early.
  if (startIndex > simplifyUntilIndex || startIndex >= len - 1) {
    return;
  }

  // Check if extra contains any properties using a fast for..in loop without allocating an array via Object.keys().
  // Most tracks have an empty extra object ({}). Bypassing property accesses and repeated `delete` calls on empty
  // objects keeps V8 objects in fast shape mode rather than de-optimizing them into slow dictionary mode.
  let hasExtra = false;
  for (const _ in track.extra) {
    hasExtra = true;
    break;
  }

  let dstIndex = startIndex;
  let previousTimeSec = timeSecs[startIndex] - 2 * intervalSec;

  for (let index = startIndex; index < len; index++) {
    const timeSec = timeSecs[index];
    if (index <= simplifyUntilIndex && timeSec - previousTimeSec < intervalSec && IsSimplifiableFix(track, index)) {
      if (hasExtra && index in track.extra) {
        delete track.extra[index];
      }
      continue;
    }

    // Point is kept: copy forward if preceding points were removed (index > dstIndex).
    if (index > dstIndex) {
      copyFix(track, index, track, dstIndex);
      // Only touch extra if present to avoid dictionary mode degradation.
      if (hasExtra && index in track.extra) {
        delete track.extra[index];
      }
    }

    dstIndex++;
    previousTimeSec = timeSec;
  }

  // Truncate arrays in place via `.length` when points were removed, avoiding `.splice()` allocations.
  if (dstIndex < len) {
    track.lat.length = dstIndex;
    track.lon.length = dstIndex;
    track.alt.length = dstIndex;
    track.gndAlt.length = dstIndex;
    timeSecs.length = dstIndex;
    track.flags.length = dstIndex;
  }
}

/**
 * Copies a single fix (coordinates, timestamp, flags, and extras)
 * from a source track to a destination track at specific indices.
 *
 * @param fromTrack - The source track to copy the fix from.
 * @param fromIndex - The index of the fix in the source track.
 * @param toTrack - The destination track where the fix should be written.
 * @param toIndex - The index in the destination track to write to.
 */
function copyFix(fromTrack: LiveTrack, fromIndex: number, toTrack: LiveTrack, toIndex: number): void {
  toTrack.lat[toIndex] = fromTrack.lat[fromIndex];
  toTrack.lon[toIndex] = fromTrack.lon[fromIndex];
  toTrack.alt[toIndex] = fromTrack.alt[fromIndex];
  toTrack.gndAlt[toIndex] = fromTrack.gndAlt[fromIndex];
  toTrack.timeSec[toIndex] = fromTrack.timeSec[fromIndex];
  toTrack.flags[toIndex] = fromTrack.flags[fromIndex];
  if (fromIndex in fromTrack.extra) {
    toTrack.extra[toIndex] = { ...fromTrack.extra[fromIndex] };
  }
}

/**
 * Merges two live tracks chronologically into a single live track.
 *
 * When fixes overlap at identical timestamps, coordinates from valid fixes are preferred,
 * extra metadata (speed, message) is merged field by field, and status flags
 * (emergency, low battery) are combined.
 *
 * @param track1 - The first live track.
 * @param track2 - The second live track to merge.
 * @returns A new LiveTrack containing all merged fixes sorted chronologically.
 */
export function mergeLiveTracks(track1: LiveTrack, track2: LiveTrack): LiveTrack {
  ensureGndAlt(track1);
  ensureGndAlt(track2);

  const toTrack = LiveTrack.create({
    name: track2.name || track1.name,
    id: track1.id ?? track2.id,
    idStr: track1.idStr ?? track2.idStr,
    lastOutlierFixSec: track2.lastOutlierFixSec ?? track1.lastOutlierFixSec,
  });

  let index1 = 0;
  let index2 = 0;
  const len1 = track1.timeSec.length;
  const len2 = track2.timeSec.length;

  // eslint-disable-next-line no-constant-condition
  for (let toIndex = 0; true; toIndex++) {
    // Copy the rest of track2 when track 1 is done.
    if (index1 == len1) {
      for (; index2 < len2; index2++, toIndex++) {
        copyFix(track2, index2, toTrack, toIndex);
      }
      break;
    }
    // Copy the rest of track1 when track2 is done.
    if (index2 == len2) {
      for (; index1 < len1; index1++, toIndex++) {
        copyFix(track1, index1, toTrack, toIndex);
      }
      break;
    }
    // Copy whichever comes first or track1.
    const time1 = track1.timeSec[index1];
    const time2 = track2.timeSec[index2];
    if (time1 <= time2) {
      copyFix(track1, index1, toTrack, toIndex);
      index1++;
    } else {
      copyFix(track2, index2, toTrack, toIndex);
      index2++;
    }
    // Merge track2 if both fixes have the same time.
    if (time1 == time2) {
      const flags1 = toTrack.flags[toIndex];
      const flags2 = track2.flags[index2];
      let valid = isValidFix(flags1);
      let device = getTrackerName(flags1);
      // Try to find a valid source for coordinates.
      if (!valid && isValidFix(flags2)) {
        valid = true;
        device = getTrackerName(flags2);
        toTrack.lat[toIndex] = track2.lat[index2];
        toTrack.lon[toIndex] = track2.lon[index2];
        toTrack.alt[toIndex] = track2.alt[index2];
        toTrack.gndAlt[toIndex] = track2.gndAlt[index2];
      } else if (!isGroundAltitudeValid(toTrack.gndAlt[toIndex]) && isGroundAltitudeValid(track2.gndAlt[index2])) {
        toTrack.gndAlt[toIndex] = track2.gndAlt[index2];
      }
      // Merge extras field by field.
      if (index2 in track2.extra) {
        const extra2 = track2.extra[index2];
        if (toIndex in toTrack.extra) {
          const toExtra = toTrack.extra[toIndex];
          if (extra2.speed != null) {
            toExtra.speed = extra2.speed;
          }
          if (extra2.message != null) {
            toExtra.message = extra2.message;
          }
        } else {
          toTrack.extra[toIndex] = { ...extra2 };
        }
      }
      // Merge flags.
      toTrack.flags[toIndex] = getTrackerFlags({
        valid,
        emergency: isEmergencyFix(flags1) || isEmergencyFix(flags2),
        lowBat: isLowBatFix(flags1) || isLowBatFix(flags2),
        device,
      });
      index2++;
    }
  }

  return toTrack;
}

/**
 * Encodes a live track into differential representation for wire transmission.
 *
 * Coordinates, altitudes, and timestamps are delta-encoded as integers to minimize payload size.
 *
 * @param track - The uncompressed live track to encode.
 * @param id - Numeric or string pilot identifier.
 * @param name - Optional pilot name fallback.
 * @returns A differential encoded LiveDifferentialTrack message.
 */
export function differentialEncodeLiveTrack(
  track: LiveTrack,
  id: number | string,
  name?: string,
): LiveDifferentialTrack {
  ensureGndAlt(track);
  const lon = diffEncodeArray32bit(track.lon, 1e5);
  const lat = diffEncodeArray32bit(track.lat, 1e5);
  const timeSec = diffEncodeArray32bit(track.timeSec, 1, false);
  const alt = diffEncodeArray32bit(track.alt);
  const gndAlt = diffEncodeArray32bit(track.gndAlt);

  const diffTrack: LiveDifferentialTrack = {
    ...track,
    lat,
    lon,
    timeSec,
    alt,
    gndAlt,
    name: track.name ?? name ?? '',
  };
  if (typeof id === 'string') {
    diffTrack.idStr = id;
  } else {
    diffTrack.id = id;
  }
  return diffTrack;
}

/**
 * Decodes a differential encoded live track received over the wire into a standard LiveTrack.
 *
 * Reconstructs absolute coordinates, altitudes, and timestamps from delta values.
 *
 * @param diffTrack - The differential encoded track to decode.
 * @returns The decoded uncompressed LiveTrack.
 */
export function differentialDecodeLiveTrack(diffTrack: LiveDifferentialTrack): LiveTrack {
  const lon = diffDecodeArray(diffTrack.lon, 1e5);
  const lat = diffDecodeArray(diffTrack.lat, 1e5);
  const timeSec = diffDecodeArray(diffTrack.timeSec);
  const alt = diffDecodeArray(diffTrack.alt);
  let gndAlt = diffTrack.gndAlt ? diffDecodeArray(diffTrack.gndAlt) : [];
  if (gndAlt.length !== lat.length) {
    gndAlt = Array(lat.length).fill(NO_GROUND_ALTITUDE);
  }

  return { ...diffTrack, lat, lon, timeSec, alt, gndAlt };
}

/**
 * Extracts a normalized string identifier from a protobuf live track (`id` or `idStr`).
 *
 * @param track - Protobuf live track or differential live track.
 * @returns Normalized string ID (empty when neither `id` nor `idStr` is set).
 */
export function getLiveTrackId(track: { id?: number | string; idStr?: string }): string {
  return String(track.id ?? track.idStr ?? '');
}
