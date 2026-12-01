import { Class, Type } from '@flyxc/common';
import { describe, expect, it } from 'vitest';

import { parseAll } from './openair';

describe('openair parseAll', () => {
  it('resets coordinates and parser state after ignored Ukraine airspaces', () => {
    const input = `
AC FIR
AN UKRAINE FIR
AH FL 660
AL GND
V D=-
V X=50.000000 N 030.000000 E
DP 49.832001 N 023.632000 E
DP 49.844002 N 023.653999 E

AC TRANING
AN UKT-1
AH 5000ft MSL
AL GND
DP 48.000000 N 024.000000 E

AC ATZ
AN IGNORED ATZ
AH 3000ft MSL
AL SFC
DP 47.000000 N 025.000000 E

AC UNKNOWN
AN IGNORED UNKNOWN
DP 46.000000 N 026.000000 E

AC D
AN UKHH KHARKIV CTR
AH 2460ft AMSL
AL GND
DP 49.960999 N 036.039001 E
DP 49.969002 N 036.119999 E
DP 49.840000 N 036.564999 E
`;

    const result = parseAll(input, 'UA');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      name: 'UKHH KHARKIV CTR',
      country: 'UA',
      icaoClass: Class.D,
      type: Type.Other,
      floorM: 0,
      floorLabel: 'GND',
      floorRefGnd: true,
      topM: 750,
      topLabel: '2460ft AMSL',
      topRefGnd: false,
    });
    expect(result[0].polygon).toEqual([
      [
        [36.039001, 49.960999],
        [36.119999, 49.969002],
        [36.564999, 49.84],
      ],
    ]);
  });

  it('parses SFC and AGL floor references accurately', () => {
    const input = `
AC R
AN TEST RESTRICTED
AL SFC
AH 1500ft AGL
DP 50.000000 N 030.000000 E
DP 50.100000 N 030.100000 E
DP 50.000000 N 030.100000 E

AC C
AN TEST AGL
AL 1000ft AGL
AH 5000ft AMSL
DP 51.000000 N 031.000000 E
DP 51.100000 N 031.100000 E
DP 51.000000 N 031.100000 E
`;

    const result = parseAll(input, 'UA');
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      name: 'TEST RESTRICTED',
      icaoClass: Class.SUA,
      type: Type.Restricted,
      floorM: 0,
      floorRefGnd: true,
      topM: 457,
      topRefGnd: true,
    });
    expect(result[1]).toMatchObject({
      name: 'TEST AGL',
      icaoClass: Class.C,
      type: Type.Other,
      floorM: 305,
      floorRefGnd: true,
      topM: 1524,
      topRefGnd: false,
    });
  });
});
