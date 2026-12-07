// Retrieves altitude information from Mapterhorn Terrarium DEM tiles.
//
// Docs:
// - https://mapterhorn.com/
// - https://mapterhorn.com/data-access/
// - https://github.com/tilezen/joerd/blob/master/docs/formats.md

import type { LRU } from 'tiny-lru';
import { lru } from 'tiny-lru';

import { fetchResponse } from './fetch-timeout';
import { DEG_TO_RAD } from './math';
import { parallelTasksWithTimeout } from './util';

// Sentinel value representing a missing ground altitude that has not been fetched yet.
//
// Values from NO_GROUND_ALTITUDE (9999) to MAX_GROUND_ALTITUDE_ERROR (10005) represent
// missing elevations or consecutive lookup failures:
// - 9999: not fetched yet
// - 10000: fetched once with error
// - 10001: fetched twice with error
// - ...
// - 10005: max errors reached, stop fetching
//
// The maximum value that can be encoded as 2 bytes in Protobuf varint is 16383.
export const NO_GROUND_ALTITUDE = 9999;
export const MAX_GROUND_ALTITUDE_ERROR = 10005;

/**
 * Sentinel value for unknown GPS altitude (e.g. status beacons lacking altitude).
 */
export const NO_ALTITUDE = -10000;

/**
 * Validates whether a ground altitude value is a real elevation measurement.
 *
 * Values in the sentinel range `[NO_GROUND_ALTITUDE, MAX_GROUND_ALTITUDE_ERROR]` (9999..10005),
 * as well as `null`, `undefined`, and `NaN`, are considered invalid.
 */
export function isGroundAltitudeValid(gndAlt?: number): boolean {
  return gndAlt != null && !isNaN(gndAlt) && (gndAlt < NO_GROUND_ALTITUDE || gndAlt > MAX_GROUND_ALTITUDE_ERROR);
}

/**
 * Determines whether a ground elevation lookup should be attempted for a given ground altitude value.
 *
 * Elevation fetching is skipped if the altitude is already valid (e.g. within normal terrestrial ranges)
 * or if it has reached `MAX_GROUND_ALTITUDE_ERROR` (10005), indicating that repeated attempts have failed
 * and further retries should be abandoned to prevent redundant queries.
 *
 * @param gndAlt - The current ground altitude value or sentinel code.
 * @returns `true` if the ground altitude is missing/invalid and has not yet reached the retry limit (10005); `false` otherwise.
 */
export function shouldFetchGroundAltitude(gndAlt?: number): boolean {
  return !isGroundAltitudeValid(gndAlt) && (gndAlt == null || isNaN(gndAlt) || gndAlt < MAX_GROUND_ALTITUDE_ERROR);
}

/**
 * Computes the next sentinel error code following a failed ground elevation lookup.
 *
 * Error progression follows the sentinel range `9999..10005`:
 * - If the altitude has not been fetched yet (`NO_GROUND_ALTITUDE` / 9999, `undefined`, `null`, or `<= 9999`),
 *   transitions to `10000` (first failure).
 * - For existing error codes (`10000..10004`), increments the code by 1 to track consecutive attempts.
 * - Once reaching `MAX_GROUND_ALTITUDE_ERROR` (10005), caps at 10005 so callers can recognize that the maximum
 *   number of retry attempts has been reached.
 *
 * @param gndAlt - The previous ground altitude sentinel code before the current failure.
 * @returns The next error sentinel value, ranging between `10000` and `MAX_GROUND_ALTITUDE_ERROR` (10005).
 */
export function nextGroundAltitudeError(gndAlt?: number): number {
  if (gndAlt == null || isNaN(gndAlt) || gndAlt <= NO_GROUND_ALTITUDE) {
    return 10000;
  }
  return Math.min(MAX_GROUND_ALTITUDE_ERROR, gndAlt + 1);
}

// Expected tile size in pixels.
export const TILE_SIZE_PX = 512;

// Total pixels per tile (512 * 512 = 262,144).
export const TILE_PIXELS = TILE_SIZE_PX * TILE_SIZE_PX;

// Cached tile memory size in bytes (512 * 512 * 2 = 524,288 bytes using Int16Array).
export const BYTES_PER_TILE = TILE_PIXELS * Int16Array.BYTES_PER_ELEMENT;

// Default concurrency for tile downloads.
export const DOWNLOAD_CONCURRENCY_DEFAULT = 5;

// Default timeout in seconds for tile downloads.
export const TIMEOUT_SEC_DEFAULT = 10;

/**
 * Decoded elevation tile storing integer ground altitudes in meters (512x512 Int16Array).
 */
export type ElevationTile = Int16Array;

/**
 * Function that decodes a raw tile image buffer into a 512x512 Int16Array of elevations in meters.
 * Returns null if decoding fails.
 */
export type TileDecoder = (buffer: ArrayBuffer) => ElevationTile | Promise<ElevationTile | null> | null;

/**
 * Precomputed Mercator projection constants for a specific zoom level.
 */
export interface ZoomConstants {
  /** Zoom level for the projection. */
  zoom: number;
  /** Full world width and height in pixels at this zoom level (`TILE_SIZE_PX * 2^zoom`). */
  worldSize: number;
  /** Half of the world size in pixels (`worldSize / 2`), representing the projection origin. */
  origin: number;
  /** Pixels per degree of longitude (`worldSize / 360`). */
  pixelsPerLonDeg: number;
  /** Pixels per radian of latitude (`worldSize / (2 * PI)`). */
  pixelsPerRad: number;
}

/**
 * Computes Mercator projection constants for a specific zoom level.
 *
 * @param zoom - Zoom level.
 * @returns Projection constants for fast projection.
 */
export function createZoomConstants(zoom: number): ZoomConstants {
  const worldSize = TILE_SIZE_PX * 2 ** zoom;
  return {
    zoom,
    worldSize,
    origin: worldSize / 2,
    pixelsPerLonDeg: worldSize / 360,
    pixelsPerRad: worldSize / (2 * Math.PI),
  };
}

/**
 * Generic coordinate sequence with latitude and longitude arrays.
 */
export interface TrackCoordinates {
  lat: ArrayLike<number>;
  lon: ArrayLike<number>;
}

/**
 * Result of an altitude query.
 */
export interface AltitudeResult {
  altitudes: number[];
  hasErrors: boolean;
}

/**
 * Configuration options for ElevationService.
 * Callers must provide zoom, decoder, and either cacheSizeMb or cacheCapacity.
 */
export type ElevationOptions = {
  /** Zoom level for altitude tiles. */
  zoom: number;
  /** Function to decode raw tile image buffers into 512x512 Int16Array elevation data. */
  decoder: TileDecoder;
  /** Default concurrency for tile downloads (defaults to DOWNLOAD_CONCURRENCY_DEFAULT). */
  concurrency?: number;
  /** Timeout in seconds for tile downloads (defaults to TIMEOUT_SEC_DEFAULT). */
  timeoutSec?: number;
} & (
  | {
      /** Size of the in-memory tile cache in megabytes. */
      cacheSizeMb: number;
      cacheCapacity?: never;
    }
  | {
      /** Maximum number of tiles to store in cache. */
      cacheCapacity: number;
      cacheSizeMb?: never;
    }
);

/**
 * Cache metrics for ElevationService LRU cache.
 */
export interface ElevationCacheStats {
  /** Current number of tiles in the cache. */
  size: number;
  /** Maximum number of tiles the cache can hold. */
  max: number;
  /** Estimated memory size of cached tiles in MB. */
  sizeMb: number;
  /** Maximum memory capacity in MB. */
  maxMb: number;
}

/**
 * Service for downloading, caching, and sampling elevations from Mapterhorn Terrarium DEM tiles.
 */
export class ElevationService {
  private readonly cache: LRU<ElevationTile>;
  private readonly inFlightDownloads = new Map<string, Promise<ElevationTile | null>>();
  private readonly concurrency: number;
  private readonly timeoutSec: number;
  private readonly zoomConstants: ZoomConstants;
  private readonly decoder: TileDecoder;

  /**
   * Initializes a new ElevationService instance.
   *
   * @param options - Configuration options specifying zoom, decoder, cache size/capacity, and optional concurrency/timeoutSec.
   */
  constructor(options: ElevationOptions) {
    let capacity: number;
    if (options.cacheCapacity != null) {
      capacity = options.cacheCapacity;
    } else if (options.cacheSizeMb != null) {
      capacity = Math.round((options.cacheSizeMb * 1000 * 1000) / BYTES_PER_TILE);
    } else {
      throw new Error('Either cacheCapacity or cacheSizeMb must be provided');
    }
    this.cache = lru<ElevationTile>(capacity);
    this.concurrency = options.concurrency ?? DOWNLOAD_CONCURRENCY_DEFAULT;
    this.timeoutSec = options.timeoutSec ?? TIMEOUT_SEC_DEFAULT;
    this.zoomConstants = createZoomConstants(options.zoom);
    this.decoder = options.decoder;
  }

  /**
   * Returns the underlying LRU cache instance.
   *
   * NOTE: This is intended only for tests (e.g., inspecting cache capacity,
   * verifying instance isolation, or injecting mock tile buffers without network calls).
   *
   * @returns The LRU cache instance holding decoded Int16Array elevation tiles.
   */
  getCache(): LRU<ElevationTile> {
    return this.cache;
  }

  /**
   * Returns current LRU cache statistics (entries count and memory size in MB).
   *
   * @returns Cache statistics including current and maximum entries and MB.
   */
  getCacheStats(): ElevationCacheStats {
    const size = this.cache.size;
    const max = this.cache.max;
    const sizeMb = Math.round((size * BYTES_PER_TILE) / 1e6);
    const maxMb = Math.round((max * BYTES_PER_TILE) / 1e6);
    return { size, max, sizeMb, maxMb };
  }

  /**
   * Fast Web Mercator projection without heap allocations.
   * Writes output into provided array or typed array: [tileX, tileY, pxX, pxY].
   *
   * @param lat - Latitude in degrees.
   * @param lon - Longitude in degrees.
   * @param out - Array or typed array written in-place with `[tileX, tileY, pxX, pxY]`.
   * @param constants - Zoom projection constants (defaults to the service's computed constants).
   */
  projectLatLonFast(
    lat: number,
    lon: number,
    out: [number, number, number, number],
    constants = this.zoomConstants,
  ): void {
    projectLatLonFast(lat, lon, out, constants);
  }

  /**
   * Downloads a single tile from Mapterhorn, decodes WebP via pluggable decoder, and caches the Int16Array buffer.
   * In-flight requests are deduplicated.
   *
   * @param url - The tile URL to download.
   * @returns `true` if the tile was decoded and cached, `false` on error.
   */
  private async fetchTile(url: string): Promise<boolean> {
    const cached = this.cache.get(url);
    if (cached !== undefined) {
      return cached != null;
    }

    const existingDownload = this.inFlightDownloads.get(url);
    if (existingDownload) {
      return (await existingDownload) != null;
    }

    const downloadPromise = (async () => {
      let tile: ElevationTile | null = null;
      try {
        const response = await fetchResponse(url, {
          retry: 3,
          timeoutS: 5,
          retryOnTimeout: true,
        });
        if (response.ok) {
          const buffer = await response.arrayBuffer();
          const decoded = await this.decoder(buffer);
          if (decoded != null && decoded.length === TILE_PIXELS) {
            tile = decoded;
          }
        }
      } catch {
        // Error fetching or decoding tile.
      }
      if (tile != null) {
        this.cache.set(url, tile);
      }
      return tile;
    })();

    this.inFlightDownloads.set(url, downloadPromise);
    try {
      return (await downloadPromise) != null;
    } finally {
      this.inFlightDownloads.delete(url);
    }
  }

  /**
   * Retrieves ground altitudes for parallel latitude and longitude coordinates.
   * High performance, zero allocations in the hot path.
   *
   * @param lat - Array-like collection of latitudes in degrees.
   * @param lon - Array-like collection of longitudes in degrees.
   * @param concurrency - Maximum number of simultaneous tile downloads.
   * @param timeoutSec - Timeout in seconds for tile downloads (defaults to service's timeoutSec).
   * @returns Object containing the altitude array (in meters) and whether any errors occurred.
   */
  async fetchCoordinatesAltitude(
    lat: ArrayLike<number>,
    lon: ArrayLike<number>,
    concurrency = this.concurrency,
    timeoutSec = this.timeoutSec,
  ): Promise<AltitudeResult> {
    const len = Math.min(lat.length, lon.length);
    if (len === 0) {
      return { altitudes: [], hasErrors: false };
    }

    const urls = getElevationUrlList(lat, lon, this.zoomConstants, 50);

    // Find uncached tiles that need downloading.
    const urlsToFetch: string[] = [];
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      if (this.cache.get(url) === undefined) {
        urlsToFetch.push(url);
      }
    }

    let hasErrors = false;

    // Fetch uncached tiles in parallel with optional timeout.
    if (urlsToFetch.length > 0) {
      const timeoutMs = timeoutSec != null && timeoutSec > 0 ? timeoutSec * 1000 : 0;
      const { isTimeout } = await parallelTasksWithTimeout(
        concurrency,
        urlsToFetch,
        async (url) => {
          if (!(await this.fetchTile(url))) {
            hasErrors = true;
          }
        },
        timeoutMs,
      );
      if (isTimeout) {
        hasErrors = true;
      }
    }

    // Pre-allocate altitudes array to avoid resizing.
    const altitudes = new Array<number>(len);
    const coords: [number, number, number, number] = [0, 0, 0, 0];

    let lastTileX = -1;
    let lastTileY = -1;
    let lastTile: ElevationTile | null = null;

    for (let i = 0; i < len; i++) {
      this.projectLatLonFast(lat[i], lon[i], coords);
      const tileX = coords[0];
      const tileY = coords[1];

      let tile: ElevationTile | null;
      if (tileX === lastTileX && tileY === lastTileY) {
        tile = lastTile;
      } else {
        lastTileX = tileX;
        lastTileY = tileY;
        const url = getElevationTileUrl(tileX, tileY, this.zoomConstants.zoom);
        tile = this.cache.get(url) ?? null;
        lastTile = tile;
      }

      if (tile != null) {
        altitudes[i] = getAltitudeFromTile(tile, coords[2], coords[3]);
      } else {
        altitudes[i] = NO_GROUND_ALTITUDE;
        hasErrors = true;
      }
    }

    return {
      altitudes,
      hasErrors,
    };
  }

  /**
   * Retrieves ground altitudes for an array of { lat, lon } point objects.
   *
   * @param points - Array of `{ lat, lon }` coordinate objects.
   * @param concurrency - Maximum number of simultaneous tile downloads.
   * @param timeoutSec - Timeout in seconds for tile downloads (defaults to service's timeoutSec).
   * @returns Object containing the altitude array (in meters) and whether any errors occurred.
   */
  async fetchPointsAltitude(
    points: Array<{ lat: number; lon: number }>,
    concurrency = this.concurrency,
    timeoutSec = this.timeoutSec,
  ): Promise<AltitudeResult> {
    const len = points.length;
    if (len === 0) {
      return { altitudes: [], hasErrors: false };
    }
    const lats = new Float64Array(len);
    const lons = new Float64Array(len);
    for (let i = 0; i < len; i++) {
      lats[i] = points[i].lat;
      lons[i] = points[i].lon;
    }
    return this.fetchCoordinatesAltitude(lats, lons, concurrency, timeoutSec);
  }

  /**
   * Returns ground altitudes for a track object or coordinate series.
   *
   * @param track - Object containing latitude and longitude arrays.
   * @param concurrency - Maximum number of simultaneous tile downloads.
   * @param timeoutSec - Timeout in seconds for tile downloads (defaults to service's timeoutSec).
   * @returns Object containing altitudes array (in meters) and error flag.
   */
  async fetchGroundAltitude(
    track: TrackCoordinates,
    concurrency = this.concurrency,
    timeoutSec = this.timeoutSec,
  ): Promise<AltitudeResult> {
    return this.fetchCoordinatesAltitude(track.lat, track.lon, concurrency, timeoutSec);
  }

  /**
   * Extracts tile URLs from a track object or coordinate series using this service's zoom level.
   *
   * NOTE: Only used for tests.
   *
   * @param track - Object containing latitude and longitude arrays.
   * @param maxNumUrls - Maximum number of URLs to return.
   * @returns Array of unique tile URLs required for the track fixes.
   */
  getUrlList(track: TrackCoordinates, maxNumUrls: number): string[] {
    return getElevationUrlList(track.lat, track.lon, this.zoomConstants, maxNumUrls);
  }
}

/**
 * Returns the URL of a Terrarium WebP tile from Mapterhorn.
 *
 * @param x - Tile X coordinate in Web Mercator projection.
 * @param y - Tile Y coordinate in Web Mercator projection.
 * @param zoom - Zoom level of the tile.
 * @returns Absolute URL to the Terrarium WebP tile on Mapterhorn.
 */
export function getElevationTileUrl(x: number, y: number, zoom: number): string {
  return `https://tiles.mapterhorn.com/${zoom}/${x}/${y}.webp`;
}

/**
 * Fast Web Mercator projection without heap allocations.
 * Writes output into provided array or typed array: [tileX, tileY, pxX, pxY].
 *
 * @param lat - Latitude in degrees.
 * @param lon - Longitude in degrees.
 * @param out - Array or typed array written in-place with `[tileX, tileY, pxX, pxY]`.
 * @param constants - Precomputed zoom projection constants.
 */
export function projectLatLonFast(
  lat: number,
  lon: number,
  out: [number, number, number, number],
  constants: ZoomConstants,
): void {
  let x = Math.round(constants.origin + lon * constants.pixelsPerLonDeg);
  const sin = Math.sin(lat * DEG_TO_RAD);
  const f = sin < -0.9999 ? -0.9999 : sin > 0.9999 ? 0.9999 : sin;
  let y = Math.round(constants.origin + 0.5 * Math.log((1 + f) / (1 - f)) * -constants.pixelsPerRad);
  const maxCoord = constants.worldSize - 1;
  if (x < 0) {
    x = 0;
  } else if (x > maxCoord) {
    x = maxCoord;
  }
  if (y < 0) {
    y = 0;
  } else if (y > maxCoord) {
    y = maxCoord;
  }

  out[0] = Math.floor(x / TILE_SIZE_PX);
  out[1] = Math.floor(y / TILE_SIZE_PX);
  out[2] = x % TILE_SIZE_PX;
  out[3] = y % TILE_SIZE_PX;
}

/**
 * Extracts unique Terrarium tile URLs needed for the given latitude and longitude series.
 * Optimized with spatial locality to skip duplicate string/Set operations for consecutive fixes.
 *
 * @param lat - Array-like collection of latitudes in degrees.
 * @param lon - Array-like collection of longitudes in degrees.
 * @param constants - Zoom projection constants including the zoom level.
 * @param maxNumUrls - Maximum number of URLs to return.
 * @returns Array of unique tile URLs required to cover the coordinates.
 */
export function getElevationUrlList(
  lat: ArrayLike<number>,
  lon: ArrayLike<number>,
  constants: ZoomConstants,
  maxNumUrls: number,
): string[] {
  const urls = new Set<string>();
  const len = Math.min(lat.length, lon.length);
  const coords: [number, number, number, number] = [0, 0, 0, 0];
  let lastTileX = -1;
  let lastTileY = -1;

  for (let i = 0; i < len; i++) {
    projectLatLonFast(lat[i], lon[i], coords, constants);
    const tileX = coords[0];
    const tileY = coords[1];
    if (tileX !== lastTileX || tileY !== lastTileY) {
      lastTileX = tileX;
      lastTileY = tileY;
      urls.add(getElevationTileUrl(tileX, tileY, constants.zoom));
      if (urls.size >= maxNumUrls) {
        break;
      }
    }
  }

  return Array.from(urls);
}

/**
 * Extracts tile URLs from a track object or coordinate series.
 *
 * @param track - Object containing latitude and longitude arrays.
 * @param constants - Zoom projection constants including the zoom level.
 * @param maxNumUrls - Maximum number of URLs to return.
 * @returns Array of unique tile URLs required for the track fixes.
 */
export function getUrlList(track: TrackCoordinates, constants: ZoomConstants, maxNumUrls: number): string[] {
  return getElevationUrlList(track.lat, track.lon, constants, maxNumUrls);
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Converts a decoded 512x512 Terrarium RGBA buffer into an Int16Array of integer elevations in meters.
 * Drops the unused alpha channel and clamps the theoretical +32768 boundary to 32767.
 *
 * @param rgba - Decoded 512x512 RGBA pixel buffer (262,144 * 4 bytes).
 * @returns Int16Array of 262,144 elevations in meters.
 */
export function rgbaToElevationTile(rgba: Uint8Array | Uint8ClampedArray): ElevationTile {
  const elevations = new Int16Array(TILE_PIXELS);
  if (IS_LITTLE_ENDIAN && (rgba.byteOffset & 3) === 0) {
    const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, TILE_PIXELS);
    for (let i = 0; i < TILE_PIXELS; i++) {
      const p = pixels[i];
      const alt = ((p & 0xff) << 8) + ((p >>> 8) & 0xff) + ((p >>> 23) & 1) - 32768;
      elevations[i] = alt > 32767 ? 32767 : alt;
    }
  } else {
    for (let i = 0, j = 0; j < TILE_PIXELS; i += 4, j++) {
      const alt = (rgba[i] << 8) + rgba[i + 1] + (rgba[i + 2] >> 7) - 32768;
      elevations[j] = alt > 32767 ? 32767 : alt;
    }
  }
  return elevations;
}

/**
 * Samples elevation in meters from a decoded 512x512 Int16Array elevation tile at in-tile pixel coordinates.
 *
 * @param tile - Decoded 512x512 Int16Array elevation tile.
 * @param pxX - Pixel X offset within the tile (0–511).
 * @param pxY - Pixel Y offset within the tile (0–511).
 * @returns Elevation in meters.
 */
export function getAltitudeFromTile(tile: ElevationTile, pxX: number, pxY: number): number {
  return tile[(pxY << 9) | pxX];
}
