import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { rgbaToElevationTile, TILE_PIXELS, TILE_SIZE_PX, type TileDecoder } from '@flyxc/common';
import decode, { init } from '@jsquash/webp/decode.js';

const require = createRequire(import.meta.url);

let initPromise: Promise<void> | null = null;

function ensureInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const wasmPath = require.resolve('@jsquash/webp/codec/dec/webp_dec.wasm');
      const wasmModule = new WebAssembly.Module(readFileSync(wasmPath));
      await init(wasmModule);
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

/**
 * Tile decoder for Node.js using @jsquash/webp (libwebp WASM).
 * Decodes a 512x512 WebP ArrayBuffer into an Int16Array of elevations in meters.
 *
 * @param buffer - Raw WebP file buffer.
 * @returns Decoded Int16Array elevation tile (262,144 elements) or null if decoding fails.
 */
export const nodeTileDecoder: TileDecoder = async (buffer: ArrayBuffer) => {
  try {
    await ensureInitialized();
    const img = await decode(buffer);
    if (img.width === TILE_SIZE_PX && img.height === TILE_SIZE_PX && img.data.length === TILE_PIXELS * 4) {
      return rgbaToElevationTile(img.data);
    }
  } catch {
    // Decoding failed.
  }
  return null;
};
