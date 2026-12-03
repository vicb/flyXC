import {
  AIRSPACE_3D_TILE_ZOOM,
  AirspaceColorCategory,
  buildAirspaceMapboxFilter,
  Class,
  CLOUD_AIRSPACE_BASE_URL,
  DANGER_TYPES,
  expandVisibleTypes,
  getAirspace3dPmtilesUrl,
  getAirspaceColorCategory,
  getAirspacePmtilesUrl,
  GROUPED_TYPES,
  isAirspaceVisible,
  LOCAL_AIRSPACE_BASE_URL,
  PROHIBITED_CLASSES,
  PROHIBITED_TYPES,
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
  function evalMapboxFilter(expr: unknown[], props: { icaoClass: Class; type: Type }): boolean {
    const evalArg = (arg: unknown): unknown => {
      if (Array.isArray(arg) && arg[0] === 'get') {
        return props[arg[1] as 'icaoClass' | 'type'];
      }
      return arg;
    };
    const [op, ...args] = expr;
    switch (op) {
      case 'boolean':
        return Boolean(args[0]);
      case '==':
        return evalArg(args[0]) === evalArg(args[1]);
      case 'any':
        return args.some((a) => evalMapboxFilter(a as unknown[], props));
      default:
        throw new Error(`Unsupported operator in test evaluator: ${String(op)}`);
    }
  }

  it('expands grouped types and keeps buildAirspaceMapboxFilter in parity with isAirspaceVisible', () => {
    expect(GROUPED_TYPES[Type.Restricted]).toEqual([Type.LowAltitudeOverflightRestriction]);
    expect(expandVisibleTypes([Type.CTR, Type.Restricted])).toEqual([
      Type.CTR,
      Type.Restricted,
      Type.LowAltitudeOverflightRestriction,
    ]);

    const allClasses = Object.values(Class).filter((v): v is Class => typeof v === 'number');
    const allTypes = Object.values(Type).filter((v): v is Type => typeof v === 'number' && v !== Type.LastValue);

    const filterConfigs: Array<{ classes: Class[]; types: Type[] }> = [
      { classes: [], types: [] },
      { classes: [Class.A, Class.B, Class.C, Class.D], types: [] },
      { classes: [], types: [Type.Restricted] },
      { classes: [Class.A, Class.B, Class.C, Class.D, Class.E], types: [Type.Prohibited, Type.Restricted, Type.CTR] },
      { classes: [], types: [Type.Other] },
    ];

    for (const { classes, types } of filterConfigs) {
      const expr = buildAirspaceMapboxFilter({ visibleClasses: classes, visibleTypes: types });
      for (const icaoClass of allClasses) {
        for (const type of allTypes) {
          expect(evalMapboxFilter(expr, { icaoClass, type })).toBe(isAirspaceVisible(icaoClass, classes, type, types));
        }
      }
    }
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
