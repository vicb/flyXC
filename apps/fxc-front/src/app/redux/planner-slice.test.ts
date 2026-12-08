import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SPEED_KMH,
  parseSpeedParam,
  readWaypointOptions,
  reducer,
  setRoute,
  setSpeedKmh,
} from './planner-slice';

describe('planner-slice', () => {
  it('stores custom waypoint settings with their route and clears them when the route is replaced', () => {
    const route = reducer(undefined, setRoute('route', [null, { name: 'South Ridge', radiusM: 750 }]));
    expect(route.waypointOptions).toEqual([null, { name: 'South Ridge', radiusM: 750 }]);
    expect(reducer(route, setRoute('new route')).waypointOptions).toEqual([]);
  });

  it('reads name-only route links and restores custom radii by waypoint index', () => {
    const url = new URL(location.href);
    try {
      const link = new URL(url);
      link.searchParams.set('names', JSON.stringify(['Start', null, 'Finish']));
      history.replaceState(null, '', link);
      expect(readWaypointOptions()).toEqual([{ name: 'Start' }, null, { name: 'Finish' }]);

      link.searchParams.set('radii', JSON.stringify([400, 750, -1]));
      history.replaceState(null, '', link);
      expect(readWaypointOptions()).toEqual([{ name: 'Start' }, { radiusM: 750 }, { name: 'Finish' }]);
    } finally {
      history.replaceState(null, '', url);
    }
  });

  describe('parseSpeedParam', () => {
    it('should default to 20 when passed 0 or negative', () => {
      expect(parseSpeedParam('0')).toBe(DEFAULT_SPEED_KMH);
      expect(parseSpeedParam('0.0')).toBe(DEFAULT_SPEED_KMH);
      expect(parseSpeedParam('-5')).toBe(DEFAULT_SPEED_KMH);
    });

    it('should default to 20 when passed empty or whitespace', () => {
      expect(parseSpeedParam('')).toBe(DEFAULT_SPEED_KMH);
      expect(parseSpeedParam('   ')).toBe(DEFAULT_SPEED_KMH);
    });

    it('should default to 20 when passed undefined or non-numbers', () => {
      expect(parseSpeedParam(undefined)).toBe(DEFAULT_SPEED_KMH);
      expect(parseSpeedParam('abc')).toBe(DEFAULT_SPEED_KMH);
      expect(parseSpeedParam('NaN')).toBe(DEFAULT_SPEED_KMH);
      expect(parseSpeedParam('Infinity')).toBe(DEFAULT_SPEED_KMH);
    });

    it('should parse valid positive numbers', () => {
      expect(parseSpeedParam('25')).toBe(25);
      expect(parseSpeedParam('33.5')).toBe(33.5);
    });
  });

  describe('setSpeedKmh reducer', () => {
    const defaultState = {
      score: undefined,
      speedKmh: DEFAULT_SPEED_KMH,
      distanceM: 0,
      league: 'xc' as const,
      enabled: false,
      route: '',
      waypointOptions: [],
      waypointNameLookups: {},
      isFreeDrawing: false,
    };

    it('should default to 20 if passed 0 or invalid numbers', () => {
      const state1 = reducer(defaultState, setSpeedKmh(0));
      expect(state1.speedKmh).toBe(20);

      const state2 = reducer(defaultState, setSpeedKmh(NaN));
      expect(state2.speedKmh).toBe(20);
    });

    it('should set valid speeds', () => {
      const state = reducer(defaultState, setSpeedKmh(35));
      expect(state.speedKmh).toBe(35);
    });
  });
});
