// README example: elevation at a location, from Mapterhorn tiles.

import { createDecoder } from '@flyxc/terrarium-webp';

const TILE_SIZE = 512;

/**
 * Projects a location to a Web Mercator tile and a pixel in this tile.
 *
 * @param lon - Longitude in degrees.
 * @param lat - Latitude in degrees.
 * @param zoom - Zoom level.
 * @returns The tile coordinates and the pixel in the tile.
 */
export function lonLatToTilePixel(lon: number, lat: number, zoom: number) {
  const worldSize = TILE_SIZE * 2 ** zoom;
  const sin = Math.min(Math.max(Math.sin((lat * Math.PI) / 180), -0.9999), 0.9999);
  const x = Math.min(Math.max(((lon + 180) / 360) * worldSize, 0), worldSize - 1);
  const y = Math.min(Math.max((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * worldSize, 0), worldSize - 1);
  return {
    x: Math.floor(x / TILE_SIZE),
    y: Math.floor(y / TILE_SIZE),
    px: Math.floor(x % TILE_SIZE),
    py: Math.floor(y % TILE_SIZE),
  };
}

const decoder = await createDecoder();

/**
 * Returns the elevation at a location.
 *
 * @param lon - Longitude in degrees.
 * @param lat - Latitude in degrees.
 * @param zoom - Zoom level (z12 is ~19 m/pixel at the equator).
 * @returns The elevation in meters, or undefined when the tile is not available.
 */
export async function getElevation(lon: number, lat: number, zoom = 12): Promise<number | undefined> {
  const { x, y, px, py } = lonLatToTilePixel(lon, lat, zoom);
  const response = await fetch(`https://tiles.mapterhorn.com/${zoom}/${x}/${y}.webp`);
  if (!response.ok) {
    return undefined;
  }
  const tile = decoder.decodeTerrarium(await response.arrayBuffer(), { width: TILE_SIZE, height: TILE_SIZE });
  return tile?.elevations[py * tile.width + px];
}

console.log(await getElevation(6.8652, 45.8326)); // Mont Blanc, ~4800 m
