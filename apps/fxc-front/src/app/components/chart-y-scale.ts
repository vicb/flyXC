import { ticks } from 'd3-array';

import * as units from '../logic/units';

/**
 * How a `<chart-element>` Y series is scaled, split into lines and labelled.
 */
export interface ChartYScale {
  /** Fixed `[minY, maxY]` of the axis, used instead of the bounds of the tracks. */
  readonly domain?: readonly [minY: number, maxY: number];
  /** Whether a track without a series is not drawn (instead of being drawn at 0). */
  readonly requiresSeries: boolean;
  /** Position of `value` from the top of the chart, from 0 (top) to 1 (bottom). */
  toFraction(value: number, minY: number, maxY: number): number;
  /** Tick values of the axis. */
  ticks(minY: number, maxY: number): number[];
  /** Whether the tick labels are centered on their grid line (otherwise just above it). */
  readonly centerTickLabels: boolean;
  /** Label of a tick. */
  formatTick(tick: number, unit: units.DistanceUnit | units.SpeedUnit): string;
  /** Whether the values of two consecutive fixes can be interpolated (otherwise the nearest one is used). */
  canInterpolate(y1: number, y2: number): boolean;
  /** Whether `value` is drawn (otherwise the line has a gap). */
  isDrawn(value: number): boolean;
}

/** Linear scale of the altitude, speed and vario charts: `maxY` on the top edge, `minY` on the bottom one. */
export const linearScale: ChartYScale = {
  requiresSeries: false,
  toFraction: (value, minY, maxY) => (maxY === minY ? 0.5 : (maxY - value) / (maxY - minY)),
  ticks: (minY, maxY) => ticks(minY, maxY, 4),
  centerTickLabels: false,
  formatTick: (tick, unit) => units.formatUnit(tick, unit),
  canInterpolate: (y1, y2) => Number.isFinite(y1) && Number.isFinite(y2),
  isDrawn: (value) => Number.isFinite(value),
};

/** Steepest glide ratio labelled on the glide ratio axis. */
const GLIDE_RATIO_MIN = 2;

/**
 * Glide ratio on the bottom edge of the glide ratio axis (steepest glide), its opposite is on the top edge (steepest
 * climb), leaving a margin beyond `GLIDE_RATIO_MIN`.
 */
const GLIDE_RATIO_AXIS_EDGE = 1.8;

/** Fixed `[minY, maxY]` of the glide ratio axis. */
export const GLIDE_RATIO_DOMAIN = [-GLIDE_RATIO_AXIS_EDGE, GLIDE_RATIO_AXIS_EDGE] as const;

/** Ticks of the glide ratio axis, from top to bottom (`Infinity`, level flight, is the center line). */
const GLIDE_RATIO_TICKS = [-GLIDE_RATIO_MIN, -3, -5, -10, Infinity, 10, 5, 3, GLIDE_RATIO_MIN];

/** Exponent applied to the slope by `slopeScale`, see there why. */
const SLOPE_EXPONENT = 0.75;

/**
 * Slope scale of the glide ratio chart.
 *
 * The depth is `sign(v) * (maxY / |v|) ** SLOPE_EXPONENT`: a power of the slope (`1 / v`, height lost or gained
 * per distance flown). Level flight (`±Infinity`, slope 0) is on the center line, so that going from a glide to a
 * climb crosses it. The higher, the more favorable: climbs (negative) are above it and glides (positive) below it,
 * the steeper the further, up to `∓maxY` on the edges. `Infinity` (no glide ratio: circling, invalid or no data
 * yet) is drawn on the center line.
 *
 * Why not a logarithmic scale of the glide ratio: it gives as much height to 50:1 → 100:1 as to 2:1 → 4:1. The
 * averaged glide ratio often swings between a near-level glide and a near-level climb (e.g. 50:1 → -80:1 at the
 * end of a glide into a thermal), which a logarithmic scale draws as jumps across most of the chart although
 * the flight barely changes. The slope draws these swings close to the center line, as small as they are for the
 * flight. A plain slope (exponent 1) squeezes the usual glides (10:1 to 20:1) on a few pixels around the center
 * line, the exponent 0.75 keeps them readable (10:1 at a third of the half-height) while still drawing a calm
 * line (about 3 times fewer jumps over half the height than a logarithmic scale on a cross-country flight).
 */
export const slopeScale: ChartYScale = {
  domain: GLIDE_RATIO_DOMAIN,
  requiresSeries: true,
  toFraction: (value, _minY, maxY) => {
    if (!(maxY > 0)) {
      return 0.5;
    }
    const f = Number.isFinite(value) ? Math.sign(value) * Math.min(1, (maxY / Math.abs(value)) ** SLOPE_EXPONENT) : 0;
    return (1 + f) / 2;
  },
  ticks: () => GLIDE_RATIO_TICKS,
  centerTickLabels: true,
  formatTick: (tick) => units.formatGlideRatio(tick),
  canInterpolate: (y1, y2) => Number.isFinite(y1) && Number.isFinite(y2) && y1 * y2 > 0,
  isDrawn: (value) => !Number.isNaN(value),
};

/** A point of a chart line, in pixels. */
type ChartPoint = [x: number, y: number];

/**
 * Collects the points of a track into lines.
 *
 * A gap ends the current line. Lines with a single point are dropped.
 */
export class ChartLines {
  private readonly lines: ChartPoint[][] = [];
  private current: ChartPoint[] = [];

  /** Adds a point to the current line. */
  add(point: ChartPoint): void {
    this.current.push(point);
  }

  /** Ends the current line, dropped when it has a single point: the next point starts a new one. */
  gap(): void {
    if (this.current.length >= 2) {
      this.lines.push(this.current);
    }
    this.current = [];
  }

  /** Adds `point` when a single point has been collected, so that it can be drawn. */
  completeSinglePoint(point: ChartPoint): void {
    if (this.lines.length === 0 && this.current.length === 1) {
      this.current.push(point);
    }
  }

  /** Returns the lines. */
  finish(): ChartPoint[][] {
    this.gap();
    return this.lines;
  }
}
