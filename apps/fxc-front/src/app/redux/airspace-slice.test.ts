import { Class, FREE_FLIGHT_FILTER, FULL_VFR_FILTER, Type } from '@flyxc/common';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  applyPreset,
  reducer,
  selectActivePreset,
  selectAirspaceFilter,
  selectShowOpenClassE,
  setShowOpenClassE,
  showClasses,
  showTypes,
} from './airspace-slice';
import type { RootState } from './store';

describe('airspace-slice', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to FREE_FLIGHT_FILTER and derives free-flight preset', () => {
    const state = reducer(undefined, { type: '@@INIT' });
    expect(state.showClasses).toEqual(FREE_FLIGHT_FILTER.classes);
    expect(state.showTypes).toEqual(FREE_FLIGHT_FILTER.types);
    expect(state.showOpenClassE).toBe(false);

    const root = { airspace: state } as RootState;
    expect(selectShowOpenClassE(root)).toBe(false);
    expect(selectAirspaceFilter(root)).toEqual(FREE_FLIGHT_FILTER);
    expect(selectActivePreset(root)).toBe('free-flight');
  });

  it('switches to full-vfr preset and custom when modified', () => {
    let state = reducer(undefined, applyPreset('full-vfr'));
    expect(state.showClasses).toEqual(FULL_VFR_FILTER.classes);
    expect(state.showTypes).toEqual(FULL_VFR_FILTER.types);
    expect(state.showOpenClassE).toBe(true);
    expect(selectActivePreset({ airspace: state } as RootState)).toBe('full-vfr');

    state = reducer(state, setShowOpenClassE(false));
    expect(selectActivePreset({ airspace: state } as RootState)).toBe('custom');

    state = reducer(state, showTypes(FREE_FLIGHT_FILTER.types));
    expect(selectActivePreset({ airspace: state } as RootState)).toBe('free-flight');

    state = reducer(state, showClasses([Class.A, Class.B]));
    expect(selectActivePreset({ airspace: state } as RootState)).toBe('custom');

    state = reducer(state, applyPreset('free-flight'));
    expect(selectActivePreset({ airspace: state } as RootState)).toBe('free-flight');
    expect(state.showTypes).toContain(Type.ATZ);
  });
});
