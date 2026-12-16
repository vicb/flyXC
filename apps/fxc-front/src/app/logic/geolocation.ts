import type { LatLon } from '@flyxc/common';
import { getDistance } from 'geolib';

import { showGeolocationDisabledAlert } from '../components/ui/geolocation-alert';
import type { LocationMode } from '../redux/location-slice';
import {
  selectGeolocation,
  selectLocationMode,
  setCurrentLocation,
  setGeolocation,
  setLocationMode,
  setRequestingLocation,
} from '../redux/location-slice';
import { store } from '../redux/store';
import { hasTrackOrRoute } from './history';
import * as msg from './messages';

const PERMISSION_DENIED_CODE = 1;
const MIN_MOVE_DISTANCE_M = 50;

const BG_WATCH_OPTIONS: PositionOptions = {
  enableHighAccuracy: false,
  maximumAge: 60_000,
  timeout: 15_000,
};

const ONE_SHOT_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 15_000,
  timeout: 15_000,
};

const FOLLOW_WATCH_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 5_000,
  timeout: 60_000,
};

type WatchMode = 'show' | 'follow';

let initialized = false;
let permissionState: PermissionState | 'unknown' = 'unknown';
let permissionStatus: PermissionStatus | undefined;
let watchId: number | undefined;
let watchMode: WatchMode | undefined;
let watchToken = 0;
let requestToken = 0;
let storeUnsubscribe: (() => void) | undefined;
let lastMode: LocationMode = 'show';

/**
 * Returns whether the browser exposes `navigator.geolocation`.
 */
export function isGeolocationSupported(): boolean {
  return typeof navigator !== 'undefined' && navigator.geolocation != null;
}

function isVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

/**
 * Updates `geolocation` in Redux when forced or when the position moved at least `MIN_MOVE_DISTANCE_M`.
 */
function updateGeolocationState(pos: LatLon, force = false): void {
  const prev = selectGeolocation(store.getState());
  if (force || prev == null || getDistance(prev, pos) >= MIN_MOVE_DISTANCE_M) {
    store.dispatch(setGeolocation(pos));
  }
}

function stopWatch(): void {
  watchToken++;
  if (watchId != null && isGeolocationSupported()) {
    navigator.geolocation.clearWatch(watchId);
    watchId = undefined;
    watchMode = undefined;
  }
}

function cancelPendingRequest(): void {
  requestToken++;
  store.dispatch(setRequestingLocation(false));
}

function handlePermissionDenied(): void {
  permissionState = 'denied';
  cancelPendingRequest();
  stopWatch();
  store.dispatch(setGeolocation(undefined));
  store.dispatch(setLocationMode('off'));
}

/**
 * Starts the single native `watchPosition` in either low-power `'show'` or high-accuracy `'follow'` mode.
 */
function startWatch(mode: WatchMode): void {
  if (!isGeolocationSupported() || !isVisible()) {
    return;
  }
  if (watchMode === mode && watchId != null) {
    return;
  }
  stopWatch();

  const options = mode === 'follow' ? FOLLOW_WATCH_OPTIONS : BG_WATCH_OPTIONS;
  const token = ++watchToken;
  watchMode = mode;
  watchId = navigator.geolocation.watchPosition(
    (p: GeolocationPosition) => {
      if (token !== watchToken) {
        return;
      }
      permissionState = 'granted';
      const pos = { lat: p.coords.latitude, lon: p.coords.longitude };
      updateGeolocationState(pos, mode === 'follow');
      if (mode === 'follow') {
        store.dispatch(setCurrentLocation(pos));
        msg.centerMap.emit({ ...pos, alt: 0 });
      }
    },
    (e: GeolocationPositionError) => {
      if (token !== watchToken) {
        return;
      }
      if (e.code === PERMISSION_DENIED_CODE) {
        handlePermissionDenied();
      }
      // Transient TIMEOUT or POSITION_UNAVAILABLE errors are ignored while watching.
    },
    options,
  );
}

/**
 * Reconciles the active native watch with document visibility, `location.mode`, and permission state.
 */
function syncWatches(): void {
  const mode = selectLocationMode(store.getState());
  if (!isVisible() || mode === 'off' || permissionState !== 'granted') {
    stopWatch();
    return;
  }
  startWatch(mode);
}

/**
 * Queries the geolocation permission state safely and subscribes to changes, returning `'unknown'` if unsupported.
 */
async function queryPermission(): Promise<PermissionState | 'unknown'> {
  try {
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: 'geolocation' });
      if (!initialized) {
        return status.state;
      }
      permissionStatus = status;
      permissionState = status.state;
      status.onchange = () => {
        permissionState = status.state;
        if (status.state === 'denied') {
          handlePermissionDenied();
        } else if (status.state === 'granted') {
          syncWatches();
        }
      };
      return status.state;
    }
  } catch {
    // Permissions API not supported or rejected.
  }
  return 'unknown';
}

/**
 * Initializes centralized geolocation management:
 * - queries permission state safely
 * - pauses/resumes watches on document visibility changes
 * - reacts to `location.mode` transitions (`'off' | 'show' | 'follow'`)
 * - performs initial startup position lookup when enabled and not denied
 */
export function initGeolocation(): void {
  if (initialized || !isGeolocationSupported()) {
    return;
  }
  initialized = true;

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', syncWatches);
  }

  lastMode = selectLocationMode(store.getState());
  storeUnsubscribe = store.subscribe(() => {
    const mode = selectLocationMode(store.getState());
    if (mode === lastMode) {
      return;
    }
    const prevMode = lastMode;
    lastMode = mode;

    if (mode === 'off') {
      cancelPendingRequest();
      stopWatch();
      return;
    }

    if (permissionState === 'denied' && permissionStatus != null) {
      void showGeolocationDisabledAlert(true);
      store.dispatch(setLocationMode('off'));
      return;
    }

    if (mode === 'show') {
      if (prevMode === 'off') {
        requestCurrentPosition(true);
      } else {
        // Transitioned from 'follow' (e.g. map drag): invalidate any pending centering request,
        // and keep non-centering acquisition active if permission is not yet granted.
        cancelPendingRequest();
        if (permissionState === 'granted') {
          syncWatches();
        } else {
          requestCurrentPosition(false);
        }
      }
      return;
    }

    // mode === 'follow'
    const current = selectGeolocation(store.getState());
    if (current) {
      store.dispatch(setCurrentLocation(current));
      msg.centerMap.emit({ ...current, alt: 0 });
    }
    if (permissionState === 'granted') {
      syncWatches();
    } else {
      requestCurrentPosition(true);
    }
  });

  void queryPermission().then((state) => {
    if (!initialized) {
      return;
    }
    if (state === 'denied') {
      handlePermissionDenied();
      return;
    }
    if (requestToken === 0 && selectLocationMode(store.getState()) !== 'off') {
      requestCurrentPosition(false);
    }
  });
}

/**
 * Requests the current location to update the map center.
 *
 * An error alert is always displayed when the request is initiated by the user and the browser lacks permission.
 * No error is displayed on startup (not user-initiated) when there is already a track or route to center on.
 *
 * @param userInitiated - Whether the request was triggered directly by a user action.
 */
function requestCurrentPosition(userInitiated: boolean): void {
  if (!isGeolocationSupported()) {
    return;
  }
  const token = ++requestToken;
  store.dispatch(setRequestingLocation(true));
  navigator.geolocation.getCurrentPosition(
    (p: GeolocationPosition) => {
      if (token !== requestToken) {
        return;
      }
      store.dispatch(setRequestingLocation(false));
      permissionState = 'granted';
      const { latitude: lat, longitude: lon } = p.coords;
      msg.geoLocation.emit({ lat, lon }, userInitiated);
      updateGeolocationState({ lat, lon }, true);
      syncWatches();
    },
    (e: GeolocationPositionError) => {
      if (token !== requestToken) {
        return;
      }
      store.dispatch(setRequestingLocation(false));
      const denied = e.code === PERMISSION_DENIED_CODE;
      if (denied) {
        handlePermissionDenied();
      } else {
        // If permission was already granted, ensure background/follow watch still runs after transient errors.
        syncWatches();
      }
      if (userInitiated || (denied && !hasTrackOrRoute())) {
        void showGeolocationDisabledAlert(denied);
      }
    },
    ONE_SHOT_OPTIONS,
  );
}

/**
 * Resets internal geolocation state and listeners. Intended for unit tests only.
 */
export function resetGeolocationForTest(): void {
  stopWatch();
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', syncWatches);
  }
  storeUnsubscribe?.();
  storeUnsubscribe = undefined;
  if (permissionStatus) {
    permissionStatus.onchange = null;
    permissionStatus = undefined;
  }
  initialized = false;
  permissionState = 'unknown';
  watchToken = 0;
  requestToken = 0;
  lastMode = 'show';
}
