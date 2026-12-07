import {
  boundsDistanceSquaredKm,
  boundsOverlap,
  densifyFlatRings,
  distanceToFlatPolygonBoundaryM,
  isInFeature,
  isPointInFeatureBbox,
  isPointInFlatGeometry,
  pointInFlatPolygon,
  pointToSegmentSquared2D,
  simplifyCoords,
  simplifyDouglasPeucker,
  simplifyPath,
  simplifyRadialDist,
} from './geometry';

describe('geometry', () => {
  describe('boundsOverlap & boundsDistanceSquaredKm', () => {
    const b = { xmin: 5.0, ymin: 45.0, xmax: 6.0, ymax: 46.0 };

    it('detects overlapping and disjoint bounds', () => {
      expect(boundsOverlap({ xmin: 5.2, ymin: 45.2, xmax: 5.8, ymax: 45.8 }, b)).toBe(true);
      expect(boundsOverlap({ xmin: 4.0, ymin: 45.0, xmax: 4.9, ymax: 46.0 }, b)).toBe(false);
      expect(boundsOverlap(undefined, b)).toBe(true);
    });

    it('computes 0 inside bounds and positive km² outside bounds', () => {
      expect(boundsDistanceSquaredKm(b, 5.5, 45.5, 0.707)).toBe(0);
      const d2 = boundsDistanceSquaredKm(b, 5.5, 47.0, 0.707);
      expect(d2).toBeGreaterThan(100 * 100);
    });
  });

  describe('pointToSegmentSquared2D', () => {
    it('returns 0 when the point lies on the segment', () => {
      expect(pointToSegmentSquared2D(5, 0, 0, 0, 10, 0)).toBe(0);
      expect(pointToSegmentSquared2D(0, 0, 0, 0, 10, 0)).toBe(0);
      expect(pointToSegmentSquared2D(10, 0, 0, 0, 10, 0)).toBe(0);
    });

    it('computes squared perpendicular distance when projection falls within segment', () => {
      expect(pointToSegmentSquared2D(5, 3, 0, 0, 10, 0)).toBe(9);
      expect(pointToSegmentSquared2D(2, -4, 0, 0, 10, 0)).toBe(16);
    });

    it('clamps to segment start when point projects before start', () => {
      expect(pointToSegmentSquared2D(-3, 4, 0, 0, 10, 0)).toBe(25);
    });

    it('clamps to segment end when point projects after end', () => {
      expect(pointToSegmentSquared2D(13, 4, 0, 0, 10, 0)).toBe(25);
    });

    it('handles degenerate zero-length segments', () => {
      expect(pointToSegmentSquared2D(3, 4, 0, 0, 0, 0)).toBe(25);
    });
  });

  describe('distanceToFlatPolygonBoundaryM', () => {
    it('computes 0 on an edge/closing edge and ~1113m per 0.01 deg lat inside', () => {
      const coords = new Float64Array([6.0, 45.0, 6.1, 45.0, 6.1, 45.1, 6.0, 45.1]);
      const ends = new Uint32Array([8]);
      expect(distanceToFlatPolygonBoundaryM(6.0, 45.05, coords, ends)).toBeCloseTo(0, 6);
      expect(distanceToFlatPolygonBoundaryM(6.05, 45.01, coords, ends)).toBeCloseTo(1111.39, 1);
    });
  });

  describe('pointInFlatPolygon', () => {
    // Square [0,0] -> [10,10]
    const squareCoords = new Float64Array([0, 0, 10, 0, 10, 10, 0, 10, 0, 0]);
    const squareEnds = new Uint32Array([10]);

    it('returns true when point is inside polygon and false when outside', () => {
      expect(pointInFlatPolygon(5, 5, squareCoords, squareEnds)).toBe(true);
      expect(pointInFlatPolygon(15, 5, squareCoords, squareEnds)).toBe(false);
      expect(pointInFlatPolygon(-1, 5, squareCoords, squareEnds)).toBe(false);
    });

    it('correctly handles polygon holes', () => {
      // Outer square [0,0]->[10,10], hole [3,3]->[7,7]
      const coords = new Float64Array([0, 0, 10, 0, 10, 10, 0, 10, 0, 0, 3, 3, 7, 3, 7, 7, 3, 7, 3, 3]);
      const ends = new Uint32Array([10, 20]);

      expect(pointInFlatPolygon(5, 5, coords, ends)).toBe(false); // inside hole
      expect(pointInFlatPolygon(1, 1, coords, ends)).toBe(true); // inside outer, outside hole
      expect(pointInFlatPolygon(12, 5, coords, ends)).toBe(false); // outside
    });

    it('ignores degenerate rings with fewer than 3 vertices', () => {
      expect(pointInFlatPolygon(5, 5, new Float64Array([0, 0, 1, 1]), new Uint32Array([4]))).toBe(false);
      expect(pointInFlatPolygon(5, 5, new Float64Array([]), new Uint32Array([]))).toBe(false);
    });
  });

  describe('isInFeature', () => {
    it('correctly maps feature tile extent and handles holes', () => {
      const feature = {
        extent: 4096,
        bbox() {
          return [0, 0, 4096, 4096];
        },
        loadFlatGeometry() {
          return {
            coords: [
              // Outer ring
              0, 0, 4096, 0, 4096, 4096, 0, 4096, 0, 0,
              // Hole ring (CCW in MVT y-down coords)
              1024, 1024, 1024, 3072, 3072, 3072, 3072, 1024, 1024, 1024,
            ],
            ends: [10, 20],
          };
        },
      } as any;

      // feature.extent is 4096, 256 / 4096 = 1/16
      // point is in 256x256 tile pixels
      // Center (128, 128) maps to (2048, 2048) in feature coords -> inside hole!
      expect(isInFeature({ x: 128, y: 128 }, feature)).toBe(false);
      // (32, 32) maps to (512, 512) in feature coords -> inside outer ring, outside hole
      expect(isInFeature({ x: 32, y: 32 }, feature)).toBe(true);
      // (300, 300) maps to (4800, 4800) -> outside outer ring
      expect(isInFeature({ x: 300, y: 300 }, feature)).toBe(false);
      // (258, 128) is 2 tile-pixels outside the right boundary (x=256)
      expect(isInFeature({ x: 258, y: 128 }, feature)).toBe(false);
      expect(isInFeature({ x: 258, y: 128 }, feature, 3)).toBe(true);
    });

    it('utilizes bbox for fast early rejection', () => {
      let loadFlatGeometryCalled = false;
      const feature = {
        extent: 4096,
        bbox() {
          return [1000, 1000, 2000, 2000];
        },
        loadFlatGeometry() {
          loadFlatGeometryCalled = true;
          return {
            coords: [1000, 1000, 2000, 1000, 2000, 2000, 1000, 2000, 1000, 1000],
            ends: [10],
          };
        },
      } as any;

      // (10, 10) maps to px 160 -> outside bbox [1000, 1000, 2000, 2000]
      expect(isInFeature({ x: 10, y: 10 }, feature)).toBe(false);
      expect(loadFlatGeometryCalled).toBe(false);

      // (100, 100) maps to px 1600 -> inside bbox
      expect(isInFeature({ x: 100, y: 100 }, feature)).toBe(true);
      expect(loadFlatGeometryCalled).toBe(true);
    });
  });

  describe('isPointInFeatureBbox and isPointInFlatGeometry', () => {
    const feature = {
      extent: 4096,
      bbox() {
        return [1000, 1000, 2000, 2000];
      },
    } as any;

    const coords = new Float64Array([1000, 1000, 2000, 1000, 2000, 2000, 1000, 2000, 1000, 1000]);
    const ends = new Uint32Array([10]);

    it('correctly tests bounding box with and without margin', () => {
      // 100 in 256px -> 1600 in 4096px -> inside [1000, 1000, 2000, 2000]
      expect(isPointInFeatureBbox({ x: 100, y: 100 }, feature)).toBe(true);
      // 10 in 256px -> 160 in 4096px -> outside
      expect(isPointInFeatureBbox({ x: 10, y: 10 }, feature)).toBe(false);
      // 60 in 256px -> 960 in 4096px -> within 3px margin (48px in 4096)
      expect(isPointInFeatureBbox({ x: 60, y: 100 }, feature, 3)).toBe(true);
    });

    it('correctly tests point in flat geometry', () => {
      // Inside point (100 in 256px -> 1600 in 4096)
      expect(isPointInFlatGeometry({ x: 100, y: 100 }, coords, ends, 4096)).toBe(true);
      expect(isPointInFlatGeometry({ x: 100, y: 100 }, coords, ends, 4096, 3)).toBe(true);
      // Outside point (10 in 256px -> 160 in 4096)
      expect(isPointInFlatGeometry({ x: 10, y: 10 }, coords, ends, 4096)).toBe(false);
      expect(isPointInFlatGeometry({ x: 10, y: 10 }, coords, ends, 4096, 3)).toBe(false);
      // Point outside by 2.5px (60 in 256px -> 960 in 4096, boundary at 1000)
      expect(isPointInFlatGeometry({ x: 60, y: 100 }, coords, ends, 4096, 0)).toBe(false);
      expect(isPointInFlatGeometry({ x: 60, y: 100 }, coords, ends, 4096, 2)).toBe(false);
      expect(isPointInFlatGeometry({ x: 60, y: 100 }, coords, ends, 4096, 3)).toBe(true);
    });

    it('tests all exterior rings and their holes in a multipolygon flat geometry', () => {
      // MVT winding: exterior rings are CW in screen coords (positive shoelace area), holes are CCW (negative)
      // Polygon 1: [500..1000, 500..1000] with hole [600..900, 600..900]
      // Polygon 2: [2000..3000, 2000..3000]
      const multiCoords = new Float64Array([
        // Poly 1 outer (CW in y-down: (500,500) -> (1000,500) -> (1000,1000) -> (500,1000))
        500, 500, 1000, 500, 1000, 1000, 500, 1000, 500, 500,
        // Poly 1 hole (CCW in y-down: (600,600) -> (600,900) -> (900,900) -> (900,600))
        600, 600, 600, 900, 900, 900, 900, 600, 600, 600,
        // Poly 2 outer (CW in y-down: (2000,2000) -> (3000,2000) -> (3000,3000) -> (2000,3000))
        2000, 2000, 3000, 2000, 3000, 3000, 2000, 3000, 2000, 2000,
      ]);
      const multiEnds = new Uint32Array([10, 20, 30]);
      const toPx = (v: number) => (v * 256) / 4096;

      // Inside poly 1 outer, outside hole
      expect(isPointInFlatGeometry({ x: toPx(550), y: toPx(550) }, multiCoords, multiEnds, 4096)).toBe(true);
      // Inside poly 1 hole -> false
      expect(isPointInFlatGeometry({ x: toPx(750), y: toPx(750) }, multiCoords, multiEnds, 4096)).toBe(false);
      // Inside poly 2 outer -> true
      expect(isPointInFlatGeometry({ x: toPx(2500), y: toPx(2500) }, multiCoords, multiEnds, 4096)).toBe(true);
      // Just outside poly 2 by 2.5px (40px in 4096 extent) -> true with 3px margin
      expect(isPointInFlatGeometry({ x: toPx(1960), y: toPx(2500) }, multiCoords, multiEnds, 4096, 0)).toBe(false);
      expect(isPointInFlatGeometry({ x: toPx(1960), y: toPx(2500) }, multiCoords, multiEnds, 4096, 3)).toBe(true);
    });
  });
  describe('densifyFlatRings', () => {
    it('strips duplicate consecutive points', () => {
      const coords = new Float64Array([0, 0, 0, 0, 10, 0, 10, 0, 10, 10, 0, 10, 0, 0]);
      const ends = new Uint32Array([coords.length]);
      const result = densifyFlatRings(coords, ends);

      expect(result.ends).toEqual(new Uint32Array([10]));
      expect(Array.from(result.coords)).toEqual([0, 0, 10, 0, 10, 10, 0, 10, 0, 0]);
    });

    it('subdivides long segments when maxStepMeters is provided', () => {
      // Segment of ~111km (1 degree latitude)
      const coords = new Float64Array([0, 0, 0, 1, 1, 1, 0, 0]);
      const ends = new Uint32Array([coords.length]);
      const result = densifyFlatRings(coords, ends, 40_000);

      // 111km / 40km -> 3 steps (adds 2 intermediate vertices for that edge)
      expect(result.coords.length).toBeGreaterThan(coords.length);
      expect(result.ends[0]).toBe(result.coords.length);
    });
  });

  describe('simplifyDouglasPeucker', () => {
    it('returns short point lists as is', () => {
      const pts: [number, number][] = [
        [0, 0],
        [10, 10],
      ];
      expect(simplifyDouglasPeucker(pts, 1)).toBe(pts);
    });

    it('simplifies intermediate points on a straight line', () => {
      const pts: [number, number][] = [
        [0, 0],
        [1, 0.1],
        [2, -0.1],
        [3, 0],
        [10, 0],
      ];
      const simplified = simplifyDouglasPeucker(pts, 0.5);
      expect(simplified).toEqual([
        [0, 0],
        [10, 0],
      ]);
    });

    it('retains corner vertices exceeding tolerance', () => {
      const pts: [number, number][] = [
        [0, 0],
        [5, 10],
        [10, 0],
      ];
      expect(simplifyDouglasPeucker(pts, 1)).toEqual(pts);
    });
  });

  describe('simplifyRadialDist', () => {
    it('returns short point lists as is', () => {
      const pts: [number, number][] = [[0, 0]];
      expect(simplifyRadialDist(pts, 1)).toBe(pts);
    });

    it('removes points closer than tolerance to the previous point', () => {
      const pts: [number, number][] = [
        [0, 0],
        [0.1, 0.1],
        [0.2, 0.2],
        [2, 2],
        [2.1, 2.1],
      ];
      const result = simplifyRadialDist(pts, 1);
      expect(result).toEqual([
        [0, 0],
        [2, 2],
        [2.1, 2.1],
      ]);
    });
  });

  describe('simplifyPath', () => {
    it('combines radial distance filtering and Douglas-Peucker', () => {
      const pts: [number, number][] = [
        [0, 0],
        [0.1, 0.1],
        [5, 10],
        [5.1, 10.1],
        [10, 0],
      ];
      const result = simplifyPath(pts, 1);
      expect(result).toEqual([
        [0, 0],
        [5, 10],
        [10, 0],
      ]);
    });
  });

  describe('simplifyCoords', () => {
    it('returns short coordinate lists as is', () => {
      const coords: [number, number][] = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ];
      expect(simplifyCoords(coords, 15)).toBe(coords);
    });

    it('returns coordinates unmodified when tolerance is 0 or negative', () => {
      const coords: [number, number][] = [
        [0, 0],
        [0.5, 0.5],
        [1, 1],
        [1, 0],
        [0, 0],
      ];
      expect(simplifyCoords(coords, 0)).toBe(coords);
      expect(simplifyCoords(coords, -5)).toBe(coords);
    });

    it('removes redundant collinear intermediate points within tolerance', () => {
      const coords: [number, number][] = [
        [0, 0],
        [0.00001, 0.00001],
        [0.00002, 0.00002],
        [1, 1],
        [1, 0],
        [0, 0],
      ];
      const simplified = simplifyCoords(coords, 15);
      expect(simplified.length).toBeLessThan(coords.length);
      expect(simplified[0]).toEqual([0, 0]);
      expect(simplified[simplified.length - 1]).toEqual([0, 0]);
    });

    it('preserves original coordinates if simplification would produce fewer than 4 points', () => {
      const coords: [number, number][] = [
        [0, 0],
        [0.000001, 0],
        [0.000001, 0.000001],
        [0, 0.000001],
        [0, 0],
      ];
      const simplified = simplifyCoords(coords, 100);
      expect(simplified.length).toBeGreaterThanOrEqual(4);
    });
  });
});
