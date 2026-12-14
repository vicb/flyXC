import { open } from 'node:fs/promises';
import path from 'node:path';

import { TZDate } from '@date-fns/tz';
import { VectorTile } from '@flyxc/vector-tile';

import {
  AIRSPACE_OVERRIDE_ID_TO_NAME,
  AIRSPACE_OVERRIDES,
  applyOverrides,
  getAirspaceOverrideKey,
  getAirspaceOverrides,
  matchAirspaceOverride,
  RESERVED_AIRSPACE_ID_MAX,
} from './airspace-overrides';
import { Activity, type AirspaceString, type AirspaceTyped, Class, toTypedAirspace, Type } from './airspaces';
import { PMTiles, type PmtilesSource } from './pmtiles';

async function getTile(x: number, y: number, z: number): Promise<Map<string, AirspaceTyped>> {
  const airspaces = new Map<string, AirspaceTyped>();
  const pmtilesFile = path.join(__dirname, 'fixtures/airspaces-test.pmtiles');
  const handle = await open(pmtilesFile, 'r');
  let buffer: Buffer;
  try {
    const source: PmtilesSource = {
      getKey: () => pmtilesFile,
      async getBytes(offset: number, length: number) {
        const buf = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buf, 0, length, offset);
        return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead) };
      },
    };
    const res = await new PMTiles(source).getZxy(z, x, y);
    if (!res) {
      throw new Error(`Tile ${z}/${x}/${y} not found in ${pmtilesFile}`);
    }
    buffer = Buffer.from(res.data);
  } finally {
    await handle.close();
  }

  const aspLayer = new VectorTile(new Uint8Array(buffer)).layers.asp;
  for (let i = 0; i < aspLayer.length; i++) {
    const feature = aspLayer.feature(i);
    const airspace = toTypedAirspace(feature.properties as AirspaceString, feature.id);
    const overrideId = matchAirspaceOverride(airspace)?.id;
    if (overrideId != null) {
      airspace.id = overrideId;
      airspaces.set(airspace.name, airspace);
    } else if (!airspaces.has(airspace.name)) {
      airspaces.set(airspace.name, airspace);
    }
  }

  return airspaces;
}

describe('Airspace overrides', () => {
  let airspaces: Map<string, AirspaceTyped>;

  beforeAll(async () => {
    airspaces = await getTile(16, 11, 5);
  });

  test('PARC/RESERVE ECRINS', () => {
    const ecrins = airspaces.get('PARC/RESERVE ECRINS')!;

    expect(applyOverrides(ecrins, new TZDate('2024-01-01', 'Europe/Paris'))).toEqual(ecrins);
    expect(applyOverrides(ecrins, new TZDate('2024-06-30', 'Europe/Paris'))).toEqual(ecrins);
    expect(applyOverrides(ecrins, new TZDate('2024-11-01', 'Europe/Paris'))).toEqual(ecrins);
    expect(applyOverrides(ecrins, new TZDate('2024-12-31', 'Europe/Paris'))).toEqual(ecrins);

    expect(applyOverrides(ecrins, new TZDate('2024-07-01', 'Europe/Paris')).type).toEqual(Type.Other);
    expect(applyOverrides(ecrins, new TZDate('2024-10-31', 'Europe/Paris')).type).toEqual(Type.Other);
  });

  test('TMA CLERMONT 2.1 (VOL LIBRE)', () => {
    const clermont21 = airspaces.get('TMA CLERMONT 2.1 (VOL LIBRE)')!;

    expect(applyOverrides(clermont21, new TZDate('2024-01-01', 'Europe/Paris')).topM).toEqual(1680);
    expect(applyOverrides(clermont21, new TZDate('2024-03-14', 'Europe/Paris')).topM).toEqual(1680);
    expect(applyOverrides(clermont21, new TZDate('2024-10-16', 'Europe/Paris')).topM).toEqual(1680);
    expect(applyOverrides(clermont21, new TZDate('2024-12-31', 'Europe/Paris')).topM).toEqual(1680);

    expect(applyOverrides(clermont21, new TZDate('2024-03-15', 'Europe/Paris')).topM).toEqual(1980);
    expect(applyOverrides(clermont21, new TZDate('2024-10-15', 'Europe/Paris')).topM).toEqual(1980);
  });

  test('TMA CLERMONT 2.2 CHAMPEIX', () => {
    const clermont22 = airspaces.get('TMA CLERMONT 2.2 CHAMPEIX')!;

    // Winter (inactive): full Class D 1676..3353m
    for (const d of ['2024-01-01', '2024-03-14', '2024-10-16', '2024-12-31']) {
      expect(applyOverrides(clermont22, new TZDate(d, 'Europe/Paris'))).toMatchObject({
        icaoClass: Class.D,
        type: Type.TMA,
        floorM: 1676,
        topM: 3353,
      });
    }

    // Summer (partially downgraded): upper Class D slab 1980..3353m
    for (const d of ['2024-03-15', '2024-10-15']) {
      expect(applyOverrides(clermont22, new TZDate(d, 'Europe/Paris'))).toMatchObject({
        icaoClass: Class.D,
        type: Type.TMA,
        floorM: 1980,
        topM: 3353,
      });
    }
  });

  test('TMA CLERMONT 2.3 ORCINES', () => {
    const clermont23 = airspaces.get('TMA CLERMONT 2.3 ORCINES')!;

    // Winter (inactive): full Class D 1676..2591m
    for (const d of ['2024-01-01', '2024-03-14', '2024-10-16', '2024-12-31']) {
      expect(applyOverrides(clermont23, new TZDate(d, 'Europe/Paris'))).toMatchObject({
        icaoClass: Class.D,
        type: Type.TMA,
        floorM: 1676,
        topM: 2591,
      });
    }

    // 2024-03-15 is a Friday (partially downgraded): upper Class D 1980..2591m
    expect(applyOverrides(clermont23, new TZDate('2024-03-15', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.D,
      floorM: 1980,
      topM: 2591,
    });
    // Weekend (fully downgraded to Class G 1676..2591m)
    expect(applyOverrides(clermont23, new TZDate('2024-03-16', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.G,
      floorM: 1676,
      topM: 2591,
    });
    expect(applyOverrides(clermont23, new TZDate('2024-03-17', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.G,
      floorM: 1676,
      topM: 2591,
    });

    // 2024-10-15 is a Tuesday
    expect(applyOverrides(clermont23, new TZDate('2024-10-15', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.D,
      floorM: 1980,
      topM: 2591,
    });
    expect(applyOverrides(clermont23, new TZDate('2024-10-13', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.G,
      floorM: 1676,
      topM: 2591,
    });
    expect(applyOverrides(clermont23, new TZDate('2024-10-12', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.G,
      floorM: 1676,
      topM: 2591,
    });
  });

  test('TMA CLERMONT 4.1 JOB', () => {
    const clermont41 = airspaces.get('TMA CLERMONT 4.1 JOB')!;

    // Winter (inactive): Class D 2591..2896m (never inverted floor > top)
    for (const d of ['2024-01-01', '2024-03-14', '2024-10-16', '2024-12-31']) {
      expect(applyOverrides(clermont41, new TZDate(d, 'Europe/Paris'))).toMatchObject({
        icaoClass: Class.D,
        type: Type.TMA,
        floorM: 2591,
        topM: 2896,
      });
    }

    // 2024-03-15 is a Friday (inactive): Class D 2591..2896m
    expect(applyOverrides(clermont41, new TZDate('2024-03-15', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.D,
      floorM: 2591,
      topM: 2896,
    });
    // Weekend (fully downgraded): Class G 2591..2896m
    expect(applyOverrides(clermont41, new TZDate('2024-03-16', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.G,
      floorM: 2591,
      topM: 2896,
    });
    expect(applyOverrides(clermont41, new TZDate('2024-03-17', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.G,
      floorM: 2591,
      topM: 2896,
    });

    // 2024-10-15 is a Tuesday
    expect(applyOverrides(clermont41, new TZDate('2024-10-15', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.D,
      floorM: 2591,
      topM: 2896,
    });
    expect(applyOverrides(clermont41, new TZDate('2024-10-13', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.G,
      floorM: 2591,
      topM: 2896,
    });
    expect(applyOverrides(clermont41, new TZDate('2024-10-12', 'Europe/Paris'))).toMatchObject({
      icaoClass: Class.G,
      floorM: 2591,
      topM: 2896,
    });
  });

  test('TMA CLERMONT 5.1 PUY DE DOME', () => {
    const clermont51 = airspaces.get('TMA CLERMONT 5.1 PUY DE DOME')!;

    for (const d of ['2024-01-01', '2024-03-14', '2024-10-16', '2024-12-31']) {
      expect(applyOverrides(clermont51, new TZDate(d, 'Europe/Paris'))).toMatchObject({
        icaoClass: Class.D,
        type: Type.TMA,
        floorM: 2591,
        topM: 3505,
      });
    }

    for (const d of ['2024-03-15', '2024-10-15']) {
      expect(applyOverrides(clermont51, new TZDate(d, 'Europe/Paris'))).toMatchObject({
        icaoClass: Class.G,
        type: Type.TMA,
        floorM: 2591,
        topM: 3505,
      });
    }
  });

  test('LF-R30A MONT BLANC', () => {
    const r30a = airspaces.get('LF-R30A MONT BLANC')!;

    expect(applyOverrides(r30a, new TZDate('2024-01-01', 'Europe/Paris'))).toEqual(r30a);
    expect(applyOverrides(r30a, new TZDate('2024-06-30', 'Europe/Paris'))).toEqual(r30a);
    expect(applyOverrides(r30a, new TZDate('2024-09-01', 'Europe/Paris'))).toEqual(r30a);
    expect(applyOverrides(r30a, new TZDate('2024-12-31', 'Europe/Paris'))).toEqual(r30a);

    expect(applyOverrides(r30a, new TZDate('2024-07-01', 'Europe/Paris'))).not.toEqual(r30a);
    expect(applyOverrides(r30a, new TZDate('2024-08-31', 'Europe/Paris'))).not.toEqual(r30a);
    expect(applyOverrides(r30a, new TZDate('2024-07-15', 'Europe/Paris')).type).toEqual(Type.Other);
  });

  test('LF-R30B MONT BLANC (JULY+AUG)', () => {
    const r30b = airspaces.get('LF-R30B MONT BLANC (JULY+AUG)')!;

    expect(applyOverrides(r30b, new TZDate('2024-01-01', 'Europe/Paris'))).not.toEqual(r30b);
    expect(applyOverrides(r30b, new TZDate('2024-06-30', 'Europe/Paris'))).not.toEqual(r30b);
    expect(applyOverrides(r30b, new TZDate('2024-09-01', 'Europe/Paris'))).not.toEqual(r30b);
    expect(applyOverrides(r30b, new TZDate('2024-12-31', 'Europe/Paris'))).not.toEqual(r30b);

    expect(applyOverrides(r30b, new TZDate('2024-07-01', 'Europe/Paris'))).toEqual(r30b);
    expect(applyOverrides(r30b, new TZDate('2024-08-31', 'Europe/Paris'))).toEqual(r30b);
  });

  test('LF-R30C MONT BLANC (JUNE - 15 OCT)', () => {
    const r30c = airspaces.get('LF-R30C MONT BLANC (JUNE - 15 OCT)')!;

    // Inactive outside June 1 - Oct 15
    expect(applyOverrides(r30c, new TZDate('2024-01-01', 'Europe/Paris'))).not.toEqual(r30c);
    expect(applyOverrides(r30c, new TZDate('2024-05-31', 'Europe/Paris'))).not.toEqual(r30c);
    expect(applyOverrides(r30c, new TZDate('2024-10-16', 'Europe/Paris'))).not.toEqual(r30c);
    expect(applyOverrides(r30c, new TZDate('2024-12-31', 'Europe/Paris'))).not.toEqual(r30c);
    expect(applyOverrides(r30c, new TZDate('2024-10-16', 'Europe/Paris')).type).toEqual(Type.Other);

    // Active June 1 - Oct 15
    expect(applyOverrides(r30c, new TZDate('2024-06-01', 'Europe/Paris'))).toEqual(r30c);
    expect(applyOverrides(r30c, new TZDate('2024-07-15', 'Europe/Paris'))).toEqual(r30c);
    expect(applyOverrides(r30c, new TZDate('2024-10-15', 'Europe/Paris'))).toEqual(r30c);
  });

  test('TMA CHAMBERY', () => {
    for (const tmaName of ['TMA CHAMBERY 1', 'TMA CHAMBERY 2', 'TMA CHAMBERY 3']) {
      const tma = airspaces.get(tmaName)!;
      // openaip has class E
      tma.icaoClass = Class.D;

      // E from 2nd Monday of April to 2nd Friday of December
      expect(applyOverrides(tma, new TZDate('2025-04-14', 'Europe/Paris'))).not.toEqual(tma);
      expect(applyOverrides(tma, new TZDate('2025-12-12', 'Europe/Paris'))).not.toEqual(tma);

      // E from from Monday 11UTC to Thursday 23:59UTC
      expect(applyOverrides(tma, new TZDate('2025-04-13', 'Europe/Paris'))).toEqual(tma);
      expect(applyOverrides(tma, new TZDate('2025-12-13', 'Europe/Paris'))).toEqual(tma);
      // Tuesday -> Thursday
      expect(applyOverrides(tma, new TZDate('2025-04-08', 'Europe/Paris'))).not.toEqual(tma);
      expect(applyOverrides(tma, new TZDate('2025-04-09', 'Europe/Paris'))).not.toEqual(tma);
      expect(applyOverrides(tma, new TZDate('2025-04-10', 'Europe/Paris'))).not.toEqual(tma);
      // Monday switches from Class D to Class E at 11:00 UTC
      const before11 = applyOverrides(tma, new Date('2025-04-07T10:59:00Z'));
      expect(before11.icaoClass).toEqual(Class.D);
      expect(before11.openClassE).toBe(false);
      const at11 = applyOverrides(tma, new Date('2025-04-07T11:00:00Z'));
      expect(at11.icaoClass).toEqual(Class.E);
      expect(at11.openClassE).toBe(true);
    }
  });

  test('CTR CHAMBERY 2 (ACTIVE MID DEC -> MID APRIL)', () => {
    const ctr = airspaces.get('CTR CHAMBERY 2 (ACTIVE MID DEC -> MID APRIL)')!;

    // disabled from 2nd Monday of April to 2nd Friday of December
    expect(applyOverrides(ctr, new TZDate('2025-04-14', 'Europe/Paris')).icaoClass).toEqual(Class.SUA);
    expect(applyOverrides(ctr, new TZDate('2025-12-12', 'Europe/Paris')).icaoClass).toEqual(Class.SUA);

    // disabled from from Monday 11UTC to Thursday 23:59UTC
    expect(applyOverrides(ctr, new TZDate('2025-04-13', 'Europe/Paris')).icaoClass).toEqual(Class.D);
    expect(applyOverrides(ctr, new TZDate('2025-12-13', 'Europe/Paris')).icaoClass).toEqual(Class.D);
    // Tuesday -> Thursday
    expect(applyOverrides(ctr, new TZDate('2025-04-08', 'Europe/Paris')).icaoClass).toEqual(Class.SUA);
    expect(applyOverrides(ctr, new TZDate('2025-04-09', 'Europe/Paris')).icaoClass).toEqual(Class.SUA);
    expect(applyOverrides(ctr, new TZDate('2025-04-10', 'Europe/Paris')).icaoClass).toEqual(Class.SUA);
  });

  test('getAirspaceOverrides reflects active date overrides', () => {
    const july = new TZDate('2025-07-15T12:00:00+02:00', 'Europe/Paris');
    const julyMap = getAirspaceOverrides(july);

    expect(julyMap.get(1)).toEqual({
      icaoClass: Class.SUA,
      name: 'PARC/RESERVE ECRINS - INACTIVE',
      type: Type.Other,
    });
    expect(julyMap.get(2)).toMatchObject({
      icaoClass: Class.G,
      type: Type.TMA,
      floorM: 1676,
      topM: 1980,
    });
    expect(julyMap.get(7)).toEqual({
      icaoClass: Class.SUA,
      name: 'LF-R30A MONT BLANC - INACTIVE',
      type: Type.Other,
    });
    expect(julyMap.get(8)).toEqual({
      icaoClass: Class.SUA,
      type: Type.Restricted,
    });
    expect(julyMap.get(9)).toEqual({
      icaoClass: Class.SUA,
      type: Type.Restricted,
    });
    expect(julyMap.get(10)).toEqual({
      icaoClass: Class.E,
      type: Type.TMA,
      openClassE: true,
    });
    expect(julyMap.get(13)).toMatchObject({
      icaoClass: Class.SUA,
      type: Type.Other,
    });

    const winterWeekend = new TZDate('2025-04-13T12:00:00+02:00', 'Europe/Paris');
    const winterMap = getAirspaceOverrides(winterWeekend);

    expect(winterMap.get(1)).toEqual({
      icaoClass: Class.SUA,
      type: Type.LowAltitudeOverflightRestriction,
    });
    expect(winterMap.get(7)).toEqual({
      icaoClass: Class.SUA,
      type: Type.Restricted,
    });
    expect(winterMap.get(8)).toEqual({
      icaoClass: Class.SUA,
      name: 'LF-R30B MONT BLANC (JULY+AUG) - INACTIVE',
      type: Type.Other,
    });
    expect(winterMap.get(9)).toEqual({
      icaoClass: Class.SUA,
      name: 'LF-R30C MONT BLANC (JUNE - 15 OCT) - INACTIVE',
      type: Type.Other,
    });
    expect(winterMap.get(10)).toEqual({
      icaoClass: Class.D,
      type: Type.TMA,
      openClassE: false,
    });
    expect(winterMap.get(13)).toMatchObject({
      icaoClass: Class.D,
      type: Type.CTR,
    });
  });

  test('AIRSPACE_OVERRIDES invariants: resolve returns a declared state and matchAirspaceOverride disambiguates siblings', () => {
    const sampleDates = [
      new TZDate('2025-01-15T12:00:00+01:00', 'Europe/Paris'),
      new TZDate('2025-04-13T12:00:00+02:00', 'Europe/Paris'),
      new TZDate('2025-04-14T10:00:00+02:00', 'Europe/Paris'),
      new TZDate('2025-07-15T12:00:00+02:00', 'Europe/Paris'),
      new TZDate('2025-07-19T12:00:00+02:00', 'Europe/Paris'),
      new TZDate('2025-11-01T12:00:00+01:00', 'Europe/Paris'),
    ];
    for (const spec of AIRSPACE_OVERRIDES) {
      for (const date of sampleDates) {
        const resolved = spec.resolve(date);
        expect(spec.states).toContain(resolved);
        if (resolved.floorM !== undefined && resolved.topM !== undefined) {
          expect(resolved.floorM).toBeLessThan(resolved.topM);
        }
      }
      for (const state of spec.states) {
        expect(matchAirspaceOverride({ name: spec.name, icaoClass: state.icaoClass, type: state.type })?.id).toBe(
          spec.id,
        );
      }
    }
    // Lower Class E siblings must not match Class D Clermont overrides.
    expect(
      matchAirspaceOverride({ name: 'TMA CLERMONT 2.3 ORCINES', icaoClass: Class.E, type: Type.TMA }),
    ).toBeUndefined();
    expect(matchAirspaceOverride({ name: 'TMA CLERMONT 4.1 JOB', icaoClass: Class.E, type: Type.TMA })).toBeUndefined();
  });

  describe('Reserved Override IDs', () => {
    it('provides an ID mapping covering all override airspaces', () => {
      const overrideNames = Object.values(AIRSPACE_OVERRIDE_ID_TO_NAME);
      expect(Object.keys(AIRSPACE_OVERRIDE_ID_TO_NAME)).toHaveLength(overrideNames.length);
      for (const [idStr, name] of Object.entries(AIRSPACE_OVERRIDE_ID_TO_NAME)) {
        const id = Number(idStr);
        expect(id).toBeGreaterThan(0);
        expect(id).toBeLessThanOrEqual(RESERVED_AIRSPACE_ID_MAX);
        expect(overrideNames).toContain(name);
      }
    });

    it('matches overrides by ID when airspace name is empty (3D tiles)', () => {
      // Feature 8 is LF-R30B Mont Blanc
      const nameless3dFeature: AirspaceTyped = {
        id: 8,
        name: '',
        country: 'FR',
        type: Type.Restricted,
        icaoClass: Class.SUA,
        activity: Activity.None,
        floorM: 0,
        floorLabel: 'GND',
        floorRefGnd: true,
        topM: 3505,
        topLabel: 'FL 115',
        topRefGnd: false,
      };

      // In November: should be overridden to Type.Other (inactive)
      const winterResult = applyOverrides(nameless3dFeature, new TZDate('2026-11-15', 'Europe/Paris'));
      expect(winterResult.type).toBe(Type.Other);
      expect(winterResult.name).toBe('LF-R30B MONT BLANC (JULY+AUG) - INACTIVE');

      // In July: active, no override applies, remains unchanged
      const summerResult = applyOverrides(nameless3dFeature, new TZDate('2026-07-15', 'Europe/Paris'));
      expect(summerResult.type).toBe(Type.Restricted);
      expect(summerResult).toEqual(nameless3dFeature);
    });
  });

  describe('getAirspaceOverrideKey', () => {
    it('returns identical keys when overrides do not change across hours and days', () => {
      const morning = new TZDate('2025-07-15T08:00:00+02:00', 'Europe/Paris');
      const evening = new TZDate('2025-07-15T20:00:00+02:00', 'Europe/Paris');
      const nextDay = new TZDate('2025-07-16T14:00:00+02:00', 'Europe/Paris');

      expect(getAirspaceOverrideKey(morning)).toBe(getAirspaceOverrideKey(evening));
      expect(getAirspaceOverrideKey(morning)).toBe(getAirspaceOverrideKey(nextDay));
    });

    it('returns different keys across override boundaries', () => {
      // Chambéry winter Monday transition at 11:00 UTC.
      const before11 = new Date('2025-04-07T10:59:00Z');
      const at11 = new Date('2025-04-07T11:00:00Z');
      expect(getAirspaceOverrideKey(before11)).not.toBe(getAirspaceOverrideKey(at11));

      // Summer vs winter.
      const summer = new TZDate('2025-07-15T12:00:00+02:00', 'Europe/Paris');
      const winter = new TZDate('2025-01-15T12:00:00+01:00', 'Europe/Paris');
      expect(getAirspaceOverrideKey(summer)).not.toBe(getAirspaceOverrideKey(winter));
    });
  });
});
