import type { AirspaceFilter, AirspacePreset, Class, Type } from '@flyxc/common';
import { FREE_FLIGHT_FILTER, FULL_VFR_FILTER, resolveAirspacePreset } from '@flyxc/common';
import type { PayloadAction } from '@reduxjs/toolkit';
import { createSelector, createSlice } from '@reduxjs/toolkit';

import { DistanceUnit } from '../logic/units';
import { selectAltitudeUnit } from './units-slice';

// How often to refresh the fallback reference timestamp for time-dependent airspace overrides.
export const UPDATE_REFERENCE_TIME_EVERY_MIN = 30;

type AirspaceState = {
  maxAltitude: number;
  opacity: number;
  show: boolean;
  showClasses: Class[];
  showTypes: Type[];
  showOpenClassE: boolean;
  use3d: boolean;
  // Fallback reference timestamp (epoch ms) for airspace overrides when no recorded track is selected.
  referenceTimeMs: number;
};

function readStorage<T>(key: string, fallback: T, parse: (raw: string) => T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw != null ? parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function readAirspaceFilter(): AirspaceFilter {
  const parsed = readStorage<Partial<AirspaceFilter>>('airspaceFilter', FREE_FLIGHT_FILTER, JSON.parse);
  if (
    parsed &&
    Array.isArray(parsed.classes) &&
    Array.isArray(parsed.types) &&
    typeof parsed.showOpenClassE === 'boolean'
  ) {
    return {
      classes: parsed.classes,
      types: parsed.types,
      showOpenClassE: parsed.showOpenClassE,
    };
  }
  return FREE_FLIGHT_FILTER;
}

const initFilter = readAirspaceFilter();
const initUse3d = readStorage('airspaceUse3d', true, (raw) => raw !== 'false');

const initialState: AirspaceState = {
  maxAltitude: 3000,
  opacity: 45,
  show: false,
  showClasses: initFilter.classes,
  showTypes: initFilter.types,
  showOpenClassE: initFilter.showOpenClassE,
  use3d: initUse3d,
  referenceTimeMs: Date.now(),
};

const airspaceSlice = createSlice({
  name: 'airspace',
  initialState,
  reducers: {
    /** Sets the opacity of the airspace overlay as a percentage. */
    setOpacity: (state, action: PayloadAction<number>) => {
      state.opacity = action.payload;
    },
    /** Sets whether airspace boundaries are displayed on the map. */
    setShow: (state, action: PayloadAction<boolean>) => {
      state.show = action.payload;
    },
    /** Sets which airspace classes should be displayed. */
    showClasses: (state, action: PayloadAction<Class[]>) => {
      state.showClasses = action.payload;
    },
    /** Sets which airspace types (e.g. Danger, Restricted) should be displayed. */
    showTypes: (state, action: PayloadAction<Type[]>) => {
      state.showTypes = action.payload;
    },
    /** Sets whether VFR-open elevated Class E airspaces should be displayed. */
    setShowOpenClassE: (state, action: PayloadAction<boolean>) => {
      state.showOpenClassE = action.payload;
    },
    /** Applies a built-in airspace preset (`free-flight` or `full-vfr`). */
    applyPreset: (state, action: PayloadAction<Exclude<AirspacePreset, 'custom'>>) => {
      const preset = action.payload === 'full-vfr' ? FULL_VFR_FILTER : FREE_FLIGHT_FILTER;
      state.showClasses = [...preset.classes];
      state.showTypes = [...preset.types];
      state.showOpenClassE = preset.showOpenClassE;
    },
    /** Sets the maximum altitude threshold for airspaces to display. */
    setMaxAltitude: (state, action: PayloadAction<number>) => {
      state.maxAltitude = action.payload;
    },
    /** Sets whether airspaces should be displayed in 3D when in 3D view. */
    setUse3d: (state, action: PayloadAction<boolean>) => {
      state.use3d = action.payload;
    },
    /** Refreshes the fallback reference timestamp used to evaluate airspace temporal overrides. */
    updateReferenceTime: (state) => {
      state.referenceTimeMs = Date.now();
    },
  },
  selectors: {
    selectOpacity: (state) => state.opacity,
    selectShowAirspaces: (state) => state.show,
    selectShowClasses: (state) => state.showClasses,
    selectShowTypes: (state) => state.showTypes,
    selectShowOpenClassE: (state) => state.showOpenClassE,
    selectMaxAltitude: (state) => state.maxAltitude,
    selectUse3d: (state) => state.use3d,
    selectReferenceTimeMs: (state) => state.referenceTimeMs,
  },
});

export const reducer = airspaceSlice.reducer;
export const {
  applyPreset,
  updateReferenceTime,
  setMaxAltitude,
  setOpacity,
  setShow,
  setShowOpenClassE,
  showClasses,
  showTypes,
  setUse3d,
} = airspaceSlice.actions;
export const {
  selectReferenceTimeMs,
  selectOpacity,
  selectShowAirspaces,
  selectShowClasses,
  selectShowTypes,
  selectShowOpenClassE,
  selectMaxAltitude,
  selectUse3d,
} = airspaceSlice.selectors;

export const selectAirspaceFilter = createSelector(
  [selectShowClasses, selectShowTypes, selectShowOpenClassE],
  (classes, types, showOpenClassE): AirspaceFilter => ({ classes, types, showOpenClassE }),
);

export const selectActivePreset = createSelector([selectAirspaceFilter], resolveAirspacePreset);

/**
 * Returns a list of altitude stops for airspaces in meters, rounded according to the current altitude unit.
 */
export const selectAirspaceAltitudeStops = createSelector([selectAltitudeUnit], (altitudeUnit): number[] => {
  const steps: number[] = [];
  if (altitudeUnit === DistanceUnit.Feet) {
    for (let ft = 1000; ft <= 17000; ft += 1000) {
      const m = ft / 3.28084;
      steps.push(m);
    }
  } else {
    for (let m = 500; m <= 6000; m += 500) {
      steps.push(m);
    }
  }
  return steps;
});
