import type { LiveTrack } from '@flyxc/common';
import {
  getFixMessage,
  isEmergencyFix,
  isEmergencyTrack,
  isGroundAltitudeValid,
  isProtectedFix,
  isUfo,
} from '@flyxc/common';
import { getRhumbLineBearing } from 'geolib';

/** Kind of live fix point rendered on the map. */
export const FixType = {
  pilot: 1,
  message: 2,
  emergency: 3,
} as const;
/** Kind of live fix point rendered on the map. */
export type FixType = (typeof FixType)[keyof typeof FixType];

/** GeoJSON feature properties for a live tracking point marker. */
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

/** GeoJSON feature properties for a live tracking track segment line. */
export type LiveLineProperties = {
  id: string;
  lastTimeSec: number;
  isUfo: boolean;
  isEmergency: boolean;
  last: boolean;
};

/**
 * Creates GeoJSON features from a live track.
 *
 * - Segments are created when there is a gap larger than `gapMin` minutes.
 * - Each segment with at least 2 points is returned as a LineString feature (earlier segments marked with `last: false`).
 * - Points are returned for all points of interest (pilot fixes, messages, emergencies).
 *
 * @param track - The unified live track to convert to GeoJSON.
 * @param gapMin - Gap duration threshold in minutes.
 * @returns An array of GeoJSON feature objects.
 */
export function trackToFeatures(track: LiveTrack, gapMin: number): any[] {
  const len = track.timeSec.length;
  if (len === 0) {
    return [];
  }

  const features: any[] = [];
  const maxGapSec = 60 * gapMin;
  const isEmergency = isEmergencyTrack(track);

  let firstIndex = 0;
  let line: [number, number, number][] = [];

  const pushSegment = (lastIndex: number, last: boolean) => {
    if (line.length > 1) {
      const properties: LiveLineProperties = {
        id: track.id,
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
      features.push(createPointFeature(track, i));
    }
    line.push([track.lon[i], track.lat[i], track.alt[i]]);
  }
  pushSegment(len - 1, true);

  return features;
}

const bearingPrev = { lat: 0, lon: 0 };
const bearingCurr = { lat: 0, lon: 0 };

/**
 * Creates a GeoJSON Point feature for a specific fix of a live track.
 *
 * @param track - The unified live track object.
 * @param index - Fix index within the track arrays.
 * @returns A GeoJSON Point feature.
 */
function createPointFeature(track: LiveTrack, index: number): any {
  const len = track.timeSec.length;
  const lat = track.lat[index];
  const lon = track.lon[index];
  const alt = track.alt[index];
  const rawGnd = track.gndAlt?.[index];
  let fixType: FixType = FixType.pilot;
  let heading: number | undefined;
  if (index === len - 1) {
    if (len > 1) {
      bearingPrev.lat = track.lat[len - 2];
      bearingPrev.lon = track.lon[len - 2];
      bearingCurr.lat = lat;
      bearingCurr.lon = lon;
      heading = Math.round(getRhumbLineBearing(bearingPrev, bearingCurr));
    } else {
      heading = 0;
    }
  }
  if (getFixMessage(track, index) != null) {
    fixType = FixType.message;
  }
  if (isEmergencyFix(track.flags[index])) {
    fixType = FixType.emergency;
  }
  const properties: LivePointProperties = {
    pilotId: track.id,
    index,
    fixType,
    isUfo: isUfo(track.flags[index]),
    alt,
    gndAlt: isGroundAltitudeValid(rawGnd) ? rawGnd : undefined,
    timeSec: track.timeSec[index],
    name: track.name || undefined,
  };
  if (heading !== undefined) {
    properties.heading = heading;
  }

  return {
    type: 'Feature',
    geometry: {
      type: 'Point',
      coordinates: [lon, lat, alt],
    },
    properties,
  };
}
