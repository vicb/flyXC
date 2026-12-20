import type { Track } from '@flyxc/common';
import type { GlideRatioTrack, InitInput } from 'glide-ratio';
import initGlideRatio, { computeTrack } from 'glide-ratio';
import wasmUrl from 'glide-ratio/glide_ratio_bg.wasm?url';

/** Aircraft profile used by the glide ratio computation. */
const PROFILE = 'paraglider';

/** Raw glide ratios at or above this value are invalid (wasm-glide-ratio reports 999). */
const INVALID_GR = 999;

/** Glide ratio series of a track. */
export interface GlideRatioSeries {
  /**
   * One value per fix: positive when gliding, negative when climbing; `Infinity` in flight without a glide ratio
   * and `NaN` when not flying.
   */
  gr: number[];
  /** Averaged glide ratio as computed by the wasm, one value per fix, unfiltered (`999` when invalid). */
  averageGr: number[];
  /** Whether the pilot is circling, one value per fix (as detected by the wasm). */
  circling: boolean[];
}

let initPromise: Promise<void> | undefined;
let loaded = false;

// Series keyed by the `lat` array, entries are only valid for the same `lon`, `alt` and `timeSec` arrays.
// A track rejected by the wasm is cached with an `undefined` result: it is not computed again.
const cache = new WeakMap<
  number[],
  { lon: number[]; alt: number[]; timeSec: number[]; result: GlideRatioSeries | undefined }
>();

/**
 * Loads the glide ratio WebAssembly module, once.
 *
 * A failed load is forgotten so that the next call retries.
 *
 * @param wasmInput - The wasm module (URL, bytes, ...), defaults to the bundled `.wasm` URL.
 */
export function loadGlideRatio(wasmInput: InitInput = wasmUrl): Promise<void> {
  return (initPromise ??= (async () => {
    try {
      await initGlideRatio({ module_or_path: wasmInput });
      loaded = true;
    } catch (e) {
      initPromise = undefined;
      throw e;
    }
  })());
}

/**
 * Computes the glide ratio series of a track.
 *
 * The chart series is the averaged glide ratio, see `GlideRatioSeries.gr` for its special values. Results are
 * cached per coordinate, altitude and time arrays, failures included.
 *
 * @param track - The track, its arrays must not be mutated in place.
 * @returns The series, or `undefined` when the wasm is not loaded, the track has fewer than 2 fixes or the
 *   computation fails.
 */
export function computeGlideRatio(track: Track): GlideRatioSeries | undefined {
  const { lat, lon, alt, timeSec } = track;
  if (!loaded || timeSec.length < 2) {
    return undefined;
  }
  const entry = cache.get(lat);
  if (entry && entry.lon === lon && entry.alt === alt && entry.timeSec === timeSec) {
    return entry.result;
  }

  let out: GlideRatioTrack;
  try {
    out = computeTrack(
      Float64Array.from(lat),
      Float64Array.from(lon),
      Float64Array.from(alt),
      Float64Array.from(timeSec),
      PROFILE,
    );
  } catch (e) {
    // Called from selectors: an exception would block every UI update, not only the chart.
    console.error('Glide ratio computation failed', e);
    cache.set(lat, { lon, alt, timeSec, result: undefined });
    return undefined;
  }
  // Each getter copies the whole array out of the wasm memory: read each one once.
  const { averageGr: rawAverageGr, circling, flying } = out;
  const averageGr = Array.from(rawAverageGr);
  const circlingFlags = Array.from(circling, (c) => c === 1);
  const gr = perFixGlideRatio(rawAverageGr, circling, flying);
  out.free();

  const result: GlideRatioSeries = { gr, averageGr, circling: circlingFlags };
  cache.set(lat, { lon, alt, timeSec, result });
  return result;
}

/**
 * Per-fix glide ratio from the wasm-glide-ratio averaged values.
 *
 * - `NaN` when not flying,
 * - `Infinity` (no glide ratio) while circling (wasm-glide-ratio freezes the averaged value), when there is no data yet
 *   (raw `0`) or when the raw value is invalid (`|v| >= 999`),
 * - the averaged value otherwise: positive when gliding, negative when climbing.
 */
function perFixGlideRatio(raw: Float64Array, circling: Uint8Array, flying: Uint8Array): number[] {
  const gr = new Array<number>(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    if (flying[i] === 0 || Number.isNaN(v)) {
      gr[i] = NaN;
    } else if (circling[i] === 1 || v === 0 || Math.abs(v) >= INVALID_GR) {
      gr[i] = Infinity;
    } else {
      gr[i] = v;
    }
  }
  return gr;
}
