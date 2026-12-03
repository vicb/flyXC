import {
  AIRSPACE_3D_TILE_ZOOM,
  CLOUD_AIRSPACE_BASE_URL,
  getAirspace3dPmtilesUrl,
  getAirspacePmtilesUrl,
  isInFeature,
  isPointInFeatureBbox,
  isPointInFlatGeometry,
  LOCAL_AIRSPACE_BASE_URL,
} from './airspaces';

describe('Airspaces', () => {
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

  describe('Airspace PMTiles URLs', () => {
    it('provides correct base URLs', () => {
      expect(CLOUD_AIRSPACE_BASE_URL).toBe('https://airspaces.flyxc.app');
      expect(LOCAL_AIRSPACE_BASE_URL).toBe('http://localhost:8084');
    });

    it('generates correct PMTiles URLs', () => {
      expect(AIRSPACE_3D_TILE_ZOOM).toBe(6);
      expect(getAirspacePmtilesUrl('cloud')).toBe('https://airspaces.flyxc.app/airspaces.pmtiles');
      expect(getAirspacePmtilesUrl('local')).toBe('http://localhost:8084/airspaces.pmtiles');
      expect(getAirspace3dPmtilesUrl('cloud')).toBe('https://airspaces.flyxc.app/airspaces-3d.pmtiles');
      expect(getAirspace3dPmtilesUrl('local')).toBe('http://localhost:8084/airspaces-3d.pmtiles');
    });
  });
});
