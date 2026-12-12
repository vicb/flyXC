// Cloudflare Workers entry point: Workers can not compile wasm from bytes, the module is imported and compiled by
// Wrangler (or any bundler supporting `.wasm` module imports).

import wasmModule from '../wasm/webp.wasm';
import { TerrariumDecoder } from './decoder.js';

export * from './decoder.js';

/**
 * Synchronously creates a decoder.
 *
 * @returns The decoder.
 */
export function createDecoderSync(): TerrariumDecoder {
  return TerrariumDecoder.fromModule(wasmModule);
}

/**
 * Creates a decoder.
 *
 * Same as `createDecoderSync()`, provided for parity with the other environments.
 *
 * @returns The decoder.
 */
export async function createDecoder(): Promise<TerrariumDecoder> {
  return createDecoderSync();
}
