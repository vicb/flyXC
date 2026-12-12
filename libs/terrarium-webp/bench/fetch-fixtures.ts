// Downloads a few Mapterhorn Terrarium tiles used by the tests and the benchmarks.
//
// Usage: pnpm nx run terrarium-webp:bench-fixtures

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { FIXTURES, FIXTURES_DIR } from './fixtures.ts';

mkdirSync(FIXTURES_DIR, { recursive: true });

for (const { name, z, x, y } of FIXTURES) {
  const file = join(FIXTURES_DIR, `${name}.webp`);
  if (existsSync(file)) {
    continue;
  }
  const url = `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  writeFileSync(file, bytes);
  console.log(`${file} (${bytes.byteLength} bytes)`);
}
