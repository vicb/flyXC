import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createZoomConstants,
  ElevationService,
  getAltitudeFromTile,
  getElevationTileUrl,
  getElevationUrlList,
  getUrlList,
  isGroundAltitudeValid,
  MAX_GROUND_ALTITUDE_ERROR,
  nextGroundAltitudeError,
  NO_GROUND_ALTITUDE,
  projectLatLonFast,
  rgbaToElevationTile,
  shouldFetchGroundAltitude,
  TILE_PIXELS,
  TILE_SIZE_PX,
  type TileDecoder,
  TIMEOUT_SEC_DEFAULT,
} from './altitude';
import * as fetchTimeout from './fetch-timeout';
import { getPixelCoordinates } from './proj';

describe('ground altitude retry range', () => {
  it('validates ground altitudes correctly', () => {
    expect(isGroundAltitudeValid(undefined)).toBe(false);
    expect(isGroundAltitudeValid(NaN)).toBe(false);
    expect(isGroundAltitudeValid(0)).toBe(true);
    expect(isGroundAltitudeValid(-100)).toBe(true);
    expect(isGroundAltitudeValid(1500)).toBe(true);
    expect(isGroundAltitudeValid(8848)).toBe(true);
    expect(isGroundAltitudeValid(NO_GROUND_ALTITUDE)).toBe(false);
    expect(isGroundAltitudeValid(10000)).toBe(false);
    expect(isGroundAltitudeValid(10001)).toBe(false);
    expect(isGroundAltitudeValid(10004)).toBe(false);
    expect(isGroundAltitudeValid(MAX_GROUND_ALTITUDE_ERROR)).toBe(false);
    expect(isGroundAltitudeValid(10006)).toBe(true);
  });

  it('determines when ground altitude should be fetched', () => {
    expect(shouldFetchGroundAltitude(undefined)).toBe(true);
    expect(shouldFetchGroundAltitude(NaN)).toBe(true);
    expect(shouldFetchGroundAltitude(NO_GROUND_ALTITUDE)).toBe(true);
    expect(shouldFetchGroundAltitude(10000)).toBe(true);
    expect(shouldFetchGroundAltitude(10004)).toBe(true);
    expect(shouldFetchGroundAltitude(MAX_GROUND_ALTITUDE_ERROR)).toBe(false);
    expect(shouldFetchGroundAltitude(1500)).toBe(false);
  });

  it('computes next ground altitude error correctly', () => {
    expect(nextGroundAltitudeError(undefined)).toBe(10000);
    expect(nextGroundAltitudeError(NaN)).toBe(10000);
    expect(nextGroundAltitudeError(NO_GROUND_ALTITUDE)).toBe(10000);
    expect(nextGroundAltitudeError(10000)).toBe(10001);
    expect(nextGroundAltitudeError(10001)).toBe(10002);
    expect(nextGroundAltitudeError(10004)).toBe(MAX_GROUND_ALTITUDE_ERROR);
    expect(nextGroundAltitudeError(MAX_GROUND_ALTITUDE_ERROR)).toBe(MAX_GROUND_ALTITUDE_ERROR);
  });
});

describe('Elevation in common', () => {
  const mockDecoder: TileDecoder = vi.fn(() => new Int16Array(TILE_PIXELS));
  let elevationService: ElevationService;

  beforeEach(() => {
    vi.clearAllMocks();
    elevationService = new ElevationService({ cacheCapacity: 100, zoom: 10, decoder: mockDecoder });
  });

  describe('Fast Web Mercator Projection', () => {
    it('matches getPixelCoordinates for various points at zoom 10', () => {
      const testCoordinates = [
        { lat: 0, lon: 0 },
        { lat: 45.8326, lon: 6.8652 }, // Mont Blanc
        { lat: 45.811, lon: 6.248 }, // Annecy
        { lat: -33.8688, lon: 151.2093 }, // Sydney
        { lat: 37.7749, lon: -122.4194 }, // San Francisco
        { lat: -22.9068, lon: -43.1729 }, // Rio de Janeiro
        { lat: 64.1466, lon: -21.9426 }, // Reykjavik
      ];

      const out: [number, number, number, number] = [0, 0, 0, 0];

      for (const { lat, lon } of testCoordinates) {
        elevationService.projectLatLonFast(lat, lon, out);
        const expected = getPixelCoordinates({ lat, lon }, 10, TILE_SIZE_PX);

        expect(out[0]).toBe(expected.tile.x);
        expect(out[1]).toBe(expected.tile.y);
        expect(out[2]).toBe(expected.px.x);
        expect(out[3]).toBe(expected.px.y);
      }
    });

    it('matches getPixelCoordinates across various zoom levels (0 to 15)', () => {
      const testCoordinates = [
        { lat: 0, lon: 0 },
        { lat: 45.8326, lon: 6.8652 },
        { lat: -33.8688, lon: 151.2093 },
        { lat: 37.7749, lon: -122.4194 },
      ];

      const out: [number, number, number, number] = [0, 0, 0, 0];
      const testZooms = [0, 1, 3, 5, 8, 10, 12, 15];

      for (const zoom of testZooms) {
        const zoomService = new ElevationService({ cacheCapacity: 10, zoom, decoder: mockDecoder });
        const constants = createZoomConstants(zoom);

        for (const { lat, lon } of testCoordinates) {
          // Test on ElevationService instance initialized with this zoom
          zoomService.projectLatLonFast(lat, lon, out);
          const expected = getPixelCoordinates({ lat, lon }, zoom, TILE_SIZE_PX);

          expect(out[0]).toBe(expected.tile.x);
          expect(out[1]).toBe(expected.tile.y);
          expect(out[2]).toBe(expected.px.x);
          expect(out[3]).toBe(expected.px.y);

          // Test standalone function passing computed constants
          projectLatLonFast(lat, lon, out, constants);
          expect(out[0]).toBe(expected.tile.x);
          expect(out[1]).toBe(expected.tile.y);
          expect(out[2]).toBe(expected.px.x);
          expect(out[3]).toBe(expected.px.y);
        }
      }
    });

    it('clamps boundary coordinates to valid world tile and pixel ranges', () => {
      const out: [number, number, number, number] = [0, 0, 0, 0];
      const constants = createZoomConstants(10);
      const maxTile = 2 ** 10 - 1; // 1023

      // Extreme longitudes
      projectLatLonFast(0, 180, out, constants);
      expect(out[0]).toBe(maxTile);
      expect(out[2]).toBe(TILE_SIZE_PX - 1);

      projectLatLonFast(0, -180, out, constants);
      expect(out[0]).toBe(0);
      expect(out[2]).toBe(0);

      // Extreme latitudes beyond Mercator limits
      projectLatLonFast(90, 0, out, constants);
      expect(out[1]).toBe(0);
      expect(out[3]).toBe(0);

      projectLatLonFast(-90, 0, out, constants);
      expect(out[1]).toBe(maxTile);
      expect(out[3]).toBe(TILE_SIZE_PX - 1);
    });
  });

  describe('Elevation decoding from RGBA to Int16Array tile', () => {
    it('computes correct altitudes from RGBA channels', () => {
      const rgba = new Uint8ClampedArray(TILE_PIXELS * 4);
      // Pixel 0: 0m elevation -> (128 * 256 + 0 + 0 / 256) - 32768 = 0
      rgba[0] = 128;
      rgba[1] = 0;
      rgba[2] = 0;
      rgba[3] = 255;

      // Pixel 1: Mont Blanc peak 4757m -> R: 146, G: 149, B: 0
      rgba[4] = 146;
      rgba[5] = 149;
      rgba[6] = 0;
      rgba[7] = 255;

      // Pixel 2: Dead Sea -430m -> R: 126, G: 82, B: 0
      rgba[8] = 126;
      rgba[9] = 82;
      rgba[10] = 0;
      rgba[11] = 255;

      // Pixel 3: theoretical max R=255, G=255, B=255 (+32768) clamped to Int16 max 32767
      rgba[12] = 255;
      rgba[13] = 255;
      rgba[14] = 255;
      rgba[15] = 255;

      const tile = rgbaToElevationTile(rgba);
      expect(tile).toBeInstanceOf(Int16Array);
      expect(tile.length).toBe(TILE_PIXELS);
      expect(getAltitudeFromTile(tile, 0, 0)).toBe(0);
      expect(getAltitudeFromTile(tile, 1, 0)).toBe(4757);
      expect(getAltitudeFromTile(tile, 2, 0)).toBe(-430);
      expect(getAltitudeFromTile(tile, 3, 0)).toBe(32767);
    });
  });

  describe('Tile URL generation and list extraction', () => {
    it('formats correct Mapterhorn Terrarium WebP URL', () => {
      expect(getElevationTileUrl(265, 182, 9)).toBe('https://tiles.mapterhorn.com/9/265/182.webp');
    });

    it('extracts unique tile URLs and respects maxNumUrls', () => {
      const constants = createZoomConstants(9);
      expect(constants.zoom).toBe(9);

      // Points in same tile
      const lats = [45.83, 45.84, 45.835];
      const lons = [6.86, 6.87, 6.865];
      const urls = getElevationUrlList(lats, lons, constants, 10);
      expect(urls).toHaveLength(1);
      expect(urls[0]).toBe('https://tiles.mapterhorn.com/9/265/182.webp');

      // Multiple tiles with upper bound
      const multiLats = [45.0, 46.0, 47.0, 48.0, 49.0];
      const multiLons = [6.0, 7.0, 8.0, 9.0, 10.0];
      expect(getElevationUrlList(multiLats, multiLons, constants, 2)).toHaveLength(2);

      // Using getUrlList with track coordinates
      expect(getUrlList({ lat: multiLats, lon: multiLons }, constants, 2)).toHaveLength(2);

      // Using elevationService.getUrlList
      expect(elevationService.getUrlList({ lat: multiLats, lon: multiLons }, 2)).toHaveLength(2);
    });
  });

  describe('Altitude retrieval with cache', () => {
    it('retrieves elevations from cached Int16Array buffer with zero errors', async () => {
      const cache = elevationService.getCache();

      // Create a dummy 512x512 tile buffer filled with 1000m
      const dummyTile = new Int16Array(TILE_PIXELS).fill(1000);

      const tileUrl = getElevationTileUrl(531, 364, 10);
      cache.set(tileUrl, dummyTile);

      const result = await elevationService.fetchCoordinatesAltitude([45.8326, 45.84], [6.8652, 6.87]);
      expect(result.hasErrors).toBe(false);
      expect(result.altitudes).toEqual([1000, 1000]);

      // Using fetchPointsAltitude
      const pointsResult = await elevationService.fetchPointsAltitude([
        { lat: 45.8326, lon: 6.8652 },
        { lat: 45.84, lon: 6.87 },
      ]);
      expect(pointsResult.hasErrors).toBe(false);
      expect(pointsResult.altitudes).toEqual([1000, 1000]);

      // Using fetchGroundAltitude
      const trackResult = await elevationService.fetchGroundAltitude({
        lat: [45.8326, 45.84],
        lon: [6.8652, 6.87],
      });
      expect(trackResult.hasErrors).toBe(false);
      expect(trackResult.altitudes).toEqual([1000, 1000]);
    });

    it('returns empty result for empty inputs', async () => {
      expect(await elevationService.fetchCoordinatesAltitude([], [])).toEqual({ altitudes: [], hasErrors: false });
      expect(await elevationService.fetchPointsAltitude([])).toEqual({ altitudes: [], hasErrors: false });
      expect(await elevationService.fetchGroundAltitude({ lat: [], lon: [] })).toEqual({
        altitudes: [],
        hasErrors: false,
      });
    });

    it('does not cache failed tile downloads allowing later retries', async () => {
      const fetchSpy = vi.spyOn(fetchTimeout, 'fetchResponse').mockRejectedValueOnce(new Error('Network error'));

      const result = await elevationService.fetchCoordinatesAltitude([45.83], [6.86]);
      expect(result.hasErrors).toBe(true);
      expect(result.altitudes).toEqual([NO_GROUND_ALTITUDE]);

      // Verify URL was not stored in cache
      const tileUrl = getElevationTileUrl(531, 364, 10);
      expect(elevationService.getCache().get(tileUrl)).toBeUndefined();
      expect(elevationService.getCache().has(tileUrl)).toBe(false);

      fetchSpy.mockRestore();
    });

    it('limits tile fetching to at most 50 tiles per request to protect cache', async () => {
      // Create a service with sufficient cache capacity
      const service = new ElevationService({ cacheCapacity: 100, zoom: 10, decoder: mockDecoder });
      const count = 60;
      const lats = new Float64Array(count);
      const lons = new Float64Array(count);
      const coords: [number, number, number, number] = [0, 0, 0, 0];
      const cache = service.getCache();

      // Pre-populate dummy tile buffer for each unique tile filled with 500m
      const dummyTile = new Int16Array(TILE_PIXELS).fill(500);

      for (let i = 0; i < count; i++) {
        // Space longitudes across different tiles along the equator (lat = 0)
        const lon = -170 + (i * 340) / count;
        lats[i] = 0;
        lons[i] = lon;

        service.projectLatLonFast(0, lon, coords);
        const tileUrl = getElevationTileUrl(coords[0], coords[1], 10);
        cache.set(tileUrl, dummyTile);
      }

      // Verify that getElevationUrlList with maxNumUrls = 50 caps at 50 URLs
      const urls = getElevationUrlList(lats, lons, createZoomConstants(10), 50);
      expect(urls.length).toBe(50);

      // Verify that fetchCoordinatesAltitude samples correctly
      const result = await service.fetchCoordinatesAltitude(lats, lons);
      expect(result.hasErrors).toBe(false);
      expect(result.altitudes).toHaveLength(count);
      for (let i = 0; i < count; i++) {
        expect(result.altitudes[i]).toBe(500);
      }
    });
  });

  describe('ElevationService class', () => {
    it('supports custom cache size in MB and tile capacity', () => {
      // 50 MB should give capacity of 95 tiles (524,288 bytes/tile)
      const service50Mb = new ElevationService({ cacheSizeMb: 50, zoom: 9, decoder: mockDecoder });
      expect(service50Mb.getCache().max).toBe(95);

      // Custom tile capacity directly
      const service10Tiles = new ElevationService({ cacheCapacity: 10, zoom: 9, decoder: mockDecoder });
      expect(service10Tiles.getCache().max).toBe(10);
    });

    it('isolates cache between different service instances', async () => {
      const serviceA = new ElevationService({ cacheCapacity: 10, zoom: 10, decoder: mockDecoder });
      const serviceB = new ElevationService({ cacheCapacity: 10, zoom: 10, decoder: mockDecoder });

      const dummyTile = new Int16Array(TILE_PIXELS).fill(1000);

      const tileUrl = getElevationTileUrl(531, 364, 10);
      serviceA.getCache().set(tileUrl, dummyTile);

      expect(serviceA.getCache().has(tileUrl)).toBe(true);
      expect(serviceB.getCache().has(tileUrl)).toBe(false);

      serviceA.getCache().clear();
      expect(serviceA.getCache().has(tileUrl)).toBe(false);
    });

    it('returns cache statistics including size and MB', () => {
      const service = new ElevationService({ cacheSizeMb: 50, zoom: 9, decoder: mockDecoder });
      expect(service.getCacheStats()).toEqual({
        size: 0,
        max: 95,
        sizeMb: 0,
        maxMb: 50,
      });

      const dummyTile = new Int16Array(TILE_PIXELS);
      service.getCache().set('tile1', dummyTile);
      service.getCache().set('tile2', dummyTile);

      const stats = service.getCacheStats();
      expect(stats.size).toBe(2);
      expect(stats.max).toBe(95);
      expect(stats.sizeMb).toBe(1); // 2 * 524288 / 1e6 ~ 1.05 -> rounds to 1
      expect(stats.maxMb).toBe(50);
    });

    it('invokes decoder when downloading tiles', async () => {
      const customDecoder: TileDecoder = vi.fn(() => new Int16Array(TILE_PIXELS).fill(1000));
      const service = new ElevationService({ cacheCapacity: 10, zoom: 10, decoder: customDecoder });

      const fetchSpy = vi.spyOn(fetchTimeout, 'fetchResponse').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(100),
      } as any);

      const result = await service.fetchCoordinatesAltitude([45.83], [6.86]);
      expect(fetchSpy).toHaveBeenCalled();
      expect(customDecoder).toHaveBeenCalled();
      expect(result.hasErrors).toBe(false);
      expect(result.altitudes[0]).toBe(1000);

      fetchSpy.mockRestore();
    });
  });

  describe('Timeout handling', () => {
    it('fills missing coordinates with NO_GROUND_ALTITUDE when a timeout occurs', async () => {
      const service = new ElevationService({
        cacheCapacity: 10,
        zoom: 10,
        timeoutSec: 0.05,
        decoder: mockDecoder,
      });

      // Point 1 in tile (531, 364)
      const lat1 = 45.8326;
      const lon1 = 6.8652;
      // Point 2 in a different tile
      const lat2 = 45.0;
      const lon2 = 6.0;

      // Pre-cache tile for Point 1 with 1000m elevation
      const dummyTile = new Int16Array(TILE_PIXELS).fill(1000);
      const coords: [number, number, number, number] = [0, 0, 0, 0];
      service.projectLatLonFast(lat1, lon1, coords);
      service.getCache().set(getElevationTileUrl(coords[0], coords[1], 10), dummyTile);

      // Mock fetchResponse to hang longer than timeoutSec (50ms)
      const fetchSpy = vi.spyOn(fetchTimeout, 'fetchResponse').mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({
                  ok: false,
                  status: 504,
                } as any),
              150,
            );
          }),
      );

      const result = await service.fetchCoordinatesAltitude([lat1, lat2], [lon1, lon2]);
      expect(result.hasErrors).toBe(true);
      // First point is from cached tile -> 1000m
      expect(result.altitudes[0]).toBe(1000);
      // Second point timed out and is missing -> NO_GROUND_ALTITUDE
      expect(result.altitudes[1]).toBe(NO_GROUND_ALTITUDE);

      fetchSpy.mockRestore();
    });

    it('allows timeoutSec override per call', async () => {
      const service = new ElevationService({ cacheCapacity: 10, zoom: 10, decoder: mockDecoder });

      const fetchSpy = vi.spyOn(fetchTimeout, 'fetchResponse').mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({
                  ok: false,
                  status: 504,
                } as any),
              150,
            );
          }),
      );

      const result = await service.fetchCoordinatesAltitude([45.0], [6.0], 5, 0.05);
      expect(result.hasErrors).toBe(true);
      expect(result.altitudes[0]).toBe(NO_GROUND_ALTITUDE);

      fetchSpy.mockRestore();
    });

    it('has default timeout constant set to 10 seconds', () => {
      expect(TIMEOUT_SEC_DEFAULT).toBe(10);
      const service = new ElevationService({ cacheCapacity: 10, zoom: 10, decoder: mockDecoder });
      // Access private timeoutSec for verification
      expect((service as any).timeoutSec).toBe(10);
    });
  });

  describe('rgbaToElevationTile', () => {
    it.each([
      { r: 0, g: 0, b: 0, expected: -32768 },
      { r: 255, g: 255, b: 255, expected: 32767 },
      { r: 128, g: 128, b: 128, expected: 129 },
      { r: 64, g: 128, b: 192, expected: -16255 },
      { r: 10, g: 20, b: 30, expected: -30188 },
    ])('computes correct values for standard inputs %#', ({ r, g, b, expected }) => {
      const pixels = new Uint8ClampedArray(TILE_PIXELS * 4);
      pixels[0] = r;
      pixels[1] = g;
      pixels[2] = b;
      pixels[3] = 255;
      expect(getAltitudeFromTile(rgbaToElevationTile(pixels), 0, 0)).toBe(expected);
    });

    it('correctly handles the rounding boundary for blue (127 vs 128)', () => {
      const pixels = new Uint8ClampedArray(TILE_PIXELS * 4);
      pixels[0] = 0;
      pixels[1] = 0;
      pixels[2] = 128;
      pixels[3] = 255;
      pixels[4] = 0;
      pixels[5] = 0;
      pixels[6] = 127;
      pixels[7] = 255;
      const tile = rgbaToElevationTile(pixels);
      expect(getAltitudeFromTile(tile, 0, 0)).toBe(-32767);
      expect(getAltitudeFromTile(tile, 1, 0)).toBe(-32768);
    });

    it('indexes 512px rows using (pxY << 9) | pxX', () => {
      const pixels = new Uint8ClampedArray(TILE_PIXELS * 4);
      // Pixel at (pxX = 135, pxY = 252) -> 2000m (34768 = 135 * 256 + 208)
      const offset = (252 * TILE_SIZE_PX + 135) * 4;
      pixels[offset] = 135;
      pixels[offset + 1] = 208;
      pixels[offset + 2] = 0;
      pixels[offset + 3] = 255;
      const tile = rgbaToElevationTile(pixels);
      expect(getAltitudeFromTile(tile, 135, 252)).toBe(2000);
    });
  });
});
