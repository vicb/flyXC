import {
  AIRSPACE_3D_TILE_ZOOM,
  AirspaceColorCategory,
  buildAirspaceMapboxFilter,
  Class,
  CLOUD_AIRSPACE_BASE_URL,
  DANGER_TYPES,
  expandVisibleTypes,
  FREE_FLIGHT_FILTER,
  FULL_VFR_FILTER,
  getAirspace3dPmtilesUrl,
  getAirspaceColorCategory,
  getAirspacePmtilesUrl,
  GROUPED_TYPES,
  isAirspaceVisible,
  LOCAL_AIRSPACE_BASE_URL,
  PROHIBITED_CLASSES,
  PROHIBITED_TYPES,
  resolveAirspacePreset,
  RESTRICTED_CLASSES,
  RESTRICTED_TYPES,
  Type,
} from './airspaces';

describe('Airspace PMTiles URLs', () => {
  it('provides correct base URLs', () => {
    expect(CLOUD_AIRSPACE_BASE_URL).toBe('https://airspaces.flyxc.app');
    expect(LOCAL_AIRSPACE_BASE_URL).toBe('http://localhost:8084');
  });

  it('generates correct PMTiles URLs', () => {
    expect(AIRSPACE_3D_TILE_ZOOM).toBe(6);
    expect(getAirspacePmtilesUrl('cloud')).toBe('https://airspaces.flyxc.app/airspaces.pmtiles');
    expect(getAirspacePmtilesUrl('local')).toBe('http://localhost:8084/airspaces.pmtiles');
    expect(getAirspace3dPmtilesUrl('cloud')).toBe('https://airspaces.flyxc.app/airspaces-3d.pmtiles');
    expect(getAirspace3dPmtilesUrl('local')).toBe('http://localhost:8084/airspaces-3d.pmtiles');
  });
});

describe('Shared filtering & color rules', () => {
  function evalMapboxFilter(expr: unknown[], props: { icaoClass: Class; type: Type; openClassE?: boolean }): boolean {
    const evalArg = (arg: unknown): unknown => {
      if (Array.isArray(arg)) {
        if (arg[0] === 'get') {
          return props[arg[1] as 'icaoClass' | 'type' | 'openClassE'];
        }
        return evalMapboxFilter(arg, props);
      }
      return arg;
    };
    const [op, ...args] = expr;
    switch (op) {
      case 'boolean':
        return Boolean(args[0]);
      case '==':
        return evalArg(args[0]) === evalArg(args[1]);
      case '!':
        return !evalMapboxFilter(args[0] as unknown[], props);
      case 'all':
        return args.every((a) => evalMapboxFilter(a as unknown[], props));
      case 'any':
        return args.some((a) => evalMapboxFilter(a as unknown[], props));
      default:
        throw new Error(`Unsupported operator in test evaluator: ${String(op)}`);
    }
  }

  it('expands grouped types and keeps buildAirspaceMapboxFilter in parity with isAirspaceVisible', () => {
    expect(GROUPED_TYPES[Type.Restricted]).toEqual([
      Type.LowAltitudeOverflightRestriction,
      Type.ProtectedArea,
      Type.ADIZ,
    ]);
    expect(GROUPED_TYPES[Type.CTR]).toEqual([Type.MilitaryControlledTowerRegion]);
    expect(GROUPED_TYPES[Type.RMZ]).toEqual([Type.TIZ, Type.TIA]);
    expect(expandVisibleTypes([Type.CTR, Type.Restricted, Type.RMZ])).toEqual([
      Type.CTR,
      Type.Restricted,
      Type.RMZ,
      Type.MilitaryControlledTowerRegion,
      Type.LowAltitudeOverflightRestriction,
      Type.ProtectedArea,
      Type.ADIZ,
      Type.TIZ,
      Type.TIA,
    ]);

    const allClasses = Object.values(Class).filter((v): v is Class => typeof v === 'number');
    const allTypes = Object.values(Type).filter((v): v is Type => typeof v === 'number' && v !== Type.LastValue);

    const filterConfigs = [
      { classes: [], types: [], showOpenClassE: false },
      { classes: [Class.A, Class.B, Class.C, Class.D], types: [], showOpenClassE: false },
      { classes: [], types: [Type.Restricted], showOpenClassE: false },
      FREE_FLIGHT_FILTER,
      FULL_VFR_FILTER,
      { classes: [], types: [Type.Other], showOpenClassE: false },
      { classes: [], types: [Type.Other], showOpenClassE: true },
    ];

    for (const filter of filterConfigs) {
      const expr = buildAirspaceMapboxFilter({ filter });
      for (const icaoClass of allClasses) {
        for (const type of allTypes) {
          for (const openClassE of [false, true]) {
            expect(evalMapboxFilter(expr, { icaoClass, type, openClassE })).toBe(
              isAirspaceVisible({ icaoClass, type, openClassE }, filter),
            );
          }
        }
      }
    }
  });

  it('resolves presets from filter state regardless of order', () => {
    expect(resolveAirspacePreset(FREE_FLIGHT_FILTER)).toBe('free-flight');
    expect(
      resolveAirspacePreset({
        classes: [...FREE_FLIGHT_FILTER.classes].reverse(),
        types: [...FREE_FLIGHT_FILTER.types].reverse(),
        showOpenClassE: false,
      }),
    ).toBe('free-flight');
    expect(resolveAirspacePreset(FULL_VFR_FILTER)).toBe('full-vfr');
    expect(resolveAirspacePreset({ ...FREE_FLIGHT_FILTER, showOpenClassE: true })).toBe('custom');
    expect(resolveAirspacePreset({ ...FREE_FLIGHT_FILTER, classes: [Class.A, Class.B] })).toBe('custom');
  });

  it('assigns color categories consistently with declarative class and type arrays', () => {
    for (const icaoClass of PROHIBITED_CLASSES) {
      expect(getAirspaceColorCategory({ icaoClass, type: Type.Other })).toBe(AirspaceColorCategory.Prohibited);
    }
    for (const icaoClass of RESTRICTED_CLASSES) {
      expect(getAirspaceColorCategory({ icaoClass, type: Type.Other })).toBe(AirspaceColorCategory.Restricted);
    }
    for (const type of PROHIBITED_TYPES) {
      expect(getAirspaceColorCategory({ icaoClass: Class.SUA, type })).toBe(AirspaceColorCategory.Prohibited);
    }
    for (const type of RESTRICTED_TYPES) {
      expect(getAirspaceColorCategory({ icaoClass: Class.SUA, type })).toBe(AirspaceColorCategory.Restricted);
    }
    for (const type of DANGER_TYPES) {
      expect(getAirspaceColorCategory({ icaoClass: Class.SUA, type })).toBe(AirspaceColorCategory.Danger);
    }
    expect(getAirspaceColorCategory({ icaoClass: Class.SUA, type: Type.Other })).toBe(AirspaceColorCategory.Other);
  });
});
