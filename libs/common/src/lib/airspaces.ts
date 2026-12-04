// Maximum zoom level for the airspaces.
export const MAX_AIRSPACE_TILE_ZOOM = 10;
export const AIRSPACE_3D_TILE_ZOOM = 6;
export const AIRSPACE_TILE_SIZE = 256;

/**
 * 3D airspaces produced by merging coplanar 2D airspaces receive IDs >= MERGED_AIRSPACE_ID_MIN.
 * Any 3D airspace with `id < MERGED_AIRSPACE_ID_MIN` preserves its exact 2D airspace `id`.
 */
export const MERGED_AIRSPACE_ID_MIN = 1_000_000;

export type AirspaceServer = 'local' | 'cloud';

// Local dev server (`pnpm nx serve fxc-tiles`).
export const LOCAL_AIRSPACE_BASE_URL = 'http://localhost:8084';
// R2 custom domain behind Cloudflare CDN edge cache, used by browsers (`fxc-front`).
export const CLOUD_AIRSPACE_BASE_URL = 'https://airspaces.flyxc.app';
export const AIRSPACE_PMTILES_FILENAME = 'airspaces.pmtiles';
export const AIRSPACE_3D_PMTILES_FILENAME = 'airspaces-3d.pmtiles';

export function getAirspaceBaseUrl(server: AirspaceServer): string {
  return server === 'local' ? LOCAL_AIRSPACE_BASE_URL : CLOUD_AIRSPACE_BASE_URL;
}

export function getAirspacePmtilesUrl(server: AirspaceServer): string {
  return `${getAirspaceBaseUrl(server)}/${AIRSPACE_PMTILES_FILENAME}`;
}

export function getAirspace3dPmtilesUrl(server: AirspaceServer): string {
  return `${getAirspaceBaseUrl(server)}/${AIRSPACE_3D_PMTILES_FILENAME}`;
}

// Flags of the airspaces.
export enum Flags {
  // Pseudo-type of the airspace
  AirspaceProhibited = 1 << 0,
  AirspaceRestricted = 1 << 1,
  AirspaceDanger = 1 << 2,
  AirspaceOther = 1 << 3,
  FloorRefGnd = 1 << 4,
  TopRefGnd = 1 << 5,
  // Older persisted track protobufs processed before this flag was added have bit 6 = 0
  // and gracefully keep showing Class E on the altitude chart until reprocessed.
  OpenClassE = 1 << 6,
}

// https://docs.openaip.net/#/Airspaces/get_airspaces__id_
export enum Type {
  Other = 0,
  Restricted = 1,
  Danger = 2,
  Prohibited = 3,
  CTR = 4,
  TMZ = 5,
  RMZ = 6,
  TMA = 7,
  TRA = 8,
  TSA = 9,
  FIR = 10,
  UIR = 11,
  ADIZ = 12,
  ATZ = 13,
  MATZ = 14,
  Airway = 15,
  MTR = 16,
  AlertArea = 17,
  WarningArea = 18,
  ProtectedArea = 19,
  HTZ = 20,
  GlidingSector = 21,
  TRP = 22,
  TIZ = 23,
  TIA = 24,
  MTA = 25,
  CTA = 26,
  ACC = 27,
  RecreationalActivity = 28,
  LowAltitudeOverflightRestriction = 29,
  MRT = 30,
  TFR = 31,
  VFRSector = 32,
  FISSector = 33,
  LowerTrafficArea = 34,
  UpperTrafficArea = 35,
  MilitaryControlledTowerRegion = 36,
  LastValue,
}

// https://docs.openaip.net/#/Airspaces/get_airspaces__id_
export enum Class {
  A = 0,
  B = 1,
  C = 2,
  D = 3,
  E = 4,
  F = 5,
  G = 6,
  SUA = 8,
  LastValue = SUA,
}

// https://docs.openaip.net/#/Airspaces/get_airspaces__id_
export enum Activity {
  None = 0,
  Parachuting = 1,
  Aerobatics = 2,
  Aeroclub = 3,
  ULM = 4,
  HgPg = 5,
  Unknown = 6,
  LastValue = Unknown,
}

const CLASS_BY_NAME: Record<string, Class> = {
  A: Class.A,
  B: Class.B,
  C: Class.C,
  D: Class.D,
  E: Class.E,
  F: Class.F,
  G: Class.G,
  SUA: Class.SUA,
};

export function decodeClass(className: string): Class {
  const key = className.toUpperCase();
  if (!Object.hasOwn(CLASS_BY_NAME, key)) {
    throw new Error(`Unknown class ${className}`);
  }
  return CLASS_BY_NAME[key];
}

const CLASS_NAMES: Record<Class, string> = {
  [Class.A]: 'A',
  [Class.B]: 'B',
  [Class.C]: 'C',
  [Class.D]: 'D',
  [Class.E]: 'E',
  [Class.F]: 'F',
  [Class.G]: 'G',
  [Class.SUA]: '',
};

export function getClassName(icaoClass: Class): string {
  return CLASS_NAMES[icaoClass];
}

const TYPE_NAMES: Record<Exclude<Type, Type.LastValue>, string> = {
  [Type.Other]: '',
  [Type.Restricted]: 'Restricted',
  [Type.Danger]: 'Danger',
  [Type.Prohibited]: 'Prohibited',
  [Type.CTR]: 'CTR',
  [Type.TMZ]: 'TMZ',
  [Type.RMZ]: 'RMZ',
  [Type.TMA]: 'TMA',
  [Type.TRA]: 'TRA',
  [Type.TSA]: 'TSA',
  [Type.FIR]: 'FIR',
  [Type.UIR]: 'UIR',
  [Type.ADIZ]: 'ADIZ',
  [Type.ATZ]: 'ATZ',
  [Type.MATZ]: 'MATZ',
  [Type.Airway]: 'Airway',
  [Type.MTR]: 'MTR',
  [Type.AlertArea]: 'Alert area',
  [Type.WarningArea]: 'Warning area',
  [Type.ProtectedArea]: 'Protected area',
  [Type.HTZ]: 'HTZ',
  [Type.GlidingSector]: 'Gliding',
  [Type.TRP]: 'TRP',
  [Type.TIZ]: 'TIZ',
  [Type.TIA]: 'TIA',
  [Type.MTA]: 'MTA',
  [Type.CTA]: 'CTA',
  [Type.ACC]: 'ACC',
  [Type.RecreationalActivity]: 'Recreational activity',
  [Type.LowAltitudeOverflightRestriction]: 'Low altitude restriction',
  [Type.MRT]: 'MRT',
  [Type.TFR]: 'TFR',
  [Type.VFRSector]: 'VFR',
  [Type.FISSector]: 'FIS',
  [Type.LowerTrafficArea]: 'Lower traffic area',
  [Type.UpperTrafficArea]: 'Upper traffic area',
  [Type.MilitaryControlledTowerRegion]: 'Military controlled tower region',
};

export function getTypeName(type: Type): string {
  if (type === Type.LastValue) {
    throw new Error('Invalid type');
  }
  return TYPE_NAMES[type];
}

export interface AirspaceTyped {
  id: number;
  name: string;
  country: string;
  type: Type;
  icaoClass: Class;
  activity: Activity;
  floorM: number;
  floorLabel: string;
  // Whether the ref is GND (vs MSL)
  floorRefGnd: boolean;
  topM: number;
  topLabel: string;
  // Whether the ref is GND (vs MSL)
  topRefGnd: boolean;
  // True for VFR-open elevated Class E (e.g. US E5/E6, SERA EU open Class E, JP ACA).
  openClassE?: boolean;
}

/**
 * Properties of an airspace feature in GeoJSON or vector tiles.
 */
export interface AirspaceFeatureProperties {
  icaoClass: Class | number;
  type: Type | number;
  floorM: number;
  topM: number;
  floorRefGnd: boolean;
  topRefGnd: boolean;
  flags?: Flags | number;
  name?: string;
  country?: string;
  activity?: Activity | number;
  floorLabel?: string;
  topLabel?: string;
  openClassE?: boolean;
  [key: string]: any;
}

/**
 * GeoJSON Feature representing an airspace polygon or multipolygon.
 */
export interface AirspaceFeature {
  type: 'Feature';
  id?: number | string;
  properties: AirspaceFeatureProperties;
  geometry: {
    type: 'Polygon' | 'MultiPolygon' | string;
    coordinates: any;
  };
}

export type AirspaceString = Record<keyof AirspaceTyped, string>;

export function toTypedAirspace(
  airspace: Partial<AirspaceString | AirspaceFeatureProperties>,
  id: number | string | undefined,
): AirspaceTyped {
  return {
    id: Number(id),
    name: airspace.name ?? '',
    country: airspace.country ?? '',
    type: Number(airspace.type) as Type,
    icaoClass: Number(airspace.icaoClass) as Class,
    activity: Number(airspace.activity) as Activity,
    floorM: Number(airspace.floorM),
    floorLabel: airspace.floorLabel ?? '',
    floorRefGnd: Boolean(airspace.floorRefGnd),
    topM: Number(airspace.topM),
    topLabel: airspace.topLabel ?? '',
    topRefGnd: Boolean(airspace.topRefGnd),
    openClassE: Boolean(airspace.openClassE),
  };
}

// Return a label for the class and the type, i.e. "E TMA", "E", "TMA" or "".
export function getAirspaceCategory(airspace: AirspaceTyped) {
  const parts = [getClassName(airspace.icaoClass), getTypeName(airspace.type)].filter(Boolean);
  return parts.join(' ');
}

export type AirspacePreset = 'free-flight' | 'full-vfr' | 'custom';

export interface AirspaceFilter {
  classes: Class[];
  types: Type[];
  showOpenClassE: boolean;
}

export const FREE_FLIGHT_FILTER: AirspaceFilter = {
  classes: [Class.A, Class.B, Class.C, Class.D, Class.E],
  types: [Type.Prohibited, Type.Restricted, Type.Danger, Type.CTR, Type.TMA, Type.TMZ, Type.RMZ, Type.ATZ, Type.MATZ],
  showOpenClassE: false,
};

export const FULL_VFR_FILTER: AirspaceFilter = {
  classes: [Class.A, Class.B, Class.C, Class.D, Class.E],
  types: [...FREE_FLIGHT_FILTER.types, Type.GlidingSector],
  showOpenClassE: true,
};

function hasSameMembers<T>(a: readonly T[], b: readonly T[]): boolean {
  const setB = new Set(b);
  return new Set(a).size === setB.size && a.every((v) => setB.has(v));
}

function isSameFilter(a: AirspaceFilter, b: AirspaceFilter): boolean {
  return (
    a.showOpenClassE === b.showOpenClassE && hasSameMembers(a.classes, b.classes) && hasSameMembers(a.types, b.types)
  );
}

/**
 * Derives the active preset from the current filter state without storing a separate preset field.
 */
export function resolveAirspacePreset(filter: AirspaceFilter): AirspacePreset {
  if (isSameFilter(filter, FREE_FLIGHT_FILTER)) {
    return 'free-flight';
  }
  if (isSameFilter(filter, FULL_VFR_FILTER)) {
    return 'full-vfr';
  }
  return 'custom';
}

/**
 * Additional OpenAIP types included whenever their parent category type is visible.
 */
export const GROUPED_TYPES: Partial<Record<Type, readonly Type[]>> = {
  [Type.Restricted]: [Type.LowAltitudeOverflightRestriction, Type.ProtectedArea, Type.ADIZ],
  [Type.CTR]: [Type.MilitaryControlledTowerRegion],
  [Type.RMZ]: [Type.TIZ, Type.TIA],
};

/**
 * Expands `visibleTypes` with any grouped child types from {@link GROUPED_TYPES}.
 */
export function expandVisibleTypes(visibleTypes: readonly Type[]): Type[] {
  const expanded = new Set<Type>(visibleTypes);
  for (const type of visibleTypes) {
    const extra = GROUPED_TYPES[type];
    if (extra) {
      for (const t of extra) {
        expanded.add(t);
      }
    }
  }
  return [...expanded];
}

// Used by both 2D and 3D airspaces.
export function isAirspaceVisible(
  airspace: Pick<AirspaceTyped, 'icaoClass' | 'type' | 'openClassE'>,
  filter: AirspaceFilter,
): boolean {
  if (!filter.showOpenClassE && airspace.openClassE) {
    return false;
  }
  // Type.Other includes all types.
  if (
    filter.types.includes(Type.Other) ||
    filter.classes.includes(airspace.icaoClass) ||
    filter.types.includes(airspace.type)
  ) {
    return true;
  }
  for (const visibleType of filter.types) {
    if (GROUPED_TYPES[visibleType]?.includes(airspace.type)) {
      return true;
    }
  }
  return false;
}

/**
 * Builds the Mapbox v8 visibility filter expression matching {@link isAirspaceVisible}.
 */
export function buildAirspaceMapboxFilter({
  filter,
  icaoClassExpr = ['get', 'icaoClass'],
  typeExpr = ['get', 'type'],
  openClassEExpr = ['==', ['get', 'openClassE'], true],
}: {
  filter: AirspaceFilter;
  icaoClassExpr?: unknown;
  typeExpr?: unknown;
  openClassEExpr?: unknown;
}): unknown[] {
  let anyFilter: unknown[];
  if (filter.types.includes(Type.Other)) {
    // https://community.esri.com/t5/arcgis-javascript-maps-sdk-questions/bug-in-vectortilelayer-stlyling-mapbox-styles/m-p/1334083#M82365
    anyFilter = ['any', ['boolean', true]];
  } else {
    const clauses: unknown[] = [];
    for (const cl of filter.classes) {
      clauses.push(['==', icaoClassExpr, cl]);
    }
    for (const type of expandVisibleTypes(filter.types)) {
      clauses.push(['==', typeExpr, type]);
    }
    anyFilter = ['any', ...clauses];
  }
  return filter.showOpenClassE ? anyFilter : ['all', ['!', openClassEExpr], anyFilter];
}

// Pseudo type (legacy) that is now only use for the color.
export enum AirspaceColorCategory {
  Prohibited,
  Restricted,
  Danger,
  Other,
}

export const PROHIBITED_CLASSES: readonly Class[] = [Class.A, Class.B, Class.C, Class.D];
export const RESTRICTED_CLASSES: readonly Class[] = [Class.E, Class.F, Class.G];
export const PROHIBITED_TYPES: readonly Type[] = [
  Type.CTR,
  Type.TMA,
  Type.ATZ,
  Type.CTA,
  Type.Prohibited,
  Type.MilitaryControlledTowerRegion,
];
export const RESTRICTED_TYPES: readonly Type[] = [
  Type.RMZ,
  Type.TMZ,
  Type.GlidingSector,
  Type.Restricted,
  Type.LowAltitudeOverflightRestriction,
  Type.ProtectedArea,
  Type.ADIZ,
  Type.TIZ,
  Type.TIA,
  Type.MATZ,
];
export const DANGER_TYPES: readonly Type[] = [Type.Danger];

// Pseudo type is legacy and only used for the color of the airspace as of now.
// Used by both 2D and 3D airspaces.
export function getAirspaceColorCategory(airspace: Pick<AirspaceTyped, 'icaoClass' | 'type'>): AirspaceColorCategory {
  if (PROHIBITED_CLASSES.includes(airspace.icaoClass)) {
    return AirspaceColorCategory.Prohibited;
  }
  if (RESTRICTED_CLASSES.includes(airspace.icaoClass)) {
    return AirspaceColorCategory.Restricted;
  }
  if (PROHIBITED_TYPES.includes(airspace.type)) {
    return AirspaceColorCategory.Prohibited;
  }
  if (RESTRICTED_TYPES.includes(airspace.type)) {
    return AirspaceColorCategory.Restricted;
  }
  if (DANGER_TYPES.includes(airspace.type)) {
    return AirspaceColorCategory.Danger;
  }
  return AirspaceColorCategory.Other;
}

export const ASP_COLOR_PROHIBITED = '#bf4040';
export const ASP_COLOR_RESTRICTED = '#bfbf40';
export const ASP_COLOR_DANGER = '#bf8040';
export const ASP_COLOR_OTHER = '#808080';

export const ASP_CATEGORY_COLOR: Record<AirspaceColorCategory, string> = {
  [AirspaceColorCategory.Prohibited]: ASP_COLOR_PROHIBITED,
  [AirspaceColorCategory.Restricted]: ASP_COLOR_RESTRICTED,
  [AirspaceColorCategory.Danger]: ASP_COLOR_DANGER,
  [AirspaceColorCategory.Other]: ASP_COLOR_OTHER,
};

/** Bottom-to-top severity order so higher-severity zones (Prohibited) paint above lower-severity zones. */
export const AIRSPACE_DRAW_ORDER: readonly AirspaceColorCategory[] = [
  AirspaceColorCategory.Other,
  AirspaceColorCategory.Restricted,
  AirspaceColorCategory.Danger,
  AirspaceColorCategory.Prohibited,
];

// Returns the color of the airspace with the given opacity percentage (0-100).
export function getAirspaceColor(airspace: AirspaceTyped, opacityPercent: number): string {
  const alpha255 = Math.min(255, Math.max(0, Math.round((opacityPercent * 255) / 100)));
  const alphaHex = alpha255.toString(16).padStart(2, '0');
  return `${ASP_CATEGORY_COLOR[getAirspaceColorCategory(airspace)]}${alphaHex}`;
}
