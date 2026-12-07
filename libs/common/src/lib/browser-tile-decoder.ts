import { rgbaToElevationTile, TILE_SIZE_PX, type TileDecoder } from './altitude';

type CanvasContext2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function getReusableContext(): CanvasContext2D | null {
  let ctx: CanvasContext2D | null = null;
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(TILE_SIZE_PX, TILE_SIZE_PX);
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  } else if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = TILE_SIZE_PX;
    canvas.height = TILE_SIZE_PX;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (ctx) {
    // Overwrite destination pixels directly without clearing or alpha blending.
    ctx.globalCompositeOperation = 'copy';
  }
  return ctx;
}

/**
 * Creates a browser-native WebP TileDecoder using `createImageBitmap` + Canvas,
 * with an optional lazy fallback decoder (e.g. WASM) that is only loaded if native decoding
 * is unavailable or fails.
 *
 * @param loadFallbackDecoder - Optional lazy loader for a fallback TileDecoder.
 * @returns A TileDecoder function.
 */
export function createBrowserTileDecoder(loadFallbackDecoder?: () => Promise<TileDecoder>): TileDecoder {
  let ctx: CanvasContext2D | null | undefined;
  let fallbackPromise: Promise<TileDecoder> | null = null;

  const getFallbackDecoder = (): Promise<TileDecoder | null> => {
    if (!loadFallbackDecoder) {
      return Promise.resolve(null);
    }
    if (!fallbackPromise) {
      fallbackPromise = loadFallbackDecoder().catch((err) => {
        fallbackPromise = null;
        throw err;
      });
    }
    return fallbackPromise.catch(() => null);
  };

  return async (buffer: ArrayBuffer) => {
    if (typeof createImageBitmap === 'function') {
      if (ctx === undefined) {
        ctx = getReusableContext();
      }
      if (ctx) {
        let bitmap: ImageBitmap | null = null;
        try {
          const blob = new Blob([buffer], { type: 'image/webp' });
          bitmap = await createImageBitmap(blob, {
            colorSpaceConversion: 'none',
            premultiplyAlpha: 'none',
          });
          if (bitmap.width !== TILE_SIZE_PX || bitmap.height !== TILE_SIZE_PX) {
            return null;
          }
          ctx.drawImage(bitmap, 0, 0);
          const imageData = ctx.getImageData(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
          return rgbaToElevationTile(imageData.data);
        } catch {
          // Native decode failed; fall through to optional lazy fallback.
        } finally {
          bitmap?.close();
        }
      }
    }

    const fallback = await getFallbackDecoder();
    return fallback ? fallback(buffer) : null;
  };
}
