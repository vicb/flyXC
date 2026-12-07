import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { ElevationService, getAltitudeFromTile, TILE_PIXELS, TILE_SIZE_PX } from '@flyxc/common';
import encode, { init as initEncoder } from '@jsquash/webp/encode.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { nodeTileDecoder } from './webp-decoder';

const require = createRequire(import.meta.url);

async function encodeLosslessWebp(
  width: number,
  height: number,
  data: Uint8ClampedArray<ArrayBuffer>,
): Promise<ArrayBuffer> {
  return encode({ data, width, height, colorSpace: 'srgb' }, { lossless: 1, quality: 100 });
}

describe('nodeTileDecoder in common-node', () => {
  beforeAll(async () => {
    const encWasmPath = require.resolve('@jsquash/webp/codec/enc/webp_enc.wasm');
    const encWasmModule = new WebAssembly.Module(readFileSync(encWasmPath));
    await initEncoder(encWasmModule);
  });

  it('decodes a valid 512x512 lossless WebP buffer into Int16Array elevations', async () => {
    const raw = new Uint8ClampedArray(TILE_PIXELS * 4);
    // Pixel (0, 0): 1000m -> 1000 + 32768 = 33768 (R: 131, G: 232, B: 0)
    raw[0] = 131;
    raw[1] = 232;
    raw[2] = 0;
    raw[3] = 255;

    // Pixel (10, 20): 4780m -> 4780 + 32768 = 37548 (R: 146, G: 172, B: 0)
    const offset = (20 * TILE_SIZE_PX + 10) * 4;
    raw[offset] = 146;
    raw[offset + 1] = 172;
    raw[offset + 2] = 0;
    raw[offset + 3] = 255;

    const encoded = await encodeLosslessWebp(TILE_SIZE_PX, TILE_SIZE_PX, raw);
    const decoded = await nodeTileDecoder(encoded);

    expect(decoded).toBeInstanceOf(Int16Array);
    expect(decoded?.length).toBe(TILE_PIXELS);
    expect(getAltitudeFromTile(decoded!, 0, 0)).toBe(1000);
    expect(getAltitudeFromTile(decoded!, 10, 20)).toBe(4780);
  });

  it('returns null when given an invalid / corrupted buffer', async () => {
    const corrupted = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(await nodeTileDecoder(corrupted.buffer)).toBeNull();
  });

  it('returns null when image dimensions are not 512x512', async () => {
    const raw = new Uint8ClampedArray(10 * 10 * 4);
    const encoded = await encodeLosslessWebp(10, 10, raw);
    expect(await nodeTileDecoder(encoded)).toBeNull();
  });

  it('handles concurrent cold-start decodes safely', async () => {
    vi.resetModules();
    const { nodeTileDecoder: freshDecoder } = await import('./webp-decoder');

    const raw = new Uint8ClampedArray(TILE_PIXELS * 4);
    raw[0] = 128;
    raw[3] = 255;
    const encoded = await encodeLosslessWebp(TILE_SIZE_PX, TILE_SIZE_PX, raw);

    const results = await Promise.all([freshDecoder(encoded), freshDecoder(encoded), freshDecoder(encoded)]);
    for (const res of results) {
      expect(res).toBeInstanceOf(Int16Array);
      expect(res?.[0]).toBe(0);
    }
  });

  it('integrates successfully with ElevationService', async () => {
    const service = new ElevationService({ cacheCapacity: 10, zoom: 9, decoder: nodeTileDecoder });

    const raw = new Uint8ClampedArray(TILE_PIXELS * 4);
    // Fill all pixels with 1000m: R: 131, G: 232, B: 0
    for (let i = 0; i < TILE_PIXELS; i++) {
      raw[i * 4] = 131;
      raw[i * 4 + 1] = 232;
      raw[i * 4 + 2] = 0;
      raw[i * 4 + 3] = 255;
    }
    const webp = await encodeLosslessWebp(TILE_SIZE_PX, TILE_SIZE_PX, raw);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(webp, {
        status: 200,
        headers: { 'Content-Type': 'image/webp' },
      }),
    );

    const result = await service.fetchCoordinatesAltitude([45.83], [6.86]);
    expect(result.hasErrors).toBe(false);
    expect(result.altitudes[0]).toBe(1000);

    fetchSpy.mockRestore();
  });
});
