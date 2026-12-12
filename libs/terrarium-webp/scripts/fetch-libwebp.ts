// Downloads the pinned libwebp release, verifies its checksum and extracts it into
// node_modules/.cache/terrarium-webp/libwebp.
//
// Usage: node scripts/fetch-libwebp.ts [--force]
//
// To update libwebp, bump `libwebp.version` in deps.json, run with `--force` and update the `sha256`
// (the script prints the actual checksum when it does not match).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CACHE_DIR, readDeps } from './utils.ts';

const { libwebp } = readDeps();
const targetDir = join(CACHE_DIR, 'libwebp');
const stampFile = join(targetDir, '.version');
const force = process.argv.includes('--force');

if (!force && existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === libwebp.version) {
  console.log(`libwebp ${libwebp.version} already present in ${targetDir}`);
  process.exit(0);
}

const url = libwebp.url.replaceAll('{version}', libwebp.version);
console.log(`Downloading ${url}`);
const response = await fetch(url);
if (!response.ok) {
  throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`);
}
const archive = Buffer.from(await response.arrayBuffer());

const sha256 = createHash('sha256').update(archive).digest('hex');
if (sha256 !== libwebp.sha256) {
  throw new Error(
    `Checksum mismatch for ${url}\n  expected: ${libwebp.sha256}\n  actual:   ${sha256}\nUpdate deps.json.`,
  );
}

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(targetDir, { recursive: true });
const archivePath = join(CACHE_DIR, `libwebp-${libwebp.version}.tar.gz`);
writeFileSync(archivePath, archive);
// `tar` is available on macOS, Linux and Windows 10+.
execFileSync('tar', ['-xzf', archivePath, '-C', targetDir, '--strip-components=1'], { stdio: 'inherit' });
rmSync(archivePath);
writeFileSync(stampFile, `${libwebp.version}\n`);
console.log(`libwebp ${libwebp.version} extracted to ${targetDir}`);
