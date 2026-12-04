import { Activity, Class, Type } from '@flyxc/common';

import type { Airspace } from '../parser/parser';
import { auditOpenAipDataset, isOpenClassE, KNOWN_OPENAIP_COUNTRIES } from './country-audit';

function makeAirspace(overrides: Partial<Airspace> = {}): Airspace {
  return {
    name: 'TEST',
    country: 'FR',
    type: Type.TMA,
    icaoClass: Class.D,
    activity: Activity.None,
    floorM: 0,
    floorLabel: 'GND',
    floorRefGnd: true,
    topM: 1000,
    topLabel: '1000m',
    topRefGnd: false,
    polygon: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    ],
    ...overrides,
  };
}

describe('isOpenClassE', () => {
  it('tags US elevated Class E but preserves Surface Class E (floorM === 0)', () => {
    expect(isOpenClassE(makeAirspace({ country: 'US', icaoClass: Class.E, type: Type.CTA, floorM: 0 }))).toBe(false);
    expect(isOpenClassE(makeAirspace({ country: 'US', icaoClass: Class.E, type: Type.CTA, floorM: 213 }))).toBe(true);
    expect(isOpenClassE(makeAirspace({ country: 'US', icaoClass: Class.E, type: Type.Restricted, floorM: 213 }))).toBe(
      false,
    );
  });

  it('tags JP elevated Class E', () => {
    expect(isOpenClassE(makeAirspace({ country: 'JP', icaoClass: Class.E, type: Type.Other, floorM: 213 }))).toBe(true);
    expect(isOpenClassE(makeAirspace({ country: 'JP', icaoClass: Class.E, type: Type.Other, floorM: 0 }))).toBe(false);
    expect(isOpenClassE(makeAirspace({ country: 'JP', icaoClass: Class.E, type: Type.Restricted, floorM: 213 }))).toBe(
      false,
    );
  });

  it('tags SERA elevated Class E except mandatory types (TMZ, RMZ, Danger, CTR, Restricted)', () => {
    expect(isOpenClassE(makeAirspace({ country: 'FR', icaoClass: Class.E, type: Type.TMA, floorM: 610 }))).toBe(true);
    expect(isOpenClassE(makeAirspace({ country: 'DE', icaoClass: Class.E, type: Type.Other, floorM: 762 }))).toBe(true);
    expect(isOpenClassE(makeAirspace({ country: 'DE', icaoClass: Class.E, type: Type.TMZ, floorM: 305 }))).toBe(false);
    expect(isOpenClassE(makeAirspace({ country: 'FR', icaoClass: Class.E, type: Type.RMZ, floorM: 732 }))).toBe(false);
    expect(isOpenClassE(makeAirspace({ country: 'NL', icaoClass: Class.E, type: Type.Danger, floorM: 1676 }))).toBe(
      false,
    );
  });

  it('keeps CA and AU Class E mandatory (openClassE = false)', () => {
    expect(isOpenClassE(makeAirspace({ country: 'CA', icaoClass: Class.E, type: Type.Other, floorM: 671 }))).toBe(
      false,
    );
    expect(isOpenClassE(makeAirspace({ country: 'AU', icaoClass: Class.E, type: Type.CTA, floorM: 457 }))).toBe(false);
  });
});

describe('auditOpenAipDataset', () => {
  it('flags unknown countries, newly introduced Class E in known countries, and Ukraine overlap', () => {
    expect(KNOWN_OPENAIP_COUNTRIES.has('FR')).toBe(true);
    const report = auditOpenAipDataset(
      [
        makeAirspace({ country: 'FR', icaoClass: Class.E }),
        makeAirspace({ country: 'XX', icaoClass: Class.D, type: Type.CTR }),
        makeAirspace({ country: 'PL', icaoClass: Class.E, type: Type.TMA }),
        makeAirspace({ country: 'UA', icaoClass: Class.D, type: Type.CTR }),
      ],
      { hasLocalUkraine: true },
    );

    expect(report.newCountries.map((c) => c.country)).toEqual(['UA', 'XX']);
    expect(report.newClassECountries.map((c) => c.country)).toEqual(['PL']);
    expect(report.hasUkraineOverlap).toBe(true);
  });
});
