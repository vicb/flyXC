import Mesh from '@arcgis/core/geometry/Mesh';
import MeshGeoreferencedVertexSpace from '@arcgis/core/geometry/support/MeshGeoreferencedVertexSpace';
import { type AirspaceTyped, type Bounds2D, clamp, type FlatRings, METERS_PER_DEG_LAT } from '@flyxc/common';

import {
  type AirspaceFootprint,
  type AirspacePolygonLike,
  buildAirspaceFootprint,
  buildBoundarySegmentSet,
  type BuildFootprintOptions,
  computeMinimumAglClearanceM,
  computeTargetGridM,
  forEachRingVertex,
  packEdgeKey,
  triangulateCapWithGrid2D,
  type Triangulated2D,
} from './airspace3d-footprint';

export type { AirspaceFootprint, AirspacePolygonLike, BuildFootprintOptions, FlatRings, Triangulated2D };
export {
  buildAirspaceFootprint,
  buildBoundarySegmentSet,
  computeMinimumAglClearanceM,
  computeTargetGridM,
  triangulateCapWithGrid2D,
};

const GND_BASE_SINK_M = 250;
// 32x32 repeating tile with one 2px diagonal stripe (1 stripe per 400m matches 3 stripes per 1200m on 96x96).
const FLOOR_PATTERN_SCALE_M = 400;
const FLOOR_STRIPE_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAwElEQVR42sXXWwqAMAxE0bt0F+BOu4iIqCCi9pVMBL970DadwY6nmNlqZovw3dcrnIunIbgkWQjunyMDwfOfqBG8bQwlgq/dqULwd0QUCGrnNBpBy7CIRNA6saIQ9IzNCAS9s9sbwcgF4olg9BbzQjBzlXogmL3PZxF4hIoZBF7JZhSBZ7waQeCd8XoRRATNHgRRabcVQWTkbkEQnftrCBTl4w+BqgF9IVDWsDcE6i74RJBRSO8IslrxhSCzmu+CDY04InNnTDIlAAAAAElFTkSuQmCC';

/**
 * Synchronous terrain elevation sampler returning unexaggerated (1x) ground elevation in meters at `(lon, lat)`.
 */
export type GroundSampler = (lon: number, lat: number) => number;

/**
 * Raw 3D vertex coordinates, triangle indices, and optional perimeter contour lines before combining into an ArcGIS Mesh.
 */
export interface AirspaceMeshData {
  positions: Float64Array;
  faces: Uint32Array;
  /** Index in `faces` where elevated floor cap triangles start (walls + ceiling occupy `0..floorFaceStart`). */
  floorFaceStart?: number;
  /** 3D `[lon, lat, z]` perimeter paths for airspace ceilings. */
  topContourPaths?: FlatRings;
  /** 3D `[lon, lat, z]` perimeter paths for elevated (`!GND`) airspace floors. */
  floorContourPaths?: FlatRings;
  /** 2D `[lon, lat]` perimeter paths for `GND` (`floorM === 0`) bases draped on an `on-the-ground` layer. */
  groundContourPaths?: FlatRings;
}

const sharedVertexSpace = new MeshGeoreferencedVertexSpace();
const sharedMeshMaterial = {
  color: [255, 255, 255, 1] as [number, number, number, number],
  alphaMode: 'blend' as const,
  doubleSided: true,
  unlit: true,
};

// ArcGIS MeshTexture.from checks `instanceof ImageData`, which is absent in jsdom unit tests.
const floorMeshMaterial =
  typeof ImageData === 'undefined'
    ? sharedMeshMaterial
    : {
        ...sharedMeshMaterial,
        colorTexture: { url: FLOOR_STRIPE_DATA_URL, wrap: 'repeat' as const, transparent: true },
      };

/**
 * Computes a fast ground-elevation checksum at representative points of a polygon so
 * terrain updates that do not meaningfully affect this airspace can be skipped.
 */
export function computeGroundSignature(polygon: AirspacePolygonLike, sampleGroundZ: GroundSampler): number {
  const extent = polygon.extent;
  if (!extent) {
    return 0;
  }
  let weight = 1;
  let sum = Math.round(sampleGroundZ((extent.xmin + extent.xmax) / 2, (extent.ymin + extent.ymax) / 2) / 2) * weight++;
  sum += Math.round(sampleGroundZ(extent.xmin, extent.ymin) / 2) * weight++;
  sum += Math.round(sampleGroundZ(extent.xmax, extent.ymin) / 2) * weight++;
  sum += Math.round(sampleGroundZ(extent.xmax, extent.ymax) / 2) * weight++;
  sum += Math.round(sampleGroundZ(extent.xmin, extent.ymax) / 2) * weight++;

  if (polygon.ends.length > 0) {
    const end0 = polygon.ends[0];
    const numPoints = end0 >> 1;
    if (numPoints > 0) {
      const step = Math.max(1, Math.floor(numPoints / 4));
      for (let i = 0; i < end0; i += step * 2) {
        sum += Math.round(sampleGroundZ(polygon.coords[i], polygon.coords[i + 1]) / 2) * weight++;
      }
    }
  }
  return sum;
}

const RIDGE_REFINE_MAX_PASSES = 3;
const RIDGE_REFINE_MIN_EDGE_M2 = 180 * 180;

function expandRefinedWallRings(
  wallRings: FlatRings,
  usesRawCoords: boolean,
  refinedXy: Float64Array,
  edgeMidpoint: Map<number, number>,
  vertRemap?: Int32Array,
): FlatRings {
  const outCoords: number[] = [];
  const outEnds: number[] = [];
  let lastRing = -1;

  const emitSegment = (a: number, b: number) => {
    const mid = edgeMidpoint.get(packEdgeKey(a, b));
    if (mid !== undefined && mid >= 0) {
      emitSegment(a, mid);
      emitSegment(mid, b);
    } else {
      outCoords.push(refinedXy[b * 2], refinedXy[b * 2 + 1]);
    }
  };

  forEachRingVertex(
    wallRings,
    (vA, vB, lonA, latA, lonB, latB, ringIdx, isFirstInRing) => {
      if (isFirstInRing) {
        if (lastRing >= 0) {
          outEnds.push(outCoords.length);
        }
        lastRing = ringIdx;
        outCoords.push(lonA, latA);
      }
      const a = vertRemap ? vertRemap[vA] : vA;
      const b = vertRemap ? vertRemap[vB] : vB;
      if (a >= 0 && b >= 0) {
        emitSegment(a, b);
      } else {
        outCoords.push(lonB, latB);
      }
    },
    usesRawCoords,
  );
  if (lastRing >= 0) {
    outEnds.push(outCoords.length);
  }

  return { coords: new Float64Array(outCoords), ends: new Uint32Array(outEnds) };
}

/**
 * Refines a terrain-cap triangulation via conforming (Red-Green) active-set subdivision
 * wherever terrain ridges protrude upward through an edge midpoint or triangle centroid,
 * and adaptively splits steep ground-referenced perimeter edges (both ridges and valleys)
 * so walls, caps, and contour lines stay stitched together.
 */
function refineTerrainCapForRidges(
  tri: Triangulated2D,
  wallRings: FlatRings,
  clearanceM: number,
  sampleGroundZ: GroundSampler,
  maxPasses = RIDGE_REFINE_MAX_PASSES,
  vertRemap?: Int32Array,
  usesRawCoords = false,
): { tri: Triangulated2D; gnds: Float64Array; edgeMidpoint?: Map<number, number>; boundarySplit: boolean } {
  const initVerts = tri.xy.length / 2;
  if (initVerts === 0 || tri.faces.length === 0) {
    return { tri, gnds: new Float64Array(0), boundarySplit: false };
  }

  let vertCount = initVerts;
  let vertCap = initVerts;
  let xy = tri.xy;
  let gnds = new Float64Array(initVerts);
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < initVerts; i++) {
    const lon = xy[i * 2];
    const lat = xy[i * 2 + 1];
    gnds[i] = sampleGroundZ(lon, lat);
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  if (maxPasses <= 0) {
    return { tri, gnds, boundarySplit: false };
  }

  const cosLat = Math.max(0.1, Math.cos(((minLat + maxLat) * 0.5 * Math.PI) / 180));
  const mPerDegLon = METERS_PER_DEG_LAT * cosLat;
  const tau = clamp(clearanceM * 0.3, 35, 100);
  const boundarySegments = buildBoundarySegmentSet(wallRings, vertRemap, usesRawCoords);
  const edgeMidpoint = new Map<number, number>();
  let boundarySplit = false;

  const addVertex = (lon: number, lat: number, gnd: number): number => {
    if (vertCount === vertCap) {
      vertCap = Math.max(vertCap * 2, vertCap + 64);
      const nextXy = new Float64Array(vertCap * 2);
      const nextGnds = new Float64Array(vertCap);
      nextXy.set(xy);
      nextGnds.set(gnds);
      xy = nextXy;
      gnds = nextGnds;
    }
    const idx = vertCount++;
    xy[idx * 2] = lon;
    xy[idx * 2 + 1] = lat;
    gnds[idx] = gnd;
    return idx;
  };

  const testEdge = (a: number, b: number, forceSplit: boolean): number => {
    const key = packEdgeKey(a, b);
    const cached = edgeMidpoint.get(key);
    if (cached !== undefined && (cached >= 0 || !forceSplit)) {
      return cached;
    }
    const isBoundary = boundarySegments.has(key);
    const lonA = xy[a * 2];
    const latA = xy[a * 2 + 1];
    const lonB = xy[b * 2];
    const latB = xy[b * 2 + 1];
    const dx = (lonB - lonA) * mPerDegLon;
    const dy = (latB - latA) * METERS_PER_DEG_LAT;
    if (dx * dx + dy * dy <= RIDGE_REFINE_MIN_EDGE_M2) {
      edgeMidpoint.set(key, -1);
      return -1;
    }
    const midLon = (lonA + lonB) * 0.5;
    const midLat = (latA + latB) * 0.5;
    const gMid = sampleGroundZ(midLon, midLat);
    const diff = gMid - (gnds[a] + gnds[b]) * 0.5;
    if (forceSplit || (isBoundary ? Math.abs(diff) > tau : diff > tau)) {
      const midIdx = addVertex(midLon, midLat, gMid);
      edgeMidpoint.set(key, midIdx);
      if (isBoundary) {
        boundarySplit = true;
        boundarySegments.add(packEdgeKey(a, midIdx));
        boundarySegments.add(packEdgeKey(midIdx, b));
      }
      return midIdx;
    }
    edgeMidpoint.set(key, -1);
    return -1;
  };

  let faces = tri.faces;
  let faceLen = faces.length;
  let activeTris = new Uint32Array(faceLen / 3);
  for (let i = 0; i < activeTris.length; i++) {
    activeTris[i] = i;
  }
  let activeCount = activeTris.length;

  for (let pass = 0; pass < maxPasses && activeCount > 0; pass++) {
    const prevVertCount = vertCount;
    for (let aIdx = 0; aIdx < activeCount; aIdx++) {
      const f = activeTris[aIdx] * 3;
      const i0 = faces[f];
      const i1 = faces[f + 1];
      const i2 = faces[f + 2];
      const m01 = testEdge(i0, i1, false);
      const m12 = testEdge(i1, i2, false);
      const m20 = testEdge(i2, i0, false);
      if (m01 >= 0 || m12 >= 0 || m20 >= 0) {
        continue;
      }
      // Only sample centroid if no edge split (catches isolated peaks strictly inside a triangle)
      const cLon = (xy[i0 * 2] + xy[i1 * 2] + xy[i2 * 2]) / 3;
      const cLat = (xy[i0 * 2 + 1] + xy[i1 * 2 + 1] + xy[i2 * 2 + 1]) / 3;
      if (sampleGroundZ(cLon, cLat) - (gnds[i0] + gnds[i1] + gnds[i2]) / 3 > tau) {
        testEdge(i0, i1, true);
        testEdge(i1, i2, true);
        testEdge(i2, i0, true);
      }
    }
    const addedVerts = vertCount - prevVertCount;
    if (addedVerts === 0) {
      break;
    }

    // By Euler's formula in a 2D triangulation, each split interior edge adds at most 2 triangles (6 indices)
    const isLastPass = pass === maxPasses - 1;
    const nextFaces = new Uint32Array(faceLen + addedVerts * 6);
    const nextActive = isLastPass ? activeTris : new Uint32Array(addedVerts * 4);
    let nextFaceLen = 0;
    let nextActiveCount = 0;

    const emitActive = (a: number, b: number, c: number) => {
      if (!isLastPass) {
        nextActive[nextActiveCount++] = nextFaceLen / 3;
      }
      nextFaces[nextFaceLen++] = a;
      nextFaces[nextFaceLen++] = b;
      nextFaces[nextFaceLen++] = c;
    };

    const emitOneSplit = (a: number, b: number, c: number, mab: number) => {
      emitActive(a, mab, c);
      emitActive(mab, b, c);
    };

    const emitTwoSplit = (a: number, b: number, c: number, mab: number, mbc: number) => {
      emitActive(mab, b, mbc);
      emitActive(a, mab, mbc);
      emitActive(a, mbc, c);
    };

    for (let f = 0; f < faceLen; f += 3) {
      const i0 = faces[f];
      const i1 = faces[f + 1];
      const i2 = faces[f + 2];
      const m01 = edgeMidpoint.get(packEdgeKey(i0, i1)) ?? -1;
      const m12 = edgeMidpoint.get(packEdgeKey(i1, i2)) ?? -1;
      const m20 = edgeMidpoint.get(packEdgeKey(i2, i0)) ?? -1;
      const count = (m01 >= 0 ? 1 : 0) + (m12 >= 0 ? 1 : 0) + (m20 >= 0 ? 1 : 0);

      if (count === 0) {
        nextFaces[nextFaceLen++] = i0;
        nextFaces[nextFaceLen++] = i1;
        nextFaces[nextFaceLen++] = i2;
      } else if (count === 1) {
        if (m01 >= 0) emitOneSplit(i0, i1, i2, m01);
        else if (m12 >= 0) emitOneSplit(i1, i2, i0, m12);
        else emitOneSplit(i2, i0, i1, m20);
      } else if (count === 2) {
        if (m20 < 0) emitTwoSplit(i0, i1, i2, m01, m12);
        else if (m01 < 0) emitTwoSplit(i1, i2, i0, m12, m20);
        else emitTwoSplit(i2, i0, i1, m20, m01);
      } else {
        emitActive(i0, m01, m20);
        emitActive(m01, i1, m12);
        emitActive(m20, m12, i2);
        emitActive(m01, m12, m20);
      }
    }

    faces = nextFaces;
    faceLen = nextFaceLen;
    activeTris = nextActive;
    activeCount = nextActiveCount;
  }

  if (vertCount === initVerts) {
    return { tri, gnds, boundarySplit: false };
  }

  return {
    tri: { xy: xy.subarray(0, vertCount * 2), faces: faces.subarray(0, faceLen) },
    gnds: gnds.subarray(0, vertCount),
    edgeMidpoint,
    boundarySplit,
  };
}

function writeCap(
  positions: Float64Array,
  faces: Uint32Array,
  vCursor: number,
  fCursor: number,
  tri: Triangulated2D,
  computeZ: (index: number) => number,
): void {
  const baseVertex = vCursor;
  const numVertices = tri.xy.length / 2;
  for (let i = 0; i < numVertices; i++) {
    const p = (vCursor + i) * 3;
    positions[p] = tri.xy[i * 2];
    positions[p + 1] = tri.xy[i * 2 + 1];
    positions[p + 2] = computeZ(i);
  }
  for (let i = 0; i < tri.faces.length; i++) {
    faces[fCursor + i] = baseVertex + tri.faces[i];
  }
}

function overlapsRect(minX: number, maxX: number, minY: number, maxY: number, bounds: Bounds2D): boolean {
  return maxX >= bounds.xmin && minX <= bounds.xmax && maxY >= bounds.ymin && minY <= bounds.ymax;
}

function cullWallRingsToBounds({ coords, ends }: FlatRings, bounds: Bounds2D): FlatRings {
  const outCoords: number[] = [];
  const outEnds: number[] = [];
  for (let r = 0, start = 0; r < ends.length; r++) {
    const end = ends[r];
    let inRun = false;
    for (let i = start; i + 3 < end; i += 2) {
      const x0 = coords[i];
      const y0 = coords[i + 1];
      const x1 = coords[i + 2];
      const y1 = coords[i + 3];
      if (overlapsRect(Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1), bounds)) {
        if (!inRun) {
          outCoords.push(x0, y0);
          inRun = true;
        }
        outCoords.push(x1, y1);
      } else if (inRun) {
        outEnds.push(outCoords.length);
        inRun = false;
      }
    }
    if (inRun) {
      outEnds.push(outCoords.length);
    }
    start = end;
  }
  return { coords: new Float64Array(outCoords), ends: new Uint32Array(outEnds) };
}

function filterTriangulationToBounds(
  { xy, faces }: Triangulated2D,
  bounds: Bounds2D,
): { tri: Triangulated2D; vertRemap: Int32Array } {
  const vertRemap = new Int32Array(xy.length >> 1).fill(-1);
  const outXy: number[] = [];
  const outFaces: number[] = [];
  const mapVertex = (idx: number): number => {
    if (vertRemap[idx] < 0) {
      vertRemap[idx] = outXy.length >> 1;
      outXy.push(xy[idx * 2], xy[idx * 2 + 1]);
    }
    return vertRemap[idx];
  };

  for (let f = 0; f < faces.length; f += 3) {
    const i0 = faces[f];
    const i1 = faces[f + 1];
    const i2 = faces[f + 2];
    const x0 = xy[i0 * 2];
    const y0 = xy[i0 * 2 + 1];
    const x1 = xy[i1 * 2];
    const y1 = xy[i1 * 2 + 1];
    const x2 = xy[i2 * 2];
    const y2 = xy[i2 * 2 + 1];
    if (overlapsRect(Math.min(x0, x1, x2), Math.max(x0, x1, x2), Math.min(y0, y1, y2), Math.max(y0, y1, y2), bounds)) {
      outFaces.push(mapVertex(i0), mapVertex(i1), mapVertex(i2));
    }
  }

  return {
    tri: { xy: new Float64Array(outXy), faces: new Uint32Array(outFaces) },
    vertRemap,
  };
}

export interface ExtrudeAirspaceFootprintOptions {
  /** Maximum passes of adaptive ridge refinement. Defaults to RIDGE_REFINE_MAX_PASSES (3). Pass 0 to skip. */
  maxRidgePasses?: number;
  /** Whether to omit perimeter contour outline paths for distant airspaces to save line tessellation overhead. */
  skipContours?: boolean;
  /** Optional geographic window to cull oversized continental polygons without slicing polygons or creating cut seams. */
  cullBounds?: Bounds2D;
}

function flushGroundRun(groundCoords: number[], groundEnds: number[], runStart: number): void {
  if (runStart >= 0) {
    if (groundCoords.length - runStart >= 4) {
      groundEnds.push(groundCoords.length);
    } else {
      groundCoords.length = runStart;
    }
  }
}

function appendClippedGroundRun(
  groundCoords: number[],
  groundEnds: number[],
  runStart: number,
  lon: number,
  lat: number,
  h: number,
  prevLon: number,
  prevLat: number,
  prevH: number,
  isFirst: boolean,
): number {
  if (h > 0) {
    if (runStart < 0) {
      runStart = groundCoords.length;
      if (!isFirst && prevH <= 0) {
        const t = prevH / (prevH - h);
        groundCoords.push(prevLon + t * (lon - prevLon), prevLat + t * (lat - prevLat));
      }
    }
    groundCoords.push(lon, lat);
    return runStart;
  }
  if (runStart >= 0) {
    const t = prevH / (prevH - h);
    groundCoords.push(prevLon + t * (lon - prevLon), prevLat + t * (lat - prevLat));
    flushGroundRun(groundCoords, groundEnds, runStart);
  }
  return -1;
}

/**
 * Synchronously extrudes a cached 2D {@link AirspaceFootprint} into raw 1x (unexaggerated) 3D vertex and index buffers.
 */
export function extrudeAirspaceFootprint(
  footprint: AirspaceFootprint,
  airspace: AirspaceTyped,
  sampleGroundZ: GroundSampler,
  options?: ExtrudeAirspaceFootprintOptions,
): AirspaceMeshData | null {
  const floorOffset = airspace.floorM;
  const topOffset = airspace.topM;
  const sinkZeroFloor = airspace.floorRefGnd && airspace.floorM === 0;
  const hasGroundRef = airspace.floorRefGnd || airspace.topRefGnd;
  const needFloorCap = !sinkZeroFloor;
  const cullBounds = options?.cullBounds;

  const clearanceM = computeMinimumAglClearanceM(airspace);
  let terrainGnds: Float64Array | undefined;
  let terrainTri = footprint.terrainCap;
  let culledBaseTerrainTri: Triangulated2D | undefined;
  let refinedWallRings = footprint.wallRings;
  if (terrainTri && (airspace.topRefGnd || (needFloorCap && airspace.floorRefGnd))) {
    const usesRawCoords = terrainTri.xy === footprint.wallRings.coords;
    let vertRemap: Int32Array | undefined;
    if (cullBounds) {
      ({ tri: terrainTri, vertRemap } = filterTriangulationToBounds(terrainTri, cullBounds));
    }
    culledBaseTerrainTri = terrainTri;
    const configuredPasses = options?.maxRidgePasses ?? RIDGE_REFINE_MAX_PASSES;
    const maxPasses = footprint.lod === 0 ? 0 : configuredPasses;
    const refined = refineTerrainCapForRidges(
      terrainTri,
      footprint.wallRings,
      clearanceM ?? 300,
      sampleGroundZ,
      maxPasses,
      vertRemap,
      usesRawCoords,
    );
    terrainTri = refined.tri;
    terrainGnds = refined.gnds;
    if (refined.boundarySplit && refined.edgeMidpoint) {
      refinedWallRings = expandRefinedWallRings(
        footprint.wallRings,
        usesRawCoords,
        terrainTri.xy,
        refined.edgeMidpoint,
        vertRemap,
      );
    }
  }

  let flatTri = culledBaseTerrainTri ?? footprint.flatCap;
  if (!culledBaseTerrainTri && cullBounds && flatTri) {
    flatTri = filterTriangulationToBounds(flatTri, cullBounds).tri;
  }

  const topTri = airspace.topRefGnd ? terrainTri : flatTri;
  const floorTri = needFloorCap ? (airspace.floorRefGnd ? terrainTri : flatTri) : undefined;

  const activeWallRings = cullBounds ? cullWallRingsToBounds(refinedWallRings, cullBounds) : refinedWallRings;
  const { coords, ends } = activeWallRings;
  const numRings = ends.length;
  const minRingVerts = cullBounds ? 2 : 3;

  let wallVertices = 0;
  let wallIndices = 0;
  let start = 0;
  for (let r = 0; r < numRings; r++) {
    const end = ends[r];
    const count = (end - start) >> 1;
    if (count >= minRingVerts) {
      wallVertices += count * 2;
      wallIndices += (count - 1) * 6;
    }
    start = end;
  }

  const totalVertices = wallVertices + (topTri ? topTri.xy.length / 2 : 0) + (floorTri ? floorTri.xy.length / 2 : 0);
  const totalIndices = wallIndices + (topTri ? topTri.faces.length : 0) + (floorTri ? floorTri.faces.length : 0);
  if (totalVertices === 0 || totalIndices === 0) {
    return null;
  }

  const positions = new Float64Array(totalVertices * 3);
  const faces = new Uint32Array(totalIndices);
  const emitContours = !options?.skipContours;
  const emitFloorContours = emitContours && Math.abs(topOffset - floorOffset) > 0.1;
  const emit3dFloor = emitFloorContours && !sinkZeroFloor;
  const emitGroundFloor = emitFloorContours && sinkZeroFloor;
  const contourCoords = emitContours ? new Float64Array((wallVertices >> 1) * 3) : undefined;
  const contourEnds: number[] | undefined = emitContours ? [] : undefined;
  const floorCoords = emit3dFloor ? new Float64Array((wallVertices >> 1) * 3) : undefined;
  const floorEnds: number[] | undefined = emit3dFloor ? [] : undefined;
  const groundCoords: number[] | undefined = emitGroundFloor ? [] : undefined;
  const groundEnds: number[] | undefined = emitGroundFloor ? [] : undefined;
  let contourCursor = 0;
  let floorCursor = 0;
  let vCursor = 0;
  let fCursor = 0;

  start = 0;
  for (let r = 0; r < numRings; r++) {
    const end = ends[r];
    const count = (end - start) >> 1;
    if (count < minRingVerts) {
      start = end;
      continue;
    }
    const ringBase = vCursor;
    const topBase = contourCursor;
    const floorBase = floorCursor;
    let groundRunStart = -1;
    let prevLon = 0;
    let prevLat = 0;
    let prevH = 0;
    for (let i = start, k = 0; i < end; i += 2, k++) {
      const lon = coords[i];
      const lat = coords[i + 1];
      // Sample unexaggerated terrain elevation once per vertex when any boundary is ground-referenced.
      const gnd = hasGroundRef ? sampleGroundZ(lon, lat) : 0;
      const rawTop = (airspace.topRefGnd ? gnd : 0) + topOffset;
      const rawFloor = (airspace.floorRefGnd ? gnd : 0) + floorOffset;

      // 1. Ceiling clamping: AGL ceilings follow terrain; MSL ceilings are flat horizontal planes.
      const topZ = airspace.topRefGnd ? Math.max(rawTop, rawFloor) : rawTop;

      // 2. Mountain pinch clamping: For flat ceilings (MSL) with elevated AGL floors, terrain peaks
      // can rise higher than the ceiling. Clamping nominalFloor to topZ pinches the volume closed
      // against the terrain rather than letting an inverted floor float above the ceiling.
      const nominalFloor = airspace.topRefGnd ? rawFloor : Math.min(rawFloor, topZ);

      // 3. Subsurface skirt sinking: Airspaces starting at GND sink their wall base 250m into the
      // terrain, preventing z-fighting against terrain DEM meshes and eliminating redundant bottom caps.
      const bottomZ = sinkZeroFloor && topZ > nominalFloor ? nominalFloor - GND_BASE_SINK_M : nominalFloor;

      const p = vCursor * 3;
      positions[p] = lon;
      positions[p + 1] = lat;
      positions[p + 2] = bottomZ;
      positions[p + 3] = lon;
      positions[p + 4] = lat;
      positions[p + 5] = topZ;
      vCursor += 2;

      if (contourCoords) {
        const tp = topBase + k * 3;
        contourCoords[tp] = lon;
        contourCoords[tp + 1] = lat;
        contourCoords[tp + 2] = topZ;
        if (floorCoords) {
          const fp = floorBase + k * 3;
          floorCoords[fp] = lon;
          floorCoords[fp + 1] = lat;
          floorCoords[fp + 2] = nominalFloor;
        }
        if (emitGroundFloor) {
          const h = topZ - rawFloor;
          groundRunStart = appendClippedGroundRun(
            groundCoords!,
            groundEnds!,
            groundRunStart,
            lon,
            lat,
            h,
            prevLon,
            prevLat,
            prevH,
            k === 0,
          );
          prevLon = lon;
          prevLat = lat;
          prevH = h;
        }
      }
    }
    if (contourEnds) {
      contourCursor = topBase + count * 3;
      contourEnds.push(contourCursor);
      if (floorEnds) {
        floorCursor = floorBase + count * 3;
        floorEnds.push(floorCursor);
      }
      if (emitGroundFloor) {
        flushGroundRun(groundCoords!, groundEnds!, groundRunStart);
      }
    }
    for (let i = 0; i < count - 1; i++) {
      const b0 = ringBase + i * 2;
      const t0 = b0 + 1;
      const b1 = b0 + 2;
      const t1 = b0 + 3;
      faces[fCursor++] = b0;
      faces[fCursor++] = b1;
      faces[fCursor++] = t1;
      faces[fCursor++] = b0;
      faces[fCursor++] = t1;
      faces[fCursor++] = t0;
    }
    start = end;
  }

  if (topTri) {
    writeCap(positions, faces, vCursor, fCursor, topTri, (idx) => {
      if (!airspace.topRefGnd) {
        return topOffset;
      }
      const z = terrainGnds![idx] + topOffset;
      return airspace.floorRefGnd ? z : Math.max(z, floorOffset);
    });
    vCursor += topTri.xy.length / 2;
    fCursor += topTri.faces.length;
  }
  const floorFaceStart = fCursor;
  if (floorTri) {
    writeCap(positions, faces, vCursor, fCursor, floorTri, (idx) => {
      if (!airspace.floorRefGnd) {
        return floorOffset;
      }
      const z = terrainGnds![idx] + floorOffset;
      return airspace.topRefGnd ? z : Math.min(z, topOffset);
    });
  }

  if (!emitContours) {
    return { positions, faces, floorFaceStart };
  }

  return {
    positions,
    faces,
    floorFaceStart,
    topContourPaths: {
      coords: contourCursor === contourCoords!.length ? contourCoords! : contourCoords!.subarray(0, contourCursor),
      ends: new Uint32Array(contourEnds!),
    },
    ...(floorEnds && floorEnds.length > 0
      ? {
          floorContourPaths: {
            coords: floorCursor === floorCoords!.length ? floorCoords! : floorCoords!.subarray(0, floorCursor),
            ends: new Uint32Array(floorEnds),
          },
        }
      : {}),
    ...(groundEnds && groundEnds.length > 0
      ? { groundContourPaths: { coords: new Float64Array(groundCoords!), ends: new Uint32Array(groundEnds) } }
      : {}),
  };
}

/**
 * Merges multiple raw {@link AirspaceMeshData} flat contour paths into a single path array for an ArcGIS Polyline.
 */
export function mergeContourPaths(
  parts: AirspaceMeshData[],
  key: 'topContourPaths' | 'floorContourPaths' | 'groundContourPaths' = 'topContourPaths',
  multiplier = 1,
): number[][][] {
  const stride = key === 'groundContourPaths' ? 2 : 3;
  const merged: number[][][] = [];
  for (const part of parts) {
    const flat = part[key];
    if (!flat) {
      continue;
    }
    const { coords, ends } = flat;
    for (let r = 0, start = 0; r < ends.length; r++) {
      const end = ends[r];
      const path: number[][] = [];
      for (let i = start; i < end; i += stride) {
        path.push(stride === 3 ? [coords[i], coords[i + 1], coords[i + 2] * multiplier] : [coords[i], coords[i + 1]]);
      }
      merged.push(path);
      start = end;
    }
  }
  return merged;
}

function scaleZInPlace(positions: Float64Array, multiplier: number): void {
  for (let i = 2; i < positions.length; i += 3) {
    positions[i] *= multiplier;
  }
}

/**
 * Creates an ArcGIS {@link Mesh} geometry from 3D vertex positions and face indices,
 * scaling Z coordinates by `multiplier` when different from `1` without mutating `positions`.
 */
export function createMesh(
  positions: Float64Array,
  faces: Uint32Array,
  floorFaceStart = faces.length,
  multiplier = 1,
): Mesh {
  let scaledPositions = positions;
  if (multiplier !== 1) {
    scaledPositions = new Float64Array(positions);
    scaleZInPlace(scaledPositions, multiplier);
  }
  const hasFloor = faces.length > floorFaceStart;
  let uv: Float32Array<ArrayBuffer> | undefined;
  if (hasFloor) {
    const numVerts = scaledPositions.length / 3;
    uv = new Float32Array(numVerts * 2);
    if (numVerts > 0) {
      const uvLatPerDeg = 111_000 / FLOOR_PATTERN_SCALE_M;
      const originLon = scaledPositions[0];
      const originLat = scaledPositions[1];
      const uvLonPerDeg = uvLatPerDeg * Math.cos((originLat * Math.PI) / 180);
      for (let i = 0; i < numVerts; i++) {
        uv[i * 2] = (scaledPositions[i * 3] - originLon) * uvLonPerDeg;
        uv[i * 2 + 1] = (scaledPositions[i * 3 + 1] - originLat) * uvLatPerDeg;
      }
    }
  }

  const components = [];
  if (floorFaceStart > 0) {
    components.push({
      faces: (hasFloor ? faces.subarray(0, floorFaceStart) : faces) as Uint32Array<ArrayBuffer>,
      shading: 'flat' as const,
      material: sharedMeshMaterial,
    });
  }
  if (hasFloor) {
    components.push({
      faces: faces.subarray(floorFaceStart) as Uint32Array<ArrayBuffer>,
      shading: 'flat' as const,
      material: floorMeshMaterial,
    });
  }

  return new Mesh({
    spatialReference: { wkid: 4326 },
    vertexSpace: sharedVertexSpace,
    vertexAttributes: {
      position: scaledPositions as Float64Array<ArrayBuffer>,
      ...(uv ? { uv } : {}),
    },
    components,
  });
}

/**
 * Merges multiple raw 1x {@link AirspaceMeshData} buffers into a single ArcGIS {@link Mesh} scaled by `multiplier`.
 */
export function mergeMeshData(parts: AirspaceMeshData[], multiplier = 1): Mesh | null {
  if (parts.length === 0) {
    return null;
  }
  if (parts.length === 1) {
    const part = parts[0];
    return part.positions.length > 0 && part.faces.length > 0
      ? createMesh(part.positions, part.faces, part.floorFaceStart, multiplier)
      : null;
  }

  let totalPos = 0;
  let totalBodyFaces = 0;
  let totalFloorFaces = 0;
  for (const part of parts) {
    totalPos += part.positions.length;
    const len = part.faces.length;
    const fStart = part.floorFaceStart ?? len;
    totalBodyFaces += fStart;
    totalFloorFaces += len - fStart;
  }
  const totalFaces = totalBodyFaces + totalFloorFaces;
  if (totalPos === 0 || totalFaces === 0) {
    return null;
  }

  const positions = new Float64Array(totalPos);
  const faces = new Uint32Array(totalFaces);
  let posOffset = 0;
  let bodyOffset = 0;
  let floorOffset = totalBodyFaces;

  for (const part of parts) {
    const baseVertex = posOffset / 3;
    positions.set(part.positions, posOffset);
    const srcFaces = part.faces;
    const len = srcFaces.length;
    const fStart = part.floorFaceStart ?? len;
    for (let i = 0; i < fStart; i++) {
      faces[bodyOffset++] = baseVertex + srcFaces[i];
    }
    for (let i = fStart; i < len; i++) {
      faces[floorOffset++] = baseVertex + srcFaces[i];
    }
    posOffset += part.positions.length;
  }

  if (multiplier !== 1) {
    scaleZInPlace(positions, multiplier);
  }

  return createMesh(positions, faces, totalBodyFaces);
}
