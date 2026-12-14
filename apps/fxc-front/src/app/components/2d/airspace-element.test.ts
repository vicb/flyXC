import * as common from '@flyxc/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AirspacesModule from '../../logic/airspaces';
import type { AspMapType } from '../../logic/airspaces';
import { getAirspaceList } from '../../logic/airspaces';
import * as airspaces from '../../redux/airspace-slice';
import * as app from '../../redux/app-slice';
import * as liveTrack from '../../redux/live-track-slice';
import { createMockLiveTrack, createMockTrack } from '../../redux/selectors/test-helpers';
import { store } from '../../redux/store';
import * as trackSlice from '../../redux/track-slice';
import type { AirspaceElement } from './airspace-element';

vi.mock('../../logic/airspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof AirspacesModule>()),
  getAirspaceList: vi.fn(async () => []),
}));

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
    store.dispatch(trackSlice.setCurrentTrackId(undefined));
    store.dispatch(liveTrack.setCurrentLiveId(undefined));
    vi.useRealTimers();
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

  it('refreshes the along-track airspaces when the selected track changes but not on updates of the same track', async () => {
    const mockMap = createMockMap(10);
    const el = document.createElement('airspace-element') as AirspaceElement;
    el.map = mockMap as any;
    document.body.appendChild(el);
    store.dispatch(airspaces.setShow(true));
    await el.updateComplete;

    (el as any).track = createMockLiveTrack(1, [1000, 1100], [1000, 1000], [500, 500]);
    (el as any).timeSec = 1050;
    await el.updateComplete;
    vi.mocked(getAirspaceList).mockClear();

    // Another pilot is selected while the time is unchanged.
    (el as any).track = createMockLiveTrack(2, [1000, 1100], [2000, 2000], [500, 500]);
    await el.updateComplete;
    expect(getAirspaceList).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getAirspaceList).mock.calls[0][0]).toMatchObject({ altitude: 2000 });

    // A live refresh replaces the track object of the same pilot.
    vi.mocked(getAirspaceList).mockClear();
    (el as any).track = createMockLiveTrack(2, [1000, 1100], [2000, 2000], [500, 500]);
    await el.updateComplete;
    expect(getAirspaceList).not.toHaveBeenCalled();

    el.remove();
  });

  it('does not use the pilot altitude as terrain nor check tops when the ground altitude is unknown', async () => {
    const mockMap = createMockMap(10);
    const el = document.createElement('airspace-element') as AirspaceElement;
    el.map = mockMap as any;
    document.body.appendChild(el);
    store.dispatch(airspaces.setShow(true));
    await el.updateComplete;
    vi.mocked(getAirspaceList).mockClear();

    // The first fix has an unknown ground altitude.
    const track = createMockLiveTrack(1, [1000, 1100], [1000, 1000], [common.NO_GROUND_ALTITUDE, 500]);
    (el as any).track = track;
    (el as any).timeSec = 1050;
    await el.updateComplete;

    expect(getAirspaceList).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getAirspaceList).mock.calls[0][0]).toMatchObject({
      altitude: 1000,
      gndAltitude: 0,
      checkTop: false,
      altitudeMargin: 0,
    });

    // Both fixes have a valid ground altitude.
    vi.mocked(getAirspaceList).mockClear();
    (el as any).timeSec = 1100;
    await el.updateComplete;

    expect(getAirspaceList).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getAirspaceList).mock.calls[0][0]).toMatchObject({
      altitude: 1000,
      gndAltitude: 500,
      checkTop: true,
      altitudeMargin: 75,
    });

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

  it('does not remove or re-add overlays when scrubbing timeline across UTC hours for uploaded or live tracks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-07-15T12:00:00Z'));
    store.dispatch(airspaces.updateReferenceTime());

    const mockMap = createMockMap(10);
    const el = document.createElement('airspace-element') as AirspaceElement;
    el.map = mockMap as any;
    document.body.appendChild(el);

    const startSec = Math.floor(new Date('2025-07-15T10:00:00Z').getTime() / 1000);
    const uploaded = createMockTrack('1-0', [startSec, startSec + 7200], [1000, 1500]);
    store.dispatch(trackSlice.fetchTrack.fulfilled([uploaded], 'req-scrub', { url: '/test' }));
    store.dispatch(trackSlice.setCurrentTrackId(uploaded.id));
    store.dispatch(app.setTimeSec(startSec));
    store.dispatch(airspaces.setShow(true));
    await el.updateComplete;

    mockMap.overlayMapTypes.push.mockClear();
    mockMap.overlayMapTypes.removeAt.mockClear();

    // Scrubbing across UTC hours on an uploaded track does not remove/re-add the overlay.
    store.dispatch(app.setTimeSec(startSec + 3600));
    await el.updateComplete;
    store.dispatch(app.setTimeSec(startSec + 7200));
    await el.updateComplete;

    expect(mockMap.overlayMapTypes.removeAt).not.toHaveBeenCalled();
    expect(mockMap.overlayMapTypes.push).not.toHaveBeenCalled();

    // Selecting a live track in the same summer period has identical overrides -> no overlay rebuild.
    const live = createMockLiveTrack(42, [startSec, startSec + 7200], [1000, 1500]);
    store.dispatch(liveTrack.setLiveData({ tracks: [live], geojson: { type: 'FeatureCollection', features: [] } }));
    store.dispatch(liveTrack.setCurrentLiveId('42'));
    await el.updateComplete;
    store.dispatch(app.setTimeSec(startSec + 3600));
    await el.updateComplete;

    expect(mockMap.overlayMapTypes.removeAt).not.toHaveBeenCalled();
    expect(mockMap.overlayMapTypes.push).not.toHaveBeenCalled();

    el.remove();
  });

  it('refreshes wall-clock airspaces every 30 min only when overrides actually change', async () => {
    vi.useFakeTimers();
    // 2025-04-07 is a Monday in Chambéry winter period: 11:00 UTC transitions TMA/CTR.
    vi.setSystemTime(new Date('2025-04-07T10:45:00Z'));
    store.dispatch(airspaces.updateReferenceTime());

    const mockMap = createMockMap(10);
    const el = document.createElement('airspace-element') as AirspaceElement;
    el.map = mockMap as any;
    document.body.appendChild(el);

    store.dispatch(trackSlice.setCurrentTrackId(undefined));
    store.dispatch(liveTrack.setCurrentLiveId(undefined));
    store.dispatch(airspaces.setShow(true));
    await el.updateComplete;

    mockMap.overlayMapTypes.push.mockClear();
    mockMap.overlayMapTypes.removeAt.mockClear();

    // 30 min tick crosses 11:00 UTC Chambéry boundary -> rebuilds overlay.
    vi.setSystemTime(new Date('2025-04-07T11:15:00Z'));
    store.dispatch(airspaces.updateReferenceTime());
    await el.updateComplete;
    expect(mockMap.overlayMapTypes.removeAt).toHaveBeenCalledTimes(1);
    expect(mockMap.overlayMapTypes.push).toHaveBeenCalledTimes(1);

    // Another 30 min tick (11:45 UTC): no override change -> no rebuild.
    mockMap.overlayMapTypes.push.mockClear();
    mockMap.overlayMapTypes.removeAt.mockClear();
    vi.setSystemTime(new Date('2025-04-07T11:45:00Z'));
    store.dispatch(airspaces.updateReferenceTime());
    await el.updateComplete;
    expect(mockMap.overlayMapTypes.removeAt).not.toHaveBeenCalled();
    expect(mockMap.overlayMapTypes.push).not.toHaveBeenCalled();

    el.remove();
  });
});
