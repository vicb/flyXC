import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..');

// Downloaded sources and build intermediates. Under node_modules so that they are git ignored and not copied with
// the workspace modules (`@nx/js:copy-workspace-modules`) into the app containers.
export const CACHE_DIR = join(ROOT, 'node_modules', '.cache', 'terrarium-webp');

/**
 * Pinned dependencies (deps.json).
 */
export interface Deps {
  libwebp: { version: string; url: string; sha256: string };
  emscripten: { image: string };
}

/**
 * Reads the pinned dependency versions.
 *
 * @returns The parsed deps.json.
 */
export function readDeps(): Deps {
  return JSON.parse(readFileSync(join(ROOT, 'deps.json'), 'utf8'));
}
