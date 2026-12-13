import type { LiveTrack, Track } from '@flyxc/common';
import { liveProtoToTrack, NO_GROUND_ALTITUDE } from '@flyxc/common';

import { ChartYAxis } from '../../components/chart-types';

/**
 * Creates a mock recorded `Track` (`isLive: false`) for selector unit tests.
 *
 * @param id - Unique track identifier.
 * @param timeSec - Array of timestamps in seconds.
 * @param alt - Array of GPS altitude values.
 * @returns A fully populated mock Track.
 */
export function createMockTrack(id: string, timeSec: number[], alt: number[]): Track {
  return {
    id,
    name: `Pilot ${id}`,
    isLive: false,
    isPostProcessed: true,
    lat: timeSec.map(() => 45.0),
    lon: timeSec.map(() => 6.0),
    lookAtLat: timeSec.map(() => 45.0),
    lookAtLon: timeSec.map(() => 6.0),
    alt,
    gndAlt: alt.map((a) => a - 200),
    vx: timeSec.map(() => 10),
    vz: timeSec.map(() => 1),
    timeSec,
    heading: timeSec.map(() => 0),
    minAlt: alt.length ? Math.min(...alt) : 0,
    maxAlt: alt.length ? Math.max(...alt) : 0,
    minTimeSec: timeSec.length ? timeSec[0] : 0,
    maxTimeSec: timeSec.length ? timeSec[timeSec.length - 1] : 0,
    minLat: 45.0,
    maxLat: 45.0,
    minLon: 6.0,
    maxLon: 6.0,
    minVx: 10,
    maxVx: 10,
    minVz: 1,
    maxVz: 1,
    maxDistance: 100,
  };
}

/**
 * Creates a mock unified `LiveTrack` object for selector unit tests.
 *
 * @param id - Pilot numeric ID.
 * @param timeSec - Array of fix timestamps in seconds.
 * @param alt - Array of altitude values.
 * @param gndAlt - Optional array of ground altitude values.
 * @returns A unified `LiveTrack`.
 */
export function createMockLiveTrack(id: number, timeSec: number[], alt: number[], gndAlt?: number[]): LiveTrack {
  return liveProtoToTrack({
    id,
    name: `Live Pilot ${id}`,
    lat: timeSec.map(() => 45.5),
    lon: timeSec.map(() => 6.5),
    alt,
    gndAlt: gndAlt ?? alt.map((a) => a - 150),
    timeSec,
    flags: timeSec.map(() => 0),
    extra: {},
  });
}

/**
 * Creates a baseline Redux root-like state containing one recorded track (`1-0`) and one live track (`42`).
 *
 * @returns Mock root state for selector unit tests.
 */
export function createBaseState(): {
  track: Track;
  liveTrack: LiveTrack;
  baseState: any;
} {
  const track = createMockTrack('1-0', [1000, 1100, 1200], [1500, 1800, 1600]);
  const liveTrack = createMockLiveTrack(42, [2000, 2100, 2200], [2200, 2500, 2300], [1000, NO_GROUND_ALTITUDE, 1200]);

  const baseState: any = {
    track: {
      tracks: {
        ids: [track.id],
        entities: { [track.id]: track },
      },
      currentTrackId: track.id,
      fetching: false,
    },
    liveTrack: {
      tracks: {
        ids: ['42'],
        entities: { '42': liveTrack },
      },
      currentLiveId: undefined,
      fetchMillis: 0,
      geojson: {},
      refreshTimer: null,
      displayLabels: true,
      centerOnLocation: false,
      historySec: 3600,
    },
    app: {
      chartYAxis: ChartYAxis.Altitude,
      timeSec: 1100,
      loadingApi: false,
    },
    units: {
      altitude: 0,
      speed: 0,
      vario: 0,
      distance: 0,
    },
    airspace: {},
  };

  return { track, liveTrack, baseState };
}
