// Benchmarks @flyxc/terrarium-webp against @jsquash/webp: decode speed, memory usage / GC churn and binary size.
//
// Each case runs in a fresh Node.js process so that the cases do not influence each other.
//
// Usage: pnpm nx run terrarium-webp:bench [--quick] [--cases=<name>,<name>]

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { cpus, platform, release } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

import { CASES } from './cases.ts';
import { FIXTURES } from './fixtures.ts';
import { JSQUASH_JS_PATH, JSQUASH_WASM_PATH } from './jsquash.ts';
import type { MemoryResult, SpeedResult } from './worker.ts';

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const casesArg = args.find((arg) => arg.startsWith('--cases='));
const caseNames = casesArg ? casesArg.slice('--cases='.length).split(',') : CASES.map((c) => c.name);
const speedIterations = quick ? 20 : 100;
const memoryIterations = quick ? 200 : 1000;

/**
 * Runs a benchmark worker.
 *
 * @param mode - Benchmark mode.
 * @param name - Case name.
 * @param iterations - Number of iterations.
 * @returns The parsed worker result.
 * @throws {Error} When the worker fails.
 */
function runWorker<T>(mode: 'speed' | 'memory', name: string, iterations: number): T {
  const result = spawnSync(
    process.execPath,
    [
      '--expose-gc',
      '--import',
      join(import.meta.dirname, 'register.ts'),
      join(import.meta.dirname, 'worker.ts'),
      mode,
      name,
      String(iterations),
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    throw new Error(`Worker ${mode} ${name} failed:\n${result.stderr}`);
  }
  return JSON.parse(result.stdout) as T;
}

/**
 * Formats a number of bytes.
 *
 * @param bytes - Number of bytes.
 * @returns The formatted size.
 */
function formatBytes(bytes: number): string {
  if (Math.abs(bytes) >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  }
  if (Math.abs(bytes) >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${bytes} B`;
}

/**
 * Formats a markdown table.
 *
 * @param header - Column titles.
 * @param rows - Table rows.
 * @returns The markdown table.
 */
function table(header: string[], rows: (string | number)[][]): string {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map((_, i) => (i === 0 ? '---' : '---:')).join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

/**
 * Returns the raw and brotli sizes of files.
 *
 * @param contents - File contents.
 * @returns The sizes in bytes.
 */
function sizes(contents: (Buffer | string)[]): { raw: number; brotli: number } {
  const buffer = Buffer.concat(contents.map((c) => (typeof c === 'string' ? Buffer.from(c) : c)));
  return {
    raw: buffer.byteLength,
    brotli: brotliCompressSync(buffer, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).byteLength,
  };
}

const output: string[] = [];
/**
 * Prints a line and records it for the report.
 *
 * @param line - Line to print.
 */
function print(line = ''): void {
  console.log(line);
  output.push(line);
}

print('# @flyxc/terrarium-webp vs @jsquash/webp');
print();
print(`- Node.js ${process.version} (V8 ${process.versions.v8}), ${platform()} ${release()}, ${cpus()[0].model}`);
print(`- Fixtures: ${FIXTURES.map((f) => `${f.name} (${f.z}/${f.x}/${f.y})`).join(', ')}`);
print(`- ${speedIterations} timed decodes per fixture (after warmup), ${memoryIterations} decodes for memory`);
print();
print('## Cases');
print();
for (const name of caseNames) {
  print(`- \`${name}\`: ${CASES.find((c) => c.name === name)!.description}`);
}

// Size.
print();
print('## Size');
print();
const jsquashWasm = readFileSync(JSQUASH_WASM_PATH);
const jsquashJs = [
  readFileSync(JSQUASH_JS_PATH, 'utf8'),
  readFileSync(join(JSQUASH_JS_PATH, '../../../decode.js'), 'utf8'),
  readFileSync(join(JSQUASH_JS_PATH, '../../../utils.js'), 'utf8'),
];
const ourJs = ['decoder.ts', 'index.ts'].map((file) =>
  stripTypeScriptTypes(readFileSync(join(import.meta.dirname, '../src', file), 'utf8')),
);
const sizeRows: (string | number)[][] = [];
const addSizeRow = (name: string, wasm: Buffer, js: string[]) => {
  const w = sizes([wasm]);
  const j = sizes(js);
  sizeRows.push([
    name,
    formatBytes(w.raw),
    formatBytes(w.brotli),
    formatBytes(j.raw),
    formatBytes(j.brotli),
    formatBytes(w.raw + j.raw),
    formatBytes(w.brotli + j.brotli),
  ]);
};
addSizeRow('@jsquash/webp (libwebp 1.0.2)', jsquashWasm, jsquashJs);
addSizeRow(
  '@flyxc/terrarium-webp (libwebp 1.6.0)',
  readFileSync(join(import.meta.dirname, '../wasm/webp.wasm')),
  ourJs,
);
print(table(['', 'wasm', 'wasm brotli', 'JS (unminified)', 'JS brotli', 'total', 'total brotli'], sizeRows));

// Speed.
print();
print('## Decode speed');
print();
const speedResults = caseNames.map((name) => {
  process.stderr.write(`speed ${name}\n`);
  return runWorker<SpeedResult>('speed', name, speedIterations);
});
const baseline = speedResults.find((r) => r.name === 'jsquash') ?? speedResults[0];
print(
  table(
    [
      'case',
      'median ms/tile',
      'tiles/s',
      `vs ${baseline.name}`,
      ...FIXTURES.map((f) => `${f.name} (ms)`),
      'setup ms',
      '1st decode ms',
    ],
    speedResults.map((r) => [
      `\`${r.name}\``,
      r.median.toFixed(3),
      r.tilesPerSecond.toFixed(0),
      `${(baseline.median / r.median).toFixed(2)}x`,
      ...FIXTURES.map((f) => r.fixtures[f.name].toFixed(2)),
      r.setupMs.toFixed(1),
      r.firstDecodeMs.toFixed(1),
    ]),
  ),
);

// Memory.
print();
print('## Memory and GC');
print();
print(
  `${memoryIterations} decodes, results dropped after each decode. Per decode allocations are the median of ` +
    'the iterations where memory did not decrease (no GC reclaimed memory). Peak values are relative to the RSS after warmup.',
);
print();
const memoryResults = caseNames.map((name) => {
  process.stderr.write(`memory ${name}\n`);
  return runWorker<MemoryResult>('memory', name, memoryIterations);
});
print(
  table(
    [
      'case',
      'ArrayBuffers / decode',
      'JS heap / decode',
      'GCs (minor / major)',
      'GC time ms',
      'peak RSS increase',
      'peak ArrayBuffers',
    ],
    memoryResults.map((r) => [
      `\`${r.name}\``,
      formatBytes(r.arrayBuffersPerDecode),
      formatBytes(r.heapPerDecode),
      `${r.gc.minor} / ${r.gc.major}`,
      r.gc.totalMs.toFixed(1),
      formatBytes(r.peakRss - r.baselineRss),
      formatBytes(r.peakArrayBuffers),
    ]),
  ),
);

const resultsDir = join(import.meta.dirname, 'results');
mkdirSync(resultsDir, { recursive: true });
const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-').slice(0, 19);
writeFileSync(join(resultsDir, `${stamp}.md`), output.join('\n') + '\n');
writeFileSync(join(resultsDir, `${stamp}.json`), JSON.stringify({ speedResults, memoryResults }, null, 2));
console.error(`\nResults written to ${join(resultsDir, stamp)}.{md,json}`);
