// README example: a tile cache that recycles the evicted tiles (no new elevation array in steady state).

import { createDecoder } from '@flyxc/terrarium-webp';

const TILE_PIXELS = 512 * 512;
const decoder = await createDecoder();

/**
 * Least recently used cache of decoded tiles.
 *
 * The arrays of evicted tiles are reused to decode the next tiles.
 */
export class TileCache {
  readonly #tiles = new Map<string, Int16Array>();
  readonly #pool: Int16Array[] = [];
  readonly #capacity: number;

  /**
   * Creates an empty cache.
   *
   * @param capacity - Maximum number of tiles (512 KiB each).
   * @throws {RangeError} When the capacity is not a positive integer.
   */
  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`The capacity must be a positive integer, got ${capacity}`);
    }
    this.#capacity = capacity;
  }

  /**
   * Returns a tile.
   *
   * @param key - Tile key.
   * @returns The elevations, or undefined when the tile is not cached.
   */
  get(key: string): Int16Array | undefined {
    const tile = this.#tiles.get(key);
    if (tile) {
      // Move to the most recently used position.
      this.#tiles.delete(key);
      this.#tiles.set(key, tile);
    }
    return tile;
  }

  /**
   * Decodes and caches a tile.
   *
   * @param key - Tile key.
   * @param webp - WebP file content.
   * @returns The elevations, or undefined when the tile can not be decoded.
   */
  add(key: string, webp: ArrayBuffer): Int16Array | undefined {
    if (this.#tiles.has(key)) {
      return this.get(key);
    }
    const target = this.#pool.pop() ?? new Int16Array(TILE_PIXELS);
    if (decoder.decodeTerrariumInto(webp, target, { width: 512, height: 512 }) == null) {
      this.#pool.push(target);
      return undefined;
    }
    this.#tiles.set(key, target);
    if (this.#tiles.size > this.#capacity) {
      const [oldestKey, oldest] = this.#tiles.entries().next().value!;
      this.#tiles.delete(oldestKey);
      this.#pool.push(oldest);
    }
    return target;
  }
}
