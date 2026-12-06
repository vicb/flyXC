import type { protos } from '@flyxc/common';
import {
  CLIENT_CONFIDENCE_RATIO,
  CLIENT_MIN_CONFIDENT_FIXES,
  differentialDecodeLiveTrack,
  filterLiveTrackOutliers,
  getFixMessage,
  isEmergencyFix,
  isEmergencyTrack,
  isGroundAltitudeValid,
  isProtectedFix,
  isUfo,
  LiveTrackBucket,
  LiveTrackDurationSec,
  LiveTrackPointIntervalSec,
  mergeLiveTracks,
  simplifyLiveTrack,
  sliceLiveTrack,
  TRACK_GAP_MIN,
} from '@flyxc/common';
import { getRhumbLineBearing } from 'geolib';

export const FixType = {
  pilot: 1,
  message: 2,
  emergency: 3,
} as const;
export type FixType = (typeof FixType)[keyof typeof FixType];

export type LivePointProperties = {
  pilotId: string;
  index: number;
  fixType: FixType;
  isUfo: boolean;
  alt: number;
  gndAlt: number | undefined;
  timeSec: number;
  name?: string;
  heading?: number;
};

export type LiveLineProperties = {
  id: string;
  lastTimeSec: number;
  isUfo: boolean;
  isEmergency: boolean;
  last: boolean;
};

/**
 * Returns the starting index of the last segment in a live track.
 *
 * A track is split into segments when there is a gap greater than `gapMin` minutes.
 * Only the last segment is considered the active track.
 *
 * @param timeSec - Array of point timestamps in seconds.
 * @param gapMin - Maximum gap duration in minutes before starting a new segment (defaults to TRACK_GAP_MIN).
 * @returns The start index of the last segment (0 if no gap exists).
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
 * Returns the active segment of a live track (the last segment after any gap >= gapMin).
 *
 * Segments before the gap are rendered as dashed lines on the map, while only the
 * last segment is considered the active track shown on the elevation chart and tracked
 * by the moving dot marker.
 *
 * @param track - The full live track protobuf object.
 * @param gapMin - Maximum gap duration in minutes (defaults to TRACK_GAP_MIN).
 * @returns A LiveTrack object representing only the last segment, or the original track if no gap.
 */
export function getActiveTrackSegment(track: protos.LiveTrack, gapMin = TRACK_GAP_MIN): protos.LiveTrack {
  if (track.timeSec.length === 0) {
    return track;
  }
  return sliceLiveTrack(track, getLastSegmentStartIndex(track.timeSec, gapMin));
}

/**
 * Creates GeoJSON features from a live track.
 *
 * - Segments are created when there is a gap larger than gapMin,
 * - Each segment with at least 2 points is returned as a LineString feature (earlier segments marked with `last: false`),
 * - Points are returned for all points of interest (pilot fixes, messages, emergencies).
 *
 * @param track - The live track to convert to GeoJSON.
 * @param gapMin - Gap duration threshold in minutes.
 * @returns An array of GeoJSON feature objects.
 */
export function trackToFeatures(track: protos.LiveTrack, gapMin: number): any[] {
  const len = track.timeSec.length;
  if (len === 0) {
    return [];
  }

  const features: any[] = [];
  const maxGapSec = 60 * gapMin;
  const pilotId = String(track.id ?? track.idStr);
  const isEmergency = isEmergencyTrack(track);

  let firstIndex = 0;
  let line: [number, number, number][] = [];

  const pushSegment = (lastIndex: number, last: boolean) => {
    if (line.length > 1) {
      const properties: LiveLineProperties = {
        id: pilotId,
        lastTimeSec: track.timeSec[lastIndex],
        isUfo: isUfo(track.flags[firstIndex]),
        isEmergency,
        last,
      };
      features.push({
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: line,
        },
        properties,
      });
    }
  };

  for (let i = 0; i < len; i++) {
    if (i > 0 && track.timeSec[i] - track.timeSec[i - 1] > maxGapSec) {
      pushSegment(i - 1, false);
      firstIndex = i;
      line = [];
    }
    if (i === len - 1 || isProtectedFix(track, i)) {
      features.push(createPointFeature(track, pilotId, i));
    }
    line.push([track.lon[i], track.lat[i], track.alt[i]]);
  }
  pushSegment(len - 1, true);

  return features;
}

/**
 * Creates a GeoJSON Point feature for a specific fix of a live track.
 */
function createPointFeature(track: protos.LiveTrack, pilotId: string, index: number): any {
  const len = track.timeSec.length;
  let fixType: FixType = FixType.pilot;
  let heading: number | undefined;
  if (index === len - 1) {
    heading =
      len > 1
        ? Math.round(
            getRhumbLineBearing(
              { lat: track.lat[len - 2], lon: track.lon[len - 2] },
              { lat: track.lat[len - 1], lon: track.lon[len - 1] },
            ),
          )
        : 0;
  }
  if (getFixMessage(track, index) != null) {
    fixType = FixType.message;
  }
  if (isEmergencyFix(track.flags[index])) {
    fixType = FixType.emergency;
  }
  const properties: LivePointProperties = {
    pilotId,
    index,
    fixType,
    isUfo: isUfo(track.flags[index]),
    alt: track.alt[index],
    gndAlt: isGroundAltitudeValid(track.gndAlt[index]) ? track.gndAlt[index] : undefined,
    timeSec: track.timeSec[index],
    name: track.name,
  };
  if (heading !== undefined) {
    properties.heading = heading;
  }

  return {
    type: 'Feature',
    geometry: {
      type: 'Point',
      coordinates: [track.lon[index], track.lat[index], track.alt[index]],
    },
    properties,
  };
}

/**
 * Handles the live track updates from the server.
 *
 * For full updates (not incremental), the tracks received from the server are returned.
 *
 * For incremental updates, the updates are merged with the current tracks and old fixes are removed.
 * The returned tracks contain the updated tracks and the old tracks that still have fixes.
 *
 * @param tracks The current tracks indexed by ID.
 * @param updates The differential track group updates received from the server.
 * @param isIncremental Whether the updates are incremental or a full refresh.
 * @returns The array of updated live tracks.
 */
export function updateLiveTracks(
  tracks: { [id: string]: protos.LiveTrack },
  updates: protos.LiveDifferentialTrackGroup,
  isIncremental: boolean,
): protos.LiveTrack[] {
  // Tracks received from the server (either full or incremental).
  const updatedTracks: { [id: string]: protos.LiveTrack } = {};

  updates.tracks.forEach((diffTrack) => {
    const id = String(diffTrack.id ?? diffTrack.idStr);
    updatedTracks[id] = differentialDecodeLiveTrack(diffTrack);
  });

  if (isIncremental) {
    // Merge incoming deltas into existing tracks and preserve unchanged tracks.
    for (const id of Object.keys(tracks)) {
      let track = tracks[id];
      if (!track) {
        continue;
      }
      if (id in updatedTracks) {
        const update = updatedTracks[id];
        // Server signaled an outlier prune. Re-filter with lower client thresholds (simplified delta has fewer points)
        // and acknowledge the marker so subsequent incremental ticks skip filtering.
        const prevOutlierSec = track.lastOutlierFixSec;
        const hasNewOutlier = update.lastOutlierFixSec != null && update.lastOutlierFixSec !== prevOutlierSec;
        track = mergeLiveTracks(track, update);
        if (hasNewOutlier) {
          track = filterLiveTrackOutliers(track, {
            minConfidentFixes: CLIENT_MIN_CONFIDENT_FIXES,
            confidenceRatio: CLIENT_CONFIDENCE_RATIO,
          });
          track.lastOutlierFixSec = update.lastOutlierFixSec;
        }
        simplifyLiveTrack(track, LiveTrackPointIntervalSec.Recent);
      }
      updatedTracks[id] = track;
    }
  }

  return Object.values(updatedTracks);
}

/**
 * Determines the appropriate buckets to fetch based on the age of the last fetch and the history duration.
 *
 * Full loads are ordered oldest-to-newest (plus `M20`) so newer buckets overlay older ones during merging
 * and initial page loads cover up to 20m of recent fixes even when `H12` is throttled to 5m.
 */
export function getFetchParameters(
  lastFetchAgeSec: number,
  historySec: number,
): { isIncremental: boolean; buckets: LiveTrackBucket[] } {
  if (lastFetchAgeSec <= LiveTrackDurationSec.M5) {
    return { isIncremental: true, buckets: [LiveTrackBucket.M5] };
  }
  if (lastFetchAgeSec <= LiveTrackDurationSec.M20) {
    return { isIncremental: true, buckets: [LiveTrackBucket.M20] };
  }
  const buckets: LiveTrackBucket[] = [];
  if (historySec > LiveTrackDurationSec.H24) {
    buckets.push(LiveTrackBucket.H48);
  }
  if (historySec > LiveTrackDurationSec.H12) {
    buckets.push(LiveTrackBucket.H24);
  }
  buckets.push(LiveTrackBucket.H12, LiveTrackBucket.M20);
  return { isIncremental: false, buckets };
}
