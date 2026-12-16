import type { LatLon } from '@flyxc/common';
import type { PayloadAction } from '@reduxjs/toolkit';
import { createSlice } from '@reduxjs/toolkit';

export type LocationMode = 'off' | 'show' | 'follow';

type State = {
  // Current location and zoom level.
  location: LatLon;
  zoom: number;
  // Initial location (read-only).
  start: LatLon;
  // Location retrieved from the browser.
  geolocation?: LatLon;
  requestingLocation: boolean;
  // Current location display/follow mode on the maps.
  mode: LocationMode;
};

const start: LatLon = {
  lat: Number(localStorage.getItem('init.lat') ?? 45),
  lon: Number(localStorage.getItem('init.lon') ?? 2),
};

const initialState: State = {
  location: start,
  zoom: 11,
  // Start location (read-only).
  start,
  requestingLocation: false,
  mode: localStorage.getItem('location.mode') === 'off' ? 'off' : 'show',
};

const locationSlice = createSlice({
  name: 'location',
  initialState,
  reducers: {
    /** Sets the current map center location. */
    setCurrentLocation: (state, action: PayloadAction<LatLon>) => {
      state.location = action.payload;
    },
    /** Sets the current map zoom level. */
    setCurrentZoom: (state, action: PayloadAction<number>) => {
      state.zoom = action.payload;
    },
    /** Sets the geolocation retrieved from the browser. */
    setGeolocation: (state, action: PayloadAction<LatLon | undefined>) => {
      state.geolocation = action.payload;
    },
    /** Sets whether browser geolocation is currently being requested. */
    setRequestingLocation: (state, action: PayloadAction<boolean>) => {
      state.requestingLocation = action.payload;
    },
    /** Sets the location display/follow mode on the maps. */
    setLocationMode: (state, action: PayloadAction<LocationMode>) => {
      state.mode = action.payload;
    },
  },
  selectors: {
    selectLocation: (state) => state.location,
    selectZoom: (state) => state.zoom,
    selectStartLocation: (state) => state.start,
    selectGeolocation: (state) => state.geolocation,
    selectRequestingLocation: (state) => state.requestingLocation,
    selectLocationMode: (state) => state.mode,
  },
});

export const reducer = locationSlice.reducer;
export const { setCurrentLocation, setCurrentZoom, setGeolocation, setRequestingLocation, setLocationMode } =
  locationSlice.actions;
export const {
  selectLocation,
  selectZoom,
  selectStartLocation,
  selectGeolocation,
  selectRequestingLocation,
  selectLocationMode,
} = locationSlice.selectors;
