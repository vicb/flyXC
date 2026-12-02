import * as common from '@flyxc/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AspMapType } from '../../logic/airspaces';
import * as airspaces from '../../redux/airspace-slice';
import { store } from '../../redux/store';
import type { AirspaceElement } from './airspace-element';

function createMockMap(zoom = 10) {
  const overlays: unknown[] = [];
  const listeners = new Map<string, { remove: ReturnType<typeof vi.fn> }>();

  return {
    overlayMapTypes: {
      push: vi.fn((o: unknown) => overlays.push(o)),
      getLength: () => overlays.length,
      getAt: (i: number) => overlays[i],
      removeAt: vi.fn((i: number) => overlays.splice(i, 1)),
    },
    getZoom: () => zoom,
    addListener: vi.fn((event: string) => {
      const handle = { remove: vi.fn() };
      listeners.set(event, handle);
      return handle;
    }),
    listeners,
    overlays,
  };
}

describe('AirspaceElement', () => {
  let prevGoogle: unknown;
  let infoClose: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    prevGoogle = (globalThis as any).google;
    infoClose = vi.fn();
    (globalThis as any).google = {
      maps: {
        Size: class {
          constructor(
            public width: number,
            public height: number,
          ) {}
        },
        InfoWindow: class {
          close = infoClose;
          setContent = vi.fn();
          setPosition = vi.fn();
          open = vi.fn();
        },
      },
    };
    await import('./airspace-element');
  });

  afterEach(() => {
    store.dispatch(airspaces.setShow(false));
    vi.restoreAllMocks();
    (globalThis as any).google = prevGoogle;
  });

  it('detaches overlays, aborts in-flight fetches, closes info, and removes listeners on disconnect', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(common, 'fetchPmtilesTile').mockImplementation((_url, _z, _x, _y, signal) => {
      capturedSignal = signal;
      return new Promise(() => undefined);
    });

    const mockMap = createMockMap(10);
    const el = document.createElement('airspace-element') as AirspaceElement;
    el.map = mockMap as any;
    document.body.appendChild(el);
    store.dispatch(airspaces.setShow(true));
    await el.updateComplete;

    expect(mockMap.overlays).toHaveLength(1);
    expect(mockMap.listeners.has('click')).toBe(true);
    expect(mockMap.listeners.has('zoom_changed')).toBe(false);

    const overlay = mockMap.overlays[0] as AspMapType;
    overlay.getTile({ x: 1, y: 2 } as any, 10, document);
    expect(capturedSignal?.aborted).toBe(false);
    expect(overlay.fetchInfoMap.size).toBe(1);

    el.remove();

    expect(mockMap.overlays).toHaveLength(0);
    expect(overlay.fetchInfoMap.size).toBe(0);
    expect(capturedSignal?.aborted).toBe(true);
    expect(infoClose).toHaveBeenCalled();
    expect(mockMap.listeners.get('click')?.remove).toHaveBeenCalledTimes(1);
  });

  it('re-attaches overlay when toggling show true -> false -> true', async () => {
    const mockMap = createMockMap(10);
    const el = document.createElement('airspace-element') as AirspaceElement;
    el.map = mockMap as any;
    document.body.appendChild(el);

    store.dispatch(airspaces.setShow(true));
    await el.updateComplete;
    expect(mockMap.overlays).toHaveLength(1);

    store.dispatch(airspaces.setShow(false));
    await el.updateComplete;
    expect(mockMap.overlays).toHaveLength(0);

    store.dispatch(airspaces.setShow(true));
    await el.updateComplete;
    expect(mockMap.overlays).toHaveLength(1);

    el.remove();
  });

  it('updates opacity in-place without removing or re-adding overlays', async () => {
    const mockMap = createMockMap(10);
    const el = document.createElement('airspace-element') as AirspaceElement;
    el.map = mockMap as any;
    document.body.appendChild(el);

    store.dispatch(airspaces.setShow(true));
    await el.updateComplete;
    mockMap.overlayMapTypes.push.mockClear();
    mockMap.overlayMapTypes.removeAt.mockClear();

    const setOpacitySpy = vi.spyOn(mockMap.overlays[0] as AspMapType, 'setOpacity');
    store.dispatch(airspaces.setOpacity(30));
    await el.updateComplete;

    expect(setOpacitySpy).toHaveBeenCalledWith(30);
    expect(mockMap.overlayMapTypes.removeAt).not.toHaveBeenCalled();
    expect(mockMap.overlayMapTypes.push).not.toHaveBeenCalled();

    el.remove();
  });
});
