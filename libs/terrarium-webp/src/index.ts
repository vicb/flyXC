// Default entry point (browsers, web workers, ...): the wasm module is a separate asset fetched at runtime.

import { TerrariumDecoder } from './decoder.js';

export * from './decoder.js';

/**
 * Creates a decoder by fetching and compiling the wasm module.
 *
 * Vite, webpack and Parcel understand the `new URL('<literal>', import.meta.url)` pattern and emit the `.wasm` file
 * as an asset (see the README for esbuild and Rollup).
 *
 * @returns The decoder.
 * @throws {TypeError} When the module cannot be fetched.
 * @throws {Error} When the response is not ok.
 * @throws {WebAssembly.CompileError} When WebAssembly SIMD is not supported.
 */
export function createDecoder(): Promise<TerrariumDecoder> {
  return TerrariumDecoder.create(fetch(new URL('../wasm/webp.wasm', import.meta.url)));
}
