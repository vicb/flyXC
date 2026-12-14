import type { Point } from './point.js';

/**
 * Converts a flat list of polygon rings into structured polygon hierarchies (exterior rings with interior holes).
 *
 * Exterior ring winding direction is inferred from the first non-zero-area ring. Zero-area rings are dropped, except
 * when there is at most one ring: `rings` is then returned as a single polygon without computing its area.
 *
 * @param rings - Array of coordinate rings.
 * @returns Array of polygons, where each polygon is an array of rings (outer ring first, followed by holes).
 */
export function classifyRings(rings: Point[][]): Point[][][] {
  const len = rings.length;

  if (len <= 1) {
    return [rings];
  }

  const polygons: Point[][][] = [];
  let polygon: Point[][] | null = null;
  let ccw: boolean | undefined;

  for (let i = 0; i < len; i++) {
    const area = signedArea(rings[i]);
    if (area == 0) {
      continue;
    }

    if (ccw === undefined) {
      ccw = area < 0;
    }

    if (ccw === area < 0) {
      if (polygon) {
        polygons.push(polygon);
      }
      polygon = [rings[i]];
    } else {
      polygon?.push(rings[i]);
    }
  }

  if (polygon) {
    polygons.push(polygon);
  }

  return polygons;
}

/**
 * Returns twice the signed area of a 2D polygon ring.
 *
 * @param ring - Array of Points forming a closed ring.
 * @returns Twice the signed area (positive for CW, negative for CCW in screen coordinates, 0 for less than 3 points).
 */
export function signedArea(ring: Point[]): number {
  const len = ring.length;
  if (len < 3) {
    return 0;
  }
  let sum = 0;
  let p2 = ring[len - 1];
  for (let i = 0; i < len; i++) {
    const p1 = ring[i];
    sum += (p2.x - p1.x) * (p1.y + p2.y);
    p2 = p1;
  }
  return sum;
}

/**
 * Computes twice the signed area of a 2D ring stored in a flat coordinate array.
 *
 * @param coords - Array-like containing interleaved `[x0, y0, x1, y1, ...]`.
 * @param start - Starting index in `coords`.
 * @param end - Ending index (exclusive) in `coords`.
 * @returns Twice the signed area (positive for CW, negative for CCW in screen coordinates, 0 for less than 3 points).
 */
export function signedAreaFlat(coords: ArrayLike<number>, start: number, end: number): number {
  if (end - start < 6) {
    return 0;
  }
  let sum = 0;
  let p2x = coords[end - 2];
  let p2y = coords[end - 1];
  for (let i = start; i < end; i += 2) {
    const p1x = coords[i];
    const p1y = coords[i + 1];
    sum += (p2x - p1x) * (p1y + p2y);
    p2x = p1x;
    p2y = p1y;
  }
  return sum;
}

const scratchPolyEnds: number[] = [];

/**
 * Classifies flat polygon rings into exterior boundaries and interior holes,
 * returning the end indices in `ringEnds` for each polygon.
 *
 * Exterior ring winding direction is inferred from the first non-zero-area ring.
 * A single ring is always returned as one polygon, without computing its area.
 * Zero-area rings are not dropped: they stay in the range of the polygon they appear in.
 *
 * @param coords - Array-like containing interleaved `[x0, y0, x1, y1, ...]`.
 * @param ringEnds - Array-like containing the end coordinate indices for each ring.
 * @returns A new array of end indices in `ringEnds` marking each classified polygon (safe to mutate or transfer).
 */
export function classifyRingsFlat(coords: ArrayLike<number>, ringEnds: ArrayLike<number>): Uint32Array {
  const len = ringEnds.length;
  if (len === 0) {
    return new Uint32Array(0);
  }
  if (len === 1) {
    const out = new Uint32Array(1);
    out[0] = 1;
    return out;
  }

  let count = 0;
  let ccw: boolean | undefined;
  let hasPolygon = false;
  let start = 0;

  for (let i = 0; i < len; i++) {
    const end = ringEnds[i];
    const area = signedAreaFlat(coords, start, end);
    if (area !== 0) {
      if (ccw === undefined) {
        ccw = area < 0;
      }
      if (ccw === area < 0) {
        if (hasPolygon) {
          scratchPolyEnds[count++] = i;
        }
        hasPolygon = true;
      }
    }
    start = end;
  }

  if (hasPolygon) {
    scratchPolyEnds[count++] = len;
  }

  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = scratchPolyEnds[i];
  }
  return out;
}
