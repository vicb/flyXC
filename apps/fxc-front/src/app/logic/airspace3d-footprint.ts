import {
  type AirspaceTyped,
  type Bounds2D,
  clamp,
  densifyFlatRings,
  type FlatRings,
  METERS_PER_DEG_LAT,
  pointInFlatPolygon,
  pointToSegmentSquared2D,
} from '@flyxc/common';
import { Delaunay } from 'd3-delaunay';
import earcut from 'earcut';
import { classifyRingsFlat } from 'mapbox-vector-tile';

export type { FlatRings };

const MIN_DENSIFY_STEP_M = 1000;
const MAX_DENSIFY_STEP_M = 10_000;
const WIDE_FLAT_GRID_M = 15_000;
const TARGET_DENSIFY_SEGMENTS = 48;
const SEG_Y_BUCKETS = 64;

/**
 * Lightweight 2D polygon shape compatible with flat vector tile geometry.
 */
export interface AirspacePolygonLike {
  coords: Float64Array;
  ends: Uint32Array;
  extent?: Bounds2D | null;
}

/**
 * Intermediate 2D triangulation in geographic `(lon, lat)` coordinates.
 */
export interface Triangulated2D {
  xy: Float64Array;
  faces: Uint32Array;
}

/**
 * Cached 2D geometry and triangulated caps for an airspace polygon, independent of altitude exaggeration or terrain.
 */
export interface AirspaceFootprint {
  wallRings: FlatRings;
  flatCap?: Triangulated2D;
  terrainCap?: Triangulated2D;
  /** Level of detail: 0 = coarse, 1 = fine (default: 1). */
  lod?: number;
}

/**
 * Options for footprint generation, supporting progressive refinement.
 */
export interface BuildFootprintOptions {
  /** If true, uses coarser Steiner grid spacing for fast first-pass rendering (default: false). */
  coarse?: boolean;
  /** Maximum edge length in meters for cap triangulation (default: computed from AGL clearance). */
  maxEdgeM?: number;
}

function estimateExtentMeters(extent: Bounds2D): { widthM: number; heightM: number } {
  const midLat = (extent.ymin + extent.ymax) / 2;
  const cosLat = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));
  return {
    widthM: (extent.xmax - extent.xmin) * METERS_PER_DEG_LAT * cosLat,
    heightM: (extent.ymax - extent.ymin) * METERS_PER_DEG_LAT,
  };
}

export function packEdgeKey(a: number, b: number): number {
  return a < b ? a * 10_000_000 + b : b * 10_000_000 + a;
}

export function forEachRingVertex(
  { coords, ends }: FlatRings,
  fn: (
    idx: number,
    nextIdx: number,
    lon: number,
    lat: number,
    nextLon: number,
    nextLat: number,
    ringIdx: number,
    isFirstInRing: boolean,
  ) => void,
  usesRawCoords = false,
): void {
  for (let r = 0, start = 0, baseIdx = 0; r < ends.length; r++) {
    const end = ends[r];
    let count = (end - start) >> 1;
    if (count > 1 && coords[start] === coords[end - 2] && coords[start + 1] === coords[end - 1]) {
      count--;
    }
    const ringBase = usesRawCoords ? start >> 1 : baseIdx;
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % count;
      fn(
        ringBase + i,
        ringBase + next,
        coords[start + i * 2],
        coords[start + i * 2 + 1],
        coords[start + next * 2],
        coords[start + next * 2 + 1],
        r,
        i === 0,
      );
    }
    baseIdx += count;
    start = end;
  }
}

/**
 * Builds a fast lookup set of packed edge keys for perimeter wall edges in flat rings.
 * Constructed when refining polygons over terrain so boundary edges follow terrain and stay flush with vertical walls.
 */
export function buildBoundarySegmentSet(
  wallRings: FlatRings,
  vertRemap?: Int32Array,
  usesRawCoords = false,
): Set<number> {
  const boundarySegments = new Set<number>();
  forEachRingVertex(
    wallRings,
    (i, next) => {
      const a = vertRemap ? vertRemap[i] : i;
      const b = vertRemap ? vertRemap[next] : next;
      if (a >= 0 && b >= 0) {
        boundarySegments.add(packEdgeKey(a, b));
      }
    },
    usesRawCoords,
  );
  return boundarySegments;
}

function triangulateSinglePolygon2D(
  coords: Float64Array,
  ends: Uint32Array,
  ringStart: number,
  ringEnd: number,
): number[] {
  const numRings = ringEnd - ringStart;
  const coordStart = ringStart === 0 ? 0 : ends[ringStart - 1];
  const coordEnd = ends[ringEnd - 1];
  const polyCoords = coordStart === 0 && coordEnd === coords.length ? coords : coords.subarray(coordStart, coordEnd);
  const holeIndices = numRings > 1 ? new Array<number>(numRings - 1) : null;
  if (holeIndices) {
    for (let r = 0; r < numRings - 1; r++) {
      holeIndices[r] = (ends[ringStart + r] - coordStart) >> 1;
    }
  }
  const indices = earcut(polyCoords, holeIndices, 2);
  const vertOffset = coordStart >> 1;
  // Canonicalize any duplicate closing vertex index (e.g. index 4 on a clockwise closed square)
  // back to the ring's start vertex so boundarySegments and expandRefinedWallRings match faces.
  let closingRemap: Map<number, number> | undefined;
  for (let r = ringStart; r < ringEnd; r++) {
    const rStart = r === 0 ? 0 : ends[r - 1];
    const rEnd = ends[r];
    if (rEnd - rStart >= 4 && coords[rStart] === coords[rEnd - 2] && coords[rStart + 1] === coords[rEnd - 1]) {
      closingRemap ??= new Map();
      closingRemap.set((rEnd - 2 - coordStart) >> 1, (rStart - coordStart) >> 1);
    }
  }
  if (vertOffset > 0 || closingRemap) {
    for (let i = 0; i < indices.length; i++) {
      const idx = closingRemap?.get(indices[i]) ?? indices[i];
      indices[i] = idx + vertOffset;
    }
  }
  return indices;
}

function triangulateFlatRings2D(wallRings: FlatRings, polygonEnds?: ArrayLike<number>): Triangulated2D {
  const { coords, ends } = wallRings;
  const numRings = ends.length;
  if (numRings === 0) {
    return { xy: new Float64Array(0), faces: new Uint32Array(0) };
  }
  const groups =
    polygonEnds ??
    (numRings === 1 ? [1] : classifyRingsFlat(coords as unknown as number[], ends as unknown as number[]));
  if (groups.length === 1) {
    return { xy: coords, faces: new Uint32Array(triangulateSinglePolygon2D(coords, ends, 0, numRings)) };
  }
  const allFaces: number[] = [];
  let ringStart = 0;
  for (let p = 0; p < groups.length; p++) {
    const polyEnd = groups[p];
    const part = triangulateSinglePolygon2D(coords, ends, ringStart, polyEnd);
    for (let i = 0; i < part.length; i++) {
      allFaces.push(part[i]);
    }
    ringStart = polyEnd;
  }
  return { xy: coords, faces: new Uint32Array(allFaces) };
}

/**
 * Triangulates a polygon cap by injecting a regular interior Steiner grid and filtering a 2D Delaunay
 * triangulation against polygon containment and Y-bucketed boundary-segment crossings.
 *
 * Avoids long earcut chords that clip terrain ridges on ground-referenced caps or sag into the curved
 * globe / span outside regional culling windows on wide (> 2°) flat caps, while preserving holes and corridors.
 */
export function triangulateCapWithGrid2D(wallRings: FlatRings, extent: Bounds2D, targetGridM = 2000): Triangulated2D {
  const { coords: wallCoords, ends } = wallRings;
  const numRings = ends.length;
  if (numRings === 0) {
    return { xy: new Float64Array(0), faces: new Uint32Array(0) };
  }

  const polygonEnds =
    numRings === 1 ? [1] : classifyRingsFlat(wallCoords as unknown as number[], ends as unknown as number[]);
  const isInsidePolygons = (lon: number, lat: number): boolean => {
    let ringStart = 0;
    for (let p = 0; p < polygonEnds.length; p++) {
      const polyEnd = polygonEnds[p];
      if (pointInFlatPolygon(lon, lat, wallCoords, ends, ringStart, polyEnd)) {
        return true;
      }
      ringStart = polyEnd;
    }
    return false;
  };

  const { widthM, heightM } = estimateExtentMeters(extent);
  if (widthM <= targetGridM && heightM <= targetGridM) {
    return triangulateFlatRings2D(wallRings, polygonEnds);
  }

  // Cap subdivisions to prevent runaway grid generation on large polygons (100 for AGL caps <= 1500m, 40 for standard)
  const maxGridDivs = targetGridM <= 1500 ? 100 : 40;
  const effectiveGridM = Math.max(targetGridM, Math.max(widthM, heightM) / maxGridDivs);

  const midLat = (extent.ymin + extent.ymax) / 2;
  const cosLat = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));
  const stepLat = effectiveGridM / METERS_PER_DEG_LAT;
  const stepLon = effectiveGridM / (METERS_PER_DEG_LAT * cosLat);

  const allCoords: number[] = [];
  const projSegmentsBuf = new Float64Array(wallCoords.length * 2);
  const edgeCache = new Map<number, boolean>();
  let segIdx = 0;
  forEachRingVertex(wallRings, (i, next, lon, lat, nLon, nLat) => {
    allCoords.push(lon, lat);
    projSegmentsBuf[segIdx] = lon * cosLat;
    projSegmentsBuf[segIdx + 1] = lat;
    projSegmentsBuf[segIdx + 2] = nLon * cosLat;
    projSegmentsBuf[segIdx + 3] = nLat;
    segIdx += 4;
    edgeCache.set(packEdgeKey(i, next), true);
  });

  if (allCoords.length < 6) {
    return { xy: new Float64Array(0), faces: new Uint32Array(0) };
  }
  const perimeterCoordCount = allCoords.length;

  const projSegments = projSegmentsBuf.subarray(0, segIdx);
  const bucketScale = SEG_Y_BUCKETS / Math.max(1e-9, extent.ymax - extent.ymin);
  const yBucket = (y: number) => clamp(Math.floor((y - extent.ymin) * bucketScale), 0, SEG_Y_BUCKETS - 1);
  const segBuckets: number[][] = Array.from({ length: SEG_Y_BUCKETS }, () => []);
  for (let s = 0; s < projSegments.length; s += 4) {
    const y1 = projSegments[s + 1];
    const y2 = projSegments[s + 3];
    for (let b = yBucket(Math.min(y1, y2)), b1 = yBucket(Math.max(y1, y2)); b <= b1; b++) {
      segBuckets[b].push(s);
    }
  }

  const minDistDeg = (effectiveGridM * 0.25) / METERS_PER_DEG_LAT;
  const minDistDeg2 = minDistDeg * minDistDeg;

  // Generate interior Steiner points strictly inside the polygon boundary
  for (let lon = extent.xmin + stepLon * 0.5; lon < extent.xmax; lon += stepLon) {
    for (let lat = extent.ymin + stepLat * 0.5; lat < extent.ymax; lat += stepLat) {
      if (isInsidePolygons(lon, lat)) {
        let tooClose = false;
        const plon = lon * cosLat;
        for (let b = yBucket(lat - minDistDeg), b1 = yBucket(lat + minDistDeg); b <= b1 && !tooClose; b++) {
          const bucket = segBuckets[b];
          for (let k = 0; k < bucket.length; k++) {
            const s = bucket[k];
            if (
              pointToSegmentSquared2D(
                plon,
                lat,
                projSegments[s],
                projSegments[s + 1],
                projSegments[s + 2],
                projSegments[s + 3],
              ) < minDistDeg2
            ) {
              tooClose = true;
              break;
            }
          }
        }
        if (!tooClose) {
          allCoords.push(lon, lat);
        }
      }
    }
  }

  // If no interior Steiner points were injected, use polygon-constrained earcut to avoid gaps in narrow concavities.
  if (allCoords.length === perimeterCoordCount) {
    return triangulateFlatRings2D(wallRings, polygonEnds);
  }

  const xy = new Float64Array(allCoords);
  const projected = new Float64Array(xy.length);
  for (let i = 0; i < xy.length; i += 2) {
    projected[i] = xy[i] * cosLat;
    projected[i + 1] = xy[i + 1];
  }

  const crossesBoundarySegment = (x1: number, y1: number, x2: number, y2: number): boolean => {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    const dx = x2 - x1;
    const dy = y2 - y1;
    for (let b = yBucket(minY), b1 = yBucket(maxY); b <= b1; b++) {
      const bucket = segBuckets[b];
      for (let k = 0; k < bucket.length; k++) {
        const s = bucket[k];
        const sx0 = projSegments[s];
        const sy0 = projSegments[s + 1];
        const sx1 = projSegments[s + 2];
        const sy1 = projSegments[s + 3];
        if (
          Math.max(sx0, sx1) < minX ||
          Math.min(sx0, sx1) > maxX ||
          Math.max(sy0, sy1) < minY ||
          Math.min(sy0, sy1) > maxY ||
          (sx0 === x1 && sy0 === y1) ||
          (sx0 === x2 && sy0 === y2) ||
          (sx1 === x1 && sy1 === y1) ||
          (sx1 === x2 && sy1 === y2)
        ) {
          continue;
        }
        const d1 = dx * (sy0 - y1) - dy * (sx0 - x1);
        const d2 = dx * (sy1 - y1) - dy * (sx1 - x1);
        if ((d1 > 0 && d2 > 0) || (d1 < 0 && d2 < 0)) {
          continue;
        }
        const sdx = sx1 - sx0;
        const sdy = sy1 - sy0;
        const d3 = sdx * (y1 - sy0) - sdy * (x1 - sx0);
        const d4 = sdx * (y2 - sy0) - sdy * (x2 - sx0);
        if ((d3 > 0 && d4 > 0) || (d3 < 0 && d4 < 0)) {
          continue;
        }
        return true;
      }
    }
    return false;
  };

  const delaunay = new Delaunay(projected);
  const tris = delaunay.triangles;
  const facesBuf = new Uint32Array(tris.length);
  let faceLen = 0;

  const isEdgeValid = (i1: number, i2: number): boolean => {
    const key = packEdgeKey(i1, i2);
    const cached = edgeCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const idx1 = i1 * 2;
    const idx2 = i2 * 2;
    const valid =
      !crossesBoundarySegment(projected[idx1], projected[idx1 + 1], projected[idx2], projected[idx2 + 1]) &&
      isInsidePolygons((xy[idx1] + xy[idx2]) * 0.5, (xy[idx1 + 1] + xy[idx2 + 1]) * 0.5);
    edgeCache.set(key, valid);
    return valid;
  };

  for (let i = 0; i < tris.length; i += 3) {
    const i0 = tris[i];
    const i1 = tris[i + 1];
    const i2 = tris[i + 2];
    const idx0 = i0 * 2;
    const idx1 = i1 * 2;
    const idx2 = i2 * 2;
    const cx = (xy[idx0] + xy[idx1] + xy[idx2]) / 3;
    const cy = (xy[idx0 + 1] + xy[idx1 + 1] + xy[idx2 + 1]) / 3;
    if (!isInsidePolygons(cx, cy)) {
      continue;
    }
    if (!isEdgeValid(i0, i1) || !isEdgeValid(i1, i2) || !isEdgeValid(i2, i0)) {
      continue;
    }
    facesBuf[faceLen++] = i0;
    facesBuf[faceLen++] = i1;
    facesBuf[faceLen++] = i2;
  }

  if (faceLen === 0) {
    return triangulateFlatRings2D(wallRings, polygonEnds);
  }

  return { xy, faces: faceLen === tris.length ? facesBuf : facesBuf.slice(0, faceLen) };
}

/**
 * Returns the minimum positive AGL clearance (in meters) across an airspace's ground-referenced
 * floor and/or ceiling, or `undefined` if neither is ground-referenced.
 */
export function computeMinimumAglClearanceM(
  airspace: Pick<AirspaceTyped, 'floorM' | 'floorRefGnd' | 'topRefGnd'> & { topM?: number },
): number | undefined {
  let clearanceM = Infinity;
  if (airspace.floorRefGnd && airspace.floorM > 0) {
    clearanceM = Math.min(clearanceM, airspace.floorM);
  }
  if (airspace.topRefGnd) {
    const topM = airspace.topM ?? 1000;
    clearanceM = Math.min(clearanceM, topM);
    if (airspace.floorRefGnd) {
      clearanceM = Math.min(clearanceM, topM - airspace.floorM);
    }
  }
  return Number.isFinite(clearanceM) ? Math.max(50, clearanceM) : undefined;
}

/**
 * Computes an adaptive Steiner grid spacing for terrain-referenced ceilings (`topRefGnd`), scaling down
 * to 400m when narrow AGL clearance above ridges could otherwise cause puncture artifacts.
 * Elevated AGL floors under flat MSL ceilings use the standard 2000m / 4800m grid and rely on
 * {@link refineTerrainCapForRidges} to subdivide dynamically over steep terrain.
 */
export function computeTargetGridM(
  airspace: Pick<AirspaceTyped, 'floorM' | 'floorRefGnd' | 'topRefGnd'> & { topM?: number },
  coarse?: boolean,
): number {
  const clearanceM = airspace.topRefGnd ? computeMinimumAglClearanceM(airspace) : undefined;
  if (clearanceM == null) {
    return coarse ? 4800 : 2000;
  }
  if (coarse) {
    return clamp(clearanceM * 4, 2000, 4800);
  }
  return clamp(Math.round(clearanceM * 1.5), 400, 1500);
}

/**
 * Builds the 2D wall rings and cap triangulations for an airspace polygon so later
 * exaggeration and terrain updates can re-extrude synchronously without re-triangulating.
 */
export function buildAirspaceFootprint(
  polygon: AirspacePolygonLike,
  airspace: Pick<AirspaceTyped, 'floorM' | 'floorRefGnd' | 'topRefGnd'> & { topM?: number },
  options?: BuildFootprintOptions,
): AirspaceFootprint | null {
  if (polygon.ends.length === 0 || !polygon.extent) {
    return null;
  }

  const targetGridM = options?.maxEdgeM ?? computeTargetGridM(airspace, options?.coarse);
  const { widthM, heightM } = estimateExtentMeters(polygon.extent);
  const isWide = widthM > WIDE_FLAT_GRID_M || heightM > WIDE_FLAT_GRID_M;
  const hasGroundRef = airspace.floorRefGnd || airspace.topRefGnd;
  const hasAglCeiling = Boolean(airspace.topRefGnd);
  let stepM: number | undefined;
  if (hasGroundRef) {
    // Intentional perf trade-off: elevated AGL floors (!hasAglCeiling) keep >= 1 km perimeter steps; interior ridges refine in extrude.
    const minStep = hasAglCeiling ? clamp(targetGridM * 0.8, 250, MIN_DENSIFY_STEP_M) : MIN_DENSIFY_STEP_M;
    const rawStep = options?.coarse
      ? Math.max(MIN_DENSIFY_STEP_M, Math.hypot(widthM, heightM) / TARGET_DENSIFY_SEGMENTS)
      : Math.max(minStep, Math.hypot(widthM, heightM) / (hasAglCeiling ? 96 : TARGET_DENSIFY_SEGMENTS));
    stepM = Math.min(MAX_DENSIFY_STEP_M, rawStep);
  } else if (isWide) {
    stepM = MAX_DENSIFY_STEP_M;
  }

  const wallRings = densifyFlatRings(polygon.coords, polygon.ends, stepM);
  if (wallRings.ends.length === 0) {
    return null;
  }

  const sinkZeroFloor = airspace.floorRefGnd && airspace.floorM === 0;
  const needFloorCap = !sinkZeroFloor;
  const needFlatCap = !airspace.topRefGnd || (needFloorCap && !airspace.floorRefGnd);
  const needTerrainCap = airspace.topRefGnd || (needFloorCap && airspace.floorRefGnd);

  // Reuse terrainCap (Steiner-gridded) for flat caps on mixed GND/MSL airspaces so large polygons avoid
  // multi-degree earcut chords (globe-curvature sag) and mismatched roof/floor culling under cullBounds.
  const terrainCap = needTerrainCap ? triangulateCapWithGrid2D(wallRings, polygon.extent, targetGridM) : undefined;
  const flatCap =
    needFlatCap && !terrainCap
      ? isWide
        ? triangulateCapWithGrid2D(wallRings, polygon.extent, WIDE_FLAT_GRID_M)
        : triangulateFlatRings2D(wallRings)
      : undefined;
  const lod = needTerrainCap && options?.coarse ? 0 : 1;

  return { wallRings, flatCap, terrainCap, lod };
}
