import { DEFAULT_WAYPOINT_RADIUS_M, isValidWaypointRadius, type LatLon, type WaypointOptions } from '@flyxc/common';
import type { ScoringResult } from '@flyxc/optimizer/src/lib/optimizer';
import type { PayloadAction } from '@reduxjs/toolkit';
import { createAction, createSlice } from '@reduxjs/toolkit';

import { getUrlParamValues, ParamNames } from '../logic/history';
import type { LeagueCode } from '../logic/score/league/leagues';
import {
  decodeWaypointLocations,
  waypointLocationKey,
  type WaypointNameLookups,
  type WaypointNameSuggestions,
} from '../logic/waypoint-names';

export type PlannerState = {
  score?: ScoringResult;
  speedKmh: number;
  // Total length of the path.
  distanceM: number;
  league: LeagueCode;
  enabled: boolean;
  // Encoded route.
  route: string;
  // Custom settings by vertex index.
  waypointOptions: (WaypointOptions | null)[];
  waypointNameLookups: WaypointNameLookups;
  isFreeDrawing: boolean;
};

const route = getUrlParamValues(ParamNames.route)[0] ?? '';
const enabled = route.length > 0;

export const DEFAULT_SPEED_KMH = 20;
export const requestWaypointNames = createAction<LatLon | undefined>('planner/requestWaypointNames');

function readArrayParam(param: ParamNames): unknown[] {
  const value = getUrlParamValues(param)[0];
  if (!value) {
    return [];
  }
  try {
    const values: unknown = JSON.parse(value);
    return Array.isArray(values) ? values : [];
  } catch {
    return [];
  }
}

export function readWaypointOptions(): (WaypointOptions | null)[] {
  const names = readArrayParam(ParamNames.waypointNames);
  const radii = readArrayParam(ParamNames.waypointRadii);
  return Array.from({ length: Math.max(names.length, radii.length) }, (_, index) => {
    const rawName = names[index];
    const name = typeof rawName === 'string' ? rawName.trim() || undefined : undefined;
    const rawRadius = radii[index];
    const radiusM = isValidWaypointRadius(rawRadius) && rawRadius !== DEFAULT_WAYPOINT_RADIUS_M ? rawRadius : undefined;
    return name || radiusM ? { name, radiusM } : null;
  });
}

export function parseSpeedParam(param: string | undefined): number {
  const speed = Number(param);
  return Number.isFinite(speed) && speed > 0 ? speed : DEFAULT_SPEED_KMH;
}

const initialState: PlannerState = {
  score: undefined,
  speedKmh: parseSpeedParam(getUrlParamValues(ParamNames.speed)[0]),
  distanceM: 0,
  league: (getUrlParamValues(ParamNames.league)[0] ?? localStorage.getItem('league') ?? 'xc') as LeagueCode,
  enabled,
  route,
  waypointOptions: route ? readWaypointOptions() : [],
  waypointNameLookups: {},
  isFreeDrawing: false,
};

const plannerSlice = createSlice({
  name: 'planner',
  initialState,
  reducers: {
    setScore: (state, action: PayloadAction<ScoringResult | undefined>) => {
      state.score = action.payload;
    },
    setDistanceM: (state, action: PayloadAction<number>) => {
      state.distanceM = action.payload;
    },
    setSpeedKmh: (state, action: PayloadAction<number>) => {
      const speed = Number.isFinite(action.payload) && action.payload > 0 ? action.payload : DEFAULT_SPEED_KMH;
      state.speedKmh = Math.max(1, speed);
    },
    setLeague: (state, action: PayloadAction<LeagueCode>) => {
      state.league = action.payload;
    },
    incrementSpeed: (state) => {
      state.speedKmh = Math.floor(state.speedKmh + 1);
    },
    decrementSpeed: (state) => {
      state.speedKmh = Math.max(1, Math.floor(state.speedKmh - 1));
    },
    setRoute: {
      prepare: (route: string, waypointOptions: (WaypointOptions | null)[] = []) => ({
        payload: { route, waypointOptions },
      }),
      reducer: (state, action: PayloadAction<{ route: string; waypointOptions: (WaypointOptions | null)[] }>) => {
        const { route, waypointOptions } = action.payload;
        if (state.route !== route && Object.keys(state.waypointNameLookups).length) {
          const locations = new Set(decodeWaypointLocations(route).map(waypointLocationKey));
          for (const key of Object.keys(state.waypointNameLookups)) {
            if (!locations.has(key)) {
              delete state.waypointNameLookups[key];
            }
          }
        }
        state.route = route;
        state.waypointOptions = route ? waypointOptions : [];
      },
    },
    setWaypointNameSuggestions: (
      state,
      action: PayloadAction<{ key: string; suggestions: WaypointNameSuggestions }>,
    ) => {
      const { key, suggestions } = action.payload;
      state.waypointNameLookups[key] = suggestions;
    },
    setEnabled: (state, action: PayloadAction<boolean>) => {
      state.enabled = action.payload;
    },
    setIsFreeDrawing: (state, action: PayloadAction<boolean>) => {
      state.isFreeDrawing = action.payload;
    },
  },
  selectors: {
    selectScore: (state) => state.score,
    selectDistanceM: (state) => state.distanceM,
    selectSpeedKmh: (state) => state.speedKmh,
    selectLeague: (state) => state.league,
    selectRoute: (state) => state.route,
    selectEnabled: (state) => state.enabled,
    selectIsFreeDrawing: (state) => state.isFreeDrawing,
  },
});

export const reducer = plannerSlice.reducer;
export const {
  setScore,
  setDistanceM,
  setSpeedKmh,
  setLeague,
  incrementSpeed,
  decrementSpeed,
  setRoute,
  setWaypointNameSuggestions,
  setEnabled,
  setIsFreeDrawing,
} = plannerSlice.actions;

export const {
  selectScore,
  selectDistanceM,
  selectSpeedKmh,
  selectLeague,
  selectRoute,
  selectEnabled,
  selectIsFreeDrawing,
} = plannerSlice.selectors;
