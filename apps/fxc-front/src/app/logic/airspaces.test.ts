import * as common from '@flyxc/common';
import { type AirspaceTyped, Class, Type } from '@flyxc/common';
import { FeatureType, VectorTile } from 'mapbox-vector-tile';
import { describe, expect, it, vi } from 'vitest';

import {
  AspMapType,
  formatAirspaceAltitude,
  getAirspaceList,
  getAirspaceListHtml,
  MAX_AIRSPACE_LIST_ITEMS,
  renderTiles,
} from './airspaces';
import { DistanceUnit } from './units';

describe('renderTiles', () => {
  function makeMockFeature(opts: {
    id: number;
    type: number;
    extent?: number;
    bbox: [number, number, number, number];
    properties?: Record<string, unknown>;
  }) {
    return {
      id: opts.id,
      type: opts.type,
      extent: opts.extent ?? 4096,
      bbox: vi.fn(() => opts.bbox),
      properties: {
        name: `Airspace ${opts.id}`,
        icaoClass: Class.D,
        type: Type.CTR,
        floorM: 0,
        topM: 1000,
        ...opts.properties,
      },
      loadFlatGeometry: vi.fn(() => ({
        coords: [10, 10, 50, 10, 50, 50, 10, 10],
        ends: [8],
      })),
    };
  }

  it('skips non-polygon features and features outside the render canvas bbox', () => {
    const insideFeature = makeMockFeature({
      id: 101,
      type: FeatureType.POLYGON,
      bbox: [100, 100, 500, 500],
    });

    const outsideFeature = makeMockFeature({
      id: 102,
      type: FeatureType.POLYGON,
      // Bounding box outside [0, 4096] (tile [0, 256] at 1/16 scale)
      bbox: [5000, 5000, 5500, 5500],
    });

    const pointFeature = makeMockFeature({
      id: 103,
      type: FeatureType.POINT,
      bbox: [100, 100, 100, 100],
    });

    const features = [insideFeature, outsideFeature, pointFeature];
    const mockLayer = {
      length: features.length,
      [Symbol.iterator]: () => features[Symbol.iterator](),
    };

    const mockVectorTile: any = {
      getLayer: (name: string) => (name === 'asp' ? mockLayer : undefined),
    };

    const canvas = document.createElement('canvas');
    const ctx = {
      scale: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
    };
    canvas.getContext = vi.fn(() => ctx as any);

    const fetchInfoMap = new Map([
      [
        '10/0/0',
        {
          abort: new AbortController(),
          renderTo: new Map([[0, canvas]]),
        },
      ],
    ]);

    renderTiles(
      '10/0/0',
      fetchInfoMap,
      mockVectorTile,
      2000,
      { classes: [Class.D], types: [Type.CTR], showOpenClassE: false },
      10,
      10,
      new Date('2025-06-01T12:00:00Z'),
    );

    // Only insideFeature should decode polygons and draw paths
    expect(insideFeature.loadFlatGeometry).toHaveBeenCalledTimes(1);
    expect(outsideFeature.loadFlatGeometry).not.toHaveBeenCalled();
    expect(pointFeature.loadFlatGeometry).not.toHaveBeenCalled();
    expect(ctx.fill).toHaveBeenCalledTimes(1);
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
  });

  it('skips bbox/geometry decode for filtered features and decodes shared features once across canvases', () => {
    const hiddenByAlt = makeMockFeature({
      id: 101,
      type: FeatureType.POLYGON,
      bbox: [100, 100, 500, 500],
      properties: { floorM: 2500 },
    });
    const hiddenByClass = makeMockFeature({
      id: 102,
      type: FeatureType.POLYGON,
      bbox: [100, 100, 500, 500],
      properties: { icaoClass: Class.A, type: Type.Prohibited },
    });
    const spanningFeature = makeMockFeature({
      id: 103,
      type: FeatureType.POLYGON,
      // Spans both (0, 0) and (1024, 0) canvases at renderZoom = 2 (scale = 0.5)
      bbox: [100, 100, 3000, 500],
    });

    const features = [hiddenByAlt, hiddenByClass, spanningFeature];
    const mockLayer = {
      length: features.length,
      [Symbol.iterator]: () => features[Symbol.iterator](),
    };
    const mockVectorTile: any = {
      getLayer: (name: string) => (name === 'asp' ? mockLayer : undefined),
    };

    const makeCanvas = () => {
      const ctx = {
        scale: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillStyle: '',
        strokeStyle: '',
      };
      const canvas = document.createElement('canvas');
      canvas.getContext = vi.fn(() => ctx as any);
      return { canvas, ctx };
    };

    const t1 = makeCanvas();
    const t2 = makeCanvas();
    // At mapZoom = 11, tileZoom = 10: renderSize = 256, renderZoom = 2, scale = (256 / 4096) * 2 = 0.125.
    // bbox [100, 100, 3000, 500] spans [12.5, 375] across (0, 0) and (256, 0).
    const renderKey2 = 256 * 2 ** 25;
    const fetchInfoMap = new Map([
      [
        '11/0/0',
        {
          abort: new AbortController(),
          renderTo: new Map([
            [0, t1.canvas],
            [renderKey2, t2.canvas],
          ]),
        },
      ],
    ]);

    renderTiles(
      '11/0/0',
      fetchInfoMap,
      mockVectorTile,
      2000,
      { classes: [Class.D], types: [Type.CTR], showOpenClassE: false },
      11,
      10,
      new Date('2025-06-01T12:00:00Z'),
    );

    expect(hiddenByAlt.bbox).not.toHaveBeenCalled();
    expect(hiddenByAlt.loadFlatGeometry).not.toHaveBeenCalled();
    expect(hiddenByClass.bbox).not.toHaveBeenCalled();
    expect(hiddenByClass.loadFlatGeometry).not.toHaveBeenCalled();
    expect(spanningFeature.bbox).toHaveBeenCalledTimes(1);
    expect(spanningFeature.loadFlatGeometry).toHaveBeenCalledTimes(1);
    expect(t1.ctx.fill).toHaveBeenCalledTimes(1);
    expect(t2.ctx.fill).toHaveBeenCalledTimes(1);
  });

  it('leaves non-overlapping target canvases at 0x0 without creating a 2D context', () => {
    const emptyLayer = {
      length: 0,
      [Symbol.iterator]: () => [][Symbol.iterator](),
    };
    const mockVectorTile: any = {
      getLayer: (name: string) => (name === 'asp' ? emptyLayer : undefined),
    };

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 0;
    const getContextSpy = vi.spyOn(canvas, 'getContext');
    const fetchInfoMap = new Map([
      [
        '10/0/0',
        {
          abort: new AbortController(),
          renderTo: new Map([[0, canvas]]),
        },
      ],
    ]);

    renderTiles(
      '10/0/0',
      fetchInfoMap,
      mockVectorTile,
      2000,
      { classes: [Class.D], types: [Type.CTR], showOpenClassE: false },
      10,
      10,
      new Date('2025-06-01T12:00:00Z'),
    );

    expect(getContextSpy).not.toHaveBeenCalled();
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);
  });
});

describe('getAirspaceList', () => {
  it('checks altitude and visibility before calling isInFeature', async () => {
    const makeFeat = (id: number, props: Record<string, unknown>) => ({
      id,
      type: FeatureType.POLYGON,
      extent: 4096,
      bbox: () => [0, 0, 100, 100],
      properties: {
        name: `ASP ${id}`,
        icaoClass: Class.D,
        type: Type.CTR,
        floorM: 0,
        topM: 1000,
        ...props,
      },
      loadFlatGeometry: () => ({ coords: [0, 0, 100, 0, 100, 100, 0, 0], ends: [8] }),
    });

    const filteredFloor = makeFeat(101, { floorM: 2500 });
    const filteredClass = makeFeat(102, { icaoClass: Class.A, type: Type.Prohibited });
    const matched = makeFeat(103, {});
    const features = [filteredFloor, filteredClass, matched];

    const fetchSpy = vi.spyOn(common, 'fetchPmtilesTile').mockResolvedValue(new ArrayBuffer(0));
    const layerSpy = vi.spyOn(VectorTile.prototype, 'getLayer').mockReturnValue({
      length: features.length,
      [Symbol.iterator]: () => features[Symbol.iterator](),
    } as any);
    const inFeatSpy = vi.spyOn(common, 'isInFeature').mockReturnValue(true);

    try {
      const list = await getAirspaceList({
        latLon: { lat: 45, lon: 6 },
        zoom: 10,
        altitude: 1500,
        filter: { classes: [Class.D], types: [Type.CTR], showOpenClassE: false },
        date: new Date('2025-06-01T12:00:00Z'),
      });

      expect(inFeatSpy).toHaveBeenCalledTimes(1);
      expect(inFeatSpy).toHaveBeenCalledWith(expect.anything(), matched, 0);
      expect(list.map((a) => a.id)).toEqual([103]);
    } finally {
      fetchSpy.mockRestore();
      layerSpy.mockRestore();
      inFeatSpy.mockRestore();
    }
  });

  it('orders returned airspaces by descending severity so Prohibited appears first', async () => {
    const makeFeat = (id: number, icaoClass: Class, type: Type) => ({
      id,
      type: FeatureType.POLYGON,
      extent: 4096,
      bbox: () => [0, 0, 100, 100],
      properties: { name: `ASP ${id}`, icaoClass, type, floorM: 0, topM: 1000 },
      loadFlatGeometry: () => ({ coords: [0, 0, 100, 0, 100, 100, 0, 0], ends: [8] }),
    });
    const features = [
      makeFeat(101, Class.SUA, Type.Other),
      makeFeat(102, Class.SUA, Type.Restricted),
      makeFeat(103, Class.SUA, Type.Danger),
      makeFeat(104, Class.D, Type.CTR),
    ];

    const fetchSpy = vi.spyOn(common, 'fetchPmtilesTile').mockResolvedValue(new ArrayBuffer(0));
    const layerSpy = vi.spyOn(VectorTile.prototype, 'getLayer').mockReturnValue({
      length: features.length,
      [Symbol.iterator]: () => features[Symbol.iterator](),
    } as any);
    const inFeatSpy = vi.spyOn(common, 'isInFeature').mockReturnValue(true);

    try {
      const list = await getAirspaceList({
        latLon: { lat: 45, lon: 6 },
        zoom: 10,
        altitude: 500,
        filter: { classes: [Class.D], types: [Type.Other], showOpenClassE: false },
        date: new Date('2025-06-01T12:00:00Z'),
      });
      expect(list.map((a) => a.id)).toEqual([104, 103, 102, 101]);
    } finally {
      fetchSpy.mockRestore();
      layerSpy.mockRestore();
      inFeatSpy.mockRestore();
    }
  });
});

describe('getAirspaceListHtml', () => {
  function makeAirspace(id: number): AirspaceTyped {
    return {
      id,
      name: `ASP ${id}`,
      icaoClass: Class.D,
      type: Type.CTR,
      floorM: 0,
      topM: 1000,
      floorRefGnd: false,
      topRefGnd: false,
      floorLabel: 'GND',
      topLabel: '1000m',
      country: 'FR',
      activity: 0,
    };
  }

  it('renders up to maxItems without more... when not truncated', () => {
    const airspaces = Array.from({ length: MAX_AIRSPACE_LIST_ITEMS }, (_, i) => makeAirspace(i + 1));
    const html = getAirspaceListHtml(airspaces);

    expect(html).toContain('ASP 1');
    expect(html).toContain(`ASP ${MAX_AIRSPACE_LIST_ITEMS}`);
    expect(html).not.toContain('more...');
  });

  it('truncates to maxItems and appends more... when more airspaces exist', () => {
    const airspaces = Array.from({ length: MAX_AIRSPACE_LIST_ITEMS + 1 }, (_, i) => makeAirspace(i + 1));
    const html = getAirspaceListHtml(airspaces);

    expect(html).toContain(`ASP ${MAX_AIRSPACE_LIST_ITEMS}`);
    expect(html).not.toContain(`ASP ${MAX_AIRSPACE_LIST_ITEMS + 1}`);
    expect(html).toContain('<i>more...</i>');
  });

  it('formats floor and ceiling according to the altitude unit', () => {
    const asp: AirspaceTyped = {
      ...makeAirspace(1),
      floorM: 213,
      floorRefGnd: true,
      floorLabel: '700ft GND',
      topM: 3505,
      topRefGnd: false,
      topLabel: 'FL 115',
    };

    expect(getAirspaceListHtml([asp], DistanceUnit.Meters)).toContain('↧213m GND ↥3505m (FL 115)');
    expect(getAirspaceListHtml([asp], DistanceUnit.Feet)).toContain('↧700ft GND ↥FL 115');
  });
});

describe('formatAirspaceAltitude', () => {
  it('handles GND, SFC, UNL, and FL 999 in both units', () => {
    expect(formatAirspaceAltitude(0, true, 'GND', DistanceUnit.Meters)).toBe('GND');
    expect(formatAirspaceAltitude(0, true, 'SFC', DistanceUnit.Feet)).toBe('GND');
    expect(formatAirspaceAltitude(10000, false, 'UNL', DistanceUnit.Meters)).toBe('UNL');
    expect(formatAirspaceAltitude(10000, false, 'UNL', DistanceUnit.Feet)).toBe('UNL');
    expect(formatAirspaceAltitude(30449, false, 'FL 999', DistanceUnit.Meters)).toBe('UNL');
    expect(formatAirspaceAltitude(30449, false, 'FL 999', DistanceUnit.Feet)).toBe('UNL');
  });

  it('formats Flight Levels in Meters as metric + (FL N) and in Feet as FL N', () => {
    expect(formatAirspaceAltitude(3505, false, 'FL 115', DistanceUnit.Meters)).toBe('3505m (FL 115)');
    expect(formatAirspaceAltitude(3505, false, 'FL 115', DistanceUnit.Feet)).toBe('FL 115');
    expect(formatAirspaceAltitude(18288, false, 'FL 600', DistanceUnit.Meters)).toBe('18.3km (FL 600)');
    expect(formatAirspaceAltitude(18288, false, 'FL600', DistanceUnit.Feet)).toBe('FL 600');
  });

  it('formats km above 10000m without trailing .0 and uses integer m/ft', () => {
    expect(formatAirspaceAltitude(10000, false, '10000m MSL', DistanceUnit.Meters)).toBe('10000m MSL');
    expect(formatAirspaceAltitude(12000, false, '12000m MSL', DistanceUnit.Meters)).toBe('12km MSL');
    expect(formatAirspaceAltitude(12340, false, '40500ft MSL', DistanceUnit.Meters)).toBe('12.3km MSL');
    expect(formatAirspaceAltitude(1500, false, '1500m MSL', DistanceUnit.Feet)).toBe('4921ft MSL');
  });

  it('preserves exact integer feet from ft source labels and normalizes datum', () => {
    expect(formatAirspaceAltitude(213, true, '700ft GND', DistanceUnit.Feet)).toBe('700ft GND');
    expect(formatAirspaceAltitude(213, true, '700ft GND', DistanceUnit.Meters)).toBe('213m GND');
    expect(formatAirspaceAltitude(750, false, '2460ft AMSL', DistanceUnit.Feet)).toBe('2460ft MSL');
    expect(formatAirspaceAltitude(1676, false, '5500ft STD', DistanceUnit.Feet)).toBe('5500ft STD');
  });
});

describe('AspMapType', () => {
  it('deduplicates overzoomed tile fetches by parent fetchKey across multi-zoom ranges', () => {
    const prevGoogle = (globalThis as any).google;
    (globalThis as any).google = {
      maps: {
        Size: class {
          constructor(
            public width: number,
            public height: number,
          ) {}
        },
      },
    };
    const fetchSpy = vi.spyOn(common, 'fetchPmtilesTile').mockImplementation(() => new Promise(() => undefined));

    try {
      const overlay = new AspMapType(1000);
      expect(overlay.tileSize.width).toBe(256);
      expect(overlay.tileSize.height).toBe(256);

      const outOfRange = overlay.getTile({ x: 0, y: 0 } as any, 1, document);
      expect(outOfRange.tagName).toBe('DIV');
      expect(fetchSpy).not.toHaveBeenCalled();

      const c1 = overlay.getTile({ x: 2, y: 4 } as any, 11, document);
      const c2 = overlay.getTile({ x: 3, y: 5 } as any, 11, document);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(expect.any(String), 10, 1, 2, expect.any(AbortSignal));
      expect(c1.dataset.fetchKey).toBe('11/1/2');
      expect(c2.dataset.fetchKey).toBe('11/1/2');
      expect(c1.dataset.renderKey).not.toBe(c2.dataset.renderKey);
      expect(overlay.fetchInfoMap.size).toBe(1);
      expect(overlay.fetchInfoMap.get('11/1/2')?.renderTo.size).toBe(2);

      // Different map zoom uses a distinct fetchKey so in-flight requests do not collide across zooms.
      const c3 = overlay.getTile({ x: 4, y: 8 } as any, 12, document);
      expect(c3.dataset.fetchKey).toBe('12/1/2');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(overlay.fetchInfoMap.size).toBe(2);

      overlay.releaseTile(c1);
      expect(overlay.fetchInfoMap.size).toBe(2);
      overlay.releaseTile(c2);
      expect(overlay.fetchInfoMap.size).toBe(1);
      overlay.releaseTile(c3);
      expect(overlay.fetchInfoMap.size).toBe(0);
    } finally {
      fetchSpy.mockRestore();
      (globalThis as any).google = prevGoogle;
    }
  });

  it('updates canvas CSS opacity in-place on live tiles and stops after releaseTile', () => {
    const prevGoogle = (globalThis as any).google;
    (globalThis as any).google = {
      maps: {
        Size: class {
          constructor(
            public width: number,
            public height: number,
          ) {}
        },
      },
    };
    const fetchSpy = vi.spyOn(common, 'fetchPmtilesTile').mockImplementation(() => new Promise(() => undefined));

    try {
      const overlay = new AspMapType(1000);
      overlay.setOpacity(30);
      const c1 = overlay.getTile({ x: 1, y: 2 } as any, 10, document);
      expect(c1.style.opacity).toBe('0.5');

      overlay.setOpacity(60);
      expect(c1.style.opacity).toBe('1');
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      overlay.releaseTile(c1);
      expect(overlay.fetchInfoMap.size).toBe(0);
      expect((c1 as HTMLCanvasElement).width).toBe(0);
      expect((c1 as HTMLCanvasElement).height).toBe(0);

      overlay.setOpacity(15);
      expect(c1.style.opacity).toBe('1');
    } finally {
      fetchSpy.mockRestore();
      (globalThis as any).google = prevGoogle;
    }
  });

  it('initializes canvases at 0x0 and clears fetchInfoMap on 404 (null buffer)', async () => {
    const prevGoogle = (globalThis as any).google;
    (globalThis as any).google = {
      maps: {
        Size: class {
          constructor(
            public width: number,
            public height: number,
          ) {}
        },
      },
    };
    const fetchSpy = vi.spyOn(common, 'fetchPmtilesTile').mockResolvedValue(null);

    try {
      const overlay = new AspMapType(1000);
      const canvas = overlay.getTile({ x: 1, y: 2 } as any, 10, document) as HTMLCanvasElement;
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
      expect(overlay.fetchInfoMap.size).toBe(1);

      await Promise.resolve();
      await Promise.resolve();
      expect(overlay.fetchInfoMap.size).toBe(0);
    } finally {
      fetchSpy.mockRestore();
      (globalThis as any).google = prevGoogle;
    }
  });
});
