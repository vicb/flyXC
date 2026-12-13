import { watch } from '@arcgis/core/core/reactiveUtils.js';
import type Graphic from '@arcgis/core/Graphic';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMockTrack } from '../../redux/selectors/test-helpers';
import { Track3dElement } from './track3d-element';

function makeMockLayer() {
  const graphics: Graphic[] = [];
  return {
    graphics,
    add: vi.fn((item: Graphic) => {
      graphics.push(item);
    }),
    addMany: vi.fn((items: Graphic[]) => {
      graphics.push(...items);
    }),
    remove: vi.fn((item: Graphic) => {
      const idx = graphics.indexOf(item);
      if (idx >= 0) {
        graphics.splice(idx, 1);
      }
    }),
    removeMany: vi.fn((items: Graphic[]) => {
      for (const item of items) {
        const idx = graphics.indexOf(item);
        if (idx >= 0) {
          graphics.splice(idx, 1);
        }
      }
    }),
  };
}

describe('Track3dElement', () => {
  const mounted: Track3dElement[] = [];

  afterEach(() => {
    for (const el of mounted) {
      el.remove();
    }
    mounted.length = 0;
    vi.restoreAllMocks();
  });

  it('reassigns graphic symbols when track color, opacity, or active state changes', async () => {
    const layer = makeMockLayer();
    const gndLayer = makeMockLayer();
    const track = createMockTrack('1-0', [1000, 1060, 1120, 1180], [1000, 1100, 1200, 1300]);

    const el = new Track3dElement() as any;
    mounted.push(el);
    el.layer = layer;
    el.gndLayer = gndLayer;
    el.track = track;
    el.color = 'yellow';
    el.active = false;
    el.opacity = 0.7;
    el.timeSec = 1060;
    document.body.appendChild(el);
    await el.updateComplete;

    const lineGraphic = el.lineGraphic as Graphic;
    const markerGraphic = el.markerGraphic as Graphic;
    const txtGraphic = el.txtGraphic as Graphic;
    expect(lineGraphic).toBeDefined();
    expect(markerGraphic).toBeDefined();
    expect(txtGraphic).toBeDefined();

    const onLineSymbol = vi.fn();
    const onMarkerSymbol = vi.fn();
    const onTextSymbol = vi.fn();
    const handles = [
      watch(() => lineGraphic.symbol, onLineSymbol, { sync: true }),
      watch(() => markerGraphic.symbol, onMarkerSymbol, { sync: true }),
      watch(() => txtGraphic.symbol, onTextSymbol, { sync: true }),
    ];

    el.color = 'red';
    el.active = true;
    el.opacity = 1;
    await el.updateComplete;

    expect(onLineSymbol).toHaveBeenCalledTimes(1);
    expect(onMarkerSymbol).toHaveBeenCalledTimes(1);
    expect(onTextSymbol).toHaveBeenCalledTimes(1);

    handles.forEach((h) => h.remove());
  });

  it('interpolates 3D glider heading across the 360-degree wrap-around boundary', async () => {
    const layer = makeMockLayer();
    const gndLayer = makeMockLayer();
    const track = {
      ...createMockTrack('1-0', [1000, 1100, 1200, 1300], [1000, 1100, 1200, 1300]),
      heading: [350, 10, 20, 30],
    };

    const el = new Track3dElement() as any;
    mounted.push(el);
    el.layer = layer;
    el.gndLayer = gndLayer;
    el.track = track;
    document.body.appendChild(el);
    await el.updateComplete;

    const onMarkerSymbol = vi.fn();
    const handle = watch(() => (el.markerGraphic as Graphic).symbol, onMarkerSymbol, { sync: true });

    el.timeSec = 1050;
    await el.updateComplete;

    // Midpoint between 350 and 10 is 0 deg -> objectLayer.heading = (0 + 180) % 360 = 180.
    expect(el.objectLayer.heading).toBe(180);
    expect(onMarkerSymbol).toHaveBeenCalledTimes(1);

    // Heading moves by 0.2 deg/s: a sub-step change (2 deg) keeps the current symbol.
    el.timeSec = 1060; // 2 deg
    await el.updateComplete;
    expect(el.objectLayer.heading).toBe(180);
    expect(onMarkerSymbol).toHaveBeenCalledTimes(1);

    // 5 deg: crossing the quantization step assigns a new symbol.
    el.timeSec = 1075; // 5 deg
    await el.updateComplete;
    expect(el.objectLayer.heading).toBe(185);
    expect(onMarkerSymbol).toHaveBeenCalledTimes(2);
    handle.remove();
  });
});
