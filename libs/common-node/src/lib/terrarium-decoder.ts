import { TILE_SIZE_PX, type TileDecoder } from '@flyxc/common';
import { createDecoderSync, type TerrariumDecoder } from '@flyxc/terrarium-webp/node';

const TILE_SIZE = { width: TILE_SIZE_PX, height: TILE_SIZE_PX };

let decoder: TerrariumDecoder | undefined;

/**
 * Tile decoder for Node.js using @flyxc/terrarium-webp (libwebp wasm).
 *
 * Decodes a 512x512 Terrarium WebP tile into an Int16Array of elevations in meters. The wasm decoder is created on
 * the first call and decoding is synchronous.
 *
 * @param buffer - Raw WebP file buffer.
 * @returns Decoded Int16Array elevation tile (262,144 elements) or null if decoding fails or the tile is not 512x512.
 * @throws {WebAssembly.CompileError} When WebAssembly SIMD is not supported.
 */
export const nodeTileDecoder: TileDecoder = (buffer: ArrayBuffer) => {
  decoder ??= createDecoderSync();
  return decoder.decodeTerrarium(buffer, TILE_SIZE)?.elevations ?? null;
};
