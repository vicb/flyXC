import type { AirspaceFilter } from '@flyxc/common';
import {
  clamp,
  Comparison,
  findFirstIndex,
  findIndexes,
  Flags,
  FREE_FLIGHT_FILTER,
  isAirspaceVisible,
  isGroundAltitudeValid,
  lerp,
} from '@flyxc/common';
import type { CSSResult, PropertyValues, SVGTemplateResult, TemplateResult } from 'lit';
import { css, html, LitElement, svg } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { guard } from 'lit/directives/guard.js';

import chevronDownIcon from '~icons/la/chevron-down';
import chevronUpIcon from '~icons/la/chevron-up';
import pauseIcon from '~icons/la/pause';
import playIcon from '~icons/la/play';

import * as units from '../logic/units';
import type { ChartTrack } from './chart-types';
import { ChartYAxis, getChartMaxTimeSec, getChartMaxY, getChartMinTimeSec, getChartMinY } from './chart-types';
import type { ChartYScale } from './chart-y-scale';
import { ChartLines, linearScale, slopeScale } from './chart-y-scale';
import { svgIcon } from './icons';

export { type ChartTrack, ChartYAxis };

/** Time step of Shift + right/left arrow keys. */
const SHIFT_STEP_SEC = 60;

const MIN_SPEED_FACTOR = 16;
const MAX_SPEED_FACTOR = 4096;
const MAX_FRAME_DELTA_SEC = 0.25;

/** Reusable hour:minute time formatter without seconds to avoid re-instantiation per tick. */
const hourMinuteFormatter = new Intl.DateTimeFormat([], {
  hour: 'numeric',
  minute: '2-digit',
});

/** Time formatter with seconds, for the ticks of a range zoomed under a few minutes. */
const hourMinuteSecondFormatter = new Intl.DateTimeFormat([], {
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
});

/** Tick spans under a minute, for a range zoomed under a few minutes. */
const SECOND_TICK_SPANS_SEC = [10, 15, 20, 30];

/** Distance the mouse must move while pressed to select a time range instead of clicking. */
const DRAG_THRESHOLD_PX = 5;

/** Shortest time range that can be zoomed in. */
const MIN_ZOOM_SEC = 60;

/** Range of time. */
interface TimeRange {
  minTimeSec: number;
  maxTimeSec: number;
}

/**
 * Returns the CSS class name corresponding to airspace restriction flags.
 *
 * @param flags - Bitwise airspace classification flags.
 * @returns The CSS modifier string (`prohibited`, `restricted`, `danger`, or `other`).
 */
function getAirspaceCssClass(flags: number): string {
  if (flags & Flags.AirspaceProhibited) {
    return `prohibited`;
  }
  if (flags & Flags.AirspaceRestricted) {
    return `restricted`;
  }
  if (flags & Flags.AirspaceDanger) {
    return `danger`;
  }
  return `other`;
}

/**
 * Simplifies a sequence of 2D points by dropping intermediate collinear points
 * within a tolerance (0.2px), returning an SVG path string segment.
 * Coordinates are formatted without redundant trailing zeroes.
 *
 * @param points - Array of [x, y] coordinates.
 * @param toleranceSq - Maximum squared perpendicular distance to allow dropping a point.
 * @returns SVG path string segment (e.g. "0,81L1,58.6L4,0.1...").
 */
export function pointsToSvgPath(points: [number, number][], toleranceSq = 0.04): string {
  if (toleranceSq <= 0 || points.length <= 2) {
    return points.map(([x, y]) => `${x},${y}`).join(' ');
  }
  const simplified: [number, number][] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const [x0, y0] = simplified[simplified.length - 1];
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];

    const cross = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    const distSq = (x2 - x0) ** 2 + (y2 - y0) ** 2;
    if (distSq > 0 && (cross * cross) / distSq <= toleranceSq) {
      continue;
    }
    simplified.push(points[i]);
  }
  simplified.push(points[points.length - 1]);
  return simplified.map(([x, y]) => `${x},${y}`).join(' ');
}

/**
 * Whether `target` uses the arrow keys itself: a text field, a select or an editable element.
 */
function isEditable(target: EventTarget | undefined): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

/**
 * Converts lines to an SVG path `d` attribute, one `M` command per line.
 */
function linesToSvgPath(lines: [number, number][][]): string {
  return lines.map((points) => `M${pointsToSvgPath(points)}`).join(' ');
}

/**
 * Returns the value of `ySeries` at `w` between the fixes `idx` and `nextIdx`.
 *
 * Values are interpolated when the scale allows it, otherwise the value of the nearest fix is used.
 */
function sampleY(yScale: ChartYScale, ySeries: number[], idx: number, nextIdx: number, w: number): number {
  const y1 = ySeries[idx];
  const y2 = ySeries[nextIdx];
  return yScale.canInterpolate(y1, y2) ? lerp(y1, y2, w) : w < 0.5 ? y1 : y2;
}

/**
 * Interactive SVG elevation, speed, vario, and glide ratio profile chart for flight tracks.
 *
 * Renders flight paths, ground elevation, airspace intersections, time & metric axes,
 * playback controls, and a synchronized time scrubber cursor.
 */
@customElement('chart-element')
export class ChartElement extends LitElement {
  @property({ attribute: false })
  tracks: ChartTrack[] = [];
  @property({ attribute: false })
  chartYAxis: ChartYAxis = ChartYAxis.Altitude;
  @property({ attribute: false })
  timeSec = 0;
  @property({ attribute: false })
  currentTrackId?: string;
  @property({ attribute: false })
  minTimeSec?: number;
  @property({ attribute: false })
  maxTimeSec?: number;
  @property({ attribute: false })
  minY?: number;
  @property({ attribute: false })
  maxY?: number;
  @property({ attribute: false })
  units?: units.Units;
  @property({ attribute: false })
  airspaceFilter: AirspaceFilter = FREE_FLIGHT_FILTER;

  private get isLive(): boolean {
    return this.tracks.some((t) => t.isLive);
  }

  @state()
  private width = 0;
  @state()
  private height = 0;
  @state()
  private playSpeed = 64;
  @state()
  private playTimer?: number;
  // Whether the pointer is over the chart: the arrow keys move along the track only then.
  private pointerInside = false;
  // Time range zoomed in with a mouse drag, the whole tracks are shown when undefined.
  @state()
  private zoom?: TimeRange;
  // Mouse drag in progress: X where it started and, once the mouse moved enough, the X it is at.
  @state()
  private drag?: { startX: number; endX?: number };

  // Last time the track animation was paused, corresponding timestamp, and rAF accumulators.
  private lastPauseMs = 0;
  private lastPauseTimestampSec = 0;
  private lastFrameMs = 0;
  private playbackTimeSec = 0;
  private lastDispatchedRoundedSec = 0;

  @query('#chart')
  private chartElement?: SVGSVGElement;
  @query('#thumb')
  private thumbElement?: HTMLDivElement;

  private chartRect?: DOMRect;

  // Throttle timestamp updates.
  private nextTimestampUpdate = 0;
  private sizeListener = () => this.updateSize();
  private pointerEnterListener = () => this.handlePointerEnter();
  private pointerLeaveListener = () => this.handlePointerLeave();
  private keyDownListener = (e: KeyboardEvent) => this.handleKeyDown(e);
  private resizeObserver?: ResizeObserver;

  // Bounds are fixed by the scale, or default to the values derived from `tracks` when not provided by the parent.
  private get computedMinY(): number {
    return this.yScale.domain?.[0] ?? this.minY ?? getChartMinY(this.tracks, this.chartYAxis);
  }

  private get computedMaxY(): number {
    return this.yScale.domain?.[1] ?? this.maxY ?? getChartMaxY(this.tracks, this.chartYAxis);
  }

  /** Start of the displayed time range: the zoomed range, or the whole tracks. */
  private get computedMinTimeSec(): number {
    return this.zoom?.minTimeSec ?? this.fullMinTimeSec;
  }

  /** End of the displayed time range: the zoomed range, or the whole tracks. */
  private get computedMaxTimeSec(): number {
    return this.zoom?.maxTimeSec ?? this.fullMaxTimeSec;
  }

  private get fullMinTimeSec(): number {
    return this.minTimeSec ?? getChartMinTimeSec(this.tracks);
  }

  private get fullMaxTimeSec(): number {
    return this.maxTimeSec ?? getChartMaxTimeSec(this.tracks);
  }

  /**
   * Returns the series plotted on the Y axis for the current chart mode.
   *
   * @param track - The track to plot.
   * @returns The per-fix values, `undefined` when not available.
   */
  private getYSeries(track: ChartTrack): number[] | undefined {
    switch (this.chartYAxis) {
      case ChartYAxis.Speed:
        return track.vx;
      case ChartYAxis.Vario:
        return track.vz;
      case ChartYAxis.GlideRatio:
        return track.gr;
      default:
        return track.alt;
    }
  }

  /** Scale of the current Y axis. */
  private get yScale(): ChartYScale {
    return this.chartYAxis === ChartYAxis.GlideRatio ? slopeScale : linearScale;
  }

  private getYUnit(): units.DistanceUnit | units.SpeedUnit {
    const logUnits = this.units;
    switch (this.chartYAxis) {
      case ChartYAxis.Speed:
        return logUnits?.speed ?? units.SpeedUnit.KilometersPerHour;
      case ChartYAxis.Vario:
        return logUnits?.vario ?? units.SpeedUnit.MetersPerSecond;
      default:
        return logUnits?.altitude ?? units.DistanceUnit.Meters;
    }
  }

  static get styles(): CSSResult[] {
    return [
      css`
        :host {
          display: block;
          width: 100%;
          height: 100%;
          position: relative;
          font:
            12px 'Nobile',
            verdana,
            sans-serif;
        }
        #chart {
          touch-action: none;
        }
        .paths {
          fill: none;
        }
        .selection {
          fill: #1976d2;
          fill-opacity: 0.15;
          pointer-events: none;
        }
        .gnd {
          stroke: #755445;
          fill: #755445;
          fill-opacity: 0.8;
        }
        .asp {
          stroke: #808080;
          fill: #808080;
          fill-opacity: 0.2;
          stroke-opacity: 0.3;
        }
        .asp.prohibited {
          stroke: #bf4040;
          fill: #bf4040;
        }
        .asp.restricted {
          stroke: #bfbf40;
          fill: #bfbf40;
        }
        .asp.danger {
          stroke: #bf8040;
          fill: #bf8040;
        }
        .axis {
          stroke: lightgray;
          fill: none;
          stroke-width: 0.5px;
        }
        .ticks {
          font: 12px sans-serif;
          user-select: none;
          pointer-events: none;
          fill: black;
          stroke: white;
          stroke-width: 4px;
          paint-order: stroke fill;
        }
        #thumb {
          position: absolute;
          top: 0;
          bottom: 0;
          left: 0;
          width: 1.5px;
          background: gray;
          pointer-events: none;
          will-change: transform;
          transform: translateX(0px);
        }
        path {
          stroke-linecap: round;
          stroke-linejoin: round;
          stroke-opacity: 0.6;
          stroke-width: 1;
        }
        path.active {
          stroke-width: 1.5;
          stroke-opacity: 1;
        }
        #ct {
          position: absolute;
          top: 3px;
          right: 3px;
          height: 1px;
        }
        select {
          font: inherit;
          clear: both;
          float: right;
        }
        .control {
          display: block;
          float: right;
          border: 1px inset #555;
          padding: 4px;
          margin: 2px 2px 0 0;
          text-align: right;
          border-radius: 4px;
          opacity: 0.5;
          user-select: none;
          background-color: white;
          clear: both;
          cursor: pointer;
        }
        .control:hover {
          background-color: #adff2f;
          opacity: 0.9;
        }
        .hidden-mobile {
          display: inline-block;
        }
        @media (max-width: 767px) {
          .hidden-mobile {
            display: none;
          }
        }
      `,
    ];
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener('pointerenter', this.pointerEnterListener);
    this.addEventListener('pointerleave', this.pointerLeaveListener);
    window.addEventListener('keydown', this.keyDownListener);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.sizeListener);
      this.resizeObserver.observe(this);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener('pointerenter', this.pointerEnterListener);
    this.removeEventListener('pointerleave', this.pointerLeaveListener);
    window.removeEventListener('keydown', this.keyDownListener);
    this.pointerInside = false;
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.stopPlayback();
  }

  shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.has('timeSec')) {
      // Moving the zoomed range adds `zoom` to `changedProps`.
      this.followTime();
      if (this.playTimer != null && Math.round(this.timeSec) !== this.lastDispatchedRoundedSec) {
        this.playbackTimeSec = this.timeSec;
        this.lastDispatchedRoundedSec = Math.round(this.timeSec);
      }
      // Only move the thumb when the time changes, without re-rendering.
      this.positionThumb();
      changedProps.delete('timeSec');
    }
    // Note: `LitElement#shouldUpdate()` is always true
    return changedProps.size === 0 ? false : super.shouldUpdate(changedProps);
  }

  /**
   * Shows the whole tracks again when other tracks are displayed, and keeps the zoomed range within the tracks when
   * their time range changes (i.e. live tracks).
   */
  protected willUpdate(changedProps: PropertyValues): void {
    if (this.zoom == null) {
      return;
    }
    if (changedProps.has('tracks')) {
      const previousIds = ((changedProps.get('tracks') as ChartTrack[] | undefined) ?? []).map((t) => t.id).join();
      if (previousIds !== this.tracks.map((t) => t.id).join()) {
        this.zoom = undefined;
        return;
      }
    }
    if (changedProps.has('tracks') || changedProps.has('minTimeSec') || changedProps.has('maxTimeSec')) {
      this.moveZoom(this.zoom.minTimeSec);
    }
  }

  /**
   * Re-positions the thumb after rendering, as the width and the time range may have changed.
   */
  protected updated(): void {
    this.positionThumb();
  }

  /**
   * Moves the thumb indicator to the X coordinate of the current `timeSec`.
   */
  private positionThumb(): void {
    if (this.thumbElement) {
      this.thumbElement.style.transform = `translateX(${this.getXAtTimeSec(this.timeSec)}px)`;
    }
  }

  protected render(): TemplateResult {
    return html`
      <svg
        id="chart"
        xmlns="http://www.w3.org/2000/svg"
        @pointermove=${this.handlePointerMove}
        @pointerdown=${this.handlePointerDown}
        @pointerup=${this.handlePointerUp}
        @lostpointercapture=${this.handleLostPointerCapture}
        @dblclick=${this.handleDoubleClick}
        @wheel=${this.handleMouseWheel}
        width=${this.width}
        height=${this.height}
      >
        <defs>
          <filter id="shadow-active">
            <feGaussianBlur in="SourceAlpha" stdDeviation="1.5"></feGaussianBlur>
            <feMerge>
              <feMergeNode></feMergeNode>
              <feMergeNode in="SourceGraphic"></feMergeNode>
            </feMerge>
          </filter>
          <filter id="shadow">
            <feGaussianBlur in="SourceAlpha" stdDeviation="0.5"></feGaussianBlur>
            <feMerge>
              <feMergeNode></feMergeNode>
              <feMergeNode in="SourceGraphic"></feMergeNode>
            </feMerge>
          </filter>
        </defs>
        <rect width="100%" height="100%" fill="white" />
        ${guard(
          [
            this.tracks,
            this.currentTrackId,
            this.airspaceFilter,
            this.width,
            this.height,
            this.chartYAxis,
            this.minY,
            this.maxY,
            this.minTimeSec,
            this.maxTimeSec,
            this.zoom,
          ],
          () => svg`<g class="paths">${this.paths()}</g>`,
        )}
        ${guard(
          [
            this.tracks,
            this.width,
            this.height,
            this.chartYAxis,
            this.minY,
            this.maxY,
            this.minTimeSec,
            this.maxTimeSec,
            this.zoom,
            this.units,
            this.isLive,
          ],
          () => svg`<g class="axis">${this.axis()}</g>
        <g class="ticks">${this.yTexts()}${this.xTexts()}</g>`,
        )}
        ${this.selectionRect()}
      </svg>
      <div id="thumb"></div>
      <div id="ct">
        <select @change=${this.handleYChange}>
          <option value=${ChartYAxis.Altitude} ?selected=${this.chartYAxis === ChartYAxis.Altitude}>Altitude</option>
          <option value=${ChartYAxis.Speed} ?selected=${this.chartYAxis === ChartYAxis.Speed}>Speed</option>
          <option value=${ChartYAxis.Vario} ?selected=${this.chartYAxis === ChartYAxis.Vario}>Vario</option>
          <option value=${ChartYAxis.GlideRatio} ?selected=${this.chartYAxis === ChartYAxis.GlideRatio}>
            Glide ratio
          </option>
        </select>
        <div class="control">
          <span
            @click=${() => (this.playSpeed = Math.max(MIN_SPEED_FACTOR, this.playSpeed / 2))}
            style=${`visibility: ${this.playSpeed == MIN_SPEED_FACTOR ? 'hidden' : 'visible'}`}
            >${svgIcon(chevronDownIcon, { size: '2x' })}</span
          >
          <span class="hidden-mobile" style="vertical-align: .3em;">${this.playSpeed}x</span>
          <span
            @click=${() => (this.playSpeed = Math.min(MAX_SPEED_FACTOR, this.playSpeed * 2))}
            style=${`visibility: ${this.playSpeed == MAX_SPEED_FACTOR ? 'hidden' : 'visible'}`}
            >${svgIcon(chevronUpIcon, { size: '2x' })}</span
          >
          <span @click="${this.handlePlay}">${svgIcon(this.playTimer ? pauseIcon : playIcon, { size: '2x' })}</span>
        </div>
      </div>
    `;
  }

  protected firstUpdated(): void {
    // Wait for the element to get a size.
    // Then `updateSize()` will trigger a re-render by updating properties.
    // It helps with Safari which needs explicit width and height.
    const timeout = Date.now() + 5000;
    const waitForSize = () => {
      if (this.clientWidth > 0) {
        this.updateSize();
      } else if (Date.now() < timeout) {
        setTimeout(waitForSize, 50);
      }
    };
    waitForSize();
  }

  /**
   * Generates SVG path elements for the elevation profiles of all tracks.
   *
   * Draws ground elevation when a single track is in altitude mode, and highlights
   * the active track. Supports short active segments with at least two fixes.
   *
   * @returns Array of SVG template results representing track and terrain paths.
   */
  private paths(): TemplateResult[] {
    const paths: TemplateResult[] = [];

    // Do not render before the width is set.
    if (this.tracks.length == 0 || this.width < 50) {
      return paths;
    }

    let activePath: SVGTemplateResult | undefined;

    // Display the gnd elevation only if there is a single track & mode is altitude
    const displayGndAlt = this.tracks.length == 1 && this.chartYAxis == ChartYAxis.Altitude;

    this.tracks.forEach((track) => {
      const times = track.timeSec;
      const len = times.length;
      // At least 2 points are required to define a line segment on the chart.
      if (len < 2) {
        return;
      }
      // Span of the track on the X axis.
      const offsetSeconds = track.offsetSeconds ?? 0;
      const minX = this.getXAtTimeSec(times[0], offsetSeconds);
      const maxX = this.getXAtTimeSec(times[len - 1], offsetSeconds);

      const yScale = this.yScale;
      const ySeries = this.getYSeries(track);
      // The glide ratio series is missing until the wasm is loaded: draw nothing for the track.
      if (yScale.requiresSeries && !ySeries) {
        return;
      }
      // Only the visible part of the track is computed (the time range may be zoomed in).
      const startX = Math.max(minX, 0);
      const endX = Math.min(maxX, this.width);
      if (startX > endX) {
        return;
      }
      const trackGndAlt = displayGndAlt && track.gndAlt?.length === len ? track.gndAlt : undefined;

      const trackLines = new ChartLines();
      const gndPoints: [number, number][] | undefined = trackGndAlt
        ? [[startX, Math.round(this.getYAtHeight(this.computedMinY) * 10) / 10]]
        : undefined;

      if (trackGndAlt && track.airspaces) {
        paths.push(...this.airspacePaths(track));
      }

      // Single monotonic cursor across pixels, from the first visible fix: no per-pixel binary searches.
      let idx = findIndexes(times, this.getTimeSecAtX(startX) + offsetSeconds).beforeIndex;
      for (let x = startX; x <= endX; x++) {
        const timeSec = this.getTimeSecAtX(x) + offsetSeconds;
        while (idx + 1 < len && times[idx + 1] <= timeSec) {
          idx++;
        }
        const nextIdx = idx + 1 < len && timeSec > times[idx] ? idx + 1 : idx;
        const t1 = times[idx];
        const t2 = times[nextIdx];
        const w = t1 === t2 ? 0 : (timeSec - t1) / (t2 - t1);

        const y = ySeries ? sampleY(yScale, ySeries, idx, nextIdx, w) : 0;
        if (yScale.isDrawn(y)) {
          trackLines.add([x, Math.round(this.getYAtHeight(y) * 10) / 10]);
        } else {
          trackLines.gap();
        }

        if (trackGndAlt && gndPoints) {
          const rawBefore = trackGndAlt[idx];
          const rawAfter = trackGndAlt[nextIdx];
          const gBefore = isGroundAltitudeValid(rawBefore) ? rawBefore : track.alt[idx];
          const gAfter = isGroundAltitudeValid(rawAfter) ? rawAfter : track.alt[nextIdx];
          const gndAlt = lerp(gBefore, gAfter, w);
          gndPoints.push([x, Math.round(this.getYAtHeight(gndAlt) * 10) / 10]);
        }
      }
      // When minX equals maxX, append the end fix to guarantee at least two path coordinates.
      const yEnd = ySeries ? ySeries[len - 1] : 0;
      if (yScale.isDrawn(yEnd)) {
        trackLines.completeSinglePoint([endX, Math.round(this.getYAtHeight(yEnd) * 10) / 10]);
      }
      const lines = trackLines.finish();
      if (gndPoints) {
        gndPoints.push([endX, Math.round(this.getYAtHeight(this.computedMinY) * 10) / 10]);
        paths.push(svg`<path class=gnd d=${`M${pointsToSvgPath(gndPoints)}`}></path>`);
      }
      if (lines.length === 0) {
        return;
      }
      const trackColor = track.color ?? 'black';
      const trackD = linesToSvgPath(lines);
      if (track.id == this.currentTrackId) {
        activePath = svg`<path class='active' stroke=${trackColor} filter=url(#shadow-active)
          d=${trackD}></path>`;
      } else {
        paths.push(svg`<path stroke=${trackColor} d=${trackD} filter=url(#shadow)></path>`);
      }
    });

    // The active path should be drawn last to be on top of others.
    if (activePath) {
      paths.push(activePath);
    }

    return paths;
  }

  /**
   * Computes the SVG path elements for airspaces intersected by the given track.
   *
   * @param track - The track whose airspaces to render.
   * @returns An array of SVG path template results.
   */
  private airspacePaths(track: ChartTrack): SVGTemplateResult[] {
    const airspaces = track.airspaces;
    if (airspaces == null) {
      return [];
    }
    const paths: SVGTemplateResult[] = [];

    for (let i = 0; i < airspaces.startSec.length; i++) {
      if (
        !isAirspaceVisible(
          {
            icaoClass: airspaces.icaoClass[i],
            type: airspaces.type[i],
            openClassE: Boolean(airspaces.flags[i] & Flags.OpenClassE),
          },
          this.airspaceFilter,
        )
      ) {
        continue;
      }
      const startSec = airspaces.startSec[i];
      const endSec = airspaces.endSec[i];
      const top = airspaces.top[i];
      const bottom = airspaces.bottom[i];
      const flags = airspaces.flags[i];
      const topRefGnd = flags & Flags.TopRefGnd;
      const bottomRefGnd = flags & Flags.FloorRefGnd;
      // When the bottom references the ground, it could be above the top at high elevations.
      // So we need to clamp it to the top. Same thing for the top
      const clampTo = {
        minAlt: bottomRefGnd ? Number.MIN_SAFE_INTEGER : bottom,
        maxAlt: topRefGnd ? Number.MAX_SAFE_INTEGER : top,
      };
      const coords = [
        // Bottom line
        ...this.aspLine(track, startSec, endSec, bottom, bottomRefGnd, clampTo),
        // Top line
        ...this.aspLine(track, endSec, startSec, top, topRefGnd, clampTo),
      ];
      if (coords.length < 4) {
        continue;
      }
      coords.push(coords[0]);
      const aspPoints: [number, number][] = coords.map(([timeSec, alt]) => [
        Math.round(this.getXAtTimeSec(timeSec) * 10) / 10,
        Math.round(this.getYAtHeight(alt) * 10) / 10,
      ]);
      paths.push(
        svg`<path data-start=${startSec} data-end=${endSec} class=${`asp ${getAirspaceCssClass(
          flags,
        )}`} d=${`M${pointsToSvgPath(aspPoints, 0)}`}></path>`,
      );
    }

    return paths;
  }

  /**
   * Generates sample points for an airspace top or bottom boundary line,
   * factoring in terrain altitude when the boundary is AGL (above ground level).
   *
   * @param track - The flight track.
   * @param startSec - Start timestamp of the airspace segment.
   * @param endSec - End timestamp of the airspace segment.
   * @param alt - Boundary altitude value in meters.
   * @param refGnd - Whether the boundary references ground elevation (AGL).
   * @param clampTo - Altitude limits to clamp the line within.
   * @returns Array of `[timeSec, altitude]` coordinates.
   */
  private aspLine(
    track: ChartTrack,
    startSec: number,
    endSec: number,
    alt: number,
    refGnd: number,
    clampTo: { minAlt: number; maxAlt: number },
  ): Array<[number, number]> {
    const times = track.timeSec;
    const len = times.length;
    const gndAlts = track.gndAlt;
    if (!refGnd || !gndAlts || len === 0) {
      return [
        [startSec, alt],
        [endSec, alt],
      ];
    }
    let reverse = false;
    if (startSec > endSec) {
      [startSec, endSec] = [endSec, startSec];
      reverse = true;
    }
    // Only the visible part of the line is computed (the time range may be zoomed in).
    const startX = Math.max(this.getXAtTimeSec(startSec), 0);
    const endX = Math.min(this.getXAtTimeSec(endSec), this.width);
    const points: Array<[number, number]> = [];
    let idx = findIndexes(times, this.getTimeSecAtX(startX)).beforeIndex;

    for (let x = startX; x < endX; x++) {
      const timeSec = this.getTimeSecAtX(x);
      while (idx + 1 < len && times[idx + 1] <= timeSec) {
        idx++;
      }
      const nextIdx = idx + 1 < len && timeSec > times[idx] ? idx + 1 : idx;
      const t1 = times[idx];
      const t2 = times[nextIdx];
      const w = t1 === t2 ? 0 : (timeSec - t1) / (t2 - t1);
      const gBefore = isGroundAltitudeValid(gndAlts[idx]) ? gndAlts[idx] : track.alt[idx];
      const gAfter = isGroundAltitudeValid(gndAlts[nextIdx]) ? gndAlts[nextIdx] : track.alt[nextIdx];
      const gndAlt = lerp(gBefore, gAfter, w);
      let altitude = alt + gndAlt;
      altitude = Math.min(clampTo.maxAlt, altitude);
      altitude = Math.max(clampTo.minAlt, altitude);
      points.push([timeSec, altitude]);
    }
    return reverse ? points.reverse() : points;
  }

  /**
   * Computes the Y-axis tick values and formatted pixel Y positions.
   *
   * Shared between grid lines and text labels to avoid calculating ticks twice.
   */
  private getYAxisTicks(): Array<{ tick: number; yStr: string }> {
    if (this.tracks.length === 0) {
      return [];
    }
    return this.yScale.ticks(this.computedMinY, this.computedMaxY).map((tick) => ({
      tick,
      yStr: this.getYAtHeight(tick).toFixed(1),
    }));
  }

  /**
   * Renders horizontal grid lines across the chart Y axis.
   *
   * @returns An array of SVG line template results.
   */
  private axis(): TemplateResult[] {
    return this.getYAxisTicks().map(({ yStr }) => svg`<line y1=${yStr} x2=${this.width} y2=${yStr}></line>`);
  }

  /**
   * Generates Y-axis label text SVG elements with white outline for readability.
   *
   * @returns An array of SVG text template results.
   */
  private yTexts(): TemplateResult[] {
    const yUnit = this.getYUnit();
    return this.getYAxisTicks().map(({ tick, yStr }) => {
      const label = this.yScale.formatTick(tick, yUnit);
      return this.yScale.centerTickLabels
        ? svg`<text x=5 y=${yStr} dominant-baseline=middle>${label}</text>`
        : svg`<text x=5 y=${yStr} dy=-2>${label}</text>`;
    });
  }

  /**
   * Generates X-axis time label text SVG elements along the bottom of the chart.
   * For live tracks, also renders a right-aligned age label ("now" or "now - Xmin")
   * and skips any overlapping tick labels.
   *
   * @returns An array of SVG text template results.
   */
  private xTexts(): TemplateResult[] {
    const texts: TemplateResult[] = [];

    if (this.tracks.length > 0) {
      const minuteInSec = 60;

      // Push minTs 60px right to avoid writing over the alt scale
      const minSec = this.getTimeSecAtX(60);
      const timeSpan = this.computedMaxTimeSec - minSec;
      // At max 6 ticks, with a minimum spacing of 1 minute between them, or of 10 seconds when zoomed in.
      const minTickSpan = timeSpan / 6;
      const tickSpan =
        SECOND_TICK_SPANS_SEC.find((span) => span >= minTickSpan) ??
        Math.max(minuteInSec, Math.ceil(minTickSpan / minuteInSec) * minuteInSec);
      const formatter = tickSpan < minuteInSec ? hourMinuteSecondFormatter : hourMinuteFormatter;
      const startTime = Math.ceil(minSec / tickSpan) * tickSpan;

      let rightLabel = '';
      let rightLabelX = 0;
      let rightLabelLeftEdge = Infinity;

      // The age of the last fix is only shown when the displayed range reaches it (it may be zoomed in).
      if (this.isLive && this.fullMaxTimeSec > 0 && this.computedMaxTimeSec >= this.fullMaxTimeSec) {
        const nowSec = Date.now() / 1000;
        const ageMin = Math.round((nowSec - this.fullMaxTimeSec) / 60);
        if (ageMin <= 90) {
          rightLabel = ageMin <= 0 ? 'now' : `${units.formatDurationMin(ageMin)} ago`;
          rightLabelX = this.width - 4;
          // Estimate label width: ~8px per character in 12px font, plus margin
          const approxWidth = Math.max(rightLabel.length * 8, 35);
          rightLabelLeftEdge = rightLabelX - approxWidth;
        }
      }

      for (let timeSec = startTime; timeSec < this.computedMaxTimeSec; timeSec += tickSpan) {
        const x = this.getXAtTimeSec(timeSec);
        // Skip tick label if it would overlap with the rightmost live label.
        // Tick label is centered at x (approx width ~ 60px, so right edge is x + 30).
        if (rightLabel && x + 30 >= rightLabelLeftEdge) {
          continue;
        }
        const dateStr = formatter.format(timeSec * 1000);
        texts.push(svg`<text text-anchor=middle y=${this.height} x=${x.toFixed(1)} dy=-4>${dateStr}</text>`);
      }

      // Add the rightmost live label if it doesn't overlap with the left scale (x > 70).
      if (rightLabel && rightLabelLeftEdge > 70) {
        texts.push(svg`<text text-anchor=end y=${this.height} x=${rightLabelX.toFixed(1)} dy=-4>${rightLabel}</text>`);
      }
    }

    return texts;
  }

  /**
   * Synchronizes internal width and height with the component's client dimensions.
   */
  private updateSize(): void {
    this.width = this.clientWidth;
    this.height = this.clientHeight;
    this.chartRect = this.chartElement?.getBoundingClientRect();
  }

  /**
   * Stops active playback animation if running.
   */
  private stopPlayback(): void {
    if (this.playTimer != null) {
      cancelAnimationFrame(this.playTimer);
      this.playTimer = undefined;
    }
  }

  /**
   * Toggles track replay playback on or off.
   */
  private handlePlay(): void {
    // The playback starts from the displayed range (it may be zoomed in) and goes on to the end of the tracks.
    const minTimeSec = this.computedMinTimeSec;
    const maxTimeSec = this.fullMaxTimeSec;
    if (this.playTimer != null) {
      this.stopPlayback();
      this.lastPauseMs = Date.now();
    } else {
      // Restart from the beginning if play has not been used for 30s, otherwise resume within the displayed range.
      const startTimeSec =
        this.lastPauseMs < Date.now() - 30 * 1000 || this.timeSec == maxTimeSec
          ? minTimeSec
          : clamp(this.lastPauseTimestampSec, minTimeSec, this.computedMaxTimeSec);
      this.playbackTimeSec = startTimeSec;
      this.lastPauseTimestampSec = startTimeSec;
      this.lastDispatchedRoundedSec = Math.round(startTimeSec);
      this.dispatchEvent(new CustomEvent('move', { detail: { timeSec: startTimeSec } }));
      this.lastFrameMs = performance.now();
      this.playTimer = requestAnimationFrame((now) => this.playTick(now));
    }
  }

  /**
   * Advances the playback timestamp using elapsed frame time and dispatches a move event.
   *
   * @param nowMs - High-resolution timestamp passed by `requestAnimationFrame`.
   */
  private playTick(nowMs: number): void {
    const dtSec = clamp((nowMs - this.lastFrameMs) / 1000, 0, MAX_FRAME_DELTA_SEC);
    this.lastFrameMs = nowMs;
    const maxTimeSec = this.fullMaxTimeSec;
    this.playbackTimeSec += dtSec * this.playSpeed;
    if (this.playbackTimeSec >= maxTimeSec) {
      this.playbackTimeSec = maxTimeSec;
      this.stopPlayback();
      this.lastPauseMs = 0;
    } else {
      this.playTimer = requestAnimationFrame((now) => this.playTick(now));
    }
    this.lastPauseTimestampSec = this.playbackTimeSec;
    const roundedSec = Math.round(this.playbackTimeSec);
    if (roundedSec !== this.lastDispatchedRoundedSec || this.playbackTimeSec === maxTimeSec) {
      this.lastDispatchedRoundedSec = roundedSec;
      this.dispatchEvent(new CustomEvent('move', { detail: { timeSec: this.playbackTimeSec } }));
    }
  }

  /**
   * Handles user selection of a different Y-axis metric (Altitude, Speed, Vario, or Glide ratio).
   *
   * @param e - The select change event.
   */
  private handleYChange(e: Event): void {
    const y = Number((e.target as HTMLSelectElement).value) as ChartYAxis;
    this.dispatchEvent(new CustomEvent('select-y', { detail: { y } }));
  }

  /**
   * Converts a timestamp in seconds to an X coordinate in pixels.
   *
   * @param timeSec - Epoch timestamp in seconds.
   * @param offsetSec - Optional offset in seconds (e.g. for multi-day tracks).
   * @returns Pixel X position.
   */
  private getXAtTimeSec(timeSec: number, offsetSec = 0): number {
    const timeSpan = this.computedMaxTimeSec - this.computedMinTimeSec;
    return timeSpan === 0 ? 0 : Math.round(((timeSec - offsetSec - this.computedMinTimeSec) / timeSpan) * this.width);
  }

  /**
   * Converts an X coordinate in pixels to a timestamp in seconds.
   *
   * @param x - Pixel X position.
   * @returns Epoch timestamp in seconds.
   */
  private getTimeSecAtX(x: number): number {
    return this.width === 0
      ? this.computedMinTimeSec
      : (x / this.width) * (this.computedMaxTimeSec - this.computedMinTimeSec) + this.computedMinTimeSec;
  }

  /**
   * Converts a metric value (height, speed, vario) to a Y coordinate in pixels.
   *
   * @param height - Value in metric units.
   * @returns Pixel Y position (inverted SVG coordinate).
   */
  private getYAtHeight(height: number): number {
    return this.yScale.toFraction(height, this.computedMinY, this.computedMaxY) * this.height;
  }

  private handlePointerEnter(): void {
    this.pointerInside = true;
  }

  private handlePointerLeave(): void {
    this.pointerInside = false;
  }

  /**
   * Moves along the active track with the arrow keys while the pointer is over the chart.
   *
   * Right/left go to the next/previous fix (with Shift: the fix one minute later/earlier), up/down to the
   * first/last fix. The keys are left untouched (i.e. to the map) when the pointer is not over the chart, and to
   * a focused text field or select.
   *
   * @param e - Keyboard event, listened to on the window.
   */
  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.pointerInside || e.ctrlKey || e.metaKey || e.altKey || isEditable(e.composedPath()[0])) {
      return;
    }
    const timeSec = this.getTimeSecForKey(e.key, e.shiftKey ? SHIFT_STEP_SEC : 0);
    if (timeSec == null) {
      return;
    }
    e.preventDefault();
    this.dispatchEvent(new CustomEvent('move', { detail: { timeSec } }));
  }

  /**
   * Returns the time of the fix of the active track to move to for an arrow key.
   *
   * @param key - `KeyboardEvent.key`.
   * @param stepSec - Minimum time step for right/left, `0` to go to the adjacent fix.
   * @returns The time in seconds on the chart time axis, `undefined` for other keys or without track.
   */
  private getTimeSecForKey(key: string, stepSec: number): number | undefined {
    const track = this.tracks.find((t) => t.id === this.currentTrackId) ?? this.tracks[0];
    const times = track?.timeSec;
    if (times == null || times.length === 0) {
      return undefined;
    }
    // The fixes of a track are drawn `offsetSeconds` earlier on the chart time axis.
    const offsetSeconds = track.offsetSeconds ?? 0;
    const timeSec = this.timeSec + offsetSeconds;
    const last = times.length - 1;
    let index: number;
    switch (key) {
      case 'ArrowUp':
        index = 0;
        break;
      case 'ArrowDown':
        index = last;
        break;
      case 'ArrowRight':
        index = Math.min(
          last,
          stepSec > 0
            ? findFirstIndex(times, timeSec + stepSec, Comparison.GREATER_EQUAL)
            : findFirstIndex(times, timeSec, Comparison.GREATER),
        );
        break;
      case 'ArrowLeft':
        index = Math.max(
          0,
          (stepSec > 0
            ? findFirstIndex(times, timeSec - stepSec, Comparison.GREATER)
            : findFirstIndex(times, timeSec, Comparison.GREATER_EQUAL)) - 1,
        );
        break;
      default:
        return undefined;
    }
    return times[index] - offsetSeconds;
  }

  /**
   * Handles pointer down events on the chart to pin and scrub the time position.
   *
   * @param e - Pointer mouse event.
   */
  private handlePointerDown(e: PointerEvent): void {
    const { x, timeSec } = this.getCoordinatesFromEvent(e);
    if (e.pointerType === 'mouse') {
      if (e.button === 0) {
        // The time is pinned on pointer up, unless the mouse is dragged to select a time range to zoom in.
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        this.drag = { startX: clamp(x, 0, this.width) };
      }
    } else {
      this.dispatchEvent(new CustomEvent('pin', { detail: { timeSec } }));
    }
    this.dispatchEvent(new CustomEvent('move', { detail: { timeSec } }));
  }

  /**
   * Ends a mouse click (pins the time) or a mouse drag (zooms in the selected time range).
   *
   * @param e - Pointer event.
   */
  private handlePointerUp(e: PointerEvent): void {
    const drag = this.drag;
    if (drag == null) {
      return;
    }
    this.drag = undefined;
    if (drag.endX == null) {
      const { timeSec } = this.getCoordinatesFromEvent(e);
      this.dispatchEvent(new CustomEvent('pin', { detail: { timeSec } }));
      return;
    }
    const minTimeSec = this.getTimeSecAtX(Math.min(drag.startX, drag.endX));
    const maxTimeSec = this.getTimeSecAtX(Math.max(drag.startX, drag.endX));
    if (maxTimeSec - minTimeSec >= MIN_ZOOM_SEC) {
      this.zoom = { minTimeSec, maxTimeSec };
    }
  }

  /**
   * Ends the selection when the pointer is cancelled or the button is released out of reach of the chart (e.g. in
   * another window).
   */
  private handleLostPointerCapture(): void {
    this.drag = undefined;
  }

  /** Shows the whole tracks again. */
  private handleDoubleClick(): void {
    this.zoom = undefined;
  }

  /**
   * Renders the time range being selected with a mouse drag.
   *
   * @returns The selection rectangle, `undefined` when no range is being selected.
   */
  private selectionRect(): SVGTemplateResult | undefined {
    const { startX, endX } = this.drag ?? {};
    if (startX == null || endX == null) {
      return undefined;
    }
    return svg`<rect class="selection" x=${Math.min(startX, endX)} width=${Math.abs(endX - startX)} height="100%"></rect>`;
  }

  /**
   * Moves the zoomed time range to `minTimeSec`, keeping its duration and staying within the tracks.
   *
   * The whole tracks are shown again when the range is not shorter than the tracks.
   *
   * @param minTimeSec - Wanted start of the range.
   */
  private moveZoom(minTimeSec: number): void {
    if (this.zoom == null) {
      return;
    }
    const span = this.zoom.maxTimeSec - this.zoom.minTimeSec;
    if (span >= this.fullMaxTimeSec - this.fullMinTimeSec) {
      this.zoom = undefined;
      return;
    }
    const start = clamp(minTimeSec, this.fullMinTimeSec, Math.max(this.fullMinTimeSec, this.fullMaxTimeSec - span));
    this.zoom = { minTimeSec: start, maxTimeSec: start + span };
  }

  /**
   * Centers the zoomed time range on the current time when it is outside of it (moved with the keyboard, the
   * playback or the map).
   */
  private followTime(): void {
    if (this.zoom == null || (this.timeSec >= this.zoom.minTimeSec && this.timeSec <= this.zoom.maxTimeSec)) {
      return;
    }
    this.moveZoom(this.timeSec - (this.zoom.maxTimeSec - this.zoom.minTimeSec) / 2);
  }

  /**
   * Handles mouse wheel events on the chart to trigger zooming centered at the pointer timestamp.
   *
   * @param e - Wheel event.
   */
  private handleMouseWheel(e: WheelEvent): void {
    e.preventDefault();
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (this.zoom && (horizontal || e.shiftKey)) {
      // Shift + wheel (or a horizontal wheel) pans the zoomed time range.
      const deltaPx = horizontal ? e.deltaX : e.deltaY;
      const span = this.zoom.maxTimeSec - this.zoom.minTimeSec;
      this.moveZoom(this.zoom.minTimeSec + (deltaPx / this.width) * span);
      return;
    }
    const { timeSec } = this.getCoordinatesFromEvent(e);
    this.dispatchEvent(new CustomEvent('zoom', { detail: { timeSec, deltaY: e.deltaY } }));
  }

  /**
   * Handles pointer movement over the chart to scrub the timestamp during hover/drag.
   *
   * @param e - Mouse event.
   */
  private handlePointerMove(e: MouseEvent): void {
    if (this.drag && (e.buttons & 1) === 0) {
      // The button was released without a pointerup on the chart.
      this.drag = undefined;
    }
    if (this.drag) {
      const x = clamp(this.getCoordinatesFromEvent(e).x, 0, this.width);
      if (this.drag.endX != null || Math.abs(x - this.drag.startX) > DRAG_THRESHOLD_PX) {
        this.drag = { ...this.drag, endX: x };
      }
    }
    if (this.playTimer == null) {
      const now = Date.now();
      if (now > this.nextTimestampUpdate) {
        const { timeSec } = this.getCoordinatesFromEvent(e);
        this.dispatchEvent(new CustomEvent('move', { detail: { timeSec } }));
        this.nextTimestampUpdate = now + 50;
      }
    }
  }

  /**
   * Extracts chart pixel coordinates and corresponding timestamp from a mouse event.
   *
   * The timestamp is clamped to the chart time range: a drag that leaves the chart keeps emitting pointer events
   * and the time must not be moved past the first/last fix.
   *
   * @param e - Mouse event.
   * @returns Object with x, y, and timeSec.
   */
  private getCoordinatesFromEvent(e: MouseEvent): { x: number; y: number; timeSec: number } {
    // The event target could be any of the children of the element with the listener.
    const { left, top } = this.chartRect ?? (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - left;
    const y = e.clientY - top;
    const timeSec = clamp(this.getTimeSecAtX(x), this.computedMinTimeSec, this.computedMaxTimeSec);
    return { x, y, timeSec };
  }
}
