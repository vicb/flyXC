// Runs one benchmark case in an isolated process and prints a JSON result on stdout.
//
// Usage: node --expose-gc --import ./bench/register.ts bench/worker.ts <speed|memory> <case> [iterations]

import { constants, PerformanceObserver } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';

import { getCase } from './cases.ts';
import { loadFixtures } from './fixtures.ts';

export interface SpeedResult {
  mode: 'speed';
  name: string;
  setupMs: number;
  firstDecodeMs: number;
  /** Per fixture median, in ms. */
  fixtures: Record<string, number>;
  /** Median over all samples, in ms. */
  median: number;
  tilesPerSecond: number;
}

export interface MemoryResult {
  mode: 'memory';
  name: string;
  iterations: number;
  /** Median per decode allocations (bytes) measured on iterations without GC. */
  heapPerDecode: number;
  arrayBuffersPerDecode: number;
  gc: { minor: number; major: number; totalMs: number };
  peakRss: number;
  peakArrayBuffers: number;
  baselineRss: number;
}

const [mode, caseName, iterationsArg] = process.argv.slice(2);
const gc = globalThis.gc;
if (!gc) {
  throw new Error('Run with --expose-gc');
}

const benchCase = getCase(caseName);
const fixtures = loadFixtures();

/**
 * Returns a percentile of sorted values.
 *
 * @param sorted - Values sorted in ascending order.
 * @param p - Percentile in [0, 1].
 * @returns The percentile.
 */
function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/**
 * Measures the decode time.
 *
 * @param iterations - Number of timed decodes per fixture.
 * @returns The result.
 */
async function runSpeed(iterations: number): Promise<SpeedResult> {
  let start = performance.now();
  await benchCase.setup();
  const setupMs = performance.now() - start;
  start = performance.now();
  await benchCase.decode(fixtures[0].bytes);
  const firstDecodeMs = performance.now() - start;

  // Warmup (JIT tiering, wasm tier-up, memory growth).
  for (let i = 0; i < 30; i++) {
    for (const { bytes } of fixtures) {
      await benchCase.decode(bytes);
    }
  }

  const samples = new Map<string, number[]>(fixtures.map(({ name }) => [name, []]));
  let sink = 0;
  // Interleave fixtures so that each one sees the same conditions.
  for (let i = 0; i < iterations; i++) {
    for (const { name, bytes } of fixtures) {
      const t = performance.now();
      sink += await benchCase.decode(bytes);
      samples.get(name)!.push(performance.now() - t);
    }
  }
  if (sink === 0.5) {
    console.error('unreachable');
  }

  const all: number[] = [];
  const perFixture: SpeedResult['fixtures'] = {};
  for (const [name, values] of samples) {
    values.sort((a, b) => a - b);
    all.push(...values);
    perFixture[name] = percentile(values, 0.5);
  }
  all.sort((a, b) => a - b);
  const total = all.reduce((a, b) => a + b, 0);
  return {
    mode: 'speed',
    name: benchCase.name,
    setupMs,
    firstDecodeMs,
    fixtures: perFixture,
    median: percentile(all, 0.5),
    tilesPerSecond: (all.length / total) * 1000,
  };
}

/**
 * Measures the memory usage and the GC activity.
 *
 * @param iterations - Number of decodes.
 * @returns The result.
 */
async function runMemory(iterations: number): Promise<MemoryResult> {
  await benchCase.setup();
  for (let i = 0; i < 10; i++) {
    for (const { bytes } of fixtures) {
      await benchCase.decode(bytes);
    }
  }
  gc!();
  await setImmediate();
  gc!();

  const baselineRss = process.memoryUsage.rss();
  const gcStats = { minor: 0, major: 0, totalMs: 0 };
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const kind = (entry as PerformanceEntry & { detail: { kind: number } }).detail.kind;
      gcStats.totalMs += entry.duration;
      if (kind === constants.NODE_PERFORMANCE_GC_MINOR) {
        gcStats.minor++;
      } else if (kind === constants.NODE_PERFORMANCE_GC_MAJOR) {
        gcStats.major++;
      }
    }
  });
  observer.observe({ entryTypes: ['gc'] });

  let peakRss = 0;
  let peakArrayBuffers = 0;
  const heapDeltas: number[] = [];
  const arrayBufferDeltas: number[] = [];
  let sink = 0;
  for (let i = 0; i < iterations; i++) {
    const { bytes } = fixtures[i % fixtures.length];
    const before = process.memoryUsage();
    sink += await benchCase.decode(bytes);
    const after = process.memoryUsage();
    const heapDelta = after.heapUsed - before.heapUsed;
    const arrayBuffersDelta = after.arrayBuffers - before.arrayBuffers;
    // Negative deltas mean that a GC reclaimed memory during the decode, drop these samples. A GC reclaiming less than
    // the decode allocates is not detected, the median filters these outliers.
    if (heapDelta >= 0 && arrayBuffersDelta >= 0) {
      heapDeltas.push(heapDelta);
      arrayBufferDeltas.push(arrayBuffersDelta);
    }
    peakRss = Math.max(peakRss, after.rss);
    peakArrayBuffers = Math.max(peakArrayBuffers, after.arrayBuffers);
  }
  if (sink === 0.5) {
    console.error('unreachable');
  }
  // Let the observer flush the pending entries.
  await setImmediate();
  await new Promise((resolve) => setTimeout(resolve, 50));
  observer.disconnect();

  heapDeltas.sort((a, b) => a - b);
  arrayBufferDeltas.sort((a, b) => a - b);
  return {
    mode: 'memory',
    name: benchCase.name,
    iterations,
    heapPerDecode: percentile(heapDeltas, 0.5) ?? 0,
    arrayBuffersPerDecode: percentile(arrayBufferDeltas, 0.5) ?? 0,
    gc: gcStats,
    peakRss,
    peakArrayBuffers,
    baselineRss,
  };
}

const result =
  mode === 'speed' ? await runSpeed(Number(iterationsArg ?? 100)) : await runMemory(Number(iterationsArg ?? 1000));
process.stdout.write(JSON.stringify(result));
