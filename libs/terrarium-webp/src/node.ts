// Node.js entry point (also Bun, Deno and bundlers targeting Node): the wasm module is inlined so that it works
// whether the code is bundled or not, without file system access.

import { Buffer } from 'node:buffer';

import { TerrariumDecoder } from './decoder.js';
import { WASM_BASE64 } from './wasm-inline.js';

export * from './decoder.js';

let module: WebAssembly.Module | undefined;

/**
 * Synchronously creates a decoder.
 *
 * The compiled module is cached so that creating more decoders is cheap.
 *
 * @returns The decoder.
 * @throws {WebAssembly.CompileError} When WebAssembly SIMD is not supported.
 */
export function createDecoderSync(): TerrariumDecoder {
  module ??= new WebAssembly.Module(Buffer.from(WASM_BASE64, 'base64'));
  return TerrariumDecoder.fromModule(module);
}

/**
 * Creates a decoder.
 *
 * Same as `createDecoderSync()`, provided for parity with the other environments.
 *
 * @returns The decoder.
 * @throws {WebAssembly.CompileError} When WebAssembly SIMD is not supported.
 */
export async function createDecoder(): Promise<TerrariumDecoder> {
  return createDecoderSync();
}
