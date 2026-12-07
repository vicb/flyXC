import type { AirspaceTyped } from '@flyxc/common';
import { Class, Type } from '@flyxc/common';
import { describe, expect, it, vi } from 'vitest';

import type { AirspacePolygonLike, FlatRings, GroundSampler } from './airspace3d-mesh';
import {
  buildAirspaceFootprint,
  buildBoundarySegmentSet,
  computeTargetGridM,
  extrudeAirspaceFootprint,
  mergeContourPaths,
  mergeMeshData,
  triangulateCapWithGrid2D,
} from './airspace3d-mesh';

function buildAirspaceMesh({
  polygon,
  airspace,
  multiplier,
  sampleGroundZ,
}: {
  polygon: AirspacePolygonLike;
  airspace: AirspaceTyped;
  multiplier: number;
  sampleGroundZ: GroundSampler;
}) {
  const footprint = buildAirspaceFootprint(polygon, airspace);
  const data = footprint ? extrudeAirspaceFootprint(footprint, airspace, sampleGroundZ) : null;
  return data ? mergeMeshData([data], multiplier) : null;
}

function flattenRings(rings: number[][][]): FlatRings {
  let totalCoords = 0;
  for (const ring of rings) {
    totalCoords += ring.length * 2;
  }
  const coords = new Float64Array(totalCoords);
  const ends = new Uint32Array(rings.length);
  let offset = 0;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      coords[offset++] = ring[i][0];
      coords[offset++] = ring[i][1];
    }
    ends[r] = offset;
  }
  return { coords, ends };
}

function makeAirspace(overrides: Partial<AirspaceTyped> = {}): AirspaceTyped {
  return {
    id: 1,
    name: 'TEST CTR',
    country: 'FR',
    floorM: 0,
    floorLabel: 'GND',
    floorRefGnd: false,
    topM: 1000,
    topLabel: '1000m MSL',
    topRefGnd: false,
    type: Type.CTR,
    icaoClass: Class.D,
    activity: 0,
    ...overrides,
  };
}

function makeSquarePolygon(minLon: number, minLat: number, sizeDeg: number): AirspacePolygonLike {
  const flat = flattenRings([
    [
      [minLon, minLat],
      [minLon + sizeDeg, minLat],
      [minLon + sizeDeg, minLat + sizeDeg],
      [minLon, minLat + sizeDeg],
      [minLon, minLat],
    ],
  ]);
  return {
    coords: flat.coords,
    ends: flat.ends,
    extent: {
      xmin: minLon,
      ymin: minLat,
      xmax: minLon + sizeDeg,
      ymax: minLat + sizeDeg,
    },
  };
}

function getZs(positions: ArrayLike<number>): number[] {
  const zs: number[] = [];
  for (let i = 2; i < positions.length; i += 3) {
    zs.push(positions[i]);
  }
  return zs;
}

function assertValidMeshIndices(positions: ArrayLike<number>, faces: ArrayLike<number>): void {
  const vertexCount = positions.length / 3;
  expect(vertexCount).toBeGreaterThan(0);
  expect(faces.length).toBeGreaterThan(0);
  expect(faces.length % 3).toBe(0);
  for (let i = 0; i < faces.length; i++) {
    expect(faces[i]).toBeGreaterThanOrEqual(0);
    expect(faces[i]).toBeLessThan(vertexCount);
  }
}

describe('buildAirspaceMesh', () => {
  it('returns null for an empty polygon', () => {
    const empty: AirspacePolygonLike = {
      coords: new Float64Array(0),
      ends: new Uint32Array(0),
    };
    const mesh = buildAirspaceMesh({
      polygon: empty,
      airspace: makeAirspace(),
      multiplier: 1,
      sampleGroundZ: () => 0,
    });
    expect(mesh).toBeNull();
  });

  it('builds a flat closed volume for MSL-MSL airspaces and applies multiplier', () => {
    const sampleGroundZ = vi.fn(() => 500);
    const polygon = makeSquarePolygon(5.0, 45.0, 0.02);
    const airspace = makeAirspace({
      floorM: 400,
      floorRefGnd: false,
      topM: 1200,
      topRefGnd: false,
    });

    const mesh = buildAirspaceMesh({
      polygon,
      airspace,
      multiplier: 2,
      sampleGroundZ,
    });

    expect(mesh).not.toBeNull();
    expect(sampleGroundZ).not.toHaveBeenCalled();

    const pos = mesh!.vertexAttributes.position!;
    const comp = mesh!.components![0];
    const faces = comp.faces!;

    assertValidMeshIndices(pos, faces);
    expect(comp.material).toMatchObject({
      alphaMode: 'blend',
      doubleSided: true,
    });

    const zs = getZs(pos);
    // All vertices lie strictly on floorZ=800 or topZ=2400.
    expect(zs.every((z) => z === 800 || z === 2400)).toBe(true);
    expect(zs.filter((z) => z === 800).length).toBeGreaterThan(4);
    expect(zs.filter((z) => z === 2400).length).toBeGreaterThan(4);
  });

  it('sinks 0m GND wall base below terrain, omits bottom cap, and clamps when ground exceeds topM', () => {
    const polygon = makeSquarePolygon(6.0, 45.5, 0.04); // ~4.4km square
    const airspace = makeAirspace({
      floorM: 0,
      floorRefGnd: true,
      topM: 1000,
      topRefGnd: false,
    });

    // West half terrain is 200m (< 1000m), east half mountain ridge is 1000m (== topM).
    const sampleGroundZ = vi.fn((lon: number) => (lon < 6.02 ? 200 : 1000));

    const mesh = buildAirspaceMesh({
      polygon,
      airspace,
      multiplier: 1.5,
      sampleGroundZ,
    });

    expect(mesh).not.toBeNull();
    expect(sampleGroundZ).toHaveBeenCalled();

    const pos = mesh!.vertexAttributes.position!;
    const faces = mesh!.components![0].faces!;
    assertValidMeshIndices(pos, faces);

    // Inspect wall bottom/top pairs on west vs east side.
    const westZs: number[] = [];
    const eastZs: number[] = [];
    for (let i = 0; i < pos.length; i += 3) {
      if (pos[i] < 6.02) {
        westZs.push(pos[i + 2]);
      } else {
        eastZs.push(pos[i + 2]);
      }
    }

    // topM * 1.5 = 1500.
    // West: ground=200 < 1000 -> bottom sinks by 250 -> -50 * 1.5 = -75, top is 1500.
    expect(westZs).toContain(-75);
    expect(westZs).toContain(1500);
    // East: ground=1000 == topM -> topZ clamps to nominalFloor (1500) and does not sink below ground.
    expect(eastZs).toContain(1500);
    expect(eastZs.some((z) => z < 1400)).toBe(false);
  });

  it('subdivides interior caps to follow terrain for GND (>0m) -> GND airspaces', () => {
    const polygon = makeSquarePolygon(6.0, 45.0, 0.03); // ~3.3km -> >800m grid cells
    const airspace = makeAirspace({
      floorM: 300,
      floorRefGnd: true,
      topM: 800,
      topRefGnd: true,
    });

    // Linear slope rising with lon and lat.
    const sampleGroundZ = (lon: number, lat: number) => 200 + (lon - 6.0) * 10_000 + (lat - 45.0) * 10_000;

    const mesh = buildAirspaceMesh({
      polygon,
      airspace,
      multiplier: 1,
      sampleGroundZ,
    });

    expect(mesh).not.toBeNull();
    const pos = mesh!.vertexAttributes.position!;
    const faces = mesh!.components![0].faces!;
    assertValidMeshIndices(pos, faces);

    // Every vertex must sit within 1e-6m of either ground + 300 or ground + 800.
    let hasInteriorPoint = false;
    let bottomCount = 0;
    let topCount = 0;
    for (let i = 0; i < pos.length; i += 3) {
      const lon = pos[i];
      const lat = pos[i + 1];
      const z = pos[i + 2];
      const gnd = sampleGroundZ(lon, lat);
      const isBottom = Math.abs(z - (gnd + 300)) < 1e-4;
      const isTop = Math.abs(z - (gnd + 800)) < 1e-4;
      expect(isBottom || isTop).toBe(true);
      if (isBottom) {
        bottomCount++;
      }
      if (isTop) {
        topCount++;
      }
      if (lon > 6.001 && lon < 6.029 && lat > 45.001 && lat < 45.029) {
        hasInteriorPoint = true;
      }
    }

    expect(hasInteriorPoint).toBe(true);
    expect(bottomCount).toBeGreaterThan(10);
    expect(topCount).toBeGreaterThan(10);
  });

  it('re-extrudes a cached footprint synchronously across multipliers and terrain heights', async () => {
    const polygon = makeSquarePolygon(6.0, 45.0, 0.06); // ~6.6km -> batched boundary + full grid cells
    const airspace = makeAirspace({
      floorM: 200,
      floorRefGnd: true,
      topM: 700,
      topRefGnd: true,
    });

    const footprint = buildAirspaceFootprint(polygon, airspace);
    expect(footprint).not.toBeNull();

    const data1 = extrudeAirspaceFootprint(footprint!, airspace, () => 400);
    expect(data1).not.toBeNull();
    assertValidMeshIndices(data1!.positions, data1!.faces);
    expect(getZs(data1!.positions).every((z) => z === 600 || z === 1100)).toBe(true);

    // Scaling via mergeMeshData scales Z without mutating the cached 1x positions.
    const scaled = mergeMeshData([data1!], 2);
    expect(getZs(scaled!.vertexAttributes.position!).every((z) => z === 1200 || z === 2200)).toBe(true);
    expect(getZs(data1!.positions).every((z) => z === 600 || z === 1100)).toBe(true);

    const data2 = extrudeAirspaceFootprint(footprint!, airspace, () => 500);
    expect(data2).not.toBeNull();
    assertValidMeshIndices(data2!.positions, data2!.faces);
    expect(getZs(data2!.positions).every((z) => z === 700 || z === 1200)).toBe(true);
  });

  it('subdivides concave and holed GND polygons cleanly with typed arrays and preserves holes', () => {
    // 6.6km C-shaped polygon with an interior hole.
    const concaveFlat = flattenRings([
      [
        [6.0, 45.0],
        [6.06, 45.0],
        [6.06, 45.06],
        [6.04, 45.06],
        [6.04, 45.045],
        [6.02, 45.045],
        [6.02, 45.06],
        [6.0, 45.06],
        [6.0, 45.0],
      ],
      [
        [6.02, 45.01],
        [6.02, 45.03],
        [6.04, 45.03],
        [6.04, 45.01],
        [6.02, 45.01],
      ],
    ]);
    const concaveWithHole: AirspacePolygonLike = {
      coords: concaveFlat.coords,
      ends: concaveFlat.ends,
      extent: { xmin: 6.0, ymin: 45.0, xmax: 6.06, ymax: 45.06 },
    };
    const airspace = makeAirspace({
      floorM: 200,
      floorRefGnd: true,
      topM: 700,
      topRefGnd: true,
    });

    const footprint = buildAirspaceFootprint(concaveWithHole, airspace);
    expect(footprint).not.toBeNull();
    expect(footprint!.terrainCap).toBeDefined();
    expect(footprint!.terrainCap!.xy).toBeInstanceOf(Float64Array);
    expect(footprint!.terrainCap!.faces).toBeInstanceOf(Uint32Array);

    const { xy, faces } = footprint!.terrainCap!;
    expect(xy.length / 2).toBeGreaterThan(20);
    // No terrain-cap triangle centroid may lie inside the inner hole or the concave cutout.
    for (let i = 0; i < faces.length; i += 3) {
      const cx = (xy[faces[i] * 2] + xy[faces[i + 1] * 2] + xy[faces[i + 2] * 2]) / 3;
      const cy = (xy[faces[i] * 2 + 1] + xy[faces[i + 1] * 2 + 1] + xy[faces[i + 2] * 2 + 1]) / 3;
      const inHole = cx > 6.0201 && cx < 6.0399 && cy > 45.0101 && cy < 45.0299;
      const inConcaveCutout = cx > 6.0201 && cx < 6.0399 && cy > 45.0451 && cy <= 45.06;
      expect(inHole).toBe(false);
      expect(inConcaveCutout).toBe(false);
    }

    const mesh = buildAirspaceMesh({
      polygon: concaveWithHole,
      airspace,
      multiplier: 1,
      sampleGroundZ: (lon, lat) => 300 + (lon - 6.0) * 5000 + (lat - 45.0) * 5000,
    });
    expect(mesh).not.toBeNull();
    assertValidMeshIndices(mesh!.vertexAttributes.position!, mesh!.components![0].faces!);
  });

  it('triangulates large polygons with an interior Steiner grid to avoid single-vertex needle fans', () => {
    // Large circle with 100 perimeter points (~10km radius)
    const centerLon = 5.9,
      centerLat = 44.3;
    const radiusDeg = 0.1;
    const ring: number[][] = [];
    const N = 100;
    for (let i = 0; i < N; i++) {
      const angle = (i / N) * 2 * Math.PI;
      ring.push([centerLon + Math.cos(angle) * radiusDeg, centerLat + Math.sin(angle) * radiusDeg]);
    }
    ring.push(ring[0]);

    const extent = {
      xmin: centerLon - radiusDeg,
      xmax: centerLon + radiusDeg,
      ymin: centerLat - radiusDeg,
      ymax: centerLat + radiusDeg,
    };

    const tri = triangulateCapWithGrid2D(flattenRings([ring]), extent, 2000);
    expect(tri.xy.length / 2).toBeGreaterThan(N); // Must contain interior Steiner points
    expect(tri.faces.length).toBeGreaterThan(0);

    // Count triangles meeting at each vertex
    const degrees: Record<number, number> = {};
    for (let i = 0; i < tri.faces.length; i++) {
      const v = tri.faces[i];
      degrees[v] = (degrees[v] || 0) + 1;
    }
    const maxDegree = Math.max(...Object.values(degrees));
    // Without interior grid, earcut produces maxDegree = 100 (all connected to vertex 0).
    // With interior Steiner grid, no single vertex has more than 15 triangles!
    expect(maxDegree).toBeLessThan(20);
  });

  it('preserves all perimeter boundary edges without missing gaps or jagged teeth', () => {
    const ring = [
      [5.889, 45.015],
      [5.733, 44.442],
      [5.344, 44.525],
      [5.296, 44.963],
      [5.345, 45.015],
      [5.889, 45.015],
    ];
    const extent = {
      xmin: 5.296,
      ymin: 44.442,
      xmax: 5.889,
      ymax: 45.015,
    };
    const tri = triangulateCapWithGrid2D(flattenRings([ring]), extent, 2000);
    expect(tri.faces.length).toBeGreaterThan(0);

    const edgeSet = new Set<string>();
    for (let i = 0; i < tri.faces.length; i += 3) {
      const a = tri.faces[i];
      const b = tri.faces[i + 1];
      const c = tri.faces[i + 2];
      edgeSet.add(a < b ? `${a}_${b}` : `${b}_${a}`);
      edgeSet.add(b < c ? `${b}_${c}` : `${c}_${b}`);
      edgeSet.add(c < a ? `${c}_${a}` : `${a}_${c}`);
    }

    for (let i = 0; i < ring.length - 1; i++) {
      const next = (i + 1) % (ring.length - 1);
      const key = i < next ? `${i}_${next}` : `${next}_${i}`;
      expect(edgeSet.has(key)).toBe(true);
    }
  });

  it('clamps elevated floor at or below flat ceiling topZ without exceeding it', () => {
    const airspace = makeAirspace({
      floorM: 1000,
      floorRefGnd: true,
      topM: 3810,
      topRefGnd: false,
    });
    // High mountain at 3500m -> ground + floorM = 4500m > 3810m ceiling!
    const sampleGroundZ = () => 3500;
    const footprint = {
      wallRings: flattenRings([
        [
          [5.0, 45.0],
          [5.1, 45.0],
          [5.1, 45.1],
          [5.0, 45.1],
          [5.0, 45.0],
        ],
      ]),
      lod: 1,
    };
    const mesh = extrudeAirspaceFootprint(footprint, airspace, sampleGroundZ);
    expect(mesh).not.toBeNull();
    const zs = getZs(mesh!.positions);
    // No Z coordinate should exceed topM (3810)
    for (const z of zs) {
      expect(z).toBeLessThanOrEqual(3810);
    }
  });

  it('ensures ground-referenced airspaces with floor 0 GND have terrain-following ceiling caps', async () => {
    const airspace = makeAirspace({
      name: 'PARC/RESERVE AIGUILLES ROUGES',
      floorM: 0,
      floorRefGnd: true,
      topM: 300,
      topRefGnd: true,
    });
    const polygon = makeSquarePolygon(6.8, 45.9, 0.1);
    const footprint = buildAirspaceFootprint(polygon, airspace);
    expect(footprint?.terrainCap).toBeDefined();

    // Sample with varying ground elevation (1000m at min, 3000m at max)
    const sampleGroundZ = (_lon: number, lat: number) => 1000 + (lat - 45.9) * 20000;
    const mesh = extrudeAirspaceFootprint(footprint!, airspace, sampleGroundZ);
    expect(mesh).not.toBeNull();
    const zs = getZs(mesh!.positions);
    const maxZ = Math.max(...zs);
    const minZ = Math.min(...zs);
    expect(maxZ - minZ).toBeGreaterThan(1500);
  });

  it('generates perimeter contour paths for floor and ceiling without interior edges', async () => {
    const airspace = makeAirspace({
      name: 'CONTOUR TEST',
      floorM: 500,
      floorRefGnd: false,
      topM: 1500,
      topRefGnd: false,
    });
    const polygon = makeSquarePolygon(6.0, 45.0, 0.05);
    const footprint = buildAirspaceFootprint(polygon, airspace);
    expect(footprint).not.toBeNull();

    const meshData = extrudeAirspaceFootprint(footprint!, airspace, () => 0);
    expect(meshData?.topContourPaths).toBeDefined();
    expect(meshData!.topContourPaths!.coords).toBeInstanceOf(Float64Array);
    expect(meshData!.topContourPaths!.ends).toBeInstanceOf(Uint32Array);
    expect(meshData?.floorContourPaths).toBeDefined();
    // A single square ring produces 1 ceiling path (topContourPaths) and 1 elevated floor path (floorContourPaths)
    const topPaths = mergeContourPaths([meshData!]);
    const floorPaths = mergeContourPaths([meshData!], 'floorContourPaths');
    expect(topPaths).toHaveLength(1);
    expect(floorPaths).toHaveLength(1);

    const topPath = topPaths[0];
    const floorPath = floorPaths[0];
    // Both paths must trace the perimeter vertices and be closed loops
    const wallVerts = footprint!.wallRings.ends[0] / 2;
    expect(topPath.length).toBe(wallVerts);
    expect(floorPath.length).toBe(wallVerts);
    // Closed loop
    expect(topPath[0][0]).toBe(topPath[topPath.length - 1][0]);
    expect(topPath[0][1]).toBe(topPath[topPath.length - 1][1]);
    expect(floorPath[0][0]).toBe(floorPath[floorPath.length - 1][0]);
    expect(floorPath[0][1]).toBe(floorPath[floorPath.length - 1][1]);

    // Check Z values
    expect(topPath.every((pt) => pt[2] === 1500)).toBe(true);
    expect(floorPath.every((pt) => pt[2] === 500)).toBe(true);

    // mergeContourPaths aggregates paths
    expect(mergeContourPaths([meshData!, meshData!])).toHaveLength(2);
    expect(mergeContourPaths([meshData!, meshData!], 'floorContourPaths')).toHaveLength(2);

    // Ground-level airspaces (GND -> MSL above terrain) route their 2D floor contour to groundContourPaths
    const gndAirspace = makeAirspace({
      name: 'GND CONTOUR TEST',
      floorM: 0,
      floorRefGnd: true,
      topM: 1000,
      topRefGnd: false,
    });
    const gndMeshData = extrudeAirspaceFootprint(footprint!, gndAirspace, () => 200);
    expect(gndMeshData?.groundContourPaths?.coords).toBeInstanceOf(Float64Array);
    expect(gndMeshData?.groundContourPaths?.ends).toBeInstanceOf(Uint32Array);
    const gndTopPaths = mergeContourPaths([gndMeshData!]);
    const gndFloorPaths = mergeContourPaths([gndMeshData!], 'groundContourPaths');
    expect(gndTopPaths).toHaveLength(1);
    expect(gndFloorPaths).toHaveLength(1);
    const [gndTop] = gndTopPaths;
    const [gndFloor] = gndFloorPaths;
    expect(gndTop.every((pt) => pt[2] === 1000)).toBe(true);
    expect(gndFloor).toHaveLength(wallVerts);
    expect(gndFloor.every((pt) => pt.length === 2)).toBe(true);
    expect(mergeContourPaths([gndMeshData!, gndMeshData!], 'groundContourPaths')).toHaveLength(2);

    // When terrain exceeds an MSL ceiling on a GND airspace everywhere, emit only the ceiling contour
    const buriedMeshData = extrudeAirspaceFootprint(footprint!, gndAirspace, () => 1200);
    expect(mergeContourPaths([buriedMeshData!])).toHaveLength(1);
    expect(buriedMeshData?.groundContourPaths).toBeUndefined();

    // Partial-peak (ZRT ALLEVARD style): terrain rises above topM on one corner, so groundContourPaths
    // clips out the buried peak corner with interpolated crossings and never falls back to 3D topContourPaths
    const partialAirspace = makeAirspace({
      name: 'ZRT ALLEVARD',
      floorM: 0,
      floorRefGnd: true,
      topM: 1524,
      topRefGnd: false,
    });
    const partialMeshData = extrudeAirspaceFootprint(footprint!, partialAirspace, (lon, lat) =>
      lon > 6.025 && lat > 45.025 ? 2100 : 400,
    );
    expect(mergeContourPaths([partialMeshData!])).toHaveLength(1);
    expect(partialMeshData?.groundContourPaths).toBeDefined();
    const partialRuns = mergeContourPaths([partialMeshData!], 'groundContourPaths');
    expect(partialRuns.length).toBeGreaterThanOrEqual(1);
    for (const run of partialRuns) {
      expect(run.length).toBeGreaterThanOrEqual(2);
      expect(run.some(([lon, lat]) => lon > 6.045 && lat > 45.045)).toBe(false);
    }

    // skipContours omits topContourPaths, floorContourPaths, and groundContourPaths
    const skippedMeshData = extrudeAirspaceFootprint(footprint!, gndAirspace, () => 200, { skipContours: true });
    expect(skippedMeshData?.topContourPaths).toBeUndefined();
    expect(skippedMeshData?.floorContourPaths).toBeUndefined();
    expect(skippedMeshData?.groundContourPaths).toBeUndefined();
  });

  describe('computeTargetGridM & adaptive AGL triangulation', () => {
    it('computes correct grid spacing for MSL and variable-thickness AGL ceilings', () => {
      // MSL airspaces use standard 2000m / 4800m grid
      const msl = makeAirspace({ floorM: 0, floorRefGnd: false, topM: 1000, topRefGnd: false });
      expect(computeTargetGridM(msl, false)).toBe(2000);
      expect(computeTargetGridM(msl, true)).toBe(4800);

      // Very thin AGL airspace (e.g. Vinon 152m GND): clamped to minimum 400m fine
      const thinAgl = makeAirspace({ floorM: 0, floorRefGnd: true, topM: 152, topRefGnd: true });
      expect(computeTargetGridM(thinAgl, false)).toBe(400);
      expect(computeTargetGridM(thinAgl, true)).toBe(2000);

      // 300m AGL airspace (e.g. Vercors / Bauges 300m GND): 300 * 1.5 = 450m fine
      const vercors = makeAirspace({ floorM: 0, floorRefGnd: true, topM: 300, topRefGnd: true });
      expect(computeTargetGridM(vercors, false)).toBe(450);
      expect(computeTargetGridM(vercors, true)).toBe(2000);

      // 1000m AGL airspace (e.g. Ecrins 1000m GND): 1000 * 1.5 = 1500m fine
      const ecrins = makeAirspace({ floorM: 0, floorRefGnd: true, topM: 1000, topRefGnd: true });
      expect(computeTargetGridM(ecrins, false)).toBe(1500);
      expect(computeTargetGridM(ecrins, true)).toBe(4000);

      // Elevated AGL floor with AGL ceiling (e.g. LF-R196C 305m GND -> 1006m GND): uses min clearance 305m -> 458m fine
      const valensole = makeAirspace({ floorM: 305, floorRefGnd: true, topM: 1006, topRefGnd: true });
      expect(computeTargetGridM(valensole, false)).toBe(458);
      expect(computeTargetGridM(valensole, true)).toBe(2000);

      // Elevated AGL floor with MSL ceiling (e.g. Class E5 213m GND -> FL 600): uses standard 2000m / 4800m grid
      // (adaptive ridge refinement still subdivides dynamically over steep mountain ridges)
      const elevatedFloorOnly = makeAirspace({ floorM: 152, floorRefGnd: true, topM: 2286, topRefGnd: false });
      expect(computeTargetGridM(elevatedFloorOnly, false)).toBe(2000);
      expect(computeTargetGridM(elevatedFloorOnly, true)).toBe(4800);
    });

    it('subdivides terrain-cap triangles over narrow ridges without inflating surrounding valleys', async () => {
      const polygon = makeSquarePolygon(6.0, 45.0, 0.04); // ~4.4km square
      const airspace = makeAirspace({
        floorM: 300,
        floorRefGnd: true,
        topM: 1000,
        topRefGnd: true,
      });

      const footprint = buildAirspaceFootprint(polygon, airspace, { maxEdgeM: 1500 });
      expect(footprint?.terrainCap).toBeDefined();
      const baseFaceCount = footprint!.terrainCap!.faces.length / 3;

      // Sharp narrow east-west ridge peaking at 1700m along lat=45.02, dropping to 1000m in valleys
      const sampleRidge = (_lon: number, lat: number) => {
        const d = Math.abs(lat - 45.02);
        return d < 0.004 ? 1700 - (d / 0.004) * 700 : 1000;
      };

      const meshData = extrudeAirspaceFootprint(footprint!, airspace, sampleRidge)!;
      expect(meshData).not.toBeNull();
      assertValidMeshIndices(meshData.positions, meshData.faces);

      // Ridge refinement must have subdivided triangles beyond the initial coarse grid
      // and refined perimeter walls/contours where the east-west ridge crosses the boundary
      const baseWallRingVerts = footprint!.wallRings.ends[0] / 2;
      const wallRingVerts = mergeContourPaths([meshData])[0].length;
      expect(wallRingVerts).toBeGreaterThan(baseWallRingVerts);
      const wallFaceCount = (wallRingVerts - 1) * 2;
      const capFaceCount = (meshData.faces.length - wallFaceCount * 3) / 6;
      expect(capFaceCount).toBeGreaterThan(baseFaceCount);

      // Every wall + cap vertex must sit strictly at exact ground + 300 (floor) or exact ground + 1000 (top)
      const wallVertCount = wallRingVerts * 2;
      let ridgeVertCount = 0;
      for (let i = wallVertCount; i < meshData.positions.length / 3; i++) {
        const lon = meshData.positions[i * 3];
        const lat = meshData.positions[i * 3 + 1];
        const z = meshData.positions[i * 3 + 2];
        const gnd = sampleRidge(lon, lat);
        const isFloor = Math.abs(z - (gnd + 300)) < 1e-4;
        const isTop = Math.abs(z - (gnd + 1000)) < 1e-4;
        expect(isFloor || isTop).toBe(true);
        if (gnd > 1400) {
          ridgeVertCount++;
        }
      }
      expect(ridgeVertCount).toBeGreaterThan(0);
    });

    it('densifies fine terrainCap mesh much more thoroughly for thin AGL ceilings', async () => {
      const thinAgl = makeAirspace({ floorM: 0, floorRefGnd: true, topM: 300, topRefGnd: true });
      // 0.2 x 0.2 deg polygon (~15km x 22km)
      const polygon = makeSquarePolygon(5.5, 45.0, 0.2);

      const coarseFp = buildAirspaceFootprint(polygon, thinAgl, { coarse: true });
      const fineFp = buildAirspaceFootprint(polygon, thinAgl, { coarse: false });

      expect(coarseFp?.terrainCap).toBeDefined();
      expect(fineFp?.terrainCap).toBeDefined();

      // Fine mesh has much denser triangulation than coarse preview
      const coarseVertCount = coarseFp!.terrainCap!.xy.length / 2;
      const fineVertCount = fineFp!.terrainCap!.xy.length / 2;
      expect(fineVertCount).toBeGreaterThan(coarseVertCount * 5);
      expect(fineFp!.terrainCap!.faces.length).toBeGreaterThan(coarseFp!.terrainCap!.faces.length * 5);
    });

    it('buildBoundarySegmentSet generates boundary segment keys on-demand without storing in footprint', () => {
      const ring = [
        [5.0, 45.0],
        [6.0, 45.0],
        [6.0, 46.0],
        [5.0, 46.0],
        [5.0, 45.0],
      ];
      const flat = flattenRings([ring]);
      const boundarySet = buildBoundarySegmentSet(flat);
      expect(boundarySet.size).toBe(4);

      const airspace = makeAirspace({ floorM: 0, floorRefGnd: true, topM: 500, topRefGnd: true });
      const polygon = makeSquarePolygon(5.5, 45.5, 0.1);
      const footprint = buildAirspaceFootprint(polygon, airspace);

      // Verify terrainCap does not retain a boundarySegments Set (saving memory and structured cloning)
      expect((footprint?.terrainCap as any)?.boundarySegments).toBeUndefined();
    });

    it('extrudeAirspaceFootprint culls caps, walls, and contours to cullBounds without adding cut seams', () => {
      // Wide 10° × 10° airspace with an inner hole at [5.4..5.6] and an outer perimeter far away at [0..10]
      const outer = [
        [0, 40],
        [10, 40],
        [10, 50],
        [0, 50],
        [0, 40],
      ];
      const hole = [
        [5.4, 45.4],
        [5.6, 45.4],
        [5.6, 45.6],
        [5.4, 45.6],
        [5.4, 45.4],
      ];
      const flat = flattenRings([outer, hole]);
      const polygon: AirspacePolygonLike = {
        coords: flat.coords,
        ends: flat.ends,
        extent: { xmin: 0, ymin: 40, xmax: 10, ymax: 50 },
      };
      const airspace = makeAirspace({
        floorM: 366,
        floorRefGnd: true,
        topM: 18288,
        topRefGnd: false,
      });

      const footprint = buildAirspaceFootprint(polygon, airspace)!;
      expect(footprint).not.toBeNull();

      const fullMesh = extrudeAirspaceFootprint(footprint, airspace, () => 200)!;
      const culledMesh = extrudeAirspaceFootprint(footprint, airspace, () => 200, {
        cullBounds: { xmin: 5, xmax: 6, ymin: 45, ymax: 46 },
      })!;

      expect(culledMesh).not.toBeNull();
      assertValidMeshIndices(culledMesh.positions, culledMesh.faces);
      // Dramatically fewer vertices, faces, and contour segments than full unculled extrusion
      expect(culledMesh.positions.length).toBeLessThan(fullMesh.positions.length / 2);
      expect(culledMesh.faces.length).toBeLessThan(fullMesh.faces.length / 2);
      // Outer perimeter at lon 0..10 does not overlap [5..6] × [45..46], so only the local hole contours remain
      const culledPaths = [...mergeContourPaths([culledMesh]), ...mergeContourPaths([culledMesh], 'floorContourPaths')];
      expect(culledPaths).toHaveLength(2);
      for (const path of culledPaths) {
        for (const pt of path) {
          expect(pt[0]).toBeGreaterThanOrEqual(5);
          expect(pt[0]).toBeLessThanOrEqual(6);
        }
      }

      // Completely disjoint cullBounds outside polygon extent produces null cleanly
      const outside = extrudeAirspaceFootprint(footprint, airspace, () => 200, {
        cullBounds: { xmin: 20, xmax: 22, ymin: 20, ymax: 22 },
      });
      expect(outside).toBeNull();
    });

    it('preserves ridge refinement inside cullBounds and spanning roof triangles whose corners sit outside cullBounds', () => {
      // Wide 10° × 10° square: flatTop triangles span [0..10], so all corners sit outside a central cullBounds
      const polygon = makeSquarePolygon(0, 40, 10);
      const airspace = makeAirspace({
        floorM: 213,
        floorRefGnd: true,
        topM: 18288,
        topRefGnd: false,
      });

      const footprint = buildAirspaceFootprint(polygon, airspace)!;
      const flatCull = { xmin: 4.5, xmax: 5.5, ymin: 44.5, ymax: 45.5 };
      const flatMesh = extrudeAirspaceFootprint(footprint, airspace, () => 200, { cullBounds: flatCull })!;
      expect(flatMesh).not.toBeNull();
      // Spanning FL600 roof (topM = 18288) must still be emitted even though outer corners are at 0 and 10
      expect(getZs(flatMesh.positions)).toContain(18288);

      // Sharp narrow ridge at lat=45.0 inside cullBounds must trigger ridge refinement over the floor
      const sampleRidge = (_lon: number, lat: number) => {
        const d = Math.abs(lat - 45.0);
        return d < 0.01 ? 1500 - (d / 0.01) * 1300 : 200;
      };
      const ridgeMesh = extrudeAirspaceFootprint(footprint, airspace, sampleRidge, { cullBounds: flatCull })!;
      assertValidMeshIndices(ridgeMesh.positions, ridgeMesh.faces);
      expect(ridgeMesh.faces.length).toBeGreaterThan(flatMesh.faces.length);
      expect(Math.max(...getZs(ridgeMesh.positions).filter((z) => z < 10000))).toBeGreaterThan(1000);
    });

    it('reuses terrainCap for mixed GND/MSL airspaces and grids wide flat caps (> 15km) to prevent globe-curvature sag', () => {
      const polygon = makeSquarePolygon(0, 40, 3);
      const mixed = makeAirspace({ floorM: 366, floorRefGnd: true, topM: 18288, topRefGnd: false });
      const mixedFp = buildAirspaceFootprint(polygon, mixed)!;
      expect(mixedFp.terrainCap).toBeDefined();
      expect(mixedFp.flatCap).toBeUndefined();

      const wideMsl = makeAirspace({ floorM: 3000, floorRefGnd: false, topM: 6000, topRefGnd: false });
      const wideMslFp = buildAirspaceFootprint(polygon, wideMsl)!;
      expect(wideMslFp.flatCap).toBeDefined();
      const mslWallVerts = wideMslFp.wallRings.coords.length / 2 - 1;
      const flatInterior = wideMslFp.flatCap!.xy.length / 2 - mslWallVerts;
      const mixedWallVerts = mixedFp.wallRings.coords.length / 2 - 1;
      const terrainInterior = mixedFp.terrainCap!.xy.length / 2 - mixedWallVerts;
      // Wide MSL polygons get interior Steiner vertices, but >3x fewer than terrain-following caps
      expect(flatInterior).toBeGreaterThan(100);
      expect(flatInterior).toBeLessThan(terrainInterior / 3);

      // Medium-span (~111 km, < 2°) 0m-GND -> MSL CTR/TMA also grids flatCap so roofs do not sag across Earth curvature
      const mediumPoly = makeSquarePolygon(59, 36, 1);
      const zeroGndCtr = makeAirspace({ floorM: 0, floorRefGnd: true, topM: 3810, topRefGnd: false });
      const ctrFp = buildAirspaceFootprint(mediumPoly, zeroGndCtr)!;
      expect(ctrFp.terrainCap).toBeUndefined();
      expect(ctrFp.flatCap).toBeDefined();
      const ctrWallVerts = ctrFp.wallRings.coords.length / 2 - 1;
      expect(ctrFp.flatCap!.xy.length / 2 - ctrWallVerts).toBeGreaterThan(20);

      // Wide (> 15 km) but narrow-height (< 15 km) concave MSL cap with 0 Steiner points falls back to earcut
      const concaveFlat = flattenRings([
        [
          [0, 0],
          [0.3, 0],
          [0.3, 0.015],
          [0.012, 0.02],
          [0.3, 0.025],
          [0.3, 0.04],
          [0, 0.04],
          [0, 0.03],
          [0.01, 0.03],
          [0.01, 0.01],
          [0, 0.01],
          [0, 0],
        ],
      ]);
      const concaveNarrow: AirspacePolygonLike = {
        coords: concaveFlat.coords,
        ends: concaveFlat.ends,
        extent: { xmin: 0, ymin: 0, xmax: 0.3, ymax: 0.04 },
      };
      const concaveFp = buildAirspaceFootprint(
        concaveNarrow,
        makeAirspace({ floorM: 1000, floorRefGnd: false, topM: 3000, topRefGnd: false }),
      )!;
      const cap = concaveFp.flatCap!;
      expect(cap.faces.length).toBeGreaterThan(0);
      // Verify the narrow neck at (0.0105, 0.017) is covered by a cap triangle
      const coversNeck = (() => {
        const px = 0.0105;
        const py = 0.017;
        for (let f = 0; f < cap.faces.length; f += 3) {
          const ax = cap.xy[cap.faces[f] * 2];
          const ay = cap.xy[cap.faces[f] * 2 + 1];
          const bx = cap.xy[cap.faces[f + 1] * 2];
          const by = cap.xy[cap.faces[f + 1] * 2 + 1];
          const cx = cap.xy[cap.faces[f + 2] * 2];
          const cy = cap.xy[cap.faces[f + 2] * 2 + 1];
          const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
          const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
          const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
          if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) {
            return true;
          }
        }
        return false;
      })();
      expect(coversNeck).toBe(true);
    });

    it('rejects Delaunay edges that cross holes beyond their midpoint and preserves corridor coverage', () => {
      // Wide 10° × 4° polygon with two holes leaving a narrow diagonal corridor where a chord from hole1
      // to the far side of hole2 has its midpoint t=0.5 inside the corridor while t=0.8 crosses hole2.
      const outer = [
        [-80, 44],
        [-70, 44],
        [-70, 48],
        [-80, 48],
        [-80, 44],
      ];
      const hole1 = [
        [-78.0, 45.0],
        [-78.0, 46.5],
        [-76.7, 46.5],
        [-76.7, 45.0],
        [-78.0, 45.0],
      ];
      const hole2 = [
        [-76.3, 45.2],
        [-76.3, 47.0],
        [-75.5, 47.0],
        [-75.5, 45.2],
        [-76.3, 45.2],
      ];
      const flat = flattenRings([outer, hole1, hole2]);
      const polygon: AirspacePolygonLike = {
        coords: flat.coords,
        ends: flat.ends,
        extent: { xmin: -80, ymin: 44, xmax: -70, ymax: 48 },
      };
      const airspace = makeAirspace({ floorM: 671, floorRefGnd: true, topM: 3810, topRefGnd: false });

      const fp = buildAirspaceFootprint(polygon, airspace)!;
      const cap = fp.terrainCap!;
      expect(cap).toBeDefined();

      // Verify zero cap triangle edges intrude inside hole2 (-76.3..-75.5 × 45.2..47.0)
      for (let f = 0; f < cap.faces.length; f += 3) {
        const i0 = cap.faces[f] * 2;
        const i1 = cap.faces[f + 1] * 2;
        const i2 = cap.faces[f + 2] * 2;
        for (const [a, b] of [
          [i0, i1],
          [i1, i2],
          [i2, i0],
        ]) {
          for (const t of [0.25, 0.5, 0.8]) {
            const mx = cap.xy[a] * (1 - t) + cap.xy[b] * t;
            const my = cap.xy[a + 1] * (1 - t) + cap.xy[b + 1] * t;
            const insideHole2 = mx > -76.299 && mx < -75.501 && my > 45.201 && my < 46.999;
            expect(insideHole2).toBe(false);
          }
        }
      }

      // Total triangulated cap area must match exact polygon area (40 - 1.3*1.5 - 0.8*1.8 = 36.61 deg^2)
      let triArea = 0;
      for (let f = 0; f < cap.faces.length; f += 3) {
        const x0 = cap.xy[cap.faces[f] * 2];
        const y0 = cap.xy[cap.faces[f] * 2 + 1];
        const x1 = cap.xy[cap.faces[f + 1] * 2];
        const y1 = cap.xy[cap.faces[f + 1] * 2 + 1];
        const x2 = cap.xy[cap.faces[f + 2] * 2];
        const y2 = cap.xy[cap.faces[f + 2] * 2 + 1];
        triArea += Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) * 0.5;
      }
      expect(triArea).toBeCloseTo(40 - 1.3 * 1.5 - 0.8 * 1.8, 2);
    });

    it('adaptively refines ground-referenced perimeter edges on ridges and valleys while keeping flat terrain unsplit', () => {
      const polygon = makeSquarePolygon(6.0, 45.0, 0.04); // ~4.4km square
      const airspace = makeAirspace({
        floorM: 300,
        floorRefGnd: true,
        topM: 1000,
        topRefGnd: true,
      });
      const footprint = buildAirspaceFootprint(polygon, airspace, { maxEdgeM: 1500 })!;
      const baseVerts = footprint.wallRings.ends[0] / 2;

      // 1. Flat terrain: zero boundary splits
      const flatMesh = extrudeAirspaceFootprint(footprint, airspace, () => 500)!;
      expect(mergeContourPaths([flatMesh])[0]).toHaveLength(baseVerts);

      // 2. Boundary ridge AND boundary valley crossing the perimeter
      const sampleRidgeAndValley = (lon: number, lat: number) => {
        if (Math.abs(lat - 45.02) < 0.004) {
          return 1700 - (Math.abs(lat - 45.02) / 0.004) * 700;
        }
        if (Math.abs(lon - 6.02) < 0.004) {
          return 300 + (Math.abs(lon - 6.02) / 0.004) * 700;
        }
        return 1000;
      };
      const mesh = extrudeAirspaceFootprint(footprint, airspace, sampleRidgeAndValley)!;
      assertValidMeshIndices(mesh.positions, mesh.faces);
      const [topPath] = mergeContourPaths([mesh]);
      const [floorPath] = mergeContourPaths([mesh], 'floorContourPaths');
      expect(topPath.length).toBeGreaterThan(baseVerts);
      expect(floorPath).toHaveLength(topPath.length);
      expect(topPath[0]).toEqual(topPath[topPath.length - 1]);

      // Verify both ridge (gnd > 1400) and valley (gnd < 600) split points exist on the perimeter
      expect(topPath.some(([lon, lat]) => sampleRidgeAndValley(lon, lat) > 1400)).toBe(true);
      expect(topPath.some(([lon, lat]) => sampleRidgeAndValley(lon, lat) < 600)).toBe(true);

      // Every top contour vertex must match an actual vertex in the extruded top cap
      const wallVertCount = topPath.length * 2;
      const capCoords = new Set<string>();
      for (let i = wallVertCount; i < mesh.positions.length / 3; i++) {
        capCoords.add(
          `${mesh.positions[i * 3].toFixed(6)},${mesh.positions[i * 3 + 1].toFixed(6)},${mesh.positions[i * 3 + 2].toFixed(2)}`,
        );
      }
      for (const [lon, lat, z] of topPath) {
        expect(capCoords.has(`${lon.toFixed(6)},${lat.toFixed(6)},${z.toFixed(2)}`)).toBe(true);
      }
    });

    it('preserves boundary ridge refinement under cullBounds and on small multi-ring polygons (usesRawCoords)', () => {
      // 1. cullBounds + boundary ridge
      const widePoly = makeSquarePolygon(5.0, 44.0, 2.0);
      const wideAirspace = makeAirspace({ floorM: 0, floorRefGnd: true, topM: 500, topRefGnd: true });
      const wideFp = buildAirspaceFootprint(widePoly, wideAirspace)!;
      const sampleRidge = (_lon: number, lat: number) =>
        Math.abs(lat - 45.0) < 0.005 ? 1600 - (Math.abs(lat - 45.0) / 0.005) * 600 : 1000;
      const culledMesh = extrudeAirspaceFootprint(wideFp, wideAirspace, sampleRidge, {
        cullBounds: { xmin: 4.9, xmax: 5.2, ymin: 44.9, ymax: 45.1 },
      })!;
      expect(culledMesh).not.toBeNull();
      assertValidMeshIndices(culledMesh.positions, culledMesh.faces);
      expect(mergeContourPaths([culledMesh]).length).toBeGreaterThan(0);

      // 2. Small multi-ring polygon with hole (falls back to triangulateFlatRings2D, usesRawCoords = true)
      const outer = [
        [6.0, 45.0],
        [6.01, 45.0],
        [6.01, 45.01],
        [6.0, 45.01],
        [6.0, 45.0],
      ];
      const hole = [
        [6.003, 45.003],
        [6.007, 45.003],
        [6.007, 45.007],
        [6.003, 45.007],
        [6.003, 45.003],
      ];
      const flat = flattenRings([outer, hole]);
      const smallPoly: AirspacePolygonLike = {
        coords: flat.coords,
        ends: flat.ends,
        extent: { xmin: 6.0, ymin: 45.0, xmax: 6.01, ymax: 45.01 },
      };
      const smallAirspace = makeAirspace({ floorM: 0, floorRefGnd: true, topM: 400, topRefGnd: true });
      const smallFp = buildAirspaceFootprint(smallPoly, smallAirspace)!;
      expect(smallFp.terrainCap?.xy === smallFp.wallRings.coords).toBe(true);

      const smallRidge = (_lon: number, lat: number) =>
        Math.abs(lat - 45.005) < 0.002 ? 1500 - (Math.abs(lat - 45.005) / 0.002) * 500 : 1000;
      const smallMesh = extrudeAirspaceFootprint(smallFp, smallAirspace, smallRidge)!;
      assertValidMeshIndices(smallMesh.positions, smallMesh.faces);
      const smallPaths = mergeContourPaths([smallMesh]);
      expect(smallPaths).toHaveLength(2);
      for (const path of smallPaths) {
        expect(path.length).toBeGreaterThan(5);
        expect(path[0]).toEqual(path[path.length - 1]);
      }

      // 3. Clockwise small closed square: earcut retains closing index 4 unless canonicalized to 0
      const cwSquare = [
        [6.0, 45.0],
        [6.0, 45.002],
        [6.002, 45.002],
        [6.002, 45.0],
        [6.0, 45.0],
      ];
      const cwFlat = flattenRings([cwSquare]);
      const cwPoly: AirspacePolygonLike = {
        coords: cwFlat.coords,
        ends: cwFlat.ends,
        extent: { xmin: 6.0, ymin: 45.0, xmax: 6.002, ymax: 45.002 },
      };
      const cwFp = buildAirspaceFootprint(cwPoly, smallAirspace)!;
      expect(cwFp.terrainCap?.xy === cwFp.wallRings.coords).toBe(true);
      expect(Math.max(...cwFp.terrainCap!.faces)).toBe(3);

      // Valley along edge (0, 1) (lon = 6.0, midpoint lat = 45.001) must split when canonicalized
      const cwValley = (lon: number, lat: number) => (lon < 6.0005 && Math.abs(lat - 45.001) < 0.0005 ? 400 : 1000);
      const cwMesh = extrudeAirspaceFootprint(cwFp, smallAirspace, cwValley)!;
      assertValidMeshIndices(cwMesh.positions, cwMesh.faces);
      const cwPaths = mergeContourPaths([cwMesh]);
      expect(cwPaths[0].length).toBeGreaterThan(5);
    });
  });
});
