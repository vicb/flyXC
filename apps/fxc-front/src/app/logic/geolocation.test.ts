import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showGeolocationDisabledAlert } from '../components/ui/geolocation-alert';
import { selectGeolocation, selectLocationMode, setGeolocation, setLocationMode } from '../redux/location-slice';
import { store } from '../redux/store';
import { initGeolocation, isGeolocationSupported, resetGeolocationForTest } from './geolocation';
import * as msg from './messages';

vi.mock('../components/ui/geolocation-alert', () => ({
  showGeolocationDisabledAlert: vi.fn(),
}));

type SuccessCb = (pos: GeolocationPosition) => void;
type ErrorCb = (err: GeolocationPositionError) => void;

function makePosition(latitude: number, longitude: number): GeolocationPosition {
  return {
    coords: {
      latitude,
      longitude,
      altitude: null,
      accuracy: 10,
      altitudeAccuracy: null,
      heading: null,
      speed: null,
      toJSON: () => ({}),
    },
    timestamp: Date.now(),
    toJSON: () => ({}),
  };
}

function makeError(code: number): GeolocationPositionError {
  return {
    code,
    message: 'error',
    PERMISSION_DENIED: 1,
    POSITION_UNAVAILABLE: 2,
    TIMEOUT: 3,
  };
}

describe('geolocation', () => {
  let getCurrentPositionMock: ReturnType<typeof vi.fn>;
  let watchPositionMock: ReturnType<typeof vi.fn>;
  let clearWatchMock: ReturnType<typeof vi.fn>;
  let watchCallbacks: Map<number, { success: SuccessCb; error?: ErrorCb; options?: PositionOptions }>;
  let nextWatchId: number;
  let permissionStatus: { state: PermissionState; onchange: (() => void) | null };
  let permissionsQueryMock: ReturnType<typeof vi.fn>;
  let visibilityState: DocumentVisibilityState;

  beforeEach(() => {
    resetGeolocationForTest();
    store.dispatch(setGeolocation(undefined));
    store.dispatch(setLocationMode('show'));

    nextWatchId = 1;
    watchCallbacks = new Map();

    getCurrentPositionMock = vi.fn();
    watchPositionMock = vi.fn((success: SuccessCb, error?: ErrorCb, options?: PositionOptions) => {
      const id = nextWatchId++;
      watchCallbacks.set(id, { success, error, options });
      return id;
    });
    clearWatchMock = vi.fn((id: number) => {
      watchCallbacks.delete(id);
    });

    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: getCurrentPositionMock,
        watchPosition: watchPositionMock,
        clearWatch: clearWatchMock,
      },
    });

    permissionStatus = { state: 'granted', onchange: null };
    permissionsQueryMock = vi.fn().mockResolvedValue(permissionStatus);
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: permissionsQueryMock,
      },
    });

    visibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    });
  });

  afterEach(() => {
    resetGeolocationForTest();
    vi.restoreAllMocks();
  });

  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it('starts low-power watchPosition in show mode and filters jitter < 50 m', async () => {
    initGeolocation();
    await flushMicrotasks();

    expect(getCurrentPositionMock).toHaveBeenCalledTimes(1);
    const [initSuccess] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    initSuccess(makePosition(45.0, 6.0));

    expect(selectGeolocation(store.getState())).toEqual({ lat: 45.0, lon: 6.0 });
    expect(watchPositionMock).toHaveBeenCalledTimes(1);
    expect(watchPositionMock.mock.calls[0][2]).toEqual({
      enableHighAccuracy: false,
      maximumAge: 60_000,
      timeout: 15_000,
    });

    const bgWatchId = watchPositionMock.mock.results[0].value as number;
    const bgCb = watchCallbacks.get(bgWatchId)!.success;

    // ~11 m north -> ignored (< 50 m)
    bgCb(makePosition(45.0001, 6.0));
    expect(selectGeolocation(store.getState())).toEqual({ lat: 45.0, lon: 6.0 });

    // ~111 m north -> updated (>= 50 m)
    bgCb(makePosition(45.001, 6.0));
    expect(selectGeolocation(store.getState())).toEqual({ lat: 45.001, lon: 6.0 });
  });

  it('stops watching, clears geolocation, and resets mode to off when permission is denied or revoked', async () => {
    initGeolocation();
    await flushMicrotasks();

    const [initSuccess] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    initSuccess(makePosition(45.0, 6.0));
    expect(selectGeolocation(store.getState())).toEqual({ lat: 45.0, lon: 6.0 });
    expect(watchPositionMock).toHaveBeenCalledTimes(1);

    // Revoke permission via PermissionStatus.onchange
    permissionStatus.state = 'denied';
    permissionStatus.onchange?.();

    expect(clearWatchMock).toHaveBeenCalledTimes(1);
    expect(selectGeolocation(store.getState())).toBeUndefined();
    expect(selectLocationMode(store.getState())).toBe('off');

    // Error callback with PERMISSION_DENIED also clears and resets mode
    store.dispatch(setLocationMode('show'));
    permissionStatus.state = 'prompt';
    permissionStatus.onchange?.();
    resetGeolocationForTest();
    store.dispatch(setLocationMode('show'));
    initGeolocation();
    await flushMicrotasks();
    const [, onErr] = getCurrentPositionMock.mock.calls[1] as [SuccessCb, ErrorCb, PositionOptions];
    expect(() => onErr(makeError(1))).not.toThrow();
    expect(selectGeolocation(store.getState())).toBeUndefined();
    expect(selectLocationMode(store.getState())).toBe('off');
  });

  it('degrades safely when navigator.geolocation or navigator.permissions is missing', async () => {
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: undefined,
    });

    initGeolocation();
    await flushMicrotasks();
    expect(getCurrentPositionMock).toHaveBeenCalledTimes(1);

    resetGeolocationForTest();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: undefined,
    });

    expect(isGeolocationSupported()).toBe(false);
    expect(() => initGeolocation()).not.toThrow();
  });

  it('pauses watches when tab is hidden and resumes when visible', async () => {
    initGeolocation();
    await flushMicrotasks();

    const [initSuccess] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    initSuccess(makePosition(45.0, 6.0));
    expect(watchCallbacks.size).toBe(1);

    visibilityState = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(clearWatchMock).toHaveBeenCalledTimes(1);
    expect(watchCallbacks.size).toBe(0);

    visibilityState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(watchPositionMock).toHaveBeenCalledTimes(2);
    expect(watchCallbacks.size).toBe(1);
  });

  it('switches to high-accuracy watch and centers map in follow mode, then downgrades on show mode', async () => {
    const centerSpy = vi.fn();
    const unsubCenter = msg.centerMap.subscribe(centerSpy);

    initGeolocation();
    await flushMicrotasks();

    const [initSuccess] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    initSuccess(makePosition(45.0, 6.0));
    expect(watchCallbacks.size).toBe(1);

    // Transition show -> follow
    store.dispatch(setLocationMode('follow'));
    expect(centerSpy).toHaveBeenCalledWith({ lat: 45.0, lon: 6.0, alt: 0 });
    expect(clearWatchMock).toHaveBeenCalledTimes(1);
    expect(watchCallbacks.size).toBe(1);
    expect(watchPositionMock).toHaveBeenCalledTimes(2);
    expect(watchPositionMock.mock.calls[1][2]).toEqual({
      enableHighAccuracy: true,
      maximumAge: 5_000,
      timeout: 60_000,
    });

    const followId = watchPositionMock.mock.results[1].value as number;
    watchCallbacks.get(followId)!.success(makePosition(45.002, 6.0));
    expect(centerSpy).toHaveBeenCalledWith({ lat: 45.002, lon: 6.0, alt: 0 });
    expect(selectGeolocation(store.getState())).toEqual({ lat: 45.002, lon: 6.0 });

    // Transition follow -> show (e.g. user dragged map)
    store.dispatch(setLocationMode('show'));
    expect(clearWatchMock).toHaveBeenCalledTimes(2);
    expect(watchPositionMock).toHaveBeenCalledTimes(3);
    expect(watchPositionMock.mock.calls[2][2]).toEqual({
      enableHighAccuracy: false,
      maximumAge: 60_000,
      timeout: 15_000,
    });

    // Transition show -> off
    store.dispatch(setLocationMode('off'));
    expect(clearWatchMock).toHaveBeenCalledTimes(3);
    expect(watchCallbacks.size).toBe(0);

    unsubCenter();
  });

  it('rejects callbacks from a replaced follow watch', async () => {
    const centerSpy = vi.fn();
    const unsubCenter = msg.centerMap.subscribe(centerSpy);

    initGeolocation();
    await flushMicrotasks();

    const [initSuccess] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    initSuccess(makePosition(45.0, 6.0));

    store.dispatch(setLocationMode('follow'));
    const followId = watchPositionMock.mock.results[1].value as number;
    const staleFollowCb = watchCallbacks.get(followId)!.success;
    centerSpy.mockClear();

    // Downgrade to show (clears follow watch), then fire the queued stale follow callback
    store.dispatch(setLocationMode('show'));
    staleFollowCb(makePosition(45.05, 6.05));

    expect(centerSpy).not.toHaveBeenCalled();
    expect(selectGeolocation(store.getState())).toEqual({ lat: 45.0, lon: 6.0 });

    unsubCenter();
  });

  it('allows permission recovery when Permissions API is unavailable', async () => {
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: undefined,
    });

    initGeolocation();
    await flushMicrotasks();

    const [, initErr] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    initErr(makeError(1));
    expect(selectLocationMode(store.getState())).toBe('off');
    expect(showGeolocationDisabledAlert).toHaveBeenCalledWith(true);

    // User enables permission in settings and taps the location control again
    store.dispatch(setLocationMode('show'));
    expect(getCurrentPositionMock).toHaveBeenCalledTimes(2);
    const [retrySuccess] = getCurrentPositionMock.mock.calls[1] as [SuccessCb, ErrorCb, PositionOptions];
    retrySuccess(makePosition(45.1, 6.1));

    expect(selectGeolocation(store.getState())).toEqual({ lat: 45.1, lon: 6.1 });
    expect(watchCallbacks.size).toBe(1);
  });

  it('starts the watch after a transient initial failure when permission is granted', async () => {
    initGeolocation();
    await flushMicrotasks();

    const [, initErr] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    initErr(makeError(3)); // TIMEOUT

    expect(watchPositionMock).toHaveBeenCalledTimes(1);
    expect(watchCallbacks.size).toBe(1);

    // User-initiated transient failure passes permissionDenied = false
    store.dispatch(setLocationMode('off'));
    store.dispatch(setLocationMode('show'));
    const [, userErr] = getCurrentPositionMock.mock.calls[1] as [SuccessCb, ErrorCb, PositionOptions];
    userErr(makeError(3));
    expect(showGeolocationDisabledAlert).toHaveBeenCalledWith(false);
  });

  it('ignores pending one-shot callbacks after location is turned off', async () => {
    const geoSpy = vi.fn();
    const unsubGeo = msg.geoLocation.subscribe(geoSpy);

    initGeolocation();
    await flushMicrotasks();

    const [initSuccess] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    expect(selectGeolocation(store.getState())).toBeUndefined();

    // Turn off while initial request is pending, then resolve the stale request
    store.dispatch(setLocationMode('off'));
    initSuccess(makePosition(45.5, 6.5));

    expect(geoSpy).not.toHaveBeenCalled();
    expect(selectGeolocation(store.getState())).toBeUndefined();

    unsubGeo();
  });

  it('keeps non-centering acquisition active after drag from follow when permission is unknown', async () => {
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: undefined,
    });
    const geoSpy = vi.fn();
    const unsubGeo = msg.geoLocation.subscribe(geoSpy);

    initGeolocation();
    await flushMicrotasks();

    // User enters follow before initial position resolves, then drags map to show
    store.dispatch(setLocationMode('follow'));
    store.dispatch(setLocationMode('show'));

    // 1: startup, 2: follow, 3: non-centering requestCurrentPosition(false) after drag
    expect(getCurrentPositionMock).toHaveBeenCalledTimes(3);
    const [dragSuccess] = getCurrentPositionMock.mock.calls[2] as [SuccessCb, ErrorCb, PositionOptions];
    dragSuccess(makePosition(45.2, 6.2));

    expect(geoSpy).toHaveBeenCalledWith({ lat: 45.2, lon: 6.2 }, false);
    expect(selectGeolocation(store.getState())).toEqual({ lat: 45.2, lon: 6.2 });
    expect(watchCallbacks.size).toBe(1);

    unsubGeo();
  });

  it('does not replace a user-initiated request with the startup lookup', async () => {
    store.dispatch(setLocationMode('off'));
    initGeolocation();

    // User selects show before queryPermission() resolves -> starts user-initiated request
    store.dispatch(setLocationMode('show'));
    expect(getCurrentPositionMock).toHaveBeenCalledTimes(1);

    await flushMicrotasks();

    // Startup continuation must not fire a second (non-user-initiated) request
    expect(getCurrentPositionMock).toHaveBeenCalledTimes(1);

    const geoSpy = vi.fn();
    const unsubGeo = msg.geoLocation.subscribe(geoSpy);
    const [userSuccess] = getCurrentPositionMock.mock.calls[0] as [SuccessCb, ErrorCb, PositionOptions];
    userSuccess(makePosition(45.3, 6.3));

    expect(geoSpy).toHaveBeenCalledWith({ lat: 45.3, lon: 6.3 }, true);
    unsubGeo();
  });
});
