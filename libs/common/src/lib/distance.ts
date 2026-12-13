import { wrapDelta180 } from './math';
import type { Track } from './track';

/**
 * Approximate meters per degree of latitude on Earth.
 */
export const METERS_PER_DEG_LAT = 111_139;

/**
 * Computes squared approximate distance in meters² between two coordinates using equirectangular projection.
 *
 * Chosen over haversine (`geolib.getDistance`) for hot paths (closest fix search, track bounds): no trigonometry
 * besides one `cos`, no heap allocations and no `sqrt`.
 * The longitude delta is wrapped to [-180, 180), so pairs across the antimeridian are as accurate as elsewhere.
 * Accuracy vs haversine for ~300 km: ~0.05% at 45–65°, ~0.25% at 80°, ~1% at 85°. The error keeps growing toward
 * the poles, where flyXC has no tracks.
 *
 * @param lat1 - Latitude of first point in decimal degrees.
 * @param lon1 - Longitude of first point in decimal degrees.
 * @param lat2 - Latitude of second point in decimal degrees.
 * @param lon2 - Longitude of second point in decimal degrees.
 * @returns Squared approximate distance in meters².
 */
export function approximateDistanceSquared(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLatMeters = (lat2 - lat1) * METERS_PER_DEG_LAT;
  const dLon = wrapDelta180(lon2 - lon1);
  const cosLat = Math.cos(((lat1 + lat2) * Math.PI) / 360);
  const dLonMeters = dLon * METERS_PER_DEG_LAT * cosLat;
  return dLatMeters * dLatMeters + dLonMeters * dLonMeters;
}

/**
 * Finds the closest fix to `{lat, lon}` across all provided tracks within a 10 km search radius.
 *
 * Uses two-stage pruning to avoid scanning every fix:
 * 1. **Bounding-box fast reject (O(1) per track)**: Skips tracks whose `[minLat, maxLat] × [minLon, maxLon]`
 *    bounding box (padded by the current best radius `foundDistance`) cannot contain a closer fix,
 *    with circular longitude wrapping across the antimeridian and a polar latitude guard.
 * 2. **Triangle-inequality skip-stepping**: Evaluates fast equirectangular squared distance
 *    (`approximateDistanceSquared`) and, when `track.maxDistance` (the max consecutive-fix step) is positive,
 *    skips `Math.floor((d - foundDistance) / (maxDistance * 1.01))` fixes at a time
 *    since no skipped fix can be closer than `foundDistance`.
 *
 * The equirectangular approximation is not an exact metric: the 1% `maxDistance` padding covers its error
 * (<1%, see `approximateDistanceSquared`), including across the antimeridian. Near the poles the error can exceed
 * the padding: a closer fix may be skipped, and a fix within 10 km may be rejected as the approximate distance is
 * also used to accept and rank fixes. This is accepted as flyXC has no tracks there; a true metric (haversine) would
 * be required to be exact everywhere, at a higher cost per evaluated fix.
 *
 * @param tracks - Candidate tracks (recorded or live) to search.
 * @param lat - Reference latitude in decimal degrees.
 * @param lon - Reference longitude in decimal degrees.
 * @returns The closest track and fix timestamp in seconds, or `undefined` if no fix is within 10 km.
 */
export function findClosestFix(
  tracks: Track[],
  lat: number,
  lon: number,
): { track: Track; timeSec: number } | undefined {
  let foundTrack: Track | undefined;
  let foundTimeSec = 0;
  let foundDistance = 10000;
  let foundDistanceSq = foundDistance * foundDistance;

  for (const track of tracks) {
    // Earth's polar/equatorial radius varies slightly around METERS_PER_DEG_LAT; pad by 2% so no fix <= foundDistance is ever rejected.
    const paddedMeters = foundDistance * 1.02;
    const latMargin = paddedMeters / METERS_PER_DEG_LAT;
    if (lat < track.minLat - latMargin || lat > track.maxLat + latMargin) {
      continue;
    }
    // Skip longitude pruning for tracks spanning >= 180° (e.g. antimeridian-crossing) or near poles where degrees converge.
    if (track.maxLon - track.minLon < 180) {
      const maxAbsLat = Math.max(Math.abs(lat), Math.abs(track.minLat), Math.abs(track.maxLat));
      if (maxAbsLat < 89) {
        const cosLat = Math.cos((maxAbsLat * Math.PI) / 180);
        const lonMargin = paddedMeters / (METERS_PER_DEG_LAT * cosLat);
        if (lon < track.minLon || lon > track.maxLon) {
          const dMin = Math.abs(wrapDelta180(lon - track.minLon));
          const dMax = Math.abs(wrapDelta180(lon - track.maxLon));
          if (Math.min(dMin, dMax) > lonMargin) {
            continue;
          }
        }
      }
    }

    // Pad maxDistance by 1% as the equirectangular approximation is not an exact metric (no strict triangle inequality).
    // Tracks without any step (all fixes at the same position) are scanned one fix at a time.
    const maxStepDist = track.maxDistance > 0 ? track.maxDistance * 1.01 : Infinity;

    for (let fixIdx = 0; fixIdx < track.lat.length;) {
      const dSq = approximateDistanceSquared(lat, lon, track.lat[fixIdx], track.lon[fixIdx]);
      if (dSq < foundDistanceSq) {
        foundTimeSec = track.timeSec[fixIdx];
        foundTrack = track;
        foundDistanceSq = dSq;
        foundDistance = Math.sqrt(dSq);
        fixIdx++;
      } else {
        fixIdx += Math.max(1, Math.floor((Math.sqrt(dSq) - foundDistance) / maxStepDist));
      }
    }
  }

  return foundTrack != null ? { track: foundTrack, timeSec: foundTimeSec } : undefined;
}
