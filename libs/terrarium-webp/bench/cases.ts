import { createDecoderSync } from '../src/node.ts';
import { initJsquash, jsquashDecode, rgbaToElevationTile } from './jsquash.ts';

/**
 * A benchmark case decodes one tile; the result is dropped by the caller (unless retained on purpose).
 */
export interface BenchCase {
  name: string;
  description: string;
  /** Instantiates the decoder (compile + instantiate the wasm module). */
  setup(): Promise<void>;
  /** Decodes one tile and returns something derived from the decoded data (prevents dead code elimination). */
  decode(bytes: Uint8Array): number | Promise<number>;
}

let decoder: ReturnType<typeof createDecoderSync>;
const target = new Int16Array(512 * 512);
const setupWebpWasm = async () => {
  decoder = createDecoderSync();
};

export const CASES: BenchCase[] = [
  {
    name: 'jsquash',
    description: '@jsquash/webp decode() + rgbaToElevationTile() (previous flyXC pipeline)',
    setup: initJsquash,
    decode: async (bytes) => rgbaToElevationTile((await jsquashDecode(bytes)).data)[1000],
  },
  {
    name: 'terrarium-webp',
    description: 'decodeTerrarium() -> new Int16Array (same contract as the flyXC decoder)',
    setup: setupWebpWasm,
    decode: (bytes) => decoder.decodeTerrarium(bytes)!.elevations[1000],
  },
  {
    name: 'terrarium-webp:into',
    description: 'decodeTerrariumInto() a reused Int16Array (no new elevation array)',
    setup: setupWebpWasm,
    decode: (bytes) => {
      if (decoder.decodeTerrariumInto(bytes, target) == null) {
        throw new Error('Failed to decode the tile');
      }
      return target[1000];
    },
  },
];

/**
 * Finds a case by name.
 *
 * @param name - Case name.
 * @returns The case.
 * @throws {Error} When the case does not exist.
 */
export function getCase(name: string): BenchCase {
  const found = CASES.find((c) => c.name === name);
  if (!found) {
    throw new Error(`Unknown case ${name}`);
  }
  return found;
}
