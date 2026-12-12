// Compiles the libwebp lossless decoder + src/c/webp_wasm.c into a standalone WebAssembly module (no JS glue).
//
// Usage: pnpm nx run terrarium-webp:build-wasm (or node scripts/build-wasm.ts)
//
// The compilation runs in the pinned Emscripten Docker image (see deps.json): on the host, this script re-runs
// itself in a container with the library directory mounted at /src.
//
// Output: wasm/webp.wasm, lossless (VP8L) decoder only, with WebAssembly SIMD (libwebp SSE2/SSE4.1 intrinsics are
// translated to wasm SIMD by Emscripten). src/wasm-inline.ts is then regenerated on the host (see inline-wasm.ts).
//
// Extra compiler/linker flags can be passed with the WEBP_WASM_CFLAGS and WEBP_WASM_LDFLAGS environment variables.
//
// The list of decoder sources is read from libwebp's Makefile.am files so that bumping libwebp does not require
// updating this script.

import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { CACHE_DIR, readDeps, ROOT } from './utils.ts';

const execFileAsync = promisify(execFile);

const LIBWEBP_DIR = join(CACHE_DIR, 'libwebp');
const OBJ_DIR = join(CACHE_DIR, 'obj');
const OUTPUT = join(ROOT, 'wasm', 'webp.wasm');

const EXPORTS = ['webp_malloc', 'webp_free', 'webp_version', 'webp_get_info', 'webp_decode_terrarium'];

// The hot loops of the lossless decoder (huffman decoding) are scalar. -Os is as fast as -O3 (the inverse
// transforms are vectorized) and much smaller.
const OPT = '-Os';
const SIMD_CFLAGS = ['-msimd128', '-msse4.1'];

const CFLAGS = [
  OPT,
  '-flto',
  ...SIMD_CFLAGS,
  '-DNDEBUG',
  // Only removes scaling support (not used by this library).
  '-DWEBP_REDUCE_SIZE',
  // libwebp's src/dsp/cpu.c tests `EMSCRIPTEN` to enable the SIMD code paths at runtime, but recent Emscripten
  // versions only define `__EMSCRIPTEN__`. Without it `VP8GetCPUInfo` is NULL and only the C code is used.
  '-DEMSCRIPTEN',
  `-I${LIBWEBP_DIR}`,
];

const LDFLAGS = [
  OPT,
  '-flto',
  ...SIMD_CFLAGS,
  '--no-entry',
  '-sSTANDALONE_WASM',
  '-sFILESYSTEM=0',
  '-sALLOW_MEMORY_GROWTH=1',
  // Decoding the 512x512 fixtures needs 2688 KiB (input + output buffers + libwebp internal buffers, which include a
  // full 32-bit copy of the image). 2.75 MiB leaves some room for bigger inputs; the memory grows if needed.
  '-sINITIAL_MEMORY=2816KB',
  '-sSTACK_SIZE=128KB',
  // dlmalloc fragments less than emmalloc with the libwebp allocation pattern: the heap high-water mark is ~1 MiB
  // lower (2.2 vs 3.2 MiB) for ~5 KiB more code, at the same speed.
  '-sMALLOC=dlmalloc',
  '-sERROR_ON_UNDEFINED_SYMBOLS=1',
  `-sEXPORTED_FUNCTIONS=${EXPORTS.map((name) => `_${name}`).join(',')}`,
];

// Extra flags for experiments, e.g.
// `WEBP_WASM_CFLAGS="-O2" WEBP_WASM_LDFLAGS="-O2" pnpm nx run terrarium-webp:build-wasm`.
const EXTRA_CFLAGS = (process.env.WEBP_WASM_CFLAGS ?? '').split(/\s+/).filter(Boolean);
const EXTRA_LDFLAGS = (process.env.WEBP_WASM_LDFLAGS ?? '').split(/\s+/).filter(Boolean);

// Set when the script runs in the Emscripten container.
const IN_DOCKER_ENV = 'WEBP_WASM_IN_DOCKER';
const FORWARDED_ENV = ['WEBP_WASM_CFLAGS', 'WEBP_WASM_LDFLAGS'];

/**
 * Re-runs this script in the Emscripten Docker image.
 *
 * @returns The exit code of the container.
 * @throws {Error} When Docker can not be started.
 */
function runInDocker(): number {
  const { image } = readDeps().emscripten;
  const dockerArgs = ['run', '--rm', '-v', `${ROOT}:/src`, '-w', '/src', '-e', `${IN_DOCKER_ENV}=1`];
  // Run as the host user so that the generated files are not owned by root (not available on Windows).
  if (process.getuid && process.getgid) {
    dockerArgs.push('-u', `${process.getuid()}:${process.getgid()}`);
  }
  // The host user has no home in the container.
  dockerArgs.push('-e', 'HOME=/tmp');
  for (const name of FORWARDED_ENV) {
    if (process.env[name]) {
      dockerArgs.push('-e', `${name}=${process.env[name]}`);
    }
  }
  dockerArgs.push(image, 'node', 'scripts/build-wasm.ts');
  console.log(`> docker ${dockerArgs.join(' ')}`);
  const result = spawnSync('docker', dockerArgs, { stdio: 'inherit' });
  if (result.error) {
    throw new Error(`Failed to run docker (is Docker installed and running?): ${result.error.message}`);
  }
  return result.status ?? 1;
}

/**
 * Extracts the `.c` files assigned to a variable in an automake file (`VAR =` / `VAR += file.c`).
 *
 * @param file - Path of the Makefile.am, relative to the libwebp root.
 * @param variable - Name of the automake variable.
 * @returns Paths of the C sources, relative to the libwebp root.
 * @throws {Error} When the variable does not list any C source.
 */
function readAutomakeSources(file: string, variable: string): string[] {
  const dir = file.slice(0, file.lastIndexOf('/'));
  const content = readFileSync(join(LIBWEBP_DIR, file), 'utf8');
  const sources: string[] = [];
  const re = new RegExp(`^\\s*${variable}\\s*\\+?=\\s*(.*)$`, 'gm');
  for (const [, value] of content.matchAll(re)) {
    for (const token of value.split(/\s+/)) {
      if (token.endsWith('.c')) {
        sources.push(`${dir}/${token}`);
      }
    }
  }
  if (sources.length === 0) {
    throw new Error(`No sources found for ${variable} in ${file}`);
  }
  return sources;
}

/**
 * Returns the libwebp decoder sources.
 *
 * The lossy decoder sources are compiled too but are dropped by the linker as they are not referenced.
 *
 * @returns Paths of the C sources, relative to the libwebp root.
 */
function decoderSources(): string[] {
  return [
    ...readAutomakeSources('src/dec/Makefile.am', 'libwebpdecode_la_SOURCES'),
    ...readAutomakeSources('src/dsp/Makefile.am', 'COMMON_SOURCES'),
    ...readAutomakeSources('src/dsp/Makefile.am', 'libwebpdspdecode_sse2_la_SOURCES'),
    ...readAutomakeSources('src/dsp/Makefile.am', 'libwebpdspdecode_sse41_la_SOURCES'),
    ...readAutomakeSources('src/utils/Makefile.am', 'COMMON_SOURCES'),
  ];
}

/**
 * Runs async tasks with a bounded concurrency.
 *
 * @param tasks - Tasks to run.
 * @param concurrency - Maximum number of tasks running at the same time.
 * @returns Resolves when all the tasks are done.
 * @throws {Error} The first task error.
 */
async function runPool(tasks: Array<() => Promise<void>>, concurrency: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      await tasks[next++]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
}

/**
 * Compiles and links the wasm module.
 *
 * @returns Resolves when wasm/webp.wasm has been written.
 * @throws {Error} When compilation or linking fails.
 */
async function build(): Promise<void> {
  const cflags = [...CFLAGS, ...EXTRA_CFLAGS];
  mkdirSync(OBJ_DIR, { recursive: true });

  const sources = [...decoderSources().map((src) => join(LIBWEBP_DIR, src)), join(ROOT, 'src', 'c', 'webp_wasm.c')];
  const objects = sources.map((src) => join(OBJ_DIR, src.slice(ROOT.length + 1).replaceAll(/[\\/]/g, '_') + '.o'));

  await runPool(
    sources.map((src, i) => async () => {
      await execFileAsync('emcc', [...cflags, '-c', src, '-o', objects[i]]);
    }),
    availableParallelism(),
  );

  mkdirSync(dirname(OUTPUT), { recursive: true });
  await execFileAsync('emcc', [...LDFLAGS, ...EXTRA_LDFLAGS, ...objects, '-o', OUTPUT]);
}

if (!existsSync(join(LIBWEBP_DIR, '.version'))) {
  throw new Error('libwebp sources not found. Run `node scripts/fetch-libwebp.ts` first.');
}

if (!process.env[IN_DOCKER_ENV]) {
  const status = runInDocker();
  if (status === 0) {
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'inline-wasm.ts')], { stdio: 'inherit' });
  }
  process.exit(status);
}

const start = performance.now();
await build();
const ms = Math.round(performance.now() - start);
console.log(`${OUTPUT.slice(ROOT.length + 1)} (${statSync(OUTPUT).size} bytes, ${ms} ms)`);
