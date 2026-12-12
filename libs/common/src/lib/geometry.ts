import { classifyRingsFlat, type Feature } from '@flyxc/vector-tile';

import { METERS_PER_DEG_LAT } from './distance';
import type { Point } from './runtime-track';

/**
 * 2D bounding box representing minimum and maximum coordinates.
 */
export interface Bounds2D {
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
}

/**
 * Returns whether bounding box `a` overlaps bounding box `b` (or `true` if `a` is undefined).
 */
export function boundsOverlap(a: Bounds2D | undefined, b: Bounds2D): boolean {
  if (!a) {
    return true;
  }
  return a.xmax >= b.xmin && a.xmin <= b.xmax && a.ymax >= b.ymin && a.ymin <= b.ymax;
}

/**
 * Computes the squared equirectangular distance in km² from `(lon, lat)` to the nearest point on `bounds`.
 */
export function boundsDistanceSquaredKm(bounds: Bounds2D, lon: number, lat: number, cosLat: number): number {
  const kmPerDegLat = METERS_PER_DEG_LAT / 1000;
  const dLonKm = Math.max(bounds.xmin - lon, lon - bounds.xmax, 0) * kmPerDegLat * cosLat;
  const dLatKm = Math.max(bounds.ymin - lat, lat - bounds.ymax, 0) * kmPerDegLat;
  return dLonKm * dLonKm + dLatKm * dLatKm;
}

/**
 * Computes the squared Euclidean distance from a 2D point (px, py) to a line segment (x1, y1)-(x2, y2).
 *
 * @param px - X coordinate of the query point.
 * @param py - Y coordinate of the query point.
 * @param x1 - X coordinate of the segment start point.
 * @param y1 - Y coordinate of the segment start point.
 * @param x2 - X coordinate of the segment end point.
 * @param y2 - Y coordinate of the segment end point.
 * @returns Squared Euclidean distance between the point and the closest point on the segment.
 */
export function pointToSegmentSquared2D(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  let x = x1;
  let y = y1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 > 0) {
    const t = Math.max(0, Math.min(1, ((px - x) * dx + (py - y) * dy) / l2));
    x += dx * t;
    y += dy * t;
  }
  const rx = px - x;
  const ry = py - y;
  return rx * rx + ry * ry;
}

/**
 * Tests whether a point (x, y) is inside a flat polygon with outer boundary and holes.
 *
 * @param x - X coordinate / longitude.
 * @param y - Y coordinate / latitude.
 * @param coords - Contiguous coordinates [x0, y0, x1, y1, ...].
 * @param ends - End index offsets marking each ring in `coords`.
 * @param ringStart - First ring index in `ends` (defaults to 0).
 * @param ringEnd - Exclusive end ring index in `ends` (defaults to `ends.length`).
 */
export function pointInFlatPolygon(
  x: number,
  y: number,
  coords: ArrayLike<number>,
  ends: ArrayLike<number>,
  ringStart = 0,
  ringEnd = ends.length,
): boolean {
  if (ringStart >= ringEnd) {
    return false;
  }
  const start0 = ringStart === 0 ? 0 : ends[ringStart - 1];
  const end0 = ends[ringStart];
  if (end0 - start0 < 6) {
    return false;
  }

  let inside = false;
  let start = start0;
  for (let r = ringStart; r < ringEnd; r++) {
    const end = ends[r];
    if (end - start >= 6) {
      let xj = coords[end - 2];
      let yj = coords[end - 1];
      for (let i = start; i < end; i += 2) {
        const xi = coords[i];
        const yi = coords[i + 1];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
        xj = xi;
        yj = yi;
      }
    }
    // Fast exit: if outside the exterior ring or no holes exist, no need to check holes.
    if (r === ringStart && (!inside || ringEnd - ringStart === 1)) {
      return inside;
    }
    start = end;
  }

  return inside;
}

/**
 * Computes the minimum distance in meters from `(lon, lat)` to any edge of a flat polygon.
 */
export function distanceToFlatPolygonBoundaryM(
  lon: number,
  lat: number,
  coords: ArrayLike<number>,
  ends: ArrayLike<number>,
): number {
  const mPerDegLon = METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  const px = lon * mPerDegLon;
  const py = lat * METERS_PER_DEG_LAT;
  let minDistSq = Infinity;
  let start = 0;
  for (let r = 0; r < ends.length; r++) {
    const end = ends[r];
    if (end - start >= 6) {
      let xj = coords[end - 2] * mPerDegLon;
      let yj = coords[end - 1] * METERS_PER_DEG_LAT;
      for (let i = start; i < end; i += 2) {
        const xi = coords[i] * mPerDegLon;
        const yi = coords[i + 1] * METERS_PER_DEG_LAT;
        const d2 = pointToSegmentSquared2D(px, py, xj, yj, xi, yi);
        if (d2 < minDistSq) {
          minDistSq = d2;
        }
        xj = xi;
        yj = yi;
      }
    }
    start = end;
  }
  return Math.sqrt(minDistSq);
}

/**
 * Returns whether a point (in 256x256 tile pixels) is within a feature's bounding box
 * (with optional `marginPx` buffer).
 */
export function isPointInFeatureBbox(point: Point, feature: Feature, marginPx = 0): boolean {
  const ratio = 256 / feature.extent;
  const px = point.x / ratio;
  const py = point.y / ratio;
  const margin = marginPx > 0 ? marginPx / ratio : 0;

  const [minX, minY, maxX, maxY] = feature.bbox();
  return px >= minX - margin && px <= maxX + margin && py >= minY - margin && py <= maxY + margin;
}

function isPointNearRing(
  px: number,
  py: number,
  coords: ArrayLike<number>,
  start: number,
  end: number,
  margin2: number,
): boolean {
  if (end - start < 6) {
    return false;
  }
  let xj = coords[end - 2];
  let yj = coords[end - 1];
  for (let i = start; i < end; i += 2) {
    const xi = coords[i];
    const yi = coords[i + 1];
    if (pointToSegmentSquared2D(px, py, xj, yj, xi, yi) <= margin2) {
      return true;
    }
    xj = xi;
    yj = yi;
  }
  return false;
}

/**
 * Returns whether a point (in 256x256 tile pixels) is inside flat polygon geometry
 * (within optional `marginPx` of the outer boundary).
 */
export function isPointInFlatGeometry(
  point: Point,
  coords: ArrayLike<number>,
  ends: ArrayLike<number>,
  extent: number,
  marginPx = 0,
): boolean {
  if (ends.length === 0) {
    return false;
  }

  const ratio = 256 / extent;
  const px = point.x / ratio;
  const py = point.y / ratio;

  if (ends.length === 1) {
    if (pointInFlatPolygon(px, py, coords, ends)) {
      return true;
    }
    if (marginPx <= 0) {
      return false;
    }
    const margin = marginPx / ratio;
    return isPointNearRing(px, py, coords, 0, ends[0], margin * margin);
  }

  const polygonEnds = classifyRingsFlat(coords as number[], ends as number[]);

  let ringStart = 0;
  for (let p = 0; p < polygonEnds.length; p++) {
    const polyEnd = polygonEnds[p];
    if (pointInFlatPolygon(px, py, coords, ends, ringStart, polyEnd)) {
      return true;
    }
    ringStart = polyEnd;
  }

  if (marginPx <= 0) {
    return false;
  }

  const margin = marginPx / ratio;
  const margin2 = margin * margin;
  ringStart = 0;
  for (let p = 0; p < polygonEnds.length; p++) {
    const extStart = ringStart === 0 ? 0 : ends[ringStart - 1];
    if (isPointNearRing(px, py, coords, extStart, ends[ringStart], margin2)) {
      return true;
    }
    ringStart = polygonEnds[p];
  }
  return false;
}

/**
 * Returns whether a point (in 256x256 tile pixels) is inside a vector tile polygon feature
 * (within optional `marginPx` of the outer boundary).
 */
export function isInFeature(point: Point, feature: Feature, marginPx = 0): boolean {
  if (!isPointInFeatureBbox(point, feature, marginPx)) {
    return false;
  }
  const { coords, ends } = feature.loadFlatGeometry();
  return isPointInFlatGeometry(point, coords, ends, feature.extent, marginPx);
}

/**
 * Packed 2D coordinates and ring end offsets for flat polygons and wall extrusion.
 */
export interface FlatRings {
  coords: Float64Array;
  ends: Uint32Array;
}

const EMPTY_F64 = new Float64Array(0);
const EMPTY_U32 = new Uint32Array(0);

/**
 * Subdivides segments in flat geographic rings longer than `maxStepMeters` and strips consecutive duplicate points.
 *
 * @param coords - Interleaved coordinates [lon0, lat0, lon1, lat1, ...].
 * @param ends - End index offsets marking each ring in `coords`.
 * @param maxStepMeters - Optional maximum allowed segment length in meters. If <= 0 or omitted, only duplicate points are stripped.
 * @returns Flat coordinates and ends with subdivided/cleaned rings.
 */
export function densifyFlatRings(coords: ArrayLike<number>, ends: ArrayLike<number>, maxStepMeters = 0): FlatRings {
  const numRings = ends.length;
  if (numRings === 0) {
    return { coords: EMPTY_F64, ends: EMPTY_U32 };
  }

  const maxStepM2 = maxStepMeters > 0 ? maxStepMeters * maxStepMeters : 0;

  // Lazy-allocated output buffers: only created if a ring is dropped, a duplicate is removed, or a segment is subdivided.
  let outCoords: Float64Array = EMPTY_F64;
  let outEnds: Uint32Array = EMPTY_U32;
  let outCount = 0;
  let outRingIdx = 0;

  const initBuffers = (copyCoordsLen: number, copyRingsLen: number, extraCoords = 0): void => {
    outCoords = new Float64Array(Math.max(coords.length + extraCoords, 64));
    if (coords instanceof Float64Array) {
      outCoords.set(coords.subarray(0, copyCoordsLen));
    } else {
      for (let k = 0; k < copyCoordsLen; k++) {
        outCoords[k] = coords[k];
      }
    }
    outEnds = new Uint32Array(numRings);
    for (let k = 0; k < copyRingsLen; k++) {
      outEnds[k] = ends[k];
    }
    outCount = copyCoordsLen;
    outRingIdx = copyRingsLen;
  };

  const appendCoord = (lon: number, lat: number): void => {
    if (outCount + 2 > outCoords.length) {
      const next = new Float64Array(Math.max(outCoords.length * 2, outCount + 2));
      next.set(outCoords.subarray(0, outCount));
      outCoords = next;
    }
    outCoords[outCount++] = lon;
    outCoords[outCount++] = lat;
  };

  let start = 0;
  for (let r = 0; r < numRings; r++) {
    const end = ends[r];
    if ((end - start) >> 1 < 3) {
      if (outCoords === EMPTY_F64) {
        initBuffers(start, r);
      }
      start = end;
      continue;
    }

    const ringStartIdx = outCoords !== EMPTY_F64 ? outCount : start;
    let prevLon = coords[start];
    let prevLat = coords[start + 1];
    if (outCoords !== EMPTY_F64) {
      appendCoord(prevLon, prevLat);
    }

    const cosLat = Math.max(0.1, Math.cos((prevLat * Math.PI) / 180));
    const mPerDegLon = METERS_PER_DEG_LAT * cosLat;

    for (let i = start + 2; i < end; i += 2) {
      const currLon = coords[i];
      const currLat = coords[i + 1];
      if (currLon === prevLon && currLat === prevLat) {
        if (outCoords === EMPTY_F64) {
          initBuffers(i, r);
        }
        continue;
      }
      if (maxStepM2 > 0) {
        const dx = (currLon - prevLon) * mPerDegLon;
        const dy = (currLat - prevLat) * METERS_PER_DEG_LAT;
        const d2 = dx * dx + dy * dy;
        if (d2 > maxStepM2) {
          const steps = Math.ceil(Math.sqrt(d2) / maxStepMeters);
          if (steps > 1) {
            if (outCoords === EMPTY_F64) {
              initBuffers(i, r, (steps - 1) * 2);
            }
            const invSteps = 1 / steps;
            const dLon = currLon - prevLon;
            const dLat = currLat - prevLat;
            for (let k = 1; k < steps; k++) {
              const t = k * invSteps;
              appendCoord(prevLon + dLon * t, prevLat + dLat * t);
            }
          }
        }
      }
      if (outCoords !== EMPTY_F64) {
        appendCoord(currLon, currLat);
      }
      prevLon = currLon;
      prevLat = currLat;
    }

    if (outCoords !== EMPTY_F64) {
      if ((outCount - ringStartIdx) >> 1 >= 3) {
        outEnds[outRingIdx++] = outCount;
      } else {
        outCount = ringStartIdx;
      }
    }
    start = end;
  }

  if (outCoords === EMPTY_F64) {
    return {
      coords: coords instanceof Float64Array ? coords : Float64Array.from(coords),
      ends: ends instanceof Uint32Array ? ends : Uint32Array.from(ends),
    };
  }

  return {
    coords: outCount === outCoords.length ? outCoords : outCoords.subarray(0, outCount),
    ends: outRingIdx === outEnds.length ? outEnds : outEnds.subarray(0, outRingIdx),
  };
}

/**
 * Recursive step for the Ramer-Douglas-Peucker line simplification algorithm.
 * Finds the point with the maximum perpendicular distance from the segment between
 * `points[first]` and `points[last]`, and recursively subdivides if that distance
 * exceeds `sqTol`.
 *
 * @param points - Array of 2D coordinates `[x, y]`.
 * @param first - Index of the start point of the current segment.
 * @param last - Index of the end point of the current segment.
 * @param sqTol - Squared tolerance distance.
 * @param simplified - Target array accumulating simplified points.
 */
export function simplifyDPStep(
  points: [number, number][],
  first: number,
  last: number,
  sqTol: number,
  simplified: [number, number][],
): void {
  let maxSqDist = sqTol;
  let index = 0;

  const [x1, y1] = points[first];
  const [x2, y2] = points[last];

  for (let i = first + 1; i < last; i++) {
    const pi = points[i];
    const sqDist = pointToSegmentSquared2D(pi[0], pi[1], x1, y1, x2, y2);
    if (sqDist > maxSqDist) {
      index = i;
      maxSqDist = sqDist;
    }
  }

  if (maxSqDist > sqTol) {
    if (index - first > 1) {
      simplifyDPStep(points, first, index, sqTol, simplified);
    }
    simplified.push(points[index]);
    if (last - index > 1) {
      simplifyDPStep(points, index, last, sqTol, simplified);
    }
  }
}

/**
 * Simplifies a sequence of 2D points using the Ramer-Douglas-Peucker algorithm.
 *
 * @param points - Array of 2D coordinates `[x, y]`.
 * @param tolerance - Maximum perpendicular distance threshold.
 * @returns Simplified array of 2D points.
 */
export function simplifyDouglasPeucker(points: [number, number][], tolerance: number): [number, number][] {
  if (points.length <= 2) {
    return points;
  }
  const sqTolerance = tolerance * tolerance;
  const simplified: [number, number][] = [points[0]];
  simplifyDPStep(points, 0, points.length - 1, sqTolerance, simplified);
  simplified.push(points[points.length - 1]);
  return simplified;
}

/**
 * Fast distance-based pre-filter (radial distance) that removes consecutive points within tolerance.
 *
 * @param points - Array of 2D coordinates `[x, y]`.
 * @param tolerance - Minimum Euclidean distance required between consecutive points.
 * @returns Array of surviving 2D points.
 */
export function simplifyRadialDist(points: [number, number][], tolerance: number): [number, number][] {
  if (points.length <= 1) {
    return points;
  }
  const sqTolerance = tolerance * tolerance;
  let prevPoint = points[0];
  const newPoints: [number, number][] = [prevPoint];
  let point = prevPoint;

  for (let i = 1, len = points.length; i < len; i++) {
    point = points[i];
    const dx = point[0] - prevPoint[0];
    const dy = point[1] - prevPoint[1];
    if (dx * dx + dy * dy > sqTolerance) {
      newPoints.push(point);
      prevPoint = point;
    }
  }

  if (prevPoint !== point) {
    newPoints.push(point);
  }

  return newPoints;
}

/**
 * Simplifies a 2D path by combining radial distance decimation with the Ramer-Douglas-Peucker algorithm.
 *
 * @param points - Array of 2D coordinates `[x, y]`.
 * @param tolerance - Distance tolerance threshold in coordinate units.
 * @returns Simplified array of 2D points.
 */
export function simplifyPath(points: [number, number][], tolerance: number): [number, number][] {
  if (points.length <= 2) {
    return points;
  }
  const filtered = simplifyRadialDist(points, tolerance);
  return simplifyDouglasPeucker(filtered, tolerance);
}

/**
 * Simplifies a sequence of [lon, lat] coordinates using the Ramer-Douglas-Peucker algorithm
 * with equirectangular projection metric tolerance.
 *
 * Converts the metric tolerance in meters to longitude degrees based on the latitude
 * of the coordinates, preserving the start and end coordinates, closed rings,
 * and ensuring polygon rings retain at least 4 coordinates (the RFC 7946 GeoJSON minimum
 * for a closed linear ring: 3 distinct vertices plus 1 closing vertex [A, B, C, A]).
 *
 * @param coords - Sequence of [lon, lat] coordinates to simplify.
 * @param toleranceMeters - Maximum allowed deviation from the original line in meters (defaults to 15m).
 * @returns A simplified sequence of [lon, lat] coordinates.
 */
export function simplifyCoords(coords: [number, number][], toleranceMeters = 15): [number, number][] {
  // A valid closed GeoJSON polygon ring requires >= 4 coordinates (3 distinct vertices + 1 closing vertex).
  // A 4-point ring is already a minimal triangle and cannot be simplified further.
  if (coords.length <= 4 || toleranceMeters <= 0) {
    return coords;
  }
  const midLat = coords[0][1];
  const cosLat = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));
  const tolDeg = toleranceMeters / (METERS_PER_DEG_LAT * cosLat);
  const simplified = simplifyDouglasPeucker(coords, tolDeg);
  // RFC 7946 §3.1.6: Rings with < 4 coordinates are degenerate (lines/points) and will break
  // downstream polygon tessellation (Earcut) and tile clipping. Fall back to original coords.
  if (simplified.length < 4) {
    return coords;
  }
  return simplified;
}
