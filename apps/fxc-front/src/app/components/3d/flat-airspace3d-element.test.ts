import VectorTileLayer from '@arcgis/core/layers/VectorTileLayer';
import { Class, Type } from '@flyxc/common';
import { describe, expect, it, vi } from 'vitest';

import { store } from '../../redux/store';
import { buildAirspaceVectorTileStyle, FlatAirspace3dElement } from './flat-airspace3d-element';

describe('FlatAirspace3dElement ArcGIS internal API contract', () => {
  it('emits load-style and exposes sourceNameToSource.asp.requestTile on VectorTileLayer', async () => {
    const style = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      showClasses: [Class.D],
      showTypes: [Type.CTR],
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

  it('bakes floorM overrides into the vector tile filter when provided', () => {
    const baseStyle = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      showClasses: [Class.D],
      showTypes: [Type.TMA],
      opacity: 70,
      date: new Date('2025-07-15T12:00:00Z'),
      overrides: new Map([[10, { icaoClass: Class.E }]]),
    });
    expect(baseStyle.layers[0].filter[2]).toEqual(['<=', ['get', 'floorM'], 3000]);

    const floorStyle = buildAirspaceVectorTileStyle({
      maxAltitude: 3000,
      showClasses: [Class.D],
      showTypes: [Type.TMA],
      opacity: 70,
      date: new Date('2025-07-15T12:00:00Z'),
      overrides: new Map([[3, { floorM: 1980 }]]),
    });
    expect(floorStyle.layers[0].filter[2]).toEqual(['<=', ['match', ['id'], 3, 1980, ['get', 'floorM']], 3000]);
  });

  it('rebuilds VectorTileLayer on effectiveHour boundary, not on track reference or sub-hour timeSec changes', async () => {
    const map = { add: vi.fn(), remove: vi.fn() } as any;
    const element = new FlatAirspace3dElement();
    element.map = map;
    element.enabled = true;
    document.body.appendChild(element);

    const base = store.getState();
    const showClasses = [Class.D];
    const showTypes = [Type.CTR];
    const makeState = (track: unknown, timeSec: number) =>
      ({
        ...base,
        airspace: {
          ...base.airspace,
          maxAltitude: 3000,
          show: true,
          showClasses,
          showTypes,
          opacity: 70,
        },
        app: { ...base.app, timeSec },
        track: {
          ...base.track,
          currentTrackId: track ? 't1' : undefined,
          tracks: { ...base.track.tracks, entities: track ? { t1: track } : {} },
        },
      }) as any;

    try {
      element.stateChanged(makeState({ id: 't1', v: 1 }, 1_752_577_200)); // 2025-07-15T11:00:00Z
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(1);

      // New track object reference at the same timeSec -> no layer rebuild.
      element.stateChanged(makeState({ id: 't1', v: 2 }, 1_752_577_200));
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(1);

      // Advancing timeSec within the same UTC hour -> no layer rebuild.
      element.stateChanged(makeState({ id: 't1', v: 2 }, 1_752_577_200 + 1800));
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(1);

      // Crossing into the next UTC hour -> rebuilds VectorTileLayer.
      element.stateChanged(makeState({ id: 't1', v: 2 }, 1_752_577_200 + 3600));
      await element.updateComplete;
      expect(map.add).toHaveBeenCalledTimes(2);
    } finally {
      element.remove();
    }
  });
});
