import { NO_GROUND_ALTITUDE } from '@flyxc/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChartTrack } from './chart-element';
import { ChartElement, ChartYAxis, pointsToSvgPath } from './chart-element';

/**
 * Creates a minimal ChartTrack for unit tests while defaulting required Track bounds.
 */
function makeChartTrack(partial: Partial<ChartTrack> & Pick<ChartTrack, 'id' | 'timeSec' | 'alt'>): ChartTrack {
  const len = partial.timeSec.length;
  return {
    name: partial.id,
    isLive: false,
    lat: Array(len).fill(45),
    lon: Array(len).fill(6),
    minLat: 45,
    maxLat: 45,
    minLon: 6,
    maxLon: 6,
    minAlt: partial.alt.length ? Math.min(...partial.alt) : 0,
    maxAlt: partial.alt.length ? Math.max(...partial.alt) : 0,
    minTimeSec: len ? partial.timeSec[0] : 0,
    maxTimeSec: len ? partial.timeSec[len - 1] : 0,
    maxDistance: 0,
    ...partial,
  };
}

describe('ChartElement', () => {
  it('instantiates ChartElement', () => {
    const el = new ChartElement();
    expect(el).toBeInstanceOf(ChartElement);
    expect(el.chartYAxis).toBe(ChartYAxis.Altitude);
    expect(el.tracks).toEqual([]);
  });

  it('derives minTimeSec and maxTimeSec from track bounds and offsets if not provided', () => {
    const el = new ChartElement();
    const track = makeChartTrack({
      id: 'test',
      color: 'blue',
      timeSec: [100, 200, 300],
      alt: [1000, 1500, 1200],
      offsetSeconds: 50,
    });
    el.tracks = [track];

    expect((el as any).computedMinTimeSec).toBe(50);
    expect((el as any).computedMaxTimeSec).toBe(250);
  });

  it('derives minY and maxY for altitude from track bounds if not provided', () => {
    const el = new ChartElement();
    const track = makeChartTrack({
      id: 'test',
      color: 'blue',
      timeSec: [100, 200, 300],
      alt: [1000, 1500, 1200],
    });
    el.tracks = [track];
    el.chartYAxis = ChartYAxis.Altitude;

    expect((el as any).computedMinY).toBe(1000);
    expect((el as any).computedMaxY).toBe(1500);
  });

  it('uses explicit bounds if provided', () => {
    const el = new ChartElement();
    el.tracks = [
      makeChartTrack({
        id: 'test',
        color: 'blue',
        timeSec: [100, 200, 300],
        alt: [1000, 1500, 1200],
      }),
    ];
    el.minTimeSec = 50;
    el.maxTimeSec = 400;
    el.minY = 800;
    el.maxY = 2000;

    expect((el as any).computedMinTimeSec).toBe(50);
    expect((el as any).computedMaxTimeSec).toBe(400);
    expect((el as any).computedMinY).toBe(800);
    expect((el as any).computedMaxY).toBe(2000);
  });

  it('renders SVG and Y-axis selector with Altitude, Speed, Vario, and Glide ratio options', async () => {
    const el = new ChartElement();
    el.tracks = [
      makeChartTrack({
        id: 'test',
        color: 'red',
        timeSec: [100, 200, 300, 400, 500, 600],
        alt: [1000, 1200, 1300, 1400, 1500, 1600],
        gndAlt: [800, 900, 1000, 1100, 1200, 1300],
      }),
    ];
    document.body.appendChild(el);
    await el.updateComplete;

    const select = el.shadowRoot?.querySelector('select');
    expect(select).not.toBeNull();
    expect(select?.options.length).toBe(4);

    document.body.removeChild(el);
  });

  it('positions the thumb when the time range changes without a time change', async () => {
    const el = new ChartElement();
    el.tracks = [makeChartTrack({ id: 'test', timeSec: [100, 300], alt: [1000, 1200] })];
    el.timeSec = 200;
    document.body.appendChild(el);
    (el as any).width = 400;
    await el.updateComplete;

    const thumb = el.shadowRoot?.querySelector('#thumb') as HTMLElement | null;
    expect(thumb?.style.transform).toBe('translateX(200px)');

    el.maxTimeSec = 500;
    await el.updateComplete;
    expect(thumb?.style.transform).toBe('translateX(100px)');

    document.body.removeChild(el);
  });

  it('does not render live rightmost label for recorded tracks', async () => {
    const el = new ChartElement();
    (el as any).width = 800;
    (el as any).height = 200;
    el.tracks = [
      makeChartTrack({
        id: 'test',
        color: 'blue',
        timeSec: [1000, 2000, 3000],
        alt: [1000, 1500, 1200],
      }),
    ];
    const texts = (el as any).xTexts();
    const rendered = texts.map((t: any) => (t.values ?? []).join('')).join('');
    expect(rendered).not.toContain('now');
  });

  it('renders rightmost live label ("now" or "now - Xmin") and skips overlapping left labels', async () => {
    const el = new ChartElement();
    (el as any).width = 800;
    (el as any).height = 200;
    const nowSec = Math.floor(Date.now() / 1000);
    // Track ended 5 minutes ago
    const maxSec = nowSec - 5 * 60;
    const minSec = maxSec - 3 * 3600;

    el.tracks = [
      makeChartTrack({
        id: 'live-test',
        color: 'green',
        timeSec: [minSec, maxSec],
        alt: [1000, 1500],
        isLive: true,
      }),
    ];

    const texts = (el as any).xTexts();
    const rendered = texts.map((t: any) => t.values?.join('') ?? '').join('');
    expect(rendered).toContain('5min ago');
  });

  it('draws short active segments with 2, 3, or 4 fixes', () => {
    const el = new ChartElement();
    (el as any).width = 400;
    (el as any).height = 100;
    el.currentTrackId = 'short-live';

    // 2 fixes: should render both ground and track paths
    el.tracks = [
      makeChartTrack({
        id: 'short-live',
        color: 'red',
        timeSec: [1000, 1060],
        alt: [1200, 1500],
        gndAlt: [800, 900],
        isLive: true,
      }),
    ];

    let renderedPaths = (el as any).paths();
    expect(renderedPaths.length).toBeGreaterThanOrEqual(1);

    // 3 fixes
    el.tracks = [
      makeChartTrack({
        id: 'short-live',
        color: 'red',
        timeSec: [1000, 1030, 1060],
        alt: [1200, 1350, 1500],
        gndAlt: [800, 850, 900],
        isLive: true,
      }),
    ];
    renderedPaths = (el as any).paths();
    expect(renderedPaths.length).toBeGreaterThanOrEqual(1);

    // 4 fixes
    el.tracks = [
      makeChartTrack({
        id: 'short-live',
        color: 'red',
        timeSec: [1000, 1020, 1040, 1060],
        alt: [1200, 1300, 1400, 1500],
        gndAlt: [800, 830, 870, 900],
        isLive: true,
      }),
    ];
    renderedPaths = (el as any).paths();
    expect(renderedPaths.length).toBeGreaterThanOrEqual(1);
  });

  it('sanitizes NO_GROUND_ALTITUDE when rendering ground path', () => {
    const el = new ChartElement();
    (el as any).width = 400;
    (el as any).height = 100;
    el.tracks = [
      makeChartTrack({
        id: 'live-no-gnd-fix',
        color: 'red',
        timeSec: [1000, 1060],
        alt: [1200, 1500],
        gndAlt: [800, NO_GROUND_ALTITUDE],
        minGndAlt: 800,
        isLive: true,
      }),
    ];

    expect((el as any).computedMinY).toBe(800);
    const renderedPaths = (el as any).paths();
    expect(renderedPaths.length).toBe(2);
    // Ground path should end near alt=1500 rather than exploding to 9999
    const gndPathStr = String(renderedPaths[0].values?.[0] ?? '');
    expect(gndPathStr).not.toContain('NaN');
    expect(gndPathStr).not.toContain('-');
  });

  it('skips tracks with fewer than 2 fixes', () => {
    const el = new ChartElement();
    (el as any).width = 400;
    (el as any).height = 100;

    // 1 fix: cannot define a line segment
    el.tracks = [
      makeChartTrack({
        id: 'single-point',
        color: 'red',
        timeSec: [1000],
        alt: [1200],
      }),
    ];
    expect((el as any).paths()).toHaveLength(0);

    // 0 fixes: empty track
    el.tracks = [
      makeChartTrack({
        id: 'empty',
        color: 'red',
        timeSec: [],
        alt: [],
      }),
    ];
    expect((el as any).paths()).toHaveLength(0);
  });

  it('handles narrow chart and zero time span in xTexts without infinite loop', () => {
    const el = new ChartElement();
    (el as any).width = 100;
    (el as any).height = 100;
    el.tracks = [
      makeChartTrack({
        id: 'short',
        timeSec: [1000, 1000],
        alt: [1000, 1000],
      }),
    ];
    el.minTimeSec = 1000;
    el.maxTimeSec = 1000;

    const texts = (el as any).xTexts();
    expect(Array.isArray(texts)).toBe(true);
  });

  it('renders hourly tick labels for a multi-hour flight', () => {
    const el = new ChartElement();
    (el as any).width = 800;
    (el as any).height = 100;
    // 4 hours flight
    const startSec = 1700000000;
    const endSec = startSec + 4 * 3600;
    el.tracks = [
      makeChartTrack({
        id: 'flight',
        timeSec: [startSec, endSec],
        alt: [1000, 2000],
      }),
    ];
    el.minTimeSec = startSec;
    el.maxTimeSec = endSec;

    const texts = (el as any).xTexts();
    expect(texts.length).toBeGreaterThanOrEqual(2);
    expect(texts.length).toBeLessThanOrEqual(6);
    // Ensure tick labels format as hour:minute without seconds (e.g. "7:00 PM" or "19:00", not "7:00:00 PM")
    for (const t of texts) {
      const label = t.values?.[2];
      expect(label).toBeDefined();
      expect(label).not.toMatch(/:\d\d:\d\d/);
    }
  });

  it('renders ticks for a short 5-minute flight with 1-minute minimum span and at most 6 ticks', () => {
    const el = new ChartElement();
    (el as any).width = 800;
    (el as any).height = 100;
    // 5 minutes flight
    const startSec = 1700000000;
    const endSec = startSec + 5 * 60;
    el.tracks = [
      makeChartTrack({
        id: 'flight',
        timeSec: [startSec, endSec],
        alt: [1000, 2000],
      }),
    ];
    el.minTimeSec = startSec;
    el.maxTimeSec = endSec;

    const texts = (el as any).xTexts();
    expect(texts.length).toBeGreaterThanOrEqual(1);
    expect(texts.length).toBeLessThanOrEqual(6);
  });

  it('renders ticks for a 30-minute flight with at most 6 ticks', () => {
    const el = new ChartElement();
    (el as any).width = 800;
    (el as any).height = 100;
    // 30 minutes flight
    const startSec = 1700000000;
    const endSec = startSec + 30 * 60;
    el.tracks = [
      makeChartTrack({
        id: 'flight',
        timeSec: [startSec, endSec],
        alt: [1000, 2000],
      }),
    ];
    el.minTimeSec = startSec;
    el.maxTimeSec = endSec;

    const texts = (el as any).xTexts();
    expect(texts.length).toBeGreaterThanOrEqual(2);
    expect(texts.length).toBeLessThanOrEqual(6);
  });

  it('clamps the scrubbed time to the chart time range when the pointer leaves the chart', () => {
    const el = new ChartElement();
    el.minTimeSec = 1000;
    el.maxTimeSec = 2000;
    (el as any).width = 500;
    const target = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };
    const timeAt = (clientX: number): number =>
      (el as any).getCoordinatesFromEvent({ clientX, clientY: 0, currentTarget: target }).timeSec;

    expect(timeAt(250)).toBe(1500);
    expect(timeAt(550)).toBe(2000);
    expect(timeAt(-50)).toBe(1000);
  });

  it('clears playTimer on disconnectedCallback', () => {
    const el = new ChartElement();
    (el as any).playTimer = 9999 as any;
    el.disconnectedCallback();
    expect((el as any).playTimer).toBeUndefined();
  });

  it('accumulates sub-second playback steps at 16x speed despite integer rounding of timeSec', () => {
    const el = new ChartElement();
    el.minTimeSec = 1000;
    el.maxTimeSec = 1100;
    el.timeSec = 1000;
    (el as any).playSpeed = 16;

    const moves: number[] = [];
    el.addEventListener('move', (e: Event) => {
      const next = (e as CustomEvent).detail.timeSec;
      moves.push(next);
      // Simulate Redux app.setTimeSec rounding timeSec to nearest integer second
      el.timeSec = Math.round(next);
    });

    (el as any).playbackTimeSec = 1000;
    (el as any).lastDispatchedRoundedSec = 1000;
    (el as any).lastFrameMs = 0;

    // 4 frames at ~60fps (~16.6ms each): 4 * 0.0166 * 16 ≈ 1.06s total
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
    try {
      (el as any).playTick(16.6);
      (el as any).playTick(33.2);
      (el as any).playTick(49.8);
      (el as any).playTick(66.4);
    } finally {
      el.disconnectedCallback();
      rafSpy.mockRestore();
    }

    expect(el.timeSec).toBe(1001);
    expect(moves.length).toBeGreaterThanOrEqual(1);
    expect(Math.round(moves[moves.length - 1])).toBe(1001);
  });

  describe('pointsToSvgPath', () => {
    it('simplifies horizontal collinear points into start and end', () => {
      // 100 points with identical y
      const points: [number, number][] = [];
      for (let x = 4; x <= 143; x++) {
        points.push([x, 0.1]);
      }
      const path = pointsToSvgPath(points);
      expect(path).toBe('4,0.1 143,0.1');
    });

    it('simplifies diagonal collinear points', () => {
      const points: [number, number][] = [
        [0, 0],
        [1, 2],
        [2, 4],
        [3, 6],
        [4, 8],
      ];
      const path = pointsToSvgPath(points);
      expect(path).toBe('0,0 4,8');
    });

    it('preserves corners and bends in the path', () => {
      const points: [number, number][] = [
        [0, 81],
        [1, 58.6],
        [2, 36.3],
        [4, 0.1],
        [10, 0.1],
        [20, 50],
      ];
      const path = pointsToSvgPath(points);
      expect(path).toContain('4,0.1');
      expect(path).toContain('10,0.1');
      expect(path).toContain('20,50');
    });

    it('preserves small non-collinear deviations when toleranceSq is 0', () => {
      const points: [number, number][] = [
        [0, 0],
        [10, 0.1],
        [20, 0],
      ];
      expect(pointsToSvgPath(points)).toBe('0,0 20,0');
      expect(pointsToSvgPath(points, 0)).toBe('0,0 10,0.1 20,0');
    });

    it('handles short point arrays', () => {
      expect(pointsToSvgPath([])).toBe('');
      expect(pointsToSvgPath([[1, 2]])).toBe('1,2');
      expect(
        pointsToSvgPath([
          [1, 2],
          [3, 4],
        ]),
      ).toBe('1,2 3,4');
    });
  });

  describe('keyboard navigation', () => {
    afterEach(() => {
      // A failed test must not leave a chart listening to the keyboard.
      document.body.querySelectorAll('chart-element').forEach((el) => el.remove());
    });

    function keyboardChart(): { el: ChartElement; moves: number[] } {
      const el = new ChartElement();
      el.tracks = [
        makeChartTrack({ id: 'other', timeSec: [100, 150, 600], alt: [1, 2, 3] }),
        makeChartTrack({ id: 'active', timeSec: [100, 200, 300, 400, 500, 600], alt: [1, 2, 3, 4, 5, 6] }),
      ];
      el.currentTrackId = 'active';
      el.timeSec = 300;
      const moves: number[] = [];
      el.addEventListener('move', (e) => moves.push((e as CustomEvent).detail.timeSec));
      document.body.appendChild(el);
      return { el, moves };
    }
    const press = (key: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
      window.dispatchEvent(event);
      return event;
    };

    it('moves along the active track with the arrow keys while the pointer is over the chart', () => {
      const { el, moves } = keyboardChart();
      el.dispatchEvent(new Event('pointerenter'));
      const right = press('ArrowRight');
      press('ArrowLeft');
      press('ArrowUp');
      press('ArrowDown');
      expect(moves).toEqual([400, 200, 100, 600]);
      expect(right.defaultPrevented).toBe(true);
      el.remove();
    });

    it('steps from the current time when it is between two fixes', () => {
      const { el, moves } = keyboardChart();
      el.timeSec = 350;
      el.dispatchEvent(new Event('pointerenter'));
      press('ArrowRight');
      press('ArrowLeft');
      expect(moves).toEqual([400, 300]);
      el.remove();
    });

    it('stays on the first and last fixes', () => {
      const { el, moves } = keyboardChart();
      el.dispatchEvent(new Event('pointerenter'));
      el.timeSec = 600;
      press('ArrowRight');
      el.timeSec = 100;
      press('ArrowLeft');
      expect(moves).toEqual([600, 100]);
      el.remove();
    });

    it('moves along a track drawn with a time offset', () => {
      const { el, moves } = keyboardChart();
      // A track of the next day, drawn one day earlier to be compared with the other tracks.
      el.tracks = [
        makeChartTrack({
          id: 'active',
          timeSec: [100, 200, 300].map((t) => t + 86400),
          alt: [1, 2, 3],
          offsetSeconds: 86400,
        }),
      ];
      el.timeSec = 200;
      el.dispatchEvent(new Event('pointerenter'));
      press('ArrowRight');
      press('ArrowLeft');
      press('ArrowDown');
      expect(moves).toEqual([300, 100, 300]);
      el.remove();
    });

    it('moves by one minute with Shift and the arrow keys', () => {
      const { el, moves } = keyboardChart();
      el.tracks = [
        makeChartTrack({
          id: 'active',
          timeSec: Array.from({ length: 300 }, (_, i) => 1000 + i * 2),
          alt: Array(300).fill(1000),
        }),
      ];
      el.timeSec = 1100;
      el.dispatchEvent(new Event('pointerenter'));
      press('ArrowRight', { shiftKey: true });
      press('ArrowLeft', { shiftKey: true });
      el.timeSec = 1030;
      press('ArrowLeft', { shiftKey: true });
      el.timeSec = 1580;
      press('ArrowRight', { shiftKey: true });
      expect(moves).toEqual([1160, 1040, 1000, 1598]);
      el.remove();
    });

    it('leaves the arrow keys to the map once the pointer has left the chart', () => {
      const { el, moves } = keyboardChart();
      const seenByOthers: boolean[] = [];
      const other = (e: KeyboardEvent) => seenByOthers.push(e.defaultPrevented);
      window.addEventListener('keydown', other);
      el.dispatchEvent(new Event('pointerenter'));
      el.dispatchEvent(new Event('pointerleave'));
      for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown']) {
        press(key);
        press(key, { shiftKey: true });
      }
      window.removeEventListener('keydown', other);
      expect(moves).toEqual([]);
      expect(seenByOthers).toEqual(Array(8).fill(false));
      el.remove();
    });

    it('ignores the keys when the pointer is not over the chart', () => {
      const { el, moves } = keyboardChart();
      el.dispatchEvent(new Event('pointerenter'));
      el.dispatchEvent(new Event('pointerleave'));
      const event = press('ArrowRight');
      expect(moves).toEqual([]);
      expect(event.defaultPrevented).toBe(false);
      el.remove();
    });

    it('leaves the arrow keys to a focused text field or select', async () => {
      const { el, moves } = keyboardChart();
      await el.updateComplete;
      const input = document.createElement('input');
      document.body.appendChild(input);
      el.dispatchEvent(new Event('pointerenter'));
      const targets = [input, el.shadowRoot!.querySelector('select')!];
      const events = targets.map((target) => {
        const event = new KeyboardEvent('keydown', {
          key: 'ArrowLeft',
          cancelable: true,
          bubbles: true,
          composed: true,
        });
        target.dispatchEvent(event);
        return event;
      });
      input.remove();
      expect(moves).toEqual([]);
      expect(events.map((e) => e.defaultPrevented)).toEqual([false, false]);
    });

    it('ignores the keys with modifiers and after the chart is removed', () => {
      const { el, moves } = keyboardChart();
      el.dispatchEvent(new Event('pointerenter'));
      press('ArrowRight', { ctrlKey: true });
      press('ArrowRight', { metaKey: true });
      el.remove();
      press('ArrowRight');
      expect(moves).toEqual([]);
    });
  });

  describe('zoom', () => {
    afterEach(() => {
      document.body.querySelectorAll('chart-element').forEach((el) => el.remove());
    });

    /**
     * Renders a chart of 1000 px for 1000 s (1 px per second) with a track climbing 1 m every 10 s from 1000 m: the
     * Y axis goes from 1000 m (bottom, y = 100) to 1100 m (top, y = 0).
     */
    async function zoomChart(): Promise<{ el: ChartElement; svg: SVGSVGElement; pins: number[]; zooms: number[] }> {
      const el = new ChartElement();
      (el as any).width = 1000;
      (el as any).height = 100;
      el.tracks = [
        makeChartTrack({
          id: 'flight',
          timeSec: Array.from({ length: 101 }, (_, i) => 1000 + i * 10),
          alt: Array.from({ length: 101 }, (_, i) => 1000 + i),
        }),
      ];
      el.minTimeSec = 1000;
      el.maxTimeSec = 2000;
      const pins: number[] = [];
      const zooms: number[] = [];
      el.addEventListener('pin', (e) => pins.push((e as CustomEvent).detail.timeSec));
      el.addEventListener('zoom', (e) => zooms.push((e as CustomEvent).detail.timeSec));
      document.body.appendChild(el);
      await el.updateComplete;
      const svg = el.shadowRoot!.querySelector('svg#chart') as SVGSVGElement;
      return { el, svg, pins, zooms };
    }

    /** Dispatches a pointer event on the chart, as the browser does (the SVG is at the left of the page). */
    async function pointer(
      el: ChartElement,
      svg: SVGSVGElement,
      type: string,
      clientX: number,
      init: PointerEventInit = {},
    ) {
      svg.dispatchEvent(
        new PointerEvent(type, {
          clientX,
          pointerType: 'mouse',
          button: 0,
          buttons: 1,
          pointerId: 1,
          bubbles: true,
          ...init,
        }),
      );
      await el.updateComplete;
    }

    async function drag(el: ChartElement, svg: SVGSVGElement, fromX: number, toX: number): Promise<void> {
      await pointer(el, svg, 'pointerdown', fromX);
      await pointer(el, svg, 'pointermove', toX);
      await pointer(el, svg, 'pointerup', toX, { buttons: 0 });
    }

    async function wheel(el: ChartElement, svg: SVGSVGElement, init: WheelEventInit): Promise<void> {
      svg.dispatchEvent(new WheelEvent('wheel', { clientX: 500, cancelable: true, bubbles: true, ...init }));
      await el.updateComplete;
    }

    const range = (el: ChartElement) => [(el as any).computedMinTimeSec, (el as any).computedMaxTimeSec];

    /** Points of the rendered track line, as drawn in the DOM. */
    function renderedTrack(el: ChartElement): [number, number][] {
      const paths = el.shadowRoot!.querySelectorAll('g.paths path');
      return (paths[paths.length - 1].getAttribute('d') ?? '')
        .replace(/M/g, ' ')
        .trim()
        .split(/\s+/)
        .map((point) => point.split(',').map(Number) as [number, number]);
    }

    /** Text of the rendered time axis labels. */
    function renderedTimeLabels(el: ChartElement): string[] {
      return Array.from(el.shadowRoot!.querySelectorAll('g.ticks text[text-anchor=middle]')).map(
        (t) => t.textContent ?? '',
      );
    }

    const selection = (el: ChartElement) => el.shadowRoot!.querySelector('rect.selection');

    it('zooms on the time range selected with a mouse drag', async () => {
      const { el, svg, pins } = await zoomChart();
      // The whole track: 1000 m on the left edge.
      expect(renderedTrack(el)[0]).toEqual([0, 100]);
      await drag(el, svg, 400, 200);
      expect(range(el)).toEqual([1200, 1400]);
      // The zoomed range is drawn: 1020 m (at 1200 s) on the left edge.
      expect(renderedTrack(el)[0]).toEqual([0, 80]);
      expect(pins).toEqual([]);
    });

    it('shows the selected range while dragging', async () => {
      const { el, svg } = await zoomChart();
      await pointer(el, svg, 'pointerdown', 200);
      expect(selection(el)).toBeNull();
      await pointer(el, svg, 'pointermove', 400);
      expect(selection(el)?.getAttribute('x')).toBe('200');
      expect(selection(el)?.getAttribute('width')).toBe('200');
      await pointer(el, svg, 'pointerup', 400, { buttons: 0 });
      expect(selection(el)).toBeNull();
    });

    it('pins the time on a mouse click', async () => {
      const { el, svg, pins } = await zoomChart();
      await drag(el, svg, 300, 302);
      expect(pins).toEqual([1302]);
      expect(range(el)).toEqual([1000, 2000]);
    });

    it('pins the time as soon as a touch starts, without zooming', async () => {
      const { el, svg, pins } = await zoomChart();
      await pointer(el, svg, 'pointerdown', 300, { pointerType: 'touch' });
      expect(pins).toEqual([1300]);
      await pointer(el, svg, 'pointermove', 500, { pointerType: 'touch' });
      await pointer(el, svg, 'pointerup', 500, { pointerType: 'touch', buttons: 0 });
      expect(range(el)).toEqual([1000, 2000]);
    });

    it('ends the selection when the pointer capture is lost or the button is no longer pressed', async () => {
      const { el, svg } = await zoomChart();
      await pointer(el, svg, 'pointerdown', 200);
      await pointer(el, svg, 'pointermove', 400);
      expect(selection(el)).not.toBeNull();
      await pointer(el, svg, 'lostpointercapture', 400);
      expect(selection(el)).toBeNull();
      await pointer(el, svg, 'pointermove', 500);
      expect(selection(el)).toBeNull();

      await pointer(el, svg, 'pointerdown', 200);
      await pointer(el, svg, 'pointermove', 400);
      await pointer(el, svg, 'pointermove', 450, { buttons: 0 });
      expect(selection(el)).toBeNull();
      expect(range(el)).toEqual([1000, 2000]);
    });

    it('plays from the start of the zoomed range to the end of the tracks', async () => {
      const { el, svg } = await zoomChart();
      await drag(el, svg, 200, 400);
      const moves: number[] = [];
      el.addEventListener('move', (e) => moves.push((e as CustomEvent).detail.timeSec));
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
      const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
      try {
        (el.shadowRoot!.querySelector('.control > span:last-child') as HTMLElement).click();
        expect(moves).toEqual([1200]);
        // Far past the zoomed range: the playback goes on to the end of the tracks.
        (el as any).playbackTimeSec = 1500;
        (el as any).lastFrameMs = 0;
        (el as any).playTick(10);
        expect((el as any).playTimer).toBeDefined();
        (el as any).playbackTimeSec = 1999.9;
        (el as any).playTick(20);
        expect(moves.at(-1)).toBe(2000);
        expect((el as any).playTimer).toBeUndefined();
      } finally {
        el.remove();
        rafSpy.mockRestore();
        cafSpy.mockRestore();
      }
    });

    it('resumes the playback within the zoomed range', async () => {
      const { el, svg } = await zoomChart();
      const moves: number[] = [];
      el.addEventListener('move', (e) => moves.push((e as CustomEvent).detail.timeSec));
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
      const cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
      const play = el.shadowRoot!.querySelector('.control > span:last-child') as HTMLElement;
      try {
        // Paused at 1300.
        play.click();
        (el as any).playbackTimeSec = 1300;
        (el as any).lastFrameMs = 0;
        (el as any).playTick(0);
        play.click();
        // Zoomed after the pause.
        await drag(el, svg, 500, 700);
        moves.length = 0;
        play.click();
        expect(moves[0]).toBe(1500);
      } finally {
        el.remove();
        rafSpy.mockRestore();
        cafSpy.mockRestore();
      }
    });

    it('shows the age of the last live fix only when the zoomed range reaches it', async () => {
      const { el, svg } = await zoomChart();
      const nowSec = Math.floor(Date.now() / 1000);
      el.minTimeSec = nowSec - 1000 - 60;
      el.maxTimeSec = nowSec - 60;
      el.tracks = [{ ...el.tracks[0], isLive: true }];
      await el.updateComplete;
      const rendered = () => el.shadowRoot!.querySelector('g.ticks')!.textContent ?? '';
      expect(rendered()).toContain('1min ago');
      // Zoomed range ending 10 min before the last fix.
      await drag(el, svg, 200, 400);
      expect(rendered()).not.toContain('ago');
      // Panned to the end of the tracks.
      await wheel(el, svg, { shiftKey: true, deltaY: 100000 });
      expect(rendered()).toContain('1min ago');
    });

    it('ignores a selection shorter than a minute', async () => {
      const { el, svg, pins } = await zoomChart();
      await drag(el, svg, 200, 240);
      expect(range(el)).toEqual([1000, 2000]);
      expect(pins).toEqual([]);
    });

    it('shows the whole tracks again on double-click', async () => {
      const { el, svg } = await zoomChart();
      await drag(el, svg, 200, 400);
      svg.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await el.updateComplete;
      expect(range(el)).toEqual([1000, 2000]);
      expect(renderedTrack(el)[0]).toEqual([0, 100]);
    });

    it('pans the zoomed range with Shift and the wheel, within the tracks', async () => {
      const { el, svg, zooms } = await zoomChart();
      await drag(el, svg, 200, 400);
      // 100 px of the 200 s range shown on 1000 px: 20 s.
      await wheel(el, svg, { shiftKey: true, deltaY: 100 });
      expect(range(el)).toEqual([1220, 1420]);
      expect(renderedTrack(el)[0]).toEqual([0, 78]);
      await wheel(el, svg, { deltaX: -100 });
      expect(range(el)).toEqual([1200, 1400]);
      await wheel(el, svg, { shiftKey: true, deltaY: 100000 });
      expect(range(el)).toEqual([1800, 2000]);
      expect(zooms).toEqual([]);
      // The vertical wheel still zooms the map.
      await wheel(el, svg, { deltaY: 100 });
      expect(zooms).toHaveLength(1);
    });

    it('moves the zoomed range to follow the time', async () => {
      const { el, svg } = await zoomChart();
      await drag(el, svg, 200, 400);
      el.timeSec = 1700;
      await el.updateComplete;
      expect(range(el)).toEqual([1600, 1800]);
      // 1060 m (at 1600 s) on the left edge.
      expect(renderedTrack(el)[0]).toEqual([0, 40]);
      el.timeSec = 1750;
      await el.updateComplete;
      expect(range(el)).toEqual([1600, 1800]);
    });

    it('shows the whole tracks again when other tracks are displayed', async () => {
      const { el, svg } = await zoomChart();
      await drag(el, svg, 200, 400);
      const previous = el.tracks;
      el.tracks = [{ ...previous[0] }];
      await el.updateComplete;
      expect(range(el)).toEqual([1200, 1400]);
      el.tracks = [{ ...previous[0], id: 'other' }];
      await el.updateComplete;
      expect(range(el)).toEqual([1000, 2000]);
      expect(renderedTrack(el)[0]).toEqual([0, 100]);
    });

    it('keeps the zoomed range within the tracks when their time range changes', async () => {
      const { el, svg } = await zoomChart();
      await drag(el, svg, 200, 400);
      // Live track: the first fixes are dropped from the history.
      el.minTimeSec = 1500;
      await el.updateComplete;
      expect(range(el)).toEqual([1500, 1700]);
      // Shorter than the zoomed range: the whole tracks are shown again.
      el.minTimeSec = 1900;
      await el.updateComplete;
      expect(range(el)).toEqual([1900, 2000]);
    });

    it('only computes the visible part of the tracks', async () => {
      const { el, svg } = await zoomChart();
      await drag(el, svg, 200, 400);
      const xs = renderedTrack(el).map(([x]) => x);
      expect(Math.min(...xs)).toBe(0);
      expect(Math.max(...xs)).toBe(1000);
    });

    it('labels the time axis with seconds for a zoomed range under 6 minutes', async () => {
      const { el, svg } = await zoomChart();
      expect(renderedTimeLabels(el).some((label) => /\d:\d\d:\d\d/.test(label))).toBe(false);
      await drag(el, svg, 200, 300);
      const labels = renderedTimeLabels(el);
      expect(labels.length).toBeGreaterThanOrEqual(2);
      expect(labels.length).toBeLessThanOrEqual(6);
      expect(labels.every((label) => /\d:\d\d:\d\d/.test(label))).toBe(true);
    });
  });

  describe('glide ratio', () => {
    function glideChart(gr?: number[]): ChartElement {
      const el = new ChartElement();
      (el as any).width = 400;
      (el as any).height = 100;
      el.chartYAxis = ChartYAxis.GlideRatio;
      el.tracks = [
        makeChartTrack({
          id: 'gr',
          color: 'red',
          timeSec: [100, 200, 300, 400, 500, 600],
          alt: [1000, 990, 980, 970, 960, 950],
          gr,
        }),
      ];
      return el;
    }

    /** Returns the SVG path data (`d` attribute) of the (non-active) track line. */
    function trackSvgPath(el: ChartElement): string {
      const renderedPaths = (el as any).paths();
      return String(renderedPaths[renderedPaths.length - 1].values[1]);
    }

    /** Returns the SVG path data (`d` attribute) of the line drawn with `color`. */
    function svgPathWithColor(el: ChartElement, color: string): string {
      const path = (el as any).paths().find((p: any) => p.values[0] === color);
      expect(path, `path drawn in ${color}`).toBeDefined();
      return String(path.values[1]);
    }

    /**
     * Decodes SVG path data (`d` attribute) into its lines of `[x, y]` points.
     *
     * Each `M` (move to) command starts a line, e.g. `M1,2 3,4 M5,6 7,8` is decoded to
     * `[[[1, 2], [3, 4]], [[5, 6], [7, 8]]]`.
     */
    function decodeSvgPath(svgPath: string): [number, number][][] {
      return svgPath
        .split('M')
        .filter((line) => line.trim() !== '')
        .map((line) =>
          line
            .trim()
            .split(' ')
            .map((point) => point.split(',').map(Number) as [number, number]),
        );
    }

    it('splits the glide ratio path on NaN gaps', () => {
      const svgPath = trackSvgPath(glideChart([10, 10, NaN, NaN, 12, 12]));
      expect(decodeSvgPath(svgPath)).toHaveLength(2);
      expect(svgPath).not.toContain('NaN');
    });

    it('uses a slope glide ratio scale: level flight at the center, climbs above, glides below', () => {
      const el = glideChart([10, 10, 10, 10, 10, 10]);
      const y = (v: number) => (el as any).getYAtHeight(v);
      expect(y(Infinity)).toBeCloseTo(50, 5);
      expect(y(-1.8)).toBeCloseTo(0, 5);
      expect(y(1.8)).toBeCloseTo(100, 5);
      // (1 - (1.8 / 10) ** 0.75) / 2 * 100
      expect(y(-10)).toBeCloseTo(36.18, 1);
      expect(y(10)).toBeCloseTo(63.82, 1);
    });

    it('labels the glide ratio axis', () => {
      const labels = (glideChart([10, 10, 10, 10, 10, 10]) as any).yTexts().map((t: any) => String(t.values[1]));
      expect(labels).toEqual(['↑2:1', '↑3:1', '↑5:1', '↑10:1', '∞', '↓10:1', '↓5:1', '↓3:1', '↓2:1']);
    });

    it('centers the glide ratio labels on their grid line', () => {
      const texts = (glideChart([10, 10, 10, 10, 10, 10]) as any).yTexts();
      expect(texts.every((t: any) => t.strings.join('').includes('dominant-baseline=middle'))).toBe(true);
    });

    it('draws glides and climbs as one line in the track color, climbs above the center line, glides below', () => {
      const el = glideChart([10, 10, -10, -10, 12, 12]);
      const lines = decodeSvgPath(svgPathWithColor(el, 'red'));
      expect(lines).toHaveLength(1);
      const ys = lines[0].map(([, y]) => y);
      // The track starts with a glide (10:1), below the center line, then climbs (-10:1), above it.
      expect(ys[0]).toBeGreaterThan(50);
      expect(ys.some((y) => y < 50)).toBe(true);
    });

    it('draws portions without glide ratio on the center line, in the track color', () => {
      const el = glideChart([10, 10, Infinity, Infinity, 12, 12]);
      const lines = decodeSvgPath(svgPathWithColor(el, 'red'));
      expect(lines).toHaveLength(1);
      expect(lines[0].some(([, y]) => y === 50)).toBe(true);
    });

    it('renders an empty glide ratio chart when gr is missing', () => {
      const el = glideChart(undefined);
      const renderedPaths = (el as any).paths();
      for (const p of renderedPaths) {
        expect(String(p.values?.[1] ?? '')).not.toContain('NaN');
      }
      expect(renderedPaths).toHaveLength(0);
    });
  });
});
