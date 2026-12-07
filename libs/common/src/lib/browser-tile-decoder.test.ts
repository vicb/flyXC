import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TILE_PIXELS, TILE_SIZE_PX } from './altitude';
import { createBrowserTileDecoder } from './browser-tile-decoder';

describe('createBrowserTileDecoder', () => {
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const originalOffscreenCanvas = globalThis.OffscreenCanvas;

  afterEach(() => {
    globalThis.createImageBitmap = originalCreateImageBitmap;
    globalThis.OffscreenCanvas = originalOffscreenCanvas;
    vi.restoreAllMocks();
  });

  function setupNativeMocks(width: number, height: number, r = 131, g = 232, b = 0) {
    const close = vi.fn();
    const bitmapPixels = new Uint8ClampedArray(TILE_PIXELS * 4);
    for (let i = 0; i < bitmapPixels.length; i += 4) {
      bitmapPixels[i] = r;
      bitmapPixels[i + 1] = g;
      bitmapPixels[i + 2] = b;
      bitmapPixels[i + 3] = 255;
    }
    const bitmap = { width, height, close, _pixels: bitmapPixels };
    const createImageBitmapMock = vi.fn().mockResolvedValue(bitmap);
    globalThis.createImageBitmap = createImageBitmapMock as unknown as typeof createImageBitmap;

    const canvasRgba = new Uint8ClampedArray(TILE_PIXELS * 4);
    const drawImage = vi.fn((img: typeof bitmap) => {
      canvasRgba.set(img._pixels);
    });
    const getImageData = vi.fn(() => ({ data: canvasRgba }));
    const mockCtx = { globalCompositeOperation: 'source-over', drawImage, getImageData };
    const getContext = vi.fn(() => mockCtx);

    globalThis.OffscreenCanvas = vi.fn().mockImplementation(function () {
      return { getContext };
    }) as unknown as typeof OffscreenCanvas;

    return { bitmap, close, createImageBitmapMock, getContext, mockCtx, getImageData, drawImage };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('decodes natively using createImageBitmap with colorSpaceConversion=none and does not call fallback', async () => {
    const { bitmap, close, createImageBitmapMock, drawImage, getContext, mockCtx } = setupNativeMocks(
      TILE_SIZE_PX,
      TILE_SIZE_PX,
      131,
      232,
      0,
    );
    const loadFallback = vi.fn();

    const decoder = createBrowserTileDecoder(loadFallback);
    const result = await decoder(new ArrayBuffer(16));

    expect(result).toBeInstanceOf(Int16Array);
    expect(result?.length).toBe(TILE_PIXELS);
    expect(result?.[0]).toBe(1000);
    expect(createImageBitmapMock).toHaveBeenCalledWith(expect.any(Blob), {
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    });
    expect(getContext).toHaveBeenCalledWith('2d', { willReadFrequently: true });
    expect(mockCtx.globalCompositeOperation).toBe('copy');
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0);
    expect(close).toHaveBeenCalledTimes(1);
    expect(loadFallback).not.toHaveBeenCalled();
  });

  it('returns null on dimension mismatch without calling fallback', async () => {
    const { close } = setupNativeMocks(256, 256);
    const loadFallback = vi.fn();

    const decoder = createBrowserTileDecoder(loadFallback);
    const result = await decoder(new ArrayBuffer(16));

    expect(result).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
    expect(loadFallback).not.toHaveBeenCalled();
  });

  it('lazily loads and caches fallback decoder when native decode throws', async () => {
    const createImageBitmapMock = vi.fn().mockRejectedValue(new Error('Unsupported WebP'));
    globalThis.createImageBitmap = createImageBitmapMock as unknown as typeof createImageBitmap;
    globalThis.OffscreenCanvas = vi.fn().mockImplementation(function () {
      return {
        getContext: () => ({ globalCompositeOperation: 'source-over', drawImage: vi.fn(), getImageData: vi.fn() }),
      };
    }) as unknown as typeof OffscreenCanvas;

    const fallbackTile = new Int16Array(TILE_PIXELS).fill(1234);
    const fallbackFn = vi.fn().mockResolvedValue(fallbackTile);
    const loadFallback = vi.fn().mockResolvedValue(fallbackFn);

    const decoder = createBrowserTileDecoder(loadFallback);

    const res1 = await decoder(new ArrayBuffer(8));
    const res2 = await decoder(new ArrayBuffer(8));

    expect(res1).toBe(fallbackTile);
    expect(res2).toBe(fallbackTile);
    expect(loadFallback).toHaveBeenCalledTimes(1);
    expect(fallbackFn).toHaveBeenCalledTimes(2);
  });

  it('returns null when native decode is unavailable and no fallback is provided', async () => {
    globalThis.createImageBitmap = undefined as unknown as typeof createImageBitmap;

    const decoder = createBrowserTileDecoder();
    expect(await decoder(new ArrayBuffer(8))).toBeNull();
  });
});
