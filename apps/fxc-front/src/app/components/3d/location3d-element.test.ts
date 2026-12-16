import type Graphic from '@arcgis/core/Graphic';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setGeolocation, setLocationMode } from '../../redux/location-slice';
import { store } from '../../redux/store';
import { Location3dElement } from './location3d-element';

function makeMockLayer() {
  const graphics: Graphic[] = [];
  return {
    graphics,
    add: vi.fn((item: Graphic) => {
      graphics.push(item);
    }),
    remove: vi.fn((item: Graphic) => {
      const idx = graphics.indexOf(item);
      if (idx >= 0) {
        graphics.splice(idx, 1);
      }
    }),
  };
}

describe('Location3dElement', () => {
  const mounted: Location3dElement[] = [];

  beforeEach(() => {
    store.dispatch(setLocationMode('show'));
    store.dispatch(setGeolocation(undefined));
  });

  afterEach(() => {
    for (const el of mounted) {
      el.remove();
    }
    mounted.length = 0;
    store.dispatch(setLocationMode('show'));
    store.dispatch(setGeolocation(undefined));
    vi.restoreAllMocks();
  });

  it('adds, updates, hides, and cleans up the 3D location graphic', async () => {
    const gndLayer = makeMockLayer();
    store.dispatch(setGeolocation({ lat: 45.1, lon: 6.2 }));

    const el = new Location3dElement() as any;
    mounted.push(el);
    el.gndLayer = gndLayer;
    document.body.appendChild(el);
    await el.updateComplete;

    expect(gndLayer.add).toHaveBeenCalledTimes(1);
    expect(gndLayer.graphics).toHaveLength(1);
    const graphic = gndLayer.graphics[0];
    expect((graphic.geometry as any).latitude).toBeCloseTo(45.1);
    expect((graphic.geometry as any).longitude).toBeCloseTo(6.2);

    // Update position -> reuses same graphic
    store.dispatch(setGeolocation({ lat: 45.2, lon: 6.3 }));
    await el.updateComplete;
    expect(gndLayer.add).toHaveBeenCalledTimes(1);
    expect(gndLayer.graphics).toHaveLength(1);
    expect((gndLayer.graphics[0].geometry as any).latitude).toBeCloseTo(45.2);
    expect((gndLayer.graphics[0].geometry as any).longitude).toBeCloseTo(6.3);

    // Hide when mode is off
    store.dispatch(setLocationMode('off'));
    await el.updateComplete;
    expect(gndLayer.remove).toHaveBeenCalledWith(graphic);
    expect(gndLayer.graphics).toHaveLength(0);

    // Re-show when mode is follow
    store.dispatch(setLocationMode('follow'));
    await el.updateComplete;
    expect(gndLayer.graphics).toHaveLength(1);

    // Disconnect removes and destroys graphic
    const destroySpy = vi.spyOn(graphic, 'destroy');
    el.remove();
    expect(gndLayer.graphics).toHaveLength(0);
    expect(destroySpy).toHaveBeenCalledTimes(1);
  });
});
