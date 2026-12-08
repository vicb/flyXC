import {
  createBrowserTileDecoder,
  ElevationService,
  isGroundAltitudeValid,
  type LatLon,
  type LatLonAlt,
  rgbaToElevationTile,
  TILE_PIXELS,
  TILE_SIZE_PX,
  type TileDecoder,
} from '@flyxc/common';

let elevationService: ElevationService | undefined;

async function loadWasmFallbackDecoder(): Promise<TileDecoder> {
  const [{ default: decode, init }, { default: wasmUrl }] = await Promise.all([
    import('@jsquash/webp/decode.js'),
    import('@jsquash/webp/codec/dec/webp_dec.wasm?url'),
  ]);
  await init({ locateFile: () => wasmUrl });
  return async (buffer: ArrayBuffer) => {
    try {
      const img = await decode(buffer);
      if (img.width === TILE_SIZE_PX && img.height === TILE_SIZE_PX && img.data.length === TILE_PIXELS * 4) {
        return rgbaToElevationTile(img.data);
      }
    } catch {
      // Decoding failed.
    }
    return null;
  };
}

function getElevationService(): ElevationService {
  elevationService ??= new ElevationService({
    cacheCapacity: 50,
    zoom: 9,
    decoder: createBrowserTileDecoder(loadWasmFallbackDecoder),
  });
  return elevationService;
}

/**
 * Adds the ground elevation (in meters) to the list of points using Mapterhorn Terrarium WebP tiles.
 * Falls back to 0 for points whose elevation cannot be retrieved.
 */
export async function addAltitude<T extends LatLon>(points: T[]): Promise<(T & Pick<LatLonAlt, 'alt'>)[]> {
  if (points.length === 0) {
    return [];
  }

  try {
    const { altitudes } = await getElevationService().fetchPointsAltitude(points);
    return points.map((p, i) => ({
      ...p,
      alt: isGroundAltitudeValid(altitudes[i]) ? Math.round(altitudes[i]) : 0,
    }));
  } catch {
    return points.map((p) => ({ ...p, alt: 0 }));
  }
}
