import { encodeFloats, encodeSignedIntegers } from './encode';
import { round } from './math';
import { DEFAULT_WAYPOINT_RADIUS_M, isValidWaypointRadius, type Waypoint } from './runtime-track';

export function getWaypointName(point: Waypoint, fallback: string): string {
  return (typeof point.name === 'string' && point.name.trim().replace(/[\r\n\t]+/g, ' ')) || fallback;
}

function getRadius(point: Waypoint): number {
  return isValidWaypointRadius(point.radiusM) ? point.radiusM : DEFAULT_WAYPOINT_RADIUS_M;
}

// https://xctrack.org/Competition_Interfaces.html#task-definition-format
export function encodeXCTrackTask(points: readonly Waypoint[], prefix = 'FXC') {
  const turnpoints = points.map((point, index) => ({
    radius: getRadius(point),
    waypoint: {
      name: getWaypointName(point, prefix + String(index + 1).padStart(3, '0')),
      lat: round(point.lat, 6),
      lon: round(point.lon, 6),
      altSmoothed: point.alt,
    },
  }));
  return {
    file: JSON.stringify({ taskType: 'CLASSIC', version: 1, turnpoints }),
    mime: 'application/xctsk',
    filename: 'route.xctsk',
  };
}

// https://xctrack.org/Competition_Interfaces.html#task-definition-format-2---for-qr-codes
export function encodeXCTrackTaskQr(points: readonly Waypoint[]): string {
  const turnpoints = points.map((point, index) => ({
    n: getWaypointName(point, `WPT ${index + 1}`),
    z: encodeFloats([point.lon, point.lat], 1e5) + encodeSignedIntegers([point.alt, getRadius(point)]),
  }));
  return `XCTSK:${JSON.stringify({ taskType: 'CLASSIC', version: 2, t: turnpoints })}`;
}
