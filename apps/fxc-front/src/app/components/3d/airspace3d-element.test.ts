import Extent from '@arcgis/core/geometry/Extent';
import Point from '@arcgis/core/geometry/Point';
import Polygon from '@arcgis/core/geometry/Polygon';
import SpatialReference from '@arcgis/core/geometry/SpatialReference';
import * as webMercatorUtils from '@arcgis/core/geometry/support/webMercatorUtils';
// @ts-expect-error Internal ArcGIS style evaluator without type declarations
import StyleRepository from '@arcgis/core/views/2d/engine/vectorTiles/style/StyleRepository.js';
import { TZDate } from '@date-fns/tz';
import * as common from '@flyxc/common';
import {
  AIRSPACE_3D_TILE_ZOOM,
  AirspaceColorCategory,
  ASP_COLOR_DANGER,
  ASP_COLOR_OTHER,
  ASP_COLOR_PROHIBITED,
  ASP_COLOR_RESTRICTED,
  Class,
  MERGED_AIRSPACE_ID_MIN,
  RESERVED_AIRSPACE_ID_MAX,
  Type,
} from '@flyxc/common';
import type * as mvt from 'mapbox-vector-tile';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as footprintModule from '../../logic/airspace3d-footprint';
import { findMatching3dItem } from '../../logic/airspace3d-graphics';
import * as meshModule from '../../logic/airspace3d-mesh';
import type * as airspacesLogic from '../../logic/airspaces';
import type * as airspaceSlice from '../../redux/airspace-slice';
import type * as appSlice from '../../redux/app-slice';
import type * as arcgisSlice from '../../redux/arcgis-slice';
import { store } from '../../redux/store';
import type * as trackSlice from '../../redux/track-slice';
import {
  Airspace3dElement,
  createGroundSampler,
  getVisibleTileCoverage,
  MAX_TILES_3D,
  MIN_3D_ZOOM,
} from './airspace3d-element';
import { buildAirspaceVectorTileStyle, FlatAirspace3dElement } from './flat-airspace3d-element';

function flattenRings(rings: number[][][]): { coords: Float64Array; ends: Uint32Array } {
  let totalCoords = 0;
  for (const ring of rings) {
    totalCoords += ring.length * 2;
  }
  const coords = new Float64Array(totalCoords);
  const ends = new Uint32Array(rings.length);
  let offset = 0;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      coords[offset++] = ring[i][0];
      coords[offset++] = ring[i][1];
    }
    ends[r] = offset;
  }
  return { coords, ends };
}

const hoisted = vi.hoisted(() => {
  const state = {
    maxAltitude: 3000,
    showAirspace: true,
    showClasses: [] as Class[],
    showTypes: [] as Type[],
    opacity: 70,
    multiplier: 1,
    currentTrack: null as { id: string } | null,
    timeSec: 1_752_577_200, // 2025-07-15T11:00:00Z
  };

  type WatchEntry = { getter: () => unknown; cb: (val: any) => void; removed: boolean };
  const watchEntries: WatchEntry[] = [];
  const graphicsLayers: any[] = [];
  const vectorTileLayers: any[] = [];
  const tilePayloads = new Map<number, any[]>();
  const getAirspaceListMock = vi.fn(
    async (..._args: any[]) => [{ name: 'Airspace list', floorM: 0, topM: 1000 }] as any[],
  );

  return {
    state,
    watchEntries,
    graphicsLayers,
    vectorTileLayers,
    tilePayloads,
    getAirspaceListMock,
  };
});

vi.mock('@arcgis/core/core/reactiveUtils.js', () => ({
  watch: vi.fn((getter: () => unknown, cb: (val: any) => void) => {
    const entry = { getter, cb, removed: false };
    hoisted.watchEntries.push(entry);
    return {
      remove: () => {
        entry.removed = true;
      },
    };
  }),
}));

vi.mock('@arcgis/core/layers/GraphicsLayer', () => ({
  default: class MockGraphicsLayer {
    graphics: any[] = [];
    destroyed = false;
    elevationInfo: any;
    constructor(opts?: any) {
      this.elevationInfo = opts?.elevationInfo;
      hoisted.graphicsLayers.push(this);
    }
    add(item: any) {
      this.graphics.push(item);
    }
    addMany(items: any[]) {
      this.graphics.push(...items);
    }
    remove(item: any) {
      this.graphics = this.graphics.filter((g) => g !== item);
    }
    removeAll() {
      this.graphics.length = 0;
    }
    removeMany(items: any[]) {
      this.graphics = this.graphics.filter((g) => !items.includes(g));
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

vi.mock('@arcgis/core/layers/VectorTileLayer', () => ({
  default: class MockVectorTileLayer {
    style: any;
    opacity = 1;
    destroyed = false;
    constructor(opts?: any) {
      this.style = opts?.style;
      hoisted.vectorTileLayers.push(this);
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

vi.mock('mapbox-vector-tile', async (importOriginal) => {
  const actual = await importOriginal<typeof mvt>();
  return {
    ...actual,
    VectorTile: class MockVectorTile {
      layers: Record<string, any> = {};
      constructor(data: Uint8Array) {
        const id = data[0];
        const features = hoisted.tilePayloads.get(id) ?? [];
        const aspLayer = {
          length: features.length,
          feature: (i: number) => features[i],
          [Symbol.iterator]: () => features[Symbol.iterator](),
        };
        this.layers = {
          asp: aspLayer,
        };
      }
      getLayer(name: string) {
        return this.layers[name];
      }
    },
  };
});

vi.mock('../../redux/airspace-slice', async (importOriginal) => {
  const actual = await importOriginal<typeof airspaceSlice>();
  return {
    ...actual,
    selectMaxAltitude: () => hoisted.state.maxAltitude,
    selectShowAirspaces: () => hoisted.state.showAirspace,
    selectShowClasses: () => hoisted.state.showClasses,
    selectShowTypes: () => hoisted.state.showTypes,
    selectOpacity: () => hoisted.state.opacity,
  };
});

vi.mock('../../redux/arcgis-slice', async (importOriginal) => {
  const actual = await importOriginal<typeof arcgisSlice>();
  return {
    ...actual,
    selectAltitudeMultiplier: () => hoisted.state.multiplier,
  };
});

vi.mock('../../redux/app-slice', async (importOriginal) => {
  const actual = await importOriginal<typeof appSlice>();
  return {
    ...actual,
    selectTimeSec: () => hoisted.state.timeSec,
  };
});

vi.mock('../../redux/track-slice', async (importOriginal) => {
  const actual = await importOriginal<typeof trackSlice>();
  return {
    ...actual,
    selectCurrentTrack: () => hoisted.state.currentTrack,
  };
});

vi.mock('../../logic/airspaces', async (importOriginal) => {
  const actual = await importOriginal<typeof airspacesLogic>();
  return {
    ...actual,
    getAirspaceList: hoisted.getAirspaceListMock,
  };
});

vi.mock('../../logic/airspace3d-footprint', async (importOriginal) => {
  const actual = await importOriginal<typeof footprintModule>();
  return {
    ...actual,
    buildAirspaceFootprint: vi.fn(actual.buildAirspaceFootprint),
  };
});

vi.mock('../../logic/airspace3d-mesh', async (importOriginal) => {
  const actual = await importOriginal<typeof meshModule>();
  return {
    ...actual,
    extrudeAirspaceFootprint: vi.fn(actual.extrudeAirspaceFootprint),
  };
});

vi.mock('@flyxc/common', async (importOriginal) => {
  const actual = await importOriginal<typeof common>();
  return {
    ...actual,
    applyOverrides: vi.fn(actual.applyOverrides),
  };
});

function makeMockMap() {
  const layers: any[] = [];
  return {
    layers,
    add: vi.fn((layer: any) => {
      layers.push(layer);
    }),
    remove: vi.fn((layer: any) => {
      const idx = layers.indexOf(layer);
      if (idx >= 0) {
        layers.splice(idx, 1);
      }
    }),
  } as any;
}

function makeMockView(zoom: number, xmin = 5.9, ymin = 45.4, xmax = 6.2, ymax = 45.6) {
  const stageLayers: Record<string, { apiLayerViewUid: string; pickable: boolean }> = {};
  let uidSeq = 1;
  return {
    zoom,
    stationary: true,
    center: new Point({
      longitude: (xmin + xmax) / 2,
      latitude: (ymin + ymax) / 2,
      spatialReference: { wkid: 4326 },
    }),
    extent: new Extent({
      xmin,
      ymin,
      xmax,
      ymax,
      spatialReference: { wkid: 4326 },
    }),
    stage: {
      _layers: stageLayers,
      renderer: {
        navigationDepthCache: {
          getMinimalDepthForArea: () => 500,
        },
      },
    },
    whenLayerView: vi.fn(async () => {
      const uid = `lv-${uidSeq++}`;
      stageLayers[uid] = { apiLayerViewUid: uid, pickable: true };
      return { uid };
    }),
  } as any;
}

function makeFeature(props: Record<string, string>, ring: number[][], holes: number[][][] = [], id?: number) {
  const featureId = id ?? (props.id != null ? Number(props.id) : undefined);
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const pt of ring) {
    if (pt[0] < minLon) minLon = pt[0];
    if (pt[0] > maxLon) maxLon = pt[0];
    if (pt[1] < minLat) minLat = pt[1];
    if (pt[1] > maxLat) maxLat = pt[1];
  }
  return {
    id: featureId,
    type: 3,
    extent: 4096,
    properties: props,
    asPolygons: () => [[ring, ...holes]],
    toGeoPolygons: () => [[ring, ...holes]],
    toFlatGeoGeometry: () => {
      const allRings = [ring, ...holes];
      let total = 0;
      for (const r of allRings) total += r.length * 2;
      const coords = new Float64Array(total);
      const ends = new Uint32Array(allRings.length);
      let offset = 0;
      for (let i = 0; i < allRings.length; i++) {
        for (const pt of allRings[i]) {
          coords[offset++] = pt[0];
          coords[offset++] = pt[1];
        }
        ends[i] = offset;
      }
      return { coords, ends };
    },
    geoBbox: () => [minLon, minLat, maxLon, maxLat],
  };
}

let nextAirspaceId = RESERVED_AIRSPACE_ID_MAX + 1;

function makeAirspaceProps(overrides: Record<string, string | number | boolean> = {}): Record<string, any> {
  return {
    id: nextAirspaceId++,
    name: 'CHAMBERY CTR',
    category: 'CTR',
    country: 'FR',
    floorM: 0,
    floorLabel: 'GND',
    floorRefGnd: true,
    topM: 1000,
    topLabel: '1000m MSL',
    topRefGnd: false,
    type: Type.CTR,
    icaoClass: Class.D,
    activity: 0,
    flags: 0,
    ...overrides,
  };
}

async function flushAsync() {
  for (let i = 0; i < 6; i++) {
    await vi.advanceTimersByTimeAsync(10);
    await Promise.resolve();
  }
}

function hexToUnitRgba(hex: string): [number, number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
}

function evaluateStyle(
  style: ReturnType<typeof buildAirspaceVectorTileStyle>,
  values: Record<string, unknown>,
  id?: number,
) {
  const repo = new StyleRepository(style, false);
  const layer = repo.layers[0];
  const filter = layer.getFeatureFilter();
  const featureId = id ?? (typeof values.id === 'number' ? values.id : undefined);
  const feature = { id: featureId, values };
  const visible = filter ? filter.filter(feature, 10) : true;
  const color = layer.getPaintValue('fill-color', 10, feature) as number[];
  return { visible, color };
}

describe('buildAirspaceVectorTileStyle', () => {
  it('renders and filters non-overridden airspaces by class and type colors', () => {
    const style = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      showClasses: [Class.A, Class.B, Class.C, Class.D, Class.E],
      showTypes: [Type.Prohibited, Type.Restricted, Type.Danger],
      opacity: 70,
      date: new TZDate('2025-07-15T12:00:00', 'Europe/Paris'),
    });

    const classD = evaluateStyle(style, { name: 'CTR LYON', icaoClass: Class.D, type: Type.CTR, floorM: 0 });
    expect(classD.visible).toBe(true);
    expect(classD.color).toEqual(hexToUnitRgba(ASP_COLOR_PROHIBITED));

    const classE = evaluateStyle(style, { name: 'TMA LYON 3', icaoClass: Class.E, type: Type.TMA, floorM: 1000 });
    expect(classE.visible).toBe(true);
    expect(classE.color).toEqual(hexToUnitRgba(ASP_COLOR_RESTRICTED));

    const lowAlt = evaluateStyle(style, {
      name: 'PROTECTED ZONE',
      icaoClass: Class.SUA,
      type: Type.LowAltitudeOverflightRestriction,
      floorM: 0,
    });
    expect(lowAlt.visible).toBe(true);
    expect(lowAlt.color).toEqual(hexToUnitRgba(ASP_COLOR_RESTRICTED));

    const danger = evaluateStyle(style, { name: 'LF-D 123', icaoClass: Class.SUA, type: Type.Danger, floorM: 500 });
    expect(danger.visible).toBe(true);
    expect(danger.color).toEqual(hexToUnitRgba(ASP_COLOR_DANGER));

    const other = evaluateStyle(style, { name: 'GLIDING', icaoClass: Class.SUA, type: Type.Other, floorM: 0 });
    expect(other.visible).toBe(false);
    expect(other.color).toEqual(hexToUnitRgba(ASP_COLOR_OTHER));

    const tooHigh = evaluateStyle(style, { name: 'HIGH TMA', icaoClass: Class.D, type: Type.TMA, floorM: 3500 });
    expect(tooHigh.visible).toBe(false);

    // Overridden airspaces match by top-level feature id rather than properties.id
    const overriddenInactive = evaluateStyle(
      style,
      { name: 'LF-R30A MONT BLANC', icaoClass: Class.SUA, type: Type.Restricted, floorM: 0 },
      7,
    );
    expect(overriddenInactive.visible).toBe(false);
    expect(overriddenInactive.color).toEqual(hexToUnitRgba(ASP_COLOR_OTHER));

    const overriddenClassE = evaluateStyle(
      style,
      { name: 'TMA TEST', icaoClass: Class.D, type: Type.TMA, floorM: 0 },
      10,
    );
    expect(overriddenClassE.visible).toBe(true);
    expect(overriddenClassE.color).toEqual(hexToUnitRgba(ASP_COLOR_RESTRICTED));
  });

  it('keeps wildcard visibility when Type.Other is enabled', () => {
    const style = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      showClasses: [],
      showTypes: [Type.Other],
      opacity: 70,
      date: new Date('2025-07-15T12:00:00Z'),
    });

    expect(style.layers[0].filter[0]).toBe('all');
    expect(style.layers[0].filter[1]).toEqual(['any', ['boolean', true]]);
  });
});

describe('getVisibleTileCoverage', () => {
  it('returns empty array when zoomed out below MIN_3D_ZOOM or missing extent', () => {
    expect(getVisibleTileCoverage(makeMockView(9.9)).tiles).toEqual([]);
    expect(getVisibleTileCoverage({ zoom: 10, extent: null, center: null } as any).tiles).toEqual([]);
    expect(getVisibleTileCoverage({ zoom: Number.NaN } as any).tiles).toEqual([]);
  });

  it('steps tile zoom down to cover wide/tilted frustum borders and caps at MAX_TILES_3D', () => {
    const view = makeMockView(10, 4.0, 44.0, 8.0, 47.0);
    const { tiles } = getVisibleTileCoverage(view);
    expect(tiles.length).toBeLessThanOrEqual(MAX_TILES_3D);
    expect(tiles[0].z).toBe(AIRSPACE_3D_TILE_ZOOM);

    // Very wide extent at zoom 10 uses AIRSPACE_3D_TILE_ZOOM (6) and still enforces MAX_TILES_3D sorted from center.
    const hugeView = makeMockView(10, -10.0, 35.0, 20.0, 55.0);
    const { tiles: cappedTiles } = getVisibleTileCoverage(hugeView);
    expect(cappedTiles).toHaveLength(MAX_TILES_3D);
    expect(cappedTiles[0].z).toBe(AIRSPACE_3D_TILE_ZOOM);

    // SceneView.visibleArea expands bounds beyond SceneView.extent alone while clamping horizon extremes.
    const tiltedView = {
      ...makeMockView(10, 5.5, 45.4, 6.5, 45.9),
      visibleArea: {
        extent: new Extent({ xmin: 5.5, ymin: 44.9, xmax: 6.5, ymax: 47.2, spatialReference: { wkid: 4326 } }),
      },
    } as any;
    const coverage = getVisibleTileCoverage(tiltedView);
    expect(coverage.bounds).not.toBeNull();
    // Clamped horizon ensures bounds expand towards the tilted visible area without overflowing the ~175km clamp
    expect(coverage.bounds!.ymax).toBeGreaterThan(46.0);
    expect(coverage.bounds!.ymin).toBeLessThanOrEqual(44.9);

    const horizonView = {
      ...makeMockView(10, 5.5, 45.4, 6.5, 45.9),
      visibleArea: {
        extent: new Extent({ xmin: -20, ymin: 30, xmax: 30, ymax: 60, spatialReference: { wkid: 4326 } }),
      },
    } as any;
    const clampedCoverage = getVisibleTileCoverage(horizonView);
    expect(clampedCoverage.bounds).not.toBeNull();
    expect(clampedCoverage.bounds!.xmin).toBeGreaterThan(-20);
    expect(clampedCoverage.bounds!.xmax).toBeLessThan(30);
    expect(clampedCoverage.bounds!.ymin).toBeGreaterThan(30);
    expect(clampedCoverage.bounds!.ymax).toBeLessThan(60);
  });

  it('converts WebMercator extents to geographic tile coordinates', () => {
    const [xmin, ymin] = webMercatorUtils.lngLatToXY(5.9, 45.4);
    const [xmax, ymax] = webMercatorUtils.lngLatToXY(6.2, 45.6);
    const view = {
      zoom: 10,
      center: new Point({ longitude: 6.05, latitude: 45.5, spatialReference: { wkid: 4326 } }),
      extent: new Extent({ xmin, ymin, xmax, ymax, spatialReference: SpatialReference.WebMercator }),
    } as any;

    const { tiles } = getVisibleTileCoverage(view);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles[0].z).toBe(AIRSPACE_3D_TILE_ZOOM);
  });
});

describe('createGroundSampler', () => {
  it('returns 0 when sampler is missing', () => {
    const sample = createGroundSampler(undefined);
    expect(sample(6, 45)).toBe(0);
  });

  it('reads WGS84 elevationAt directly and filters invalid/sentinel values', () => {
    const elevationAt = vi.fn((lon: number) => (lon === 1 ? -9999 : lon === 2 ? 25000 : lon === 3 ? Number.NaN : 850));
    const sample = createGroundSampler({
      noDataValue: -9999,
      spatialReference: { isWGS84: true, isWebMercator: false },
      elevationAt,
    } as any);

    expect(sample(6, 45)).toBe(850);
    expect(sample(1, 45)).toBe(0);
    expect(sample(2, 45)).toBe(0);
    expect(sample(3, 45)).toBe(0);
  });

  it('projects coordinates for WebMercator samplers and falls back to queryElevation for others', () => {
    const wmElevationAt = vi.fn(() => 420);
    const wmSample = createGroundSampler({
      noDataValue: -1,
      spatialReference: { isWGS84: false, isWebMercator: true },
      elevationAt: wmElevationAt,
    } as any);

    expect(wmSample(6, 45)).toBe(420);
    const [expectedX, expectedY] = webMercatorUtils.lngLatToXY(6, 45);
    expect(wmElevationAt).toHaveBeenCalledWith(expect.closeTo(expectedX, 4), expect.closeTo(expectedY, 4));

    const queryElevation = vi.fn(() => ({ z: 615 }));
    const otherSample = createGroundSampler({
      noDataValue: -1,
      spatialReference: { isWGS84: false, isWebMercator: false },
      queryElevation,
    } as any);

    expect(otherSample(6, 45)).toBe(615);
    expect(otherSample(7, 46)).toBe(615);
    expect(queryElevation).toHaveBeenCalledTimes(2);
    expect((queryElevation.mock.calls as any[][])[0][0]).toBe((queryElevation.mock.calls as any[][])[1][0]);
  });
});

describe('Airspace3dElement', () => {
  let element: Airspace3dElement;
  let mockMap: ReturnType<typeof makeMockMap>;

  beforeEach(() => {
    vi.useFakeTimers();
    nextAirspaceId = RESERVED_AIRSPACE_ID_MAX + 1;
    hoisted.state.maxAltitude = 3000;
    hoisted.state.showAirspace = true;
    hoisted.state.showClasses = [Class.C, Class.D];
    hoisted.state.showTypes = [Type.CTR, Type.Restricted];
    hoisted.state.opacity = 70;
    hoisted.state.multiplier = 1;
    hoisted.state.currentTrack = null;
    hoisted.state.timeSec = 1_752_577_200;
    hoisted.watchEntries.length = 0;
    hoisted.graphicsLayers.length = 0;
    hoisted.vectorTileLayers.length = 0;
    hoisted.tilePayloads.clear();
    hoisted.getAirspaceListMock.mockClear();
    vi.mocked(meshModule.buildAirspaceFootprint).mockClear();
    vi.mocked(meshModule.extrudeAirspaceFootprint).mockClear();
    vi.mocked(common.applyOverrides).mockClear();

    vi.spyOn(common, 'getPmtilesVersion').mockResolvedValue('1700000000000');
    vi.spyOn(common, 'fetchPmtilesTile').mockImplementation(async (_url, _z, x, y) => {
      // Assign deterministic tile id 1 or 2 based on tile parity.
      const id = ((x + y) % 2) + 1;
      return new Uint8Array([id]).buffer;
    });

    mockMap = makeMockMap();
    element = new Airspace3dElement();
    document.body.appendChild(element);
  });

  afterEach(() => {
    element.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('stays inactive below MIN_3D_ZOOM and cleans up GraphicsLayer when zooming back out', async () => {
    const view = makeMockView(MIN_3D_ZOOM - 1);
    element.map = mockMap;
    element.view = view;
    await element.updateComplete;
    await flushAsync();

    expect(hoisted.vectorTileLayers).toHaveLength(0);
    expect(hoisted.graphicsLayers).toHaveLength(0);
    expect(mockMap.layers).toHaveLength(0);

    // Prepare single tile feature when zoomed in.
    const polyRing = [
      [6.0, 45.45],
      [6.05, 45.45],
      [6.05, 45.5],
      [6.0, 45.5],
      [6.0, 45.45],
    ];
    hoisted.tilePayloads.set(1, [makeFeature(makeAirspaceProps(), polyRing)]);
    hoisted.tilePayloads.set(2, [makeFeature(makeAirspaceProps(), polyRing)]);

    view.zoom = MIN_3D_ZOOM;
    for (const entry of hoisted.watchEntries) {
      if (!entry.removed) {
        entry.cb(MIN_3D_ZOOM);
      }
    }
    await vi.advanceTimersByTimeAsync(260);
    await flushAsync();

    expect(hoisted.graphicsLayers).toHaveLength(2);
    expect(hoisted.graphicsLayers[0].elevationInfo).toEqual({ mode: 'absolute-height' });
    expect(hoisted.graphicsLayers[1].elevationInfo).toEqual({ mode: 'on-the-ground' });
    expect(hoisted.graphicsLayers[0].graphics.length).toBe(2);
    expect(hoisted.graphicsLayers[1].graphics.length).toBe(1);
    expect(hoisted.graphicsLayers[0].graphics.every((g: any) => g.attributes.isAirspace)).toBe(true);

    // Zooming back below MIN_3D_ZOOM removes and destroys both 3D GraphicsLayers.
    view.zoom = 9;
    for (const entry of hoisted.watchEntries) {
      if (!entry.removed) {
        entry.cb(-1);
      }
    }
    await flushAsync();

    expect(hoisted.graphicsLayers[0].destroyed).toBe(true);
    expect(hoisted.graphicsLayers[1].destroyed).toBe(true);
    expect(mockMap.layers).toHaveLength(0);
  });

  it('respects the enabled property, clearing 3D graphics when disabled and re-rendering when enabled', async () => {
    const view = makeMockView(10, 5.5, 45.3, 5.8, 45.7);
    const polyRing = [
      [5.55, 45.45],
      [5.65, 45.45],
      [5.65, 45.5],
      [5.55, 45.5],
      [5.55, 45.45],
    ];
    hoisted.tilePayloads.set(1, [makeFeature(makeAirspaceProps(), polyRing)]);
    hoisted.tilePayloads.set(2, [makeFeature(makeAirspaceProps(), polyRing)]);

    element.map = mockMap;
    element.view = view;
    element.enabled = false;
    await element.updateComplete;
    await vi.advanceTimersByTimeAsync(260);
    await flushAsync();

    expect(hoisted.graphicsLayers).toHaveLength(0);
    expect(mockMap.layers).toHaveLength(0);

    // Enabling triggers rendering
    element.enabled = true;
    await element.updateComplete;
    await vi.advanceTimersByTimeAsync(260);
    await flushAsync();

    expect(hoisted.graphicsLayers).toHaveLength(2);
    expect(mockMap.layers).toHaveLength(2);

    // Disabling clears both layers
    element.enabled = false;
    await element.updateComplete;
    await flushAsync();

    expect(hoisted.graphicsLayers[0].destroyed).toBe(true);
    expect(hoisted.graphicsLayers[1].destroyed).toBe(true);
    expect(mockMap.layers).toHaveLength(0);
  });

  it('merges multi-tile polygons, reuses cached footprints across multiplier updates, and updates opacity in place', async () => {
    // Wide extent covering tile 32 and tile 33 at zoom 6 so both tile id 1 and id 2 are fetched.
    const view = makeMockView(10, 5.5, 45.3, 5.8, 45.7);
    const sharedProps = makeAirspaceProps({ floorRefGnd: false, floorM: 200, topM: 1000 });
    const secondSharedCategoryProps = makeAirspaceProps({
      name: 'CHAMBERY TMA',
      floorRefGnd: false,
      floorM: 400,
      topM: 1200,
    });
    hoisted.tilePayloads.set(1, [
      makeFeature(sharedProps, [
        [5.55, 45.45],
        [5.65, 45.45],
        [5.65, 45.5],
        [5.55, 45.5],
        [5.55, 45.45],
      ]),
      makeFeature(secondSharedCategoryProps, [
        [5.65, 45.45],
        [5.75, 45.45],
        [5.75, 45.5],
        [5.65, 45.5],
        [5.65, 45.45],
      ]),
    ]);
    hoisted.tilePayloads.set(2, [
      makeFeature(sharedProps, [
        [5.55, 45.45],
        [5.65, 45.45],
        [5.65, 45.5],
        [5.55, 45.5],
        [5.55, 45.45],
      ]),
    ]);

    element.map = mockMap;
    element.view = view;
    await element.updateComplete;
    await flushAsync();

    // Both airspaces share the same color category, so they batch into 1 Mesh Graphic, 1 ceiling Line Graphic, and 1 floor Line Graphic.
    expect(hoisted.graphicsLayers[0].graphics).toHaveLength(3);
    const meshGraphic = hoisted.graphicsLayers[0].graphics.find((g: any) => !g.attributes.isAirspaceLine);
    const lineGraphic = hoisted.graphicsLayers[0].graphics.find(
      (g: any) => g.attributes.isAirspaceLine && !g.attributes.isFloorLine,
    );
    const floorLineGraphic = hoisted.graphicsLayers[0].graphics.find((g: any) => g.attributes.isFloorLine);
    expect(meshGraphic?.attributes.category).toBe(common.AirspaceColorCategory.Prohibited);
    expect(lineGraphic?.attributes.category).toBe(common.AirspaceColorCategory.Prohibited);
    expect((lineGraphic?.symbol.symbolLayers.getItemAt(0) as any)?.pattern).toBeNull();
    expect((floorLineGraphic?.symbol.symbolLayers.getItemAt(0) as any)?.pattern?.style).toBe('dash');
    expect(meshModule.buildAirspaceFootprint).toHaveBeenCalledTimes(2);
    expect(meshModule.extrudeAirspaceFootprint).toHaveBeenCalledTimes(2);

    const prevGraphic = meshGraphic!;
    const prevSymbol = prevGraphic.symbol;
    const prevGeom = prevGraphic.geometry;
    const prevLineSymbol = lineGraphic!.symbol;
    const prevLineGeom = lineGraphic!.geometry;
    hoisted.state.opacity = 30;
    store.dispatch({ type: 'TEST_OPACITY' });
    await element.updateComplete;

    expect(meshModule.buildAirspaceFootprint).toHaveBeenCalledTimes(2);
    expect(meshModule.extrudeAirspaceFootprint).toHaveBeenCalledTimes(2);
    expect(prevGraphic.symbol).not.toBe(prevSymbol);
    expect(lineGraphic!.symbol).not.toBe(prevLineSymbol);

    // Changing exaggeration multiplier re-extrudes synchronously and updates Graphic.geometry in place.
    hoisted.state.multiplier = 2;
    store.dispatch({ type: 'TEST_MULTIPLIER' });
    await element.updateComplete;
    await flushAsync();

    expect(meshModule.buildAirspaceFootprint).toHaveBeenCalledTimes(2);
    expect(meshModule.extrudeAirspaceFootprint).toHaveBeenCalledTimes(4);
    expect(hoisted.graphicsLayers[0].graphics).toHaveLength(3);
    expect(meshGraphic).toBe(prevGraphic);
    expect(meshGraphic.geometry).not.toBe(prevGeom);
    expect(lineGraphic!.geometry).not.toBe(prevLineGeom);

    // Updating showClasses or showTypes immediately refreshes view and removes excluded airspaces
    hoisted.state.showClasses = [];
    hoisted.state.showTypes = [];
    store.dispatch({ type: 'TEST_FILTER' });
    await element.updateComplete;
    await flushAsync();

    expect(hoisted.graphicsLayers[0].graphics).toHaveLength(0);
  });

  it('passes active track date to applyOverrides when a track is loaded, and current date otherwise', async () => {
    const view = makeMockView(10, 6.0, 45.45, 6.02, 45.47);
    const props = makeAirspaceProps();
    hoisted.tilePayloads.set(1, [
      makeFeature(props, [
        [6.0, 45.45],
        [6.02, 45.45],
        [6.02, 45.47],
        [6.0, 45.47],
        [6.0, 45.45],
      ]),
    ]);
    hoisted.tilePayloads.set(2, hoisted.tilePayloads.get(1)!);

    // Without track: uses wall-clock Date (2026+ or current Date.now()).
    element.map = mockMap;
    element.view = view;
    await element.updateComplete;
    await flushAsync();

    expect(common.applyOverrides).toHaveBeenCalled();
    const firstDate = vi.mocked(common.applyOverrides).mock.calls[0][1];
    expect(firstDate.getFullYear()).not.toBe(2025);

    // With active track: uses new Date(timeSec * 1000) -> 2025-07-15.
    vi.mocked(common.applyOverrides).mockClear();
    hoisted.state.currentTrack = { id: 'track-1' };
    hoisted.state.timeSec = 1_752_577_200;
    store.dispatch({ type: 'TEST_TRACK' });
    await element.updateComplete;
    await flushAsync();

    expect(common.applyOverrides).toHaveBeenCalled();
    const trackDate = vi.mocked(common.applyOverrides).mock.calls[0][1];
    expect(trackDate.getTime()).toBe(1_752_577_200 * 1000);
  });

  it('debounces sampler changed events, skips unchanged terrain, and only rebuilds changed GND meshes', async () => {
    let samplerChangeCb: (() => void) | undefined;
    let elevation = 500;
    const mockSampler = {
      noDataValue: -9999,
      spatialReference: { isWGS84: true, isWebMercator: false },
      elevationAt: () => elevation,
      on: vi.fn((event: string, cb: () => void) => {
        if (event === 'changed') {
          samplerChangeCb = cb;
        }
        return { remove: vi.fn() };
      }),
    } as any;

    const view = makeMockView(10, 6.0, 45.45, 6.02, 45.47);
    const mslProps = makeAirspaceProps({ name: 'MSL ZONE', floorRefGnd: false, floorM: 500, topM: 1500 });
    const gndProps = makeAirspaceProps({ name: 'GND ZONE', floorRefGnd: true, floorM: 3200, topM: 3800 });
    const ring = [
      [6.0, 45.45],
      [6.02, 45.45],
      [6.02, 45.47],
      [6.0, 45.47],
      [6.0, 45.45],
    ];

    // Put both features in the cached tile, with GND ZONE initially filtered out by maxAltitude (3000).
    hoisted.tilePayloads.set(1, [makeFeature(mslProps, ring), makeFeature(gndProps, ring)]);
    hoisted.tilePayloads.set(2, hoisted.tilePayloads.get(1)!);

    element.map = mockMap;
    element.view = view;
    element.sampler = mockSampler;
    await element.updateComplete;
    await flushAsync();

    expect(meshModule.buildAirspaceFootprint).toHaveBeenCalledTimes(1);
    expect(meshModule.extrudeAirspaceFootprint).toHaveBeenCalledTimes(1);
    elevation = 900;
    samplerChangeCb?.();
    await vi.advanceTimersByTimeAsync(500);
    await flushAsync();
    expect(meshModule.extrudeAirspaceFootprint).toHaveBeenCalledTimes(1);

    // Increase maxAltitude so GND ZONE becomes visible alongside MSL ZONE.
    hoisted.state.maxAltitude = 3500;
    store.dispatch({ type: 'TEST_RELOAD' });
    await element.updateComplete;
    await flushAsync();

    // MSL ZONE stays cached; only GND ZONE is newly built on maxAltitude reload.
    expect(meshModule.buildAirspaceFootprint).toHaveBeenCalledTimes(2);
    expect(meshModule.extrudeAirspaceFootprint).toHaveBeenCalledTimes(2);
    vi.mocked(meshModule.buildAirspaceFootprint).mockClear();
    vi.mocked(meshModule.extrudeAirspaceFootprint).mockClear();

    // If terrain height did not change, sampler event skips rebuilding GND ZONE.
    samplerChangeCb?.();
    await vi.advanceTimersByTimeAsync(500);
    await flushAsync();
    expect(meshModule.extrudeAirspaceFootprint).toHaveBeenCalledTimes(0);

    // When terrain height changes by >= 5m, sampler event synchronously re-extrudes ONLY GND ZONE without re-triangulating.
    elevation = 1200;
    samplerChangeCb?.();
    await vi.advanceTimersByTimeAsync(500);
    await flushAsync();

    expect(meshModule.buildAirspaceFootprint).toHaveBeenCalledTimes(0);
    expect(meshModule.extrudeAirspaceFootprint).toHaveBeenCalledTimes(1);
    expect(vi.mocked(meshModule.extrudeAirspaceFootprint).mock.calls[0][1].name).toBe('GND ZONE');
  });

  it('cleans up layers when showAirspace becomes false and on disconnectedCallback', async () => {
    const view = makeMockView(10, 6.0, 45.45, 6.02, 45.47);
    hoisted.tilePayloads.set(1, [
      makeFeature(makeAirspaceProps(), [
        [6.0, 45.45],
        [6.02, 45.45],
        [6.02, 45.47],
        [6.0, 45.47],
        [6.0, 45.45],
      ]),
    ]);
    hoisted.tilePayloads.set(2, hoisted.tilePayloads.get(1)!);

    element.map = mockMap;
    element.view = view;
    await element.updateComplete;
    await flushAsync();

    expect(hoisted.graphicsLayers).toHaveLength(2);
    expect(view.stage.renderer.navigationDepthCache.getMinimalDepthForArea()).toBeNull();
    hoisted.state.showAirspace = false;
    store.dispatch({ type: 'TEST_HIDE' });
    await element.updateComplete;

    expect(hoisted.graphicsLayers[0].destroyed).toBe(true);
    expect(hoisted.graphicsLayers[1].destroyed).toBe(true);
    expect(mockMap.layers).toHaveLength(0);
    expect(view.stage.renderer.navigationDepthCache.getMinimalDepthForArea()).toBe(500);

    element.disconnectedCallback();
    expect(hoisted.watchEntries.every((w) => w.removed)).toBe(true);
  });

  it('opens popup from local 3D matches or getAirspaceList fallback, respects holes, and toggles pickable', async () => {
    const view = makeMockView(10, 6.0, 45.45, 6.04, 45.49);
    const ring = [
      [6.0, 45.45],
      [6.04, 45.45],
      [6.04, 45.49],
      [6.0, 45.49],
      [6.0, 45.45],
    ];
    const hole = [
      [6.015, 45.465],
      [6.025, 45.465],
      [6.025, 45.475],
      [6.015, 45.475],
      [6.015, 45.465],
    ];
    hoisted.tilePayloads.set(1, [
      makeFeature(makeAirspaceProps({ name: 'LOCAL ZONE', floorRefGnd: false, floorM: 600, topM: 1200 }), ring, [hole]),
    ]);
    hoisted.tilePayloads.set(2, hoisted.tilePayloads.get(1)!);

    const scene = { openPopup: vi.fn(async () => undefined), closePopup: vi.fn(async () => undefined) } as any;
    element.map = mockMap;
    element.view = view;
    await element.updateComplete;
    await flushAsync();

    // Single-tile airspaces pass lightweight { rings, extent } objects without constructing ArcGIS Polygon instances.
    const passedPoly = vi.mocked(meshModule.buildAirspaceFootprint).mock.calls[0][0];
    expect(passedPoly).not.toBeInstanceOf(Polygon);
    expect(passedPoly.extent).toEqual({ xmin: 6.0, ymin: 45.45, xmax: 6.04, ymax: 45.49 });

    // Non-pickable by default so map drag anchors on ground; setPickable toggles stage layer flag.
    expect(view.stage._layers['lv-1'].pickable).toBe(false);
    expect(view.stage.renderer.navigationDepthCache.getMinimalDepthForArea()).toBeNull();
    element.setPickable(true);
    expect(view.stage._layers['lv-1'].pickable).toBe(true);
    element.setPickable(false);
    expect(view.stage._layers['lv-1'].pickable).toBe(false);
    expect(view.stage.renderer.navigationDepthCache.getMinimalDepthForArea()).toBeNull();

    // Clicking an active 3D volume queries 2D tiles, highlights the matching 3D volume, and opens popup.
    hoisted.getAirspaceListMock.mockResolvedValueOnce([
      {
        id: RESERVED_AIRSPACE_ID_MAX + 1,
        name: 'LOCAL ZONE',
        type: Type.CTR,
        icaoClass: Class.D,
        floorM: 600,
        floorRefGnd: false,
        floorLabel: '600m',
        topM: 1200,
        topRefGnd: false,
        topLabel: '1200m',
      } as any,
    ]);
    await element.handleClick([{ lat: 45.455, lon: 6.005, z: 900 }], scene);
    expect(hoisted.getAirspaceListMock).toHaveBeenCalledTimes(1);
    expect(scene.openPopup).toHaveBeenCalledTimes(1);
    expect(scene.openPopup.mock.calls[0][0].location.z).toBe(900);

    // Selected airspace volume is highlighted on the GraphicsLayer.
    const highlight = hoisted.graphicsLayers[0].graphics.find((g: any) => g.attributes?.isAirspaceHighlight);
    expect(highlight).toBeDefined();

    // Clicking an empty location without airspace clears the highlight and closes any open popup.
    hoisted.getAirspaceListMock.mockResolvedValueOnce([]);
    await element.handleClick([{ lat: 40.0, lon: 0.0 }], scene);
    expect(hoisted.graphicsLayers[0].graphics.find((g: any) => g.attributes?.isAirspaceHighlight)).toBeUndefined();
    expect(scene.closePopup).toHaveBeenCalledTimes(1);

    // Clicking with a track loaded passes effective track date to getAirspaceList.
    hoisted.state.currentTrack = { id: 'track-1' };
    hoisted.state.timeSec = 1_752_577_200;
    store.dispatch({ type: 'TEST_POPUP_DATE' });
    await element.updateComplete;

    await element.handleClick([{ lat: 46.5, lon: 7.5 }], scene);
    expect(hoisted.getAirspaceListMock).toHaveBeenCalledTimes(3);
    expect((hoisted.getAirspaceListMock.mock.calls[2][0].date as Date).getTime()).toBe(1_752_577_200 * 1000);
    expect(scene.openPopup).toHaveBeenCalledTimes(2);

    // When two airspaces overlap at a 3D hit point, the one matching/closest to `z` is listed first.
    hoisted.getAirspaceListMock.mockResolvedValueOnce([
      { id: 14347, name: 'UPPER ZONE', type: Type.Restricted, icaoClass: Class.D, floorM: 2000, topM: 4000 } as any,
      { id: 1, name: 'LOWER ZONE', type: Type.Restricted, icaoClass: Class.D, floorM: 0, topM: 1000 } as any,
    ]);
    await element.handleClick([{ lat: 44.82, lon: 6.21, z: 500 }], scene);
    expect(scene.openPopup).toHaveBeenCalledTimes(3);
    const popupContent = (scene.openPopup.mock.calls[2][0].content as HTMLElement).shadowRoot!.innerHTML;
    expect(popupContent.indexOf('LOWER ZONE')).toBeLessThan(popupContent.indexOf('UPPER ZONE'));
  });

  it('deduplicates airspaces across multiple 3D hit points, queries by maxAltitude, and uses 3px wall margin', async () => {
    const view = makeMockView(10, 6.2, 44.8, 6.4, 45.0);
    const ring = [
      [6.2, 44.8],
      [6.4, 44.8],
      [6.4, 45.0],
      [6.2, 45.0],
      [6.2, 44.8],
    ];
    hoisted.tilePayloads.set(1, [
      makeFeature(
        makeAirspaceProps({
          name: '',
          type: Type.LowAltitudeOverflightRestriction,
          icaoClass: Class.SUA,
          floorRefGnd: true,
          floorM: 0,
          floorLabel: '',
          topRefGnd: true,
          topM: 1000,
          topLabel: '',
        }),
        ring,
      ),
    ]);
    hoisted.tilePayloads.set(2, hoisted.tilePayloads.get(1)!);

    const scene = { openPopup: vi.fn(async () => undefined), closePopup: vi.fn(async () => undefined) } as any;
    element.map = mockMap;
    element.view = view;
    element.sampler = {
      noDataValue: -9999,
      spatialReference: { isWGS84: true, isWebMercator: false },
      elevationAt: () => 2600,
      on: vi.fn(() => ({ remove: vi.fn() })),
    } as any;
    hoisted.state.multiplier = 1.3;
    store.dispatch({ type: 'TEST_MULTIPLIER' });
    await element.updateComplete;
    await flushAsync();

    hoisted.getAirspaceListMock
      .mockResolvedValueOnce([
        {
          id: 501,
          name: 'PARC/RESERVE ECRINS',
          type: Type.LowAltitudeOverflightRestriction,
          icaoClass: Class.SUA,
          floorM: 0,
          floorRefGnd: true,
          floorLabel: 'GND',
          topM: 1000,
          topRefGnd: true,
          topLabel: '3281ft GND',
        } as any,
      ])
      .mockResolvedValueOnce([
        {
          id: 501,
          name: 'PARC/RESERVE ECRINS',
          type: Type.LowAltitudeOverflightRestriction,
          icaoClass: Class.SUA,
          floorM: 0,
          floorRefGnd: true,
          floorLabel: 'GND',
          topM: 1000,
          topRefGnd: true,
          topLabel: '3281ft GND',
        } as any,
        {
          id: 502,
          name: 'LF-R196A1',
          type: Type.Restricted,
          icaoClass: Class.SUA,
          floorM: 1000,
          topM: 5000,
          floorLabel: '1000m',
          topLabel: '5000m',
        } as any,
      ]);

    await element.handleClick(
      [
        { lat: 44.85, lon: 6.25, z: 2600 },
        { lat: 44.9, lon: 6.3, z: 3900 },
      ],
      scene,
    );

    expect(hoisted.getAirspaceListMock).toHaveBeenCalledTimes(2);
    const firstQuery = hoisted.getAirspaceListMock.mock.calls[0][0] as any;
    expect(firstQuery.altitude).toBe(hoisted.state.maxAltitude);
    expect(firstQuery.checkTop).toBeUndefined();
    expect(firstQuery.marginPx).toBe(3);

    expect(scene.openPopup).toHaveBeenCalledTimes(1);
    const popup = scene.openPopup.mock.calls[0][0];
    expect(popup.location.latitude).toBe(44.85);
    expect(popup.location.longitude).toBe(6.25);
    expect(popup.location.z).toBe(2600);
    const content = popup.content.shadowRoot?.innerHTML ?? popup.content.innerHTML;
    expect(content).toContain('PARC/RESERVE ECRINS');
    expect(content).toContain('LF-R196A1');
    // Deduplicated: PARC/RESERVE ECRINS appears once despite matching at both hit points
    expect(content.match(/PARC\/RESERVE ECRINS/g)).toHaveLength(1);

    // When two overlapping airspaces tie on verticalDistanceM and floor, prefer the smaller 3D volume.
    (element as any).currentAirspaces = [
      {
        airspace: { id: 1, floorM: 0, floorRefGnd: true, topM: 1500, topRefGnd: false },
        category: AirspaceColorCategory.Prohibited,
        polygon: { extent: { xmin: 22, xmax: 33, ymin: 46, ymax: 51 } },
        meshData: { positions: new Float64Array([0, 0, 0]), faces: new Uint32Array([0, 0, 0]) },
      },
      {
        airspace: { id: 2, floorM: 0, floorRefGnd: true, topM: 1150, topRefGnd: false },
        category: AirspaceColorCategory.Restricted,
        polygon: { extent: { xmin: 30.76, xmax: 30.79, ymin: 48.01, ymax: 48.04 } },
        meshData: { positions: new Float64Array([1, 1, 1]), faces: new Uint32Array([0, 0, 0]) },
      },
    ];
    hoisted.getAirspaceListMock.mockResolvedValueOnce([
      {
        id: 1,
        name: 'LARGE CTR',
        floorM: 0,
        floorRefGnd: true,
        topM: 1500,
        topRefGnd: false,
        floorLabel: 'GND',
        topLabel: '1500m',
        type: Type.CTR,
        icaoClass: Class.D,
      },
      {
        id: 2,
        name: 'SMALL RESTRICTED',
        floorM: 0,
        floorRefGnd: true,
        topM: 1150,
        topRefGnd: false,
        floorLabel: 'GND',
        topLabel: '1150m',
        type: Type.Restricted,
        icaoClass: Class.SUA,
      },
    ] as any[]);
    await element.handleClick([{ lat: 48.02, lon: 30.77, z: 600 }], scene);
    const tiedPopup = scene.openPopup.mock.calls[1][0];
    const tiedContent = tiedPopup.content.shadowRoot?.innerHTML ?? tiedPopup.content.innerHTML;
    expect(tiedContent.indexOf('SMALL RESTRICTED')).toBeLessThan(tiedContent.indexOf('LARGE CTR'));
    expect((element as any).highlightGraphic.geometry.vertexAttributes.position[0]).toBe(1);

    hoisted.state.multiplier = 1;
    store.dispatch({ type: 'TEST_MULTIPLIER' });
    hoisted.getAirspaceListMock.mockResolvedValue([{ name: 'Airspace list', floorM: 0, topM: 1000 }] as any[]);
  });

  it('handles progressive worker responses from coarse (LOD 0) to fine (LOD 1) updating graphic geometry in place', async () => {
    element.map = mockMap;
    element.view = makeMockView(10, 6.0, 45.0, 6.2, 45.2);
    element.sampler = {
      noDataValue: -9999,
      spatialReference: { isWGS84: true, isWebMercator: false },
      elevationAt: () => 400,
      on: vi.fn(() => ({ remove: vi.fn() })),
    } as any;
    await element.updateComplete;

    const gndAirspace = {
      name: 'PROG TMA',
      country: 'FR',
      floorM: 300,
      floorLabel: '300m AGL',
      floorRefGnd: true,
      topM: 2000,
      topLabel: '2000m AGL',
      topRefGnd: true,
      type: Type.TMA,
      icaoClass: Class.D,
      activity: 0,
    };

    const poly = {
      ...flattenRings([
        [
          [6.0, 45.0],
          [6.2, 45.0],
          [6.2, 45.2],
          [6.0, 45.2],
          [6.0, 45.0],
        ],
      ]),
      extent: { xmin: 6.0, ymin: 45.0, xmax: 6.2, ymax: 45.2 },
    };

    const coarseFp = meshModule.buildAirspaceFootprint(poly, gndAirspace, { coarse: true });
    const fineFp = meshModule.buildAirspaceFootprint(poly, gndAirspace, { coarse: false });

    const gen = ((element as any).buildGeneration = 100);

    const coarseResponse = {
      id: gen,
      isFinal: false,
      items: [
        {
          category: common.AirspaceColorCategory.Other,
          airspace: gndAirspace as any,
          polygon: poly,
          footprint: coarseFp!,
        },
      ],
    };

    // Apply LOD 0 response (First Paint)
    (element as any).applyWorkerResponse(coarseResponse);
    const layer = hoisted.graphicsLayers[hoisted.graphicsLayers.length - 1];
    expect(layer.graphics).toHaveLength(3);
    const graphicLOD0 = layer.graphics.find((g: any) => !g.attributes.isAirspaceLine);
    const initialVertexCount = graphicLOD0.geometry.vertexAttributes.position.length / 3;

    // Apply LOD 1 response (Fine Refinement)
    const fineResponse = {
      id: gen,
      isDelta: true,
      items: [
        {
          category: common.AirspaceColorCategory.Other,
          airspace: gndAirspace as any,
          polygon: poly,
          footprint: fineFp!,
        },
      ],
    };

    (element as any).applyWorkerResponse(fineResponse);
    // Graphic replaced in-place in graphics layer
    expect(layer.graphics).toHaveLength(3);
    const graphicLOD1 = layer.graphics.find((g: any) => !g.attributes.isAirspaceLine);
    const fineVertexCount = graphicLOD1.geometry.vertexAttributes.position.length / 3;

    expect(fineVertexCount).toBeGreaterThan(initialVertexCount);
  });

  it('merges LOD 1 delta responses by airspace id without losing unrefined airspaces', () => {
    element.map = mockMap;
    (element as any).showAirspace = true;
    const gndAirspace = {
      id: 201,
      name: 'GND CTR',
      type: Type.CTR,
      icaoClass: Class.D,
      floorM: 0,
      topM: 1000,
      floorRefGnd: true,
      topRefGnd: true,
    };
    const mslAirspace = {
      id: 202,
      name: 'MSL CTR',
      type: Type.CTR,
      icaoClass: Class.D,
      floorM: 500,
      topM: 2000,
      floorRefGnd: false,
      topRefGnd: false,
    };
    const poly1 = {
      ...flattenRings([
        [
          [6.0, 45.0],
          [6.2, 45.0],
          [6.2, 45.2],
          [6.0, 45.2],
          [6.0, 45.0],
        ],
      ]),
      extent: { xmin: 6.0, ymin: 45.0, xmax: 6.2, ymax: 45.2 },
    };
    const poly2 = {
      ...flattenRings([
        [
          [6.3, 45.0],
          [6.5, 45.0],
          [6.5, 45.2],
          [6.3, 45.2],
          [6.3, 45.0],
        ],
      ]),
      extent: { xmin: 6.3, ymin: 45.0, xmax: 6.5, ymax: 45.2 },
    };

    const coarseFp = meshModule.buildAirspaceFootprint(poly1, gndAirspace, { coarse: true });
    const fineFp = meshModule.buildAirspaceFootprint(poly1, gndAirspace, { coarse: false });
    const mslFp = meshModule.buildAirspaceFootprint(poly2, mslAirspace, { coarse: false });

    const gen = ((element as any).buildGeneration = 101);

    // Initial LOD 0 has both airspaces
    const coarseResponse = {
      id: gen,
      isFinal: false,
      items: [
        {
          category: common.AirspaceColorCategory.Other,
          airspace: gndAirspace as any,
          polygon: poly1,
          footprint: coarseFp!,
        },
        {
          category: common.AirspaceColorCategory.Other,
          airspace: mslAirspace as any,
          polygon: poly2,
          footprint: mslFp!,
        },
      ],
    };

    (element as any).applyWorkerResponse(coarseResponse);
    expect((element as any).currentAirspaces).toHaveLength(2);
    expect((element as any).currentAirspaces[0].footprint.lod).toBe(0);
    expect((element as any).currentAirspaces[1].footprint.lod).toBe(1);

    // Delta LOD 1 sends ONLY the refined ground airspace
    const deltaResponse = {
      id: gen,
      isDelta: true,
      items: [
        {
          category: common.AirspaceColorCategory.Other,
          airspace: gndAirspace as any,
          polygon: poly1,
          footprint: fineFp!,
        },
      ],
    };

    (element as any).applyWorkerResponse(deltaResponse);

    // Both airspaces must still be present in currentAirspaces
    expect((element as any).currentAirspaces).toHaveLength(2);
    const updatedGnd = (element as any).currentAirspaces.find((i: any) => i.airspace.id === 201);
    const preservedMsl = (element as any).currentAirspaces.find((i: any) => i.airspace.id === 202);

    expect(updatedGnd).toBeDefined();
    expect(updatedGnd.footprint.lod).toBe(1);
    expect(updatedGnd.footprint).toBe(fineFp);

    expect(preservedMsl).toBeDefined();
    expect(preservedMsl.footprint.lod).toBe(1);
    expect(preservedMsl.footprint).toBe(mslFp);
  });

  it('applyWorkerResponse with isDelta reuses meshData from meshCache when available for target LOD', () => {
    const element = new Airspace3dElement();
    (element as any).showAirspace = true;
    const gen = ((element as any).buildGeneration = 101);

    const mslAirspace = {
      id: 301,
      country: 'FR',
      name: 'CACHED DELTA AIRSPACE',
      floorM: 500,
      topM: 1000,
      floorRefGnd: false,
      topRefGnd: false,
      type: Type.CTR,
      icaoClass: Class.D,
      activity: 0,
    };
    const poly = {
      ...flattenRings([
        [
          [5, 45],
          [6, 45],
          [6, 46],
          [5, 46],
          [5, 45],
        ],
      ]),
      extent: { xmin: 5, ymin: 45, xmax: 6, ymax: 46 },
    };

    const coarseFp = { lod: 0 } as any;
    const fineFp = { lod: 1 } as any;

    // Populate currentAirspaces with coarse LOD 0 item
    (element as any).currentAirspaces = [
      {
        category: common.AirspaceColorCategory.Other,
        airspace: mslAirspace,
        polygon: poly,
        footprint: coarseFp,
        meshData: { positions: new Float64Array([1, 2, 3]), faces: new Uint32Array([0, 1, 2]) },
        meshLod: 0,
      },
    ];

    // Pre-populate meshCache for LOD 1
    const mockFineMeshData = { positions: new Float64Array([4, 5, 6]), faces: new Uint32Array([0, 1, 2]) };
    (element as any).meshCache.set(mslAirspace as any, {
      meshData: mockFineMeshData,
      groundSignature: undefined,
      meshLod: 1,
    });

    // Receive delta response for LOD 1
    (element as any).applyWorkerResponse({
      id: gen,
      isDelta: true,
      items: [
        {
          category: common.AirspaceColorCategory.Other,
          airspace: mslAirspace as any,
          polygon: poly,
          footprint: fineFp,
        },
      ],
    });

    const item = (element as any).currentAirspaces[0];
    expect(item.footprint.lod).toBe(1);
    expect(item.meshData).toBe(mockFineMeshData);
    expect(item.meshLod).toBe(1);
  });

  it('clearLayer resolves and clears pendingWorkerResolvers', () => {
    const element = new Airspace3dElement();
    const resolver = vi.fn();
    (element as any).pendingWorkerResolvers.set(1, resolver);

    (element as any).clearLayer();

    expect(resolver).toHaveBeenCalledWith(expect.objectContaining({ items: [] }));
    expect((element as any).pendingWorkerResolvers.size).toBe(0);
  });

  it('preserves existing airspaces and clears lastQueryKey when worker returns an error', () => {
    const element = new Airspace3dElement();
    (element as any).showAirspace = true;
    (element as any).buildGeneration = 5;
    (element as any).lastQueryKey = 'some-query-key';
    const existingItem = { airspace: { id: 1 } } as any;
    (element as any).currentAirspaces = [existingItem];
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    (element as any).applyWorkerResponse({ id: 5, items: [], error: 'boom' });

    expect((element as any).currentAirspaces).toEqual([existingItem]);
    expect((element as any).lastQueryKey).toBeUndefined();
    consoleSpy.mockRestore();
  });

  it('updates category graphic signature when an airspace altitude override changes without changing id or lod', () => {
    const element = new Airspace3dElement();
    const mkItem = (topM: number) => ({
      category: common.AirspaceColorCategory.Other,
      airspace: { id: 2, floorM: 0, topM, floorRefGnd: false, topRefGnd: false } as any,
      meshData: { positions: new Float64Array([0, 0, 0]), faces: new Uint32Array([0, 1, 2]) },
      meshLod: 1,
    });

    (element as any).currentAirspaces = [mkItem(1680)];
    (element as any).populateCategoryBuckets();
    const sig1 = (element as any).categoryBuckets.get(common.AirspaceColorCategory.Other).sigHash;

    (element as any).currentAirspaces = [mkItem(1980)];
    (element as any).populateCategoryBuckets();
    const sig2 = (element as any).categoryBuckets.get(common.AirspaceColorCategory.Other).sigHash;

    expect(sig2).not.toBe(sig1);
  });

  it('culls mega-airspaces (> 4°) to quantized view windows and invalidates cache when panning across windows', async () => {
    const element = new Airspace3dElement();
    (element as any).showAirspace = true;
    const view: any = { center: { longitude: -88.1, latitude: 38.1 } };
    (element as any).view = view;

    const megaPoly = {
      ...flattenRings([
        [
          [-100, 30],
          [-80, 30],
          [-80, 45],
          [-100, 45],
          [-100, 30],
        ],
      ]),
      extent: { xmin: -100, ymin: 30, xmax: -80, ymax: 45 },
    };
    const megaAirspace = {
      id: MERGED_AIRSPACE_ID_MIN + 1,
      floorM: 366,
      topM: 18288,
      floorRefGnd: true,
      topRefGnd: false,
      type: Type.CTA,
      icaoClass: Class.E,
    } as any;
    const footprint = meshModule.buildAirspaceFootprint(megaPoly, megaAirspace)!;
    const item: any = {
      category: common.AirspaceColorCategory.Other,
      airspace: megaAirspace,
      polygon: megaPoly,
      footprint,
    };
    (element as any).currentAirspaces = [item];

    // Window 1: qLon = -88, qLat = 38
    (element as any).extrudeStaleItems(false);
    const firstKey = item.cullKey;
    const firstMesh = item.meshData;
    expect(firstKey).toBeDefined();
    expect(firstMesh).toBeDefined();

    // Small pan within the same 2° window hits cache without re-extrusion
    view.center = { longitude: -87.5, latitude: 38.5 };
    (element as any).extrudeStaleItems(false);
    expect(item.cullKey).toBe(firstKey);
    expect(item.meshData).toBe(firstMesh);

    // Moving to another 2° window invalidates cullKey and re-extrudes
    view.center = { longitude: -92.0, latitude: 40.0 };
    (element as any).extrudeStaleItems(false);
    const secondWindowMesh = item.meshData;
    expect(item.cullKey).not.toBe(firstKey);
    expect(secondWindowMesh).not.toBe(firstMesh);
    expect((element as any).meshCache.get(megaAirspace, 1, firstKey)).toBeUndefined();
    expect((element as any).meshCache.get(megaAirspace, 1, item.cullKey)).toBeDefined();

    // Highlighted mega-airspace updates highlightGraphic in sync across rebuilds and cache-hydrated worker responses
    (element as any).map = { add: vi.fn(), remove: vi.fn() };
    element.highlightAirspace(item);
    const initialHighlightGeom = (element as any).highlightGraphic.geometry;
    view.center = { longitude: -88.0, latitude: 38.0 };
    (element as any).rebuildMeshes(false);
    const window88Mesh = item.meshData;
    expect((element as any).highlightGraphic.geometry).not.toBe(initialHighlightGeom);
    expect((element as any).highlightGraphic.geometry.vertexAttributes.position).toBe(window88Mesh.positions);

    // Seed highlight with a stale window's mesh; worker response in the current window hydrates window88Mesh without re-extrusion and refreshes highlightGraphic
    element.highlightAirspace({ ...item, meshData: secondWindowMesh });
    (element as any).applyWorkerResponse({
      id: (element as any).buildGeneration,
      items: [{ category: item.category, airspace: megaAirspace, polygon: megaPoly, footprint }],
    });
    expect((element as any).currentAirspaces[0].meshData).toBe(window88Mesh);
    expect((element as any).highlightGraphic.geometry.vertexAttributes.position).toBe(window88Mesh.positions);

    // Sampler prop change while disabled still increments terrainRevision so later hydration invalidates stale DEM heights
    (element as any).enabled = false;
    const revBefore = (element as any).terrainRevision;
    (element as any).shouldUpdate(new Map([['sampler', undefined]]));
    expect((element as any).terrainRevision).toBe(revBefore + 1);

    // Re-enabling and hydrating after the sampler change invalidates cached window88Mesh via the incremented terrainRevision
    (element as any).enabled = true;
    (element as any).applyWorkerResponse({
      id: (element as any).buildGeneration,
      items: [{ category: item.category, airspace: megaAirspace, polygon: megaPoly, footprint }],
    });
    expect((element as any).currentAirspaces[0].meshData).not.toBe(window88Mesh);
    element.highlightAirspace((element as any).currentAirspaces[0]);
    expect((element as any).highlightGraphic).toBeDefined();

    // refreshView early return still rebuilds oversized meshes when view.center crosses a 2° cullWindow boundary
    (element as any).enabled = true;
    (element as any).graphicsLayer = (element as any).ensureGraphicsLayer();
    view.zoom = 11;
    view.extent = { xmin: -90, xmax: -88, ymin: 39, ymax: 41, spatialReference: { isWGS84: true } };
    view.center = { longitude: -89.01, latitude: 40.0 };
    const { tiles, bounds } = getVisibleTileCoverage(view);
    const tilesKey = tiles.map((t) => `${t.z}/${t.x}/${t.y}`).join(',');
    const boundsKey = [
      Math.round(bounds!.xmin * 5),
      Math.round(bounds!.ymin * 5),
      Math.round(bounds!.xmax * 5),
      Math.round(bounds!.ymax * 5),
    ].join(',');
    (element as any).lastQueryKey = `${tilesKey}|${boundsKey}|1000|||`;
    // Pan +0.02° across -89° boundary so cullWindow changes (-90 -> -88) while tilesKey and boundsKey stay identical
    view.center = { longitude: -88.99, latitude: 40.0 };
    const workerSpy = vi.fn();
    (element as any).worker = { postMessage: workerSpy };
    const beforeQueryBypassMesh = (element as any).currentAirspaces[0].meshData;
    await (element as any).refreshView();
    expect(workerSpy).not.toHaveBeenCalled();
    expect((element as any).currentAirspaces[0].meshData).not.toBe(beforeQueryBypassMesh);

    // Removing or culling out the highlighted airspace clears highlightGraphic during rebuildMeshes
    (element as any).currentAirspaces = [];
    (element as any).rebuildMeshes(false);
    expect((element as any).highlightGraphic).toBeUndefined();
  });

  it('findMatching3dItem matches unmerged items by id and merged items (>= MERGED_AIRSPACE_ID_MIN) by bounds, category, and containment', () => {
    const unmergedItem = {
      category: common.AirspaceColorCategory.Other,
      airspace: {
        id: 250,
        type: Type.CTR,
        icaoClass: Class.D,
        floorM: 0,
        topM: 1000,
        floorRefGnd: false,
        topRefGnd: false,
      } as any,
      polygon: {
        ...flattenRings([
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [0, 0],
          ],
        ]),
        extent: { xmin: 0, ymin: 0, xmax: 1, ymax: 1 },
      },
      footprint: {} as any,
    };
    const mergedItem = {
      category: common.AirspaceColorCategory.Restricted,
      airspace: {
        id: MERGED_AIRSPACE_ID_MIN,
        type: Type.Restricted,
        icaoClass: Class.SUA,
        floorM: 500,
        topM: 1500,
        floorRefGnd: false,
        topRefGnd: false,
      } as any,
      polygon: {
        ...flattenRings([
          [
            [5.9, 45.4],
            [6.1, 45.4],
            [6.1, 45.6],
            [5.9, 45.6],
            [5.9, 45.4],
          ],
        ]),
        extent: { xmin: 5.9, ymin: 45.4, xmax: 6.1, ymax: 45.6 },
      },
      footprint: {} as any,
    };

    (element as any).currentAirspaces = [unmergedItem, mergedItem];

    // Direct ID match works even if latLon is outside polygon or bounds differ
    expect(
      findMatching3dItem(
        (element as any).currentAirspaces,
        {
          id: 250,
          type: Type.CTR,
          icaoClass: Class.D,
          floorM: 0,
          topM: 1000,
          floorRefGnd: false,
          topRefGnd: false,
        } as any,
        { lat: 99, lon: 99 },
      ),
    ).toBe(unmergedItem);

    // Merged item (>= MERGED_AIRSPACE_ID_MIN) matches by bounds + category + containment
    expect(
      findMatching3dItem(
        (element as any).currentAirspaces,
        {
          id: 999,
          type: Type.Restricted,
          icaoClass: Class.SUA,
          floorM: 500,
          topM: 1500,
          floorRefGnd: false,
          topRefGnd: false,
        } as any,
        { lat: 45.5, lon: 6.0 },
      ),
    ).toBe(mergedItem);
  });

  it('re-extrudes cached distant MSL airspaces with contours once camera moves within 40 km', async () => {
    element.map = mockMap;
    // Start > 40 km away from [6.0..6.1, 45.0..45.1] (at lat 45.8, ~78 km north)
    const farView = makeMockView(10, 5.9, 45.75, 6.2, 45.85);
    element.view = farView;
    await element.updateComplete;

    const itemBase = {
      category: common.AirspaceColorCategory.Other,
      airspace: {
        id: RESERVED_AIRSPACE_ID_MAX + 77,
        type: Type.CTR,
        icaoClass: Class.D,
        floorM: 500,
        topM: 1500,
        floorRefGnd: false,
        topRefGnd: false,
      } as any,
      polygon: {
        coords: new Float64Array([6.0, 45.0, 6.1, 45.0, 6.1, 45.1, 6.0, 45.1, 6.0, 45.0]),
        ends: new Uint32Array([10]),
        extent: { xmin: 6.0, ymin: 45.0, xmax: 6.1, ymax: 45.1 },
      },
      footprint: { wallRings: { coords: new Float64Array(0), ends: new Uint32Array(0) }, lod: 1 } as any,
    };

    vi.mocked(meshModule.extrudeAirspaceFootprint).mockImplementation((_fp, _asp, _mult, _sample, opts) => ({
      positions: new Float64Array([6, 45, 500, 6.1, 45, 500, 6.1, 45.1, 1500]),
      faces: new Uint32Array([0, 1, 2]),
      topContourPaths: opts?.skipContours
        ? undefined
        : { coords: new Float64Array([6, 45, 1500, 6.1, 45, 1500]), ends: new Uint32Array([6]) },
    }));

    (element as any).buildGeneration = 1;
    (element as any).applyWorkerResponse({ id: 1, items: [{ ...itemBase }], isFinal: true });
    expect(vi.mocked(meshModule.extrudeAirspaceFootprint)).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.any(Number),
      expect.any(Function),
      expect.objectContaining({ skipContours: true }),
    );
    expect((element as any).categoryLineGraphics.size).toBe(0);

    // Move camera right next to [6.0..6.1, 45.0..45.1] (< 40 km) and re-hydrate from cache
    element.view = makeMockView(10, 6.0, 45.0, 6.1, 45.1);
    (element as any).applyWorkerResponse({ id: 1, items: [{ ...itemBase }], isFinal: true });
    expect(vi.mocked(meshModule.extrudeAirspaceFootprint)).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.any(Number),
      expect.any(Function),
      expect.objectContaining({ skipContours: false }),
    );
    expect((element as any).categoryLineGraphics.size).toBe(1);
  });

  it('drapes GND base contours on an on-the-ground layer and omits it for MSL-only airspaces', async () => {
    const view = makeMockView(10, 6.0, 45.0, 6.1, 45.1);
    element.map = mockMap;
    element.view = view;
    await element.updateComplete;
    await flushAsync();

    // 1. MSL-only airspace: only the absolute-height GraphicsLayer is created
    const mslItem = {
      category: common.AirspaceColorCategory.Prohibited,
      airspace: {
        id: RESERVED_AIRSPACE_ID_MAX + 88,
        type: Type.CTR,
        icaoClass: Class.D,
        floorM: 500,
        topM: 1500,
        floorRefGnd: false,
        topRefGnd: false,
      } as any,
      polygon: {
        coords: new Float64Array([6.0, 45.0, 6.1, 45.0, 6.1, 45.1, 6.0, 45.1, 6.0, 45.0]),
        ends: new Uint32Array([10]),
        extent: { xmin: 6.0, ymin: 45.0, xmax: 6.1, ymax: 45.1 },
      },
      footprint: { wallRings: { coords: new Float64Array(0), ends: new Uint32Array(0) }, lod: 1 } as any,
    };

    vi.mocked(meshModule.extrudeAirspaceFootprint).mockReturnValue({
      positions: new Float64Array([6, 45, 500, 6.1, 45, 500, 6.1, 45.1, 1500]),
      faces: new Uint32Array([0, 1, 2]),
      topContourPaths: { coords: new Float64Array([6, 45, 1500, 6.1, 45, 1500]), ends: new Uint32Array([6]) },
    });

    (element as any).buildGeneration = 1;
    (element as any).applyWorkerResponse({ id: 1, items: [{ ...mslItem }], isFinal: true });
    expect(mockMap.layers).toHaveLength(1);
    expect((element as any).categoryGroundLineGraphics.size).toBe(0);

    // 2. GND airspace: creates on-the-ground GraphicsLayer with 2D polyline and updates symbol on opacity change
    vi.mocked(meshModule.extrudeAirspaceFootprint).mockReturnValue({
      positions: new Float64Array([6, 45, -250, 6.1, 45, -250, 6.1, 45.1, 1000]),
      faces: new Uint32Array([0, 1, 2]),
      topContourPaths: { coords: new Float64Array([6, 45, 1000, 6.1, 45, 1000]), ends: new Uint32Array([6]) },
      groundContourPaths: { coords: new Float64Array([6, 45, 6.1, 45]), ends: new Uint32Array([4]) },
    });

    (element as any).applyWorkerResponse({
      id: 1,
      items: [
        {
          ...mslItem,
          airspace: { ...mslItem.airspace, id: RESERVED_AIRSPACE_ID_MAX + 89, floorM: 0, floorRefGnd: true },
        },
      ],
      isFinal: true,
    });

    expect(mockMap.layers).toHaveLength(2);
    const groundLayer = mockMap.layers[1] as any;
    expect(groundLayer.elevationInfo).toEqual({ mode: 'on-the-ground' });
    expect(groundLayer.graphics).toHaveLength(1);
    const groundGraphic = groundLayer.graphics[0];
    expect(groundGraphic.geometry.hasZ).toBe(false);
    expect(groundGraphic.attributes.isGroundLine).toBe(true);
    expect((groundGraphic.symbol.symbolLayers.getItemAt(0) as any)?.pattern?.style).toBe('dash');

    const prevSymbol = groundGraphic.symbol;
    hoisted.state.opacity = 30;
    store.dispatch({ type: 'TEST_OPACITY_GND' });
    await element.updateComplete;
    expect(groundGraphic.symbol).not.toBe(prevSymbol);
  });

  it('sends knownIds (excluding reserved and LOD 0 items) and cacheGeneration to worker', async () => {
    const view = makeMockView(10, 6.0, 45.45, 6.02, 45.47);
    element.map = mockMap;
    element.view = view;
    (element as any).enabled = true;
    (element as any).showAirspace = true;
    await element.updateComplete;
    await flushAsync();

    const poly = {
      ...flattenRings([
        [
          [6.0, 45.45],
          [6.02, 45.45],
          [6.02, 45.47],
          [6.0, 45.47],
          [6.0, 45.45],
        ],
      ]),
      extent: { xmin: 6.0, ymin: 45.45, xmax: 6.02, ymax: 45.47 },
    };
    const mkItem = (id: number, lod = 1) => ({
      category: AirspaceColorCategory.Other,
      airspace: {
        id,
        type: Type.CTR,
        icaoClass: Class.D,
        floorM: 0,
        topM: 1000,
        floorRefGnd: false,
        topRefGnd: false,
      } as any,
      polygon: poly,
      footprint: { wallRings: poly, lod } as any,
    });

    (element as any).workerCacheGeneration = 3;
    (element as any).currentAirspaces = [mkItem(1, 1), mkItem(501, 0), mkItem(502, 1), mkItem(503, 1)];

    const postMessageSpy = vi.fn((req: any, transfer?: Transferable[]) => {
      (element as any).pendingWorkerResolvers.get(req.id)?.({ id: req.id, items: [], isFinal: true });
      return transfer;
    });
    vi.stubGlobal(
      'Worker',
      class {
        terminate = vi.fn();
      },
    );
    try {
      (element as any).worker = { postMessage: postMessageSpy, terminate: vi.fn() };
      (element as any).lastQueryKey = undefined;

      await (element as any).refreshView();

      expect(postMessageSpy).toHaveBeenCalledTimes(1);
      const [req] = postMessageSpy.mock.calls[0];
      expect(req.cacheGeneration).toBe(3);
      expect(req.knownIds).toBeInstanceOf(Uint32Array);
      expect(Array.from(req.knownIds)).toEqual([502, 503]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reuses keptIds item references without re-extrusion, clears meshCache on cacheGeneration change, and resets on worker error', () => {
    const view = makeMockView(10, 6.0, 45.45, 6.02, 45.47);
    element.map = mockMap;
    element.view = view;

    const poly = {
      ...flattenRings([
        [
          [6.0, 45.45],
          [6.02, 45.45],
          [6.02, 45.47],
          [6.0, 45.47],
          [6.0, 45.45],
        ],
      ]),
      extent: { xmin: 6.0, ymin: 45.45, xmax: 6.02, ymax: 45.47 },
    };
    const fp = meshModule.buildAirspaceFootprint(poly, { floorRefGnd: false, topRefGnd: false } as any)!;
    const mkItem = (id: number) => ({
      category: AirspaceColorCategory.Other,
      airspace: {
        id,
        name: `ASP ${id}`,
        type: Type.CTR,
        icaoClass: Class.D,
        floorM: 500,
        topM: 1500,
        floorRefGnd: false,
        topRefGnd: false,
      } as any,
      polygon: poly,
      footprint: fp,
    });

    const item501 = mkItem(501);
    const item502 = mkItem(502);
    const item503 = mkItem(503);

    vi.mocked(meshModule.extrudeAirspaceFootprint).mockClear();
    (element as any).buildGeneration = 1;
    (element as any).applyWorkerResponse({ id: 1, items: [item501, item502], cacheGeneration: 1 });
    expect(vi.mocked(meshModule.extrudeAirspaceFootprint)).toHaveBeenCalledTimes(2);
    expect((element as any).meshCache.size).toBe(2);

    const cachedRef501 = (element as any).currentAirspaces[0];
    const cachedMesh501 = cachedRef501.meshData;

    // Next response keeps 501, drops 502, and adds 503.
    vi.mocked(meshModule.extrudeAirspaceFootprint).mockClear();
    (element as any).buildGeneration = 2;
    (element as any).applyWorkerResponse({
      id: 2,
      keptIds: new Uint32Array([501]),
      items: [item503],
      cacheGeneration: 1,
    });

    expect((element as any).currentAirspaces).toHaveLength(2);
    expect((element as any).currentAirspaces[0]).toBe(cachedRef501);
    expect((element as any).currentAirspaces[0].meshData).toBe(cachedMesh501);
    expect((element as any).currentAirspaces[1].airspace.id).toBe(503);
    // Only the new item 503 is extruded; kept item 501 is reused as-is.
    expect(vi.mocked(meshModule.extrudeAirspaceFootprint)).toHaveBeenCalledTimes(1);

    // Worker cacheGeneration change clears meshCache and updates category graphic geometry even if attributes match.
    const prevGraphic = hoisted.graphicsLayers[0].graphics.find((g: any) => !g.attributes.isAirspaceLine);
    const prevGeom = prevGraphic.geometry;
    const altPoly = {
      ...flattenRings([
        [
          [6.0, 45.45],
          [6.03, 45.45],
          [6.03, 45.48],
          [6.0, 45.48],
          [6.0, 45.45],
        ],
      ]),
      extent: { xmin: 6.0, ymin: 45.45, xmax: 6.03, ymax: 45.48 },
    };
    const item503Updated = { ...item503, polygon: altPoly, footprint: { ...fp, wallRings: altPoly } };
    (element as any).buildGeneration = 3;
    (element as any).applyWorkerResponse({ id: 3, items: [item501, item503Updated], cacheGeneration: 2 });
    expect((element as any).workerCacheGeneration).toBe(2);
    expect((element as any).meshCache.size).toBe(2);
    expect(prevGraphic.geometry).not.toBe(prevGeom);

    // Worker error resets workerCacheGeneration, and the restarted worker's first response clears meshCache.
    vi.stubGlobal(
      'Worker',
      class {
        terminate = vi.fn();
      },
    );
    try {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const worker = (element as any).getWorker();
      worker.onerror(new Error('worker crashed'));
      expect((element as any).workerCacheGeneration).toBeUndefined();
      expect((element as any).meshCache.size).toBe(2);

      (element as any).buildGeneration = 4;
      (element as any).applyWorkerResponse({ id: 4, items: [item501], cacheGeneration: 0 });
      expect((element as any).workerCacheGeneration).toBe(0);
      expect((element as any).meshCache.size).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('FlatAirspace3dElement', () => {
  let element: FlatAirspace3dElement;
  let mockMap: ReturnType<typeof makeMockMap>;

  beforeEach(() => {
    hoisted.state.maxAltitude = 3000;
    hoisted.state.showAirspace = true;
    hoisted.state.showClasses = [Class.C, Class.D];
    hoisted.state.showTypes = [Type.CTR, Type.Restricted];
    hoisted.state.opacity = 70;
    hoisted.state.currentTrack = null;
    hoisted.state.timeSec = 1_752_577_200;
    hoisted.vectorTileLayers.length = 0;
    hoisted.getAirspaceListMock.mockClear();

    mockMap = makeMockMap();
    element = new FlatAirspace3dElement();
    document.body.appendChild(element);
  });

  afterEach(() => {
    element.remove();
  });

  it('creates VectorTileLayer only when enabled and showAirspace are true, and rebuilds on state changes', async () => {
    element.map = mockMap;
    element.enabled = false;
    await element.updateComplete;
    expect(hoisted.vectorTileLayers).toHaveLength(0);

    element.enabled = true;
    await element.updateComplete;
    expect(hoisted.vectorTileLayers).toHaveLength(1);
    expect(mockMap.layers).toHaveLength(1);
    expect(hoisted.vectorTileLayers[0].style.layers[0].paint['fill-opacity']).toBeCloseTo(0.7);

    // Opacity change rebuilds the VectorTileLayer with the updated fill-opacity.
    hoisted.state.opacity = 40;
    store.dispatch({ type: 'TEST_FLAT_OPACITY' });
    await element.updateComplete;
    expect(hoisted.vectorTileLayers).toHaveLength(2);
    expect(hoisted.vectorTileLayers[0].destroyed).toBe(true);
    expect(hoisted.vectorTileLayers[1].style.layers[0].paint['fill-opacity']).toBeCloseTo(0.4);

    // Filter change recreates the VectorTileLayer.
    hoisted.state.maxAltitude = 2000;
    store.dispatch({ type: 'TEST_FLAT_FILTER' });
    await element.updateComplete;
    expect(hoisted.vectorTileLayers).toHaveLength(3);
    expect(hoisted.vectorTileLayers[1].destroyed).toBe(true);

    // Track change recreates the VectorTileLayer with track-date overrides.
    hoisted.state.currentTrack = { id: 'track-1' };
    store.dispatch({ type: 'TEST_FLAT_TRACK' });
    await element.updateComplete;
    expect(hoisted.vectorTileLayers).toHaveLength(4);
    expect(hoisted.vectorTileLayers[2].destroyed).toBe(true);

    // Disabling removes and destroys the layer.
    element.enabled = false;
    await element.updateComplete;
    expect(hoisted.vectorTileLayers[3].destroyed).toBe(true);
    expect(mockMap.layers).toHaveLength(0);
  });

  it('opens popup with effective track date on click only when enabled, and current date when no track is loaded', async () => {
    const scene = { openPopup: vi.fn(async () => undefined), closePopup: vi.fn(async () => undefined) } as any;
    element.map = mockMap;
    element.enabled = false;
    await element.updateComplete;

    await element.handleClick({ lat: 45.5, lon: 6.1 }, scene);
    expect(hoisted.getAirspaceListMock).not.toHaveBeenCalled();

    element.enabled = true;
    await element.updateComplete;

    const before = Date.now();
    await element.handleClick({ lat: 45.5, lon: 6.1 }, scene);
    const after = Date.now();
    expect(hoisted.getAirspaceListMock).toHaveBeenCalledTimes(1);
    const wallClockDate = hoisted.getAirspaceListMock.mock.calls[0][0].date as Date;
    expect(wallClockDate.getTime()).toBeGreaterThanOrEqual(before);
    expect(wallClockDate.getTime()).toBeLessThanOrEqual(after);
    expect(scene.openPopup).toHaveBeenCalledTimes(1);

    hoisted.state.currentTrack = { id: 'track-1' };
    hoisted.state.timeSec = 1_752_577_200;
    store.dispatch({ type: 'TEST_FLAT_DATE' });
    await element.updateComplete;

    await element.handleClick({ lat: 45.5, lon: 6.1 }, scene);
    expect(hoisted.getAirspaceListMock).toHaveBeenCalledTimes(2);
    expect((hoisted.getAirspaceListMock.mock.calls[1][0].date as Date).getTime()).toBe(1_752_577_200 * 1000);
    expect(scene.openPopup).toHaveBeenCalledTimes(2);
  });
});
