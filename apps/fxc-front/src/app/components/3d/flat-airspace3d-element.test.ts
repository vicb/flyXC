import VectorTileLayer from '@arcgis/core/layers/VectorTileLayer';
// @ts-expect-error Internal ArcGIS style evaluator without type declarations
import StyleRepository from '@arcgis/core/views/2d/engine/vectorTiles/style/StyleRepository.js';
import { TZDate } from '@date-fns/tz';
import {
  ASP_COLOR_DANGER,
  ASP_COLOR_OTHER,
  ASP_COLOR_PROHIBITED,
  ASP_COLOR_RESTRICTED,
  Class,
  Type,
} from '@flyxc/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as airspacesLogic from '../../logic/airspaces';
import { store } from '../../redux/store';
import { buildAirspaceVectorTileStyle, FlatAirspace3dElement } from './flat-airspace3d-element';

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
      filter: {
        classes: [Class.A, Class.B, Class.C, Class.D, Class.E],
        types: [Type.Prohibited, Type.Restricted, Type.Danger],
        showOpenClassE: false,
      },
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
    expect(overriddenClassE.visible).toBe(false);
    expect(overriddenClassE.color).toEqual(hexToUnitRgba(ASP_COLOR_RESTRICTED));

    const styleWithOpenE = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      filter: {
        classes: [Class.D, Class.E],
        types: [Type.CTR, Type.TMA, Type.Restricted],
        showOpenClassE: true,
      },
      opacity: 70,
      date: new Date('2025-07-15T12:00:00Z'),
    });
    expect(
      evaluateStyle(styleWithOpenE, { name: 'TMA TEST', icaoClass: Class.D, type: Type.TMA, floorM: 0 }, 10).visible,
    ).toBe(true);
  });

  it('keeps wildcard visibility when Type.Other is enabled', () => {
    const style = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      filter: { classes: [], types: [Type.Other], showOpenClassE: true },
      opacity: 70,
      date: new Date('2025-07-15T12:00:00Z'),
    });

    expect(style.layers[0].filter[0]).toBe('all');
    expect(style.layers[0].filter[1]).toEqual(['any', ['boolean', true]]);
  });

  it('bakes floorM overrides into the vector tile filter when provided', () => {
    const baseStyle = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      filter: { classes: [Class.D], types: [Type.TMA], showOpenClassE: false },
      opacity: 45,
      date: new Date('2025-07-15T12:00:00Z'),
      overrides: new Map([[10, { icaoClass: Class.E }]]),
    });
    expect(baseStyle.layers[0].filter[2]).toEqual(['<=', ['get', 'floorM'], 3000]);

    const floorStyle = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      filter: { classes: [Class.D], types: [Type.TMA], showOpenClassE: false },
      opacity: 45,
      date: new Date('2025-07-15T12:00:00Z'),
      overrides: new Map([[3, { floorM: 1980 }]]),
    });
    expect(floorStyle.layers[0].filter[2]).toEqual(['<=', ['match', ['id'], 3, 1980, ['get', 'floorM']], 3000]);
  });

  it('gates openClassE features when showOpenClassE is false and honors override openClassE', () => {
    const overrides = new Map<number, any>([[10, { icaoClass: Class.D, type: Type.TMA, openClassE: false }]]);
    const hiddenStyle = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      filter: { classes: [Class.D, Class.E], types: [Type.TMA], showOpenClassE: false },
      opacity: 45,
      date: new Date('2025-07-15T12:00:00Z'),
      overrides,
    });
    const filter = hiddenStyle.layers[0].filter as any[];
    expect(filter[0]).toBe('all');
    expect(filter[1][0]).toBe('all');
    expect(filter[1][1]).toEqual(['!', ['match', ['id'], 10, false, ['==', ['get', 'openClassE'], true]]]);

    const shownStyle = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      filter: { classes: [Class.D, Class.E], types: [Type.TMA], showOpenClassE: true },
      opacity: 45,
      date: new Date('2025-07-15T12:00:00Z'),
      overrides,
    });
    expect((shownStyle.layers[0].filter as any[])[1][0]).toBe('any');
  });
});

describe('FlatAirspace3dElement', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('emits load-style and exposes sourceNameToSource.asp.requestTile on VectorTileLayer', async () => {
    const style = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      filter: { classes: [Class.D], types: [Type.CTR], showOpenClassE: false },
      opacity: 70,
      date: new Date('2025-07-15T12:00:00Z'),
    });

    const layer = new VectorTileLayer({ style });
    let loadStyleFired = false;
    let hasRequestTile = false;

    (layer as any).on('load-style', () => {
      loadStyleFired = true;
      const source = (layer as any).sourceNameToSource?.asp;
      hasRequestTile = typeof source?.requestTile === 'function';
    });

    await layer.loadStyle(style);

    expect(loadStyleFired).toBe(true);
    expect(hasRequestTile).toBe(true);

    layer.destroy();
  });

  it('updates opacity in-place and rebuilds VectorTileLayer only on filter or override changes', async () => {
    const layers: VectorTileLayer[] = [];
    const map = {
      add: vi.fn((l: VectorTileLayer) => layers.push(l)),
      remove: vi.fn((l: VectorTileLayer) => {
        const idx = layers.indexOf(l);
        if (idx >= 0) layers.splice(idx, 1);
      }),
    } as any;
    const element = new FlatAirspace3dElement();
    element.map = map;
    element.enabled = true;
    document.body.appendChild(element);

    const base = store.getState();
    const showClasses = [Class.D];
    const showTypes = [Type.CTR];
    const makeState = (
      track: { id: string; v: number; minTimeSec: number; isLive?: boolean } | undefined,
      timeSec: number,
      { opacity = 70, maxAltitude = 3000, referenceTimeMs = new Date('2025-07-15T12:00:00Z').getTime() } = {},
    ) =>
      ({
        ...base,
        airspace: {
          ...base.airspace,
          show: true,
          maxAltitude,
          showClasses,
          showTypes,
          showOpenClassE: false,
          opacity,
          referenceTimeMs,
        },
        app: { ...base.app, timeSec },
        track: {
          ...base.track,
          currentTrackId: track && !track.isLive ? track.id : undefined,
          tracks: { ...base.track.tracks, entities: track && !track.isLive ? { [track.id]: track } : {} },
        },
        liveTrack: {
          ...base.liveTrack,
          currentLiveId: track?.isLive ? track.id : undefined,
          tracks: { ...base.liveTrack.tracks, entities: track?.isLive ? { [track.id]: track } : {} },
        },
      }) as any;

    try {
      const summerStartSec = Math.floor(new Date('2025-07-15T11:00:00Z').getTime() / 1000);
      element.stateChanged(makeState({ id: 't1', v: 1, minTimeSec: summerStartSec }, summerStartSec, { opacity: 45 }));
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(1);
      expect(layers[0].opacity).toBeCloseTo(0.75);
      expect((layers[0].style as any).layers[0].paint['fill-opacity']).toBeCloseTo(0.6);

      // Opacity change updates layer.opacity in place without recreating VectorTileLayer.
      element.stateChanged(makeState({ id: 't1', v: 1, minTimeSec: summerStartSec }, summerStartSec, { opacity: 30 }));
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(1);
      expect(layers[0].opacity).toBeCloseTo(0.5);

      // New track object reference at the same timeSec -> no layer rebuild.
      element.stateChanged(makeState({ id: 't1', v: 2, minTimeSec: summerStartSec }, summerStartSec, { opacity: 30 }));
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(1);

      // Scrubbing timeSec across UTC hours -> no layer rebuild.
      element.stateChanged(
        makeState({ id: 't1', v: 2, minTimeSec: summerStartSec }, summerStartSec + 3600, { opacity: 30 }),
      );
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(1);

      // Switching to a winter uploaded track with different overrides -> rebuilds VectorTileLayer.
      const winterStartSec = Math.floor(new Date('2025-01-15T11:00:00Z').getTime() / 1000);
      element.stateChanged(makeState({ id: 't2', v: 1, minTimeSec: winterStartSec }, winterStartSec, { opacity: 30 }));
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(2);

      // Switching to no track in Chambéry winter Monday transition window:
      // 10:45 UTC -> 11:15 UTC crosses 11:00 UTC -> rebuilds; 11:45 UTC has no override change -> no rebuild.
      element.stateChanged(
        makeState(undefined, summerStartSec, {
          opacity: 30,
          referenceTimeMs: new Date('2025-04-07T10:45:00Z').getTime(),
        }),
      );
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(3);

      element.stateChanged(
        makeState(undefined, summerStartSec, {
          opacity: 30,
          referenceTimeMs: new Date('2025-04-07T11:15:00Z').getTime(),
        }),
      );
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(4);

      element.stateChanged(
        makeState(undefined, summerStartSec, {
          opacity: 30,
          referenceTimeMs: new Date('2025-04-07T11:45:00Z').getTime(),
        }),
      );
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(4);
    } finally {
      element.remove();
    }
  });

  it('opens popup with uploaded track start date on click when enabled, and current date otherwise', async () => {
    const referenceTimeMs = new Date('2025-01-15T12:00:00Z').getTime();
    const getListSpy = vi
      .spyOn(airspacesLogic, 'getAirspaceList')
      .mockResolvedValue([{ name: 'CTR', floorM: 0, topM: 1000 } as any]);
    const map = { add: vi.fn(), remove: vi.fn() } as any;
    const scene = { openPopup: vi.fn(async () => undefined), closePopup: vi.fn(async () => undefined) } as any;
    const element = new FlatAirspace3dElement();
    element.map = map;
    element.enabled = false;
    document.body.appendChild(element);

    const base = store.getState();
    const makeState = (hasTrack: boolean, minTimeSec: number, timeSec: number) =>
      ({
        ...base,
        airspace: { ...base.airspace, show: true, maxAltitude: 3000, referenceTimeMs },
        app: { ...base.app, timeSec },
        track: {
          ...base.track,
          currentTrackId: hasTrack ? 't1' : undefined,
          tracks: { ...base.track.tracks, entities: hasTrack ? { t1: { id: 't1', minTimeSec } } : {} },
        },
      }) as any;

    try {
      element.stateChanged(makeState(false, 0, 1_752_577_200));
      await element.updateComplete;

      await element.handleClick({ lat: 45.5, lon: 6.1 }, scene);
      expect(getListSpy).not.toHaveBeenCalled();

      element.enabled = true;
      await element.updateComplete;

      await element.handleClick({ lat: 45.5, lon: 6.1 }, scene);
      expect(getListSpy).toHaveBeenCalledTimes(1);
      expect((getListSpy.mock.calls[0][0].date as Date).getTime()).toBe(referenceTimeMs);
      expect(scene.openPopup).toHaveBeenCalledTimes(1);

      const startSec = 1_752_577_200;
      element.stateChanged(makeState(true, startSec, startSec + 3600));
      await element.updateComplete;

      await element.handleClick({ lat: 45.5, lon: 6.1 }, scene);
      expect(getListSpy).toHaveBeenCalledTimes(2);
      expect((getListSpy.mock.calls[1][0].date as Date).getTime()).toBe(startSec * 1000);
      expect(scene.openPopup).toHaveBeenCalledTimes(2);
    } finally {
      element.remove();
    }
  });
});
