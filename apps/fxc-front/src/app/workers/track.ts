// Filter altitude spikes using a physical rate-of-climb & Hampel outlier filter.
// Compute the heading and camera lookAt position.

import type { Track } from '@flyxc/common';
import { lerp } from '@flyxc/common';
import { getRhumbLineBearing } from 'geolib';

import { filterSpikes } from './spike-filter';

export type Request = Pick<Track, 'alt' | 'id' | 'lat' | 'lon' | 'timeSec'>;

export type Response = Pick<Track, 'alt' | 'heading' | 'lookAtLat' | 'lookAtLon' | 'id' | 'maxAlt' | 'minAlt'>;

const FILTER_DELAY_SEC = 50;
const CUTOFF_HZ = 0.002;
const RC_SEC = 1.0 / (CUTOFF_HZ * 2 * Math.PI);
const TAIL_ALPHA = 1 - Math.exp(-FILTER_DELAY_SEC / RC_SEC);

/**
 * Computes rounded rhumb-line headings (in degrees) between consecutive fixes,
 * carrying forward the previous heading across stationary fixes and backfilling
 * initial stationary fixes with the first movement bearing.
 */
export function computeHeading(lat: number[], lon: number[]): number[] {
  const len = lat.length;
  const heading = new Array<number>(len);
  if (len === 0) {
    return heading;
  }

  const prev = { lat: lat[0], lon: lon[0] };
  const curr = { lat: 0, lon: 0 };
  let currentHeading = 0;
  let firstMovingIdx = -1;

  for (let i = 1; i < len; i++) {
    const la = lat[i];
    const lo = lon[i];
    if (la !== prev.lat || lo !== prev.lon) {
      curr.lat = la;
      curr.lon = lo;
      currentHeading = Math.round(getRhumbLineBearing(prev, curr)) % 360;
      prev.lat = la;
      prev.lon = lo;
      if (firstMovingIdx === -1) {
        firstMovingIdx = i;
      }
    }
    heading[i] = currentHeading;
  }

  const initialHeading = firstMovingIdx !== -1 ? heading[firstMovingIdx] : 0;
  const fillEnd = firstMovingIdx !== -1 ? firstMovingIdx : len;
  for (let i = 0; i < fillEnd; i++) {
    heading[i] = initialHeading;
  }

  return heading;
}

/**
 * Applies an O(N) variable-timestep first-order low-pass filter with `FILTER_DELAY_SEC`
 * phase-lead compensation in place to compute smooth camera `lookAt` coordinates.
 *
 * Uses the exact exponential smoothing factor `1 - exp(-dt / RC)` per fix interval
 * instead of stepping at 1 Hz, so tracks with large recording gaps run in O(N) fixes.
 *
 * @param lat - Latitude array (modified in place).
 * @param lon - Longitude array (modified in place).
 * @param timeSecs - Monotonically increasing timestamps in seconds.
 */
export function filterPosition(lat: number[], lon: number[], timeSecs: number[]): void {
  const len = timeSecs.length;
  if (len <= 1) {
    return;
  }

  const rawLastLat = lat[len - 1];
  const rawLastLon = lon[len - 1];

  // Pass 1: exact variable-dt forward low-pass filter in place.
  let lastLat = lat[0];
  let lastLon = lon[0];
  for (let i = 1; i < len; i++) {
    const dt = timeSecs[i] - timeSecs[i - 1];
    if (dt > 0) {
      const alpha = 1 - Math.exp(-dt / RC_SEC);
      lastLat += alpha * (lat[i] - lastLat);
      lastLon += alpha * (lon[i] - lastLon);
    }
    lat[i] = lastLat;
    lon[i] = lastLon;
  }

  // Advance the tail target by FILTER_DELAY_SEC toward the final raw fix.
  const tailLat = lastLat + TAIL_ALPHA * (rawLastLat - lastLat);
  const tailLon = lastLon + TAIL_ALPHA * (rawLastLon - lastLon);

  // Pass 2: sample FILTER_DELAY_SEC ahead via a monotonic cursor (j >= i avoids extra array allocations).
  let j = 0;
  for (let i = 0; i < len; i++) {
    const targetSec = timeSecs[i] + FILTER_DELAY_SEC;
    while (j < len - 1 && timeSecs[j + 1] <= targetSec) {
      j++;
    }
    if (j < len - 1) {
      // timeSecs[j] <= targetSec < timeSecs[j + 1].
      const w = (targetSec - timeSecs[j]) / (timeSecs[j + 1] - timeSecs[j]);
      lat[i] = lerp(lat[j], lat[j + 1], w);
      lon[i] = lerp(lon[j], lon[j + 1], w);
    } else {
      // The tail target is FILTER_DELAY_SEC after the last fix: timeSecs[len - 1] <= targetSec <= tail time.
      const w = (targetSec - timeSecs[len - 1]) / FILTER_DELAY_SEC;
      lat[i] = lerp(lat[len - 1], tailLat, w);
      lon[i] = lerp(lon[len - 1], tailLon, w);
    }
  }
}

declare const WorkerGlobalScope: any;

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const w: Worker = self as any;
  w.addEventListener('message', (message: MessageEvent<Request>) => {
    const { alt, id, lat, lon, timeSec } = message.data;

    const { maxAlt, minAlt } = filterSpikes(alt, timeSec);
    const heading = computeHeading(lat, lon);

    filterPosition(lat, lon, timeSec);

    w.postMessage({ alt, heading, id, lookAtLat: lat, lookAtLon: lon, maxAlt, minAlt });
  });
}
