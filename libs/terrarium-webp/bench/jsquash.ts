// Baseline (previous flyXC pipeline): @jsquash/webp decode + rgbaToElevationTile (the former flyXC JS conversion).

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import decode, { init } from '@jsquash/webp/decode.js';

const require = createRequire(import.meta.url);

export const JSQUASH_WASM_PATH = require.resolve('@jsquash/webp/codec/dec/webp_dec.wasm');
export const JSQUASH_JS_PATH = require.resolve('@jsquash/webp/codec/dec/webp_dec.js');

/**
 * Initializes @jsquash/webp from the local wasm file.
 *
 * @returns Resolves when the module is ready.
 */
export async function initJsquash(): Promise<void> {
  await init(new WebAssembly.Module(readFileSync(JSQUASH_WASM_PATH)));
  // `init` does not wait for the instantiation, the first decode does.
  await decode(new ArrayBuffer(0)).catch(() => undefined);
}

/**
 * Decodes a WebP with @jsquash/webp.
 *
 * @param bytes - WebP file content.
 * @returns The decoded image.
 * @throws {Error} When decoding fails.
 */
export function jsquashDecode(bytes: Uint8Array): Promise<ImageData> {
  // flyXC passed the ArrayBuffer from `fetch`, avoid an extra copy when possible.
  const exact = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
  return decode(
    (exact ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) as ArrayBuffer,
  );
}

const TILE_PIXELS = 512 * 512;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Converts a decoded 512x512 Terrarium RGBA buffer into an Int16Array of integer elevations in meters.
 *
 * Copy of the former flyXC `rgbaToElevationTile`.
 *
 * @param rgba - Decoded 512x512 RGBA pixel buffer.
 * @returns Int16Array of 262,144 elevations in meters.
 */
export function rgbaToElevationTile(rgba: Uint8Array | Uint8ClampedArray): Int16Array {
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
