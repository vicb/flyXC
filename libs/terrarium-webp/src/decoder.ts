/**
 * Raw exports of the webp wasm module (see src/c/webp_wasm.c).
 */
interface WebpExports {
  memory: WebAssembly.Memory;
  /** Runs the C static constructors (standalone wasm without entry point). */
  _initialize(): void;
  webp_malloc(size: number): number;
  webp_free(ptr: number): void;
  webp_version(): number;
  webp_get_info(data: number, size: number): number;
  webp_decode_terrarium(data: number, size: number, buffer: number, bufferSize: number): number;
}

// The only import of the standalone module: memory views are re-created on every call so nothing to do.
const IMPORTS: WebAssembly.Imports = { env: { emscripten_notify_memory_growth: () => undefined } };

/**
 * Sources accepted to instantiate the wasm module.
 */
export type WasmSource = WebAssembly.Module | BufferSource | Response | PromiseLike<Response>;

/**
 * Size of a decoded tile.
 */
export interface TileSize {
  width: number;
  height: number;
}

/**
 * Decoded Terrarium tile.
 */
export interface TerrariumTile extends TileSize {
  /** Elevations in meters, row major. */
  elevations: Int16Array;
}

/**
 * Decoding options.
 */
export interface DecodeOptions {
  /** Expected width in pixels, images with a different width are not decoded. */
  width?: number;
  /** Expected height in pixels, images with a different height are not decoded. */
  height?: number;
}

/**
 * A growable buffer allocated in the wasm linear memory.
 */
interface WasmBuffer {
  ptr: number;
  size: number;
}

/**
 * Decodes lossless Terrarium WebP tiles with a custom libwebp wasm build.
 *
 * elevation = R * 256 + G + B / 256 - 32768, rounded to the nearest integer and clamped to [-32768, 32767].
 *
 * The decoder keeps an input and an output buffer in the wasm memory and reuses them across calls so that
 * decoding does not allocate wasm memory in steady state. Every method is synchronous.
 *
 * Each decoder owns a wasm instance and its memory (2.75 MiB for 512x512 tiles). Keep one decoder for the lifetime
 * of the app and call `dispose()` when it is no longer needed.
 */
export class TerrariumDecoder {
  #exports: WebpExports | undefined;
  readonly #input: WasmBuffer = { ptr: 0, size: 0 };
  readonly #output: WasmBuffer = { ptr: 0, size: 0 };

  private constructor(instance: WebAssembly.Instance) {
    this.#exports = instance.exports as unknown as WebpExports;
    this.#exports._initialize();
  }

  /**
   * Instantiates a decoder.
   *
   * @param source - Compiled module, wasm bytes or a (promise of a) `fetch` Response for the `.wasm` file.
   * @returns The decoder.
   * @throws {Error} When the response is not ok.
   * @throws {WebAssembly.CompileError} When the module is invalid or WebAssembly SIMD is not supported.
   */
  static async create(source: WasmSource): Promise<TerrariumDecoder> {
    const resolved = await source;
    let module: WebAssembly.Module;
    if (resolved instanceof WebAssembly.Module) {
      module = resolved;
    } else if (resolved instanceof Response) {
      module = await compileResponse(resolved);
    } else {
      module = await WebAssembly.compile(resolved as BufferSource);
    }
    return new TerrariumDecoder(await WebAssembly.instantiate(module, IMPORTS));
  }

  /**
   * Synchronously instantiates a decoder from a compiled module.
   *
   * Browsers may restrict synchronous instantiation on the main thread, prefer `create` there.
   *
   * @param module - Compiled module.
   * @returns The decoder.
   */
  static fromModule(module: WebAssembly.Module): TerrariumDecoder {
    return new TerrariumDecoder(new WebAssembly.Instance(module, IMPORTS));
  }

  /**
   * libwebp version (e.g. "1.6.0").
   *
   * @throws {Error} When the decoder has been disposed.
   */
  get libwebpVersion(): string {
    const v = this.#wasm.webp_version();
    return `${v >>> 16}.${(v >>> 8) & 0xff}.${v & 0xff}`;
  }

  /**
   * Current size of the wasm linear memory in bytes.
   *
   * @internal
   */
  get memorySize(): number {
    return this.#wasm.memory.buffer.byteLength;
  }

  /**
   * Decodes a tile.
   *
   * @param data - WebP file content.
   * @param options - Expected size of the image.
   * @returns The tile (`elevations` is owned by the caller), or null when decoding fails.
   * @throws {Error} When the decoder has been disposed.
   */
  decodeTerrarium(data: ArrayBuffer | ArrayBufferView, options?: DecodeOptions): TerrariumTile | null {
    const tile = this.decodeTerrariumView(data, options);
    return tile && { ...tile, elevations: tile.elevations.slice() };
  }

  /**
   * Decodes a tile into a caller provided array.
   *
   * @param data - WebP file content.
   * @param target - Array receiving the elevations, must hold at least `width * height` elements.
   * @param options - Expected size of the image.
   * @returns The tile size, or null when decoding fails or `target` is too small (the tile is not decoded then).
   * @throws {Error} When the decoder has been disposed.
   */
  decodeTerrariumInto(
    data: ArrayBuffer | ArrayBufferView,
    target: Int16Array,
    options?: DecodeOptions,
  ): TileSize | null {
    const tile = this.#decode(data, target.length, options);
    if (tile == null) {
      return null;
    }
    target.set(tile.elevations);
    return { width: tile.width, height: tile.height };
  }

  /**
   * Decodes a tile without copying the elevations out of the wasm memory.
   *
   * @param data - WebP file content.
   * @param options - Expected size of the image.
   * @returns The tile, or null when decoding fails.
   *   `elevations` is a view over the wasm memory that is only valid until the next call on this decoder.
   * @throws {Error} When the decoder has been disposed.
   */
  decodeTerrariumView(data: ArrayBuffer | ArrayBufferView, options?: DecodeOptions): TerrariumTile | null {
    return this.#decode(data, Infinity, options);
  }

  /**
   * Releases the wasm instance and its memory.
   *
   * The decoder can not be used afterwards. Views returned by `decodeTerrariumView()` must not be used either.
   * Calling `dispose()` more than once is a no-op.
   */
  dispose(): void {
    this.#exports = undefined;
  }

  /**
   * Decodes a tile into the wasm output buffer.
   *
   * @param data - WebP file content.
   * @param maxPixels - Maximum number of pixels, larger images are not decoded.
   * @param options - Expected size of the image, images with a different size are not decoded.
   * @returns The tile with `elevations` viewing the wasm memory, or null when decoding fails or the image does not
   *   have the expected size.
   * @throws {Error} When the decoder has been disposed.
   */
  #decode(data: ArrayBuffer | ArrayBufferView, maxPixels: number, options?: DecodeOptions): TerrariumTile | null {
    const wasm = this.#wasm;
    const size = this.#copyInput(data);
    const info = wasm.webp_get_info(this.#input.ptr, size);
    const width = info >>> 16;
    const height = info & 0xffff;
    const numPixels = width * height;
    if (
      info === 0 ||
      numPixels > maxPixels ||
      (options?.width != null && width !== options.width) ||
      (options?.height != null && height !== options.height)
    ) {
      return null;
    }
    this.#ensure(this.#output, numPixels * 4);
    if (wasm.webp_decode_terrarium(this.#input.ptr, size, this.#output.ptr, this.#output.size) === 0) {
      return null;
    }
    return { width, height, elevations: new Int16Array(wasm.memory.buffer, this.#output.ptr, numPixels) };
  }

  /**
   * Exports of the wasm instance.
   *
   * @throws {Error} When the decoder has been disposed.
   */
  get #wasm(): WebpExports {
    if (this.#exports == null) {
      throw new Error('The decoder has been disposed');
    }
    return this.#exports;
  }

  /**
   * Copies the input into the wasm input buffer.
   *
   * @param data - WebP file content.
   * @returns The number of bytes copied.
   * @throws {Error} When the decoder has been disposed.
   */
  #copyInput(data: ArrayBuffer | ArrayBufferView): number {
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    this.#ensure(this.#input, bytes.byteLength);
    new Uint8Array(this.#wasm.memory.buffer, this.#input.ptr, bytes.byteLength).set(bytes);
    return bytes.byteLength;
  }

  /**
   * Grows a wasm buffer if needed.
   *
   * Growing may grow the wasm memory, which detaches previously created views.
   *
   * @param buffer - Buffer to grow.
   * @param size - Minimum size in bytes.
   * @throws {RangeError} When the allocation fails.
   * @throws {Error} When the decoder has been disposed.
   */
  #ensure(buffer: WasmBuffer, size: number): void {
    if (buffer.size >= size) {
      return;
    }
    const wasm = this.#wasm;
    wasm.webp_free(buffer.ptr);
    // Round up to 64 KiB to avoid re-allocating for slightly bigger inputs.
    const allocSize = Math.ceil(size / 65536) * 65536;
    buffer.ptr = wasm.webp_malloc(allocSize);
    buffer.size = buffer.ptr === 0 ? 0 : allocSize;
    if (buffer.ptr === 0) {
      throw new RangeError(`Failed to allocate ${allocSize} bytes in the wasm memory`);
    }
  }
}

/**
 * Compiles a wasm module from a `fetch` Response.
 *
 * Streaming compilation requires exactly the `application/wasm` content type (no parameters), fall back to compiling
 * the bytes when the server uses another type.
 *
 * @param response - Response for the `.wasm` file.
 * @returns The compiled module.
 * @throws {Error} When the response is not ok.
 * @throws {WebAssembly.CompileError} When the module is invalid or WebAssembly SIMD is not supported.
 */
async function compileResponse(response: Response): Promise<WebAssembly.Module> {
  if (!response.ok) {
    throw new Error(`Failed to fetch the wasm module (${response.status} ${response.url})`);
  }
  if (response.headers.get('content-type')?.trim().toLowerCase() === 'application/wasm') {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}
