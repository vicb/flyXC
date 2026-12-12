import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const FIXTURES_DIR = join(import.meta.dirname, 'fixtures');

/**
 * Mapterhorn tiles (512x512 lossless WebP, Terrarium encoding).
 */
export const FIXTURES = [
  { name: 'alps-z9', z: 9, x: 265, y: 182 },
  { name: 'himalaya-z9', z: 9, x: 379, y: 214 },
  { name: 'netherlands-z9', z: 9, x: 262, y: 168 },
  { name: 'atlantic-z9', z: 9, x: 100, y: 200 },
  { name: 'chamonix-z12', z: 12, x: 2126, y: 1461 },
] as const;

/**
 * Loaded fixture.
 */
export interface Fixture {
  name: string;
  bytes: Uint8Array;
}

/**
 * Loads the fixtures from disk.
 *
 * @returns The fixtures.
 * @throws {Error} When a fixture is missing (run `pnpm nx bench-fixtures terrarium-webp`).
 */
export function loadFixtures(): Fixture[] {
  return FIXTURES.map(({ name }) => ({
    name,
    bytes: new Uint8Array(readFileSync(join(FIXTURES_DIR, `${name}.webp`))),
  }));
}
