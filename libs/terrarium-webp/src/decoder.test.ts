import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import encode, { init as initEncoder } from '@jsquash/webp/encode.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadFixtures } from '../bench/fixtures.ts';
import { initJsquash, jsquashDecode, rgbaToElevationTile } from '../bench/jsquash.ts';
import { TerrariumDecoder } from './decoder.js';
import { createDecoder, createDecoderSync } from './node.js';
import { WASM_BASE64 } from './wasm-inline.js';

const require = createRequire(import.meta.url);
const fixtures = loadFixtures();

beforeAll(async () => {
  await initJsquash();
  const encWasmPath = require.resolve('@jsquash/webp/codec/enc/webp_enc.wasm');
  // The typings only declare the options overload.
  await (initEncoder as unknown as (module: WebAssembly.Module) => Promise<unknown>)(
    new WebAssembly.Module(readFileSync(encWasmPath)),
  );
});

/**
 * Encodes an image to a lossless WebP (exact RGB values are preserved).
 *
 * @param image - Image to encode.
 * @returns The WebP file content.
 */
function encodeLossless(image: ImageData): Promise<ArrayBuffer> {
  return encode(image, { lossless: 1, quality: 100, exact: 1 });
}

describe('TerrariumDecoder', () => {
  const decoder = createDecoderSync();

  it('reports the libwebp version', () => {
    expect(decoder.libwebpVersion).toBe('1.6.0');
  });

  it.each(fixtures)('decodes Terrarium identical to @jsquash/webp + rgbaToElevationTile ($name)', async ({ bytes }) => {
    const expected = rgbaToElevationTile((await jsquashDecode(bytes)).data);
    const actual = decoder.decodeTerrarium(bytes);
    expect(actual).not.toBeNull();
    expect(actual!.width).toBe(512);
    expect(actual!.height).toBe(512);
    expect(Buffer.from(actual!.elevations.buffer).equals(Buffer.from(expected.buffer))).toBe(true);
  });

  it('only decodes images with the expected size', () => {
    const { bytes } = fixtures[0];
    expect(decoder.decodeTerrarium(bytes, { width: 512, height: 512 })).toMatchObject({ width: 512, height: 512 });
    expect(decoder.decodeTerrarium(bytes, { width: 512 })).not.toBeNull();
    expect(decoder.decodeTerrarium(bytes, { width: 256, height: 512 })).toBeNull();
    expect(decoder.decodeTerrariumView(bytes, { height: 256 })).toBeNull();
    const target = new Int16Array(512 * 512).fill(1);
    expect(decoder.decodeTerrariumInto(bytes, target, { width: 256, height: 256 })).toBeNull();
    expect(target.every((e) => e === 1)).toBe(true);
    expect(decoder.decodeTerrariumInto(bytes, target, { width: 512, height: 512 })).toEqual({
      width: 512,
      height: 512,
    });
  });

  it('decodes into a caller provided array', () => {
    const target = new Int16Array(512 * 512);
    expect(decoder.decodeTerrariumInto(fixtures[0].bytes, target)).toEqual({ width: 512, height: 512 });
    expect(target).toEqual(decoder.decodeTerrarium(fixtures[0].bytes)!.elevations);
    expect(decoder.decodeTerrariumInto(fixtures[0].bytes, new Int16Array(10))).toBeNull();
  });

  it('accepts ArrayBuffer and sub-array inputs', () => {
    const { bytes } = fixtures[0];
    const padded = new Uint8Array(bytes.byteLength + 3);
    padded.set(bytes, 3);
    const expected = decoder.decodeTerrarium(bytes)!.elevations;
    expect(decoder.decodeTerrarium(padded.subarray(3))!.elevations).toEqual(expected);
    expect(decoder.decodeTerrarium(bytes.buffer as ArrayBuffer)!.elevations).toEqual(expected);
  });

  it('rounds with the blue channel and clamps +32768 to 32767 (SIMD body and scalar tail)', async () => {
    // 13x7 = 91 pixels: 11 SIMD iterations of 8 pixels + 3 scalar pixels.
    const width = 13;
    const height = 7;
    const special = [
      [255, 255, 128, 32767],
      [255, 255, 127, 32767],
      [255, 254, 128, 32767],
      [0, 0, 0, -32768],
      [128, 0, 127, 0],
      [128, 0, 128, 1],
      [127, 255, 255, 0],
    ];
    const rgba = new Uint8ClampedArray(width * height * 4);
    const expected: number[] = [];
    for (let i = 0; i < width * height; i++) {
      const [r, g, b, e] = special[i % special.length];
      rgba.set([r, g, b, 255], i * 4);
      expected.push(e);
    }
    const webp = new Uint8Array(await encodeLossless({ data: rgba, width, height, colorSpace: 'srgb' } as ImageData));
    const actual = decoder.decodeTerrarium(webp);
    expect(actual).toMatchObject({ width, height });
    expect(Array.from(actual!.elevations)).toEqual(expected);
  });

  it('grows the memory for images bigger than the initial memory', async () => {
    const width = 1024;
    const height = 1000;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const expected = new Int16Array(width * height);
    for (let i = 0; i < width * height; i++) {
      const [r, g, b] = [(i >> 10) & 0xff, i & 0xff, (i * 37) & 0xff];
      rgba.set([r, g, b, 255], i * 4);
      expected[i] = Math.min(32767, r * 256 + g + (b >> 7) - 32768);
    }
    const webp = new Uint8Array(
      await encode({ data: rgba, width, height, colorSpace: 'srgb' } as ImageData, {
        lossless: 1,
        exact: 1,
        method: 0,
      }),
    );
    const bigDecoder = createDecoderSync();
    const initialSize = bigDecoder.memorySize;
    const tile = bigDecoder.decodeTerrarium(webp);
    expect(bigDecoder.memorySize).toBeGreaterThan(initialSize);
    expect(tile).toMatchObject({ width, height });
    expect(tile!.elevations).toEqual(expected);
  });

  it('rejects lossy images', async () => {
    const width = 64;
    const height = 48;
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    const webp = new Uint8Array(
      await encode({ data: rgba, width, height, colorSpace: 'srgb' } as ImageData, { quality: 80 }),
    );
    expect(decoder.decodeTerrarium(webp)).toBeNull();
  });

  it('rejects lossy images before allocating the output buffer', () => {
    // RIFF + 'VP8 ' chunk with a key frame header declaring a 8192x8192 lossy image.
    const vp8 = [0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x00, 0x20, 0x00, 0x20];
    const webp = new Uint8Array([
      ...new TextEncoder().encode('RIFF'),
      ...[4 + 8 + vp8.length, 0, 0, 0],
      ...new TextEncoder().encode('WEBPVP8 '),
      ...[vp8.length, 0, 0, 0],
      ...vp8,
    ]);
    const lossyDecoder = createDecoderSync();
    const size = lossyDecoder.memorySize;
    expect(lossyDecoder.decodeTerrarium(webp)).toBeNull();
    expect(lossyDecoder.memorySize).toBe(size);
  });

  it('can not be used once disposed', () => {
    const disposed = createDecoderSync();
    expect(disposed.decodeTerrarium(fixtures[0].bytes)).not.toBeNull();
    disposed.dispose();
    disposed.dispose();
    expect(() => disposed.decodeTerrarium(fixtures[0].bytes)).toThrow('disposed');
    expect(() => disposed.libwebpVersion).toThrow('disposed');
  });

  it('returns null for invalid input', () => {
    expect(decoder.decodeTerrarium(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(decoder.decodeTerrarium(new Uint8Array(100))).toBeNull();
    expect(decoder.decodeTerrarium(fixtures[0].bytes.subarray(0, 1000))).toBeNull();
  });

  it('does not grow the memory in steady state', () => {
    for (const { bytes } of fixtures) {
      decoder.decodeTerrariumView(bytes);
    }
    const size = decoder.memorySize;
    for (let i = 0; i < 20; i++) {
      for (const { bytes } of fixtures) {
        decoder.decodeTerrariumView(bytes);
      }
    }
    expect(decoder.memorySize).toBe(size);
  });
});

describe('createDecoder', () => {
  const wasm = readFileSync(join(import.meta.dirname, '../wasm/webp.wasm'));

  it('inlines the wasm module (run scripts/inline-wasm.ts when this fails)', () => {
    expect(Buffer.from(WASM_BASE64, 'base64').equals(wasm)).toBe(true);
  });

  it('creates a decoder asynchronously', async () => {
    const decoder = await createDecoder();
    expect(decoder.decodeTerrarium(fixtures[0].bytes)).toMatchObject({ width: 512, height: 512 });
  });

  it.each(['application/wasm', 'application/octet-stream', 'application/wasm; charset=utf-8'])(
    'creates a decoder from a %s response',
    async (type) => {
      const decoder = await TerrariumDecoder.create(new Response(wasm, { headers: { 'content-type': type } }));
      expect(decoder.decodeTerrarium(fixtures[0].bytes)).toMatchObject({ width: 512, height: 512 });
    },
  );

  it('rejects responses that are not ok', async () => {
    await expect(TerrariumDecoder.create(new Response('Not found', { status: 404 }))).rejects.toThrow('404');
  });
});
