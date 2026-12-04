import { Activity, Class, Type } from '@flyxc/common';

import type { Airspace } from '../parser/parser';
import { applyOpenAipOverrides, OPENAIP_OVERRIDES } from './openaip-overrides';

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

describe('applyOpenAipOverrides', () => {
  it('fixes all known upstream OpenAIP issues and reports zero unused rules when all fire', () => {
    const inputs: Airspace[] = [
      makeAirspace({ country: 'AU', icaoClass: Class.E, type: Type.Other, name: 'MELBOURNE CENTRE [H24]' }),
      makeAirspace({ country: 'AU', icaoClass: Class.G, type: Type.ATZ, name: 'BARWON HEADS (YBRS) UNCR' }),
      makeAirspace({ country: 'AU', icaoClass: Class.G, type: Type.RMZ, name: 'ALBURY (YMAY) CERT', topM: 30449 }),
      makeAirspace({ country: 'NZ', icaoClass: Class.A, type: Type.Other, name: 'NZB123 QUEENSTOWN MBZ' }),
      makeAirspace({ country: 'NZ', icaoClass: Class.B, type: Type.Other, name: 'NZC172 NORTH SHORE CFZ' }),
      makeAirspace({ country: 'BR', icaoClass: Class.F, type: Type.Other, name: 'SBR101-SALINAS' }),
      makeAirspace({ country: 'BR', icaoClass: Class.F, type: Type.Other, name: 'SBD424-GALAXIA' }),
      makeAirspace({ country: 'BR', icaoClass: Class.F, type: Type.Other, name: 'SBP100-PRESIDENCIA' }),
      makeAirspace({ country: 'DE', icaoClass: Class.G, type: Type.Other, name: 'RMZ SEKTOR PFARRKIRCHEN' }),
      makeAirspace({ country: 'LK', icaoClass: Class.A, type: Type.Other, name: 'COLOMBO FIR' }),
    ];

    const { airspaces, counts, unusedRules } = applyOpenAipOverrides(inputs);
    expect(unusedRules).toEqual([]);
    expect(counts.size).toBe(OPENAIP_OVERRIDES.length);
    // AU UNCR ATZ was dropped -> 9 output items
    expect(airspaces).toHaveLength(9);

    expect(airspaces[0]).toMatchObject({ icaoClass: Class.G, type: Type.FISSector });
    expect(airspaces[1]).toMatchObject({ topM: 1524, topLabel: '5000ft MSL', topRefGnd: false });
    expect(airspaces[2]).toMatchObject({ icaoClass: Class.G, type: Type.RMZ });
    expect(airspaces[3]).toMatchObject({ icaoClass: Class.G, type: Type.Other });
    expect(airspaces[4]).toMatchObject({ icaoClass: Class.SUA, type: Type.Restricted });
    expect(airspaces[5]).toMatchObject({ icaoClass: Class.SUA, type: Type.Danger });
    expect(airspaces[6]).toMatchObject({ icaoClass: Class.SUA, type: Type.Prohibited });
    expect(airspaces[7]).toMatchObject({ icaoClass: Class.G, type: Type.RMZ });
    expect(airspaces[8]).toMatchObject({ icaoClass: Class.SUA, type: Type.FIR });
  });

  it('becomes a no-op and reports unusedRules when OpenAIP fixes issues upstream', () => {
    const fixed = [
      makeAirspace({ country: 'AU', icaoClass: Class.G, type: Type.FISSector, name: 'MELBOURNE CENTRE [H24]' }),
      makeAirspace({ country: 'AU', icaoClass: Class.G, type: Type.RMZ, name: 'ALBURY (YMAY) CERT', topM: 1524 }),
      makeAirspace({ country: 'NZ', icaoClass: Class.G, type: Type.RMZ, name: 'NZB123 QUEENSTOWN MBZ' }),
      makeAirspace({ country: 'BR', icaoClass: Class.SUA, type: Type.Restricted, name: 'SBR101-SALINAS' }),
      makeAirspace({ country: 'US', icaoClass: Class.E, type: Type.CTA, name: 'LOS ANGELES CTA' }),
    ];

    const { airspaces, unusedRules } = applyOpenAipOverrides(fixed);
    expect(airspaces).toEqual(fixed);
    expect(unusedRules).toEqual(OPENAIP_OVERRIDES.map((r) => r.id));
  });
});
