import {
  ElevationService,
  isGroundAltitudeValid,
  type LatLon,
  type LatLonAlt,
  TILE_SIZE_PX,
  type TileDecoder,
} from '@flyxc/common';
import type { TerrariumDecoder } from '@flyxc/terrarium-webp';

const TILE_SIZE = { width: TILE_SIZE_PX, height: TILE_SIZE_PX };
// Maximum time to load the wasm decoder: `fetch` has no timeout and a stalled download would block `addAltitude`.
const DECODER_TIMEOUT_MS = 10_000;

let elevationService: ElevationService | undefined;
let decoderPromise: Promise<TerrariumDecoder> | undefined;

/**
 * Decodes a tile with the @flyxc/terrarium-webp wasm decoder, loaded on the first call.
 *
 * @param buffer - Raw WebP file buffer.
 * @returns Decoded Int16Array elevation tile or null if decoding fails or the tile is not 512x512.
 * @throws {Error} When the wasm module can not be loaded in time (it is loaded again on the next call).
 */
const tileDecoder: TileDecoder = async (buffer: ArrayBuffer) => {
  decoderPromise ??= Promise.race([
    import('@flyxc/terrarium-webp').then(({ createDecoder }) => createDecoder()),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Timeout loading the wasm decoder')), DECODER_TIMEOUT_MS),
    ),
  ]).catch((error) => {
    decoderPromise = undefined;
    throw error;
  });
  return (await decoderPromise).decodeTerrarium(buffer, TILE_SIZE)?.elevations ?? null;
};

function getElevationService(): ElevationService {
  elevationService ??= new ElevationService({ cacheCapacity: 50, zoom: 9, decoder: tileDecoder });
  return elevationService;
}

/**
 * Adds the ground elevation (in meters) to the list of points using Mapterhorn Terrarium WebP tiles.
 * Falls back to 0 for points whose elevation cannot be retrieved.
 */
export async function addAltitude(points: LatLon[]): Promise<LatLonAlt[]> {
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
