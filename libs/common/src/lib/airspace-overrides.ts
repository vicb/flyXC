import { TZDate } from '@date-fns/tz';
import { addDays, isAfter, isBefore, isFriday, isMonday, isWeekend, nextFriday, nextMonday } from 'date-fns';

import { type AirspaceTyped, Class, Type } from './airspaces';

/**
 * Maximum reserved integer ID for airspaces with date/schedule overrides (1..99).
 * Standard airspaces without overrides start at 100 (`RESERVED_AIRSPACE_ID_MAX + 1`).
 */
export const RESERVED_AIRSPACE_ID_MAX = 99;

/**
 * Canonical state of an airspace with date/schedule overrides.
 * Every state specifies `icaoClass` and `type` so `matchAirspaceOverride` can match
 * regardless of which state OpenAIP emitted at tile-build time.
 */
export type AirspaceOverrideState = Partial<
  Pick<AirspaceTyped, 'floorM' | 'floorLabel' | 'topM' | 'topLabel' | 'topRefGnd' | 'name' | 'openClassE'>
> &
  Pick<AirspaceTyped, 'icaoClass' | 'type'>;

/**
 * Declarative temporal override specification for an airspace.
 */
export interface AirspaceOverrideSpec {
  id: number;
  name: string;
  states: readonly AirspaceOverrideState[];
  resolve: (tzDate: TZDate) => AirspaceOverrideState;
}

/**
 * Builds an {@link AirspaceOverrideSpec} from a keyed map of canonical states so `resolve`
 * can pick from named states while guaranteeing every resolved state is registered in `states`.
 */
function defineOverride<S extends Record<string, AirspaceOverrideState>>(def: {
  id: number;
  name: string;
  states: S;
  resolve: (tzDate: TZDate, states: S) => AirspaceOverrideState;
}): AirspaceOverrideSpec {
  return {
    id: def.id,
    name: def.name,
    states: Object.values(def.states),
    resolve: (tzDate) => def.resolve(tzDate, def.states),
  };
}

/** Creates a `Type.TMA` override state with metric floor/ceiling bounds and labels. */
function tma(icaoClass: Class, floorM: number, topM: number): AirspaceOverrideState {
  return { icaoClass, type: Type.TMA, floorM, floorLabel: `${floorM}m`, topM, topLabel: `${topM}m` };
}

/** Creates an inactive (`Type.Other`, `Class.SUA`) state with the `- INACTIVE` name suffix. */
function inactive(name: string): AirspaceOverrideState {
  return { icaoClass: Class.SUA, type: Type.Other, name: `${name} - INACTIVE` };
}

/** Creates a restricted-area override spec that switches between `Restricted` and `Other` (`- INACTIVE`). */
function montBlancSpec(
  id: number,
  name: string,
  isActive: (tzDate: TZDate, month: number) => boolean,
): AirspaceOverrideSpec {
  return defineOverride({
    id,
    name,
    states: {
      active: { icaoClass: Class.SUA, type: Type.Restricted },
      inactive: inactive(name),
    },
    resolve: (tzDate, s) => (isActive(tzDate, tzDate.getMonth() + 1) ? s.active : s.inactive),
  });
}

/** Creates a Chambéry TMA override spec that upgrades Class E to Class D during winter weekends. */
function chamberyTmaSpec(id: number, name: string): AirspaceOverrideSpec {
  return defineOverride({
    id,
    name,
    states: {
      classE: { icaoClass: Class.E, type: Type.TMA, openClassE: true },
      classD: { icaoClass: Class.D, type: Type.TMA, openClassE: false },
    },
    resolve: (tzDate, s) => (isChamberyWinterWeekend(tzDate) ? s.classD : s.classE),
  });
}

export const AIRSPACE_OVERRIDES: readonly AirspaceOverrideSpec[] = [
  // Inactive from July to Oct
  // https://www.ecrins-parcnational.fr/les-survols-non-motorises
  defineOverride({
    id: 1,
    name: 'PARC/RESERVE ECRINS',
    states: {
      active: { icaoClass: Class.SUA, type: Type.LowAltitudeOverflightRestriction },
      inactive: inactive('PARC/RESERVE ECRINS'),
    },
    resolve: (tzDate, s) => {
      const month = tzDate.getMonth() + 1;
      return month >= 7 && month <= 10 ? s.inactive : s.active;
    },
  }),

  // See https://www.freedom-parapente.fr/site/puy-de-dome
  defineOverride({
    id: 2,
    name: 'TMA CLERMONT 2.1 (VOL LIBRE)',
    states: {
      raw: tma(Class.D, 1676, 1981),
      winter: tma(Class.G, 1676, 1680),
      summer: tma(Class.G, 1676, 1980),
    },
    resolve: (tzDate, s) => (isClermontLowerPeriod(tzDate) ? s.winter : s.summer),
  }),
  defineOverride({
    id: 3,
    name: 'TMA CLERMONT 2.2 CHAMPEIX',
    states: {
      winter: tma(Class.D, 1676, 3353),
      summer: tma(Class.D, 1980, 3353),
    },
    resolve: (tzDate, s) => (isClermontLowerPeriod(tzDate) ? s.winter : s.summer),
  }),
  defineOverride({
    id: 4,
    name: 'TMA CLERMONT 2.3 ORCINES',
    states: {
      winter: tma(Class.D, 1676, 2591),
      weekday: tma(Class.D, 1980, 2591),
      weekend: tma(Class.G, 1676, 2591),
    },
    resolve: (tzDate, s) => (isClermontLowerPeriod(tzDate) ? s.winter : isWeekend(tzDate) ? s.weekend : s.weekday),
  }),
  defineOverride({
    id: 5,
    name: 'TMA CLERMONT 4.1 JOB',
    states: {
      inactive: tma(Class.D, 2591, 2896),
      weekend: tma(Class.G, 2591, 2896),
    },
    resolve: (tzDate, s) => (!isClermontLowerPeriod(tzDate) && isWeekend(tzDate) ? s.weekend : s.inactive),
  }),
  defineOverride({
    id: 6,
    name: 'TMA CLERMONT 5.1 PUY DE DOME',
    states: {
      winter: tma(Class.D, 2591, 3505),
      summer: tma(Class.G, 2591, 3505),
    },
    resolve: (tzDate, s) => (isClermontLowerPeriod(tzDate) ? s.winter : s.summer),
  }),

  // Mont Blanc restricted areas (AIP ENR 5.1)
  // - 30A: inactive in July and August (replaced by 30B)
  // - 30B: active in July and August
  // - 30C: active June 1 to October 15
  montBlancSpec(7, 'LF-R30A MONT BLANC', (_tzDate, month) => month !== 7 && month !== 8),
  montBlancSpec(8, 'LF-R30B MONT BLANC (JULY+AUG)', (_tzDate, month) => month === 7 || month === 8),
  montBlancSpec(
    9,
    'LF-R30C MONT BLANC (JUNE - 15 OCT)',
    (tzDate, month) => (month >= 6 && month <= 9) || (month === 10 && tzDate.getDate() <= 15),
  ),

  // Class E:
  // - 2nd Monday of April to 2nd Friday of December
  // - outside the above period: Monday 11:00UTC to Thursday 23:59UTC
  chamberyTmaSpec(10, 'TMA CHAMBERY 1'),
  chamberyTmaSpec(11, 'TMA CHAMBERY 2'),
  chamberyTmaSpec(12, 'TMA CHAMBERY 3'),

  // Disabled:
  // - 2nd Monday of April to 2nd Friday of December
  // - outside the above period: Monday 11:00UTC to Thursday 23:59UTC
  defineOverride({
    id: 13,
    name: 'CTR CHAMBERY 2 (ACTIVE MID DEC -> MID APRIL)',
    states: {
      active: { icaoClass: Class.D, type: Type.CTR, topM: 1067, topLabel: '1067m', topRefGnd: true },
      inactive: inactive('CTR CHAMBERY 2 (ACTIVE MID DEC -> MID APRIL)'),
    },
    resolve: (tzDate, s) => (isChamberyWinterWeekend(tzDate) ? s.active : s.inactive),
  }),
];

const OVERRIDE_BY_ID = new Map(AIRSPACE_OVERRIDES.map((s) => [s.id, s]));

/**
 * Mapping between reserved airspace IDs and canonical override names.
 * Allows 3D vector tile features (which strip string names) to match override rules by ID.
 *
 * @see RESERVED_AIRSPACE_ID_MAX
 */
export const AIRSPACE_OVERRIDE_ID_TO_NAME: Record<number, string> = Object.fromEntries(
  AIRSPACE_OVERRIDES.map((s) => [s.id, s.name]),
);

/**
 * Matches an airspace against {@link AIRSPACE_OVERRIDES} by exact `name` and any canonical `(icaoClass, type)` state.
 */
export function matchAirspaceOverride(airspace: {
  name: string;
  icaoClass: Class;
  type: Type;
}): AirspaceOverrideSpec | undefined {
  return AIRSPACE_OVERRIDES.find(
    (spec) =>
      spec.name === airspace.name &&
      spec.states.some((s) => s.icaoClass === airspace.icaoClass && s.type === airspace.type),
  );
}

/**
 * Returns the date-resolved overrides for all overridable airspaces.
 */
export function getAirspaceOverrides(date: Date): Map<number, AirspaceOverrideState> {
  const tzDate = new TZDate(date, 'Europe/Paris');
  const overrides = new Map<number, AirspaceOverrideState>();
  for (const spec of AIRSPACE_OVERRIDES) {
    overrides.set(spec.id, spec.resolve(tzDate));
  }
  return overrides;
}

/**
 * Applies any date-specific overrides to an airspace.
 */
export function applyOverrides(airspace: AirspaceTyped, date: Date): AirspaceTyped {
  const spec = OVERRIDE_BY_ID.get(airspace.id);
  if (!spec) {
    return airspace;
  }
  return { ...airspace, ...spec.resolve(new TZDate(date, 'Europe/Paris')) };
}

/**
 * Returns whether `tzDate` falls in the winter period (before March 15 or after October 15
 * in `Europe/Paris`), when Clermont free-flight TMAs have a lower ceiling.
 */
function isClermontLowerPeriod(tzDate: TZDate): boolean {
  const year = tzDate.getFullYear();
  const start = new TZDate(`${year}-03-15`, 'Europe/Paris');
  const end = new TZDate(`${year}-10-15`, 'Europe/Paris');
  return isBefore(tzDate, start) || isAfter(tzDate, end);
}

/**
 * Returns whether `tzDate` falls in the Chambéry winter weekend activation window
 * (before the 2nd Monday of April or after the 2nd Friday of December, from Friday
 * through Monday 10:59 UTC), when Chambéry TMAs become Class D and CTR 2 is active.
 */
function isChamberyWinterWeekend(tzDate: TZDate): boolean {
  const year = tzDate.getFullYear();
  // 2nd Monday of April
  const start = addDays(nextMonday(new TZDate(`${year}-04-01`, 'Europe/Paris')), 7);
  // 2nd Friday of December
  const end = addDays(nextFriday(new TZDate(`${year}-12-01`, 'Europe/Paris')), 7);

  return (
    (isBefore(tzDate, start) || isAfter(tzDate, end)) &&
    (isFriday(tzDate) || isWeekend(tzDate) || (isMonday(tzDate) && tzDate.getUTCHours() < 11))
  );
}

/**
 * Returns the effective date for evaluating airspace temporal overrides:
 * the track timestamp when a track is loaded, or the current wall-clock date otherwise.
 */
export function getEffectiveAirspaceDate(hasTrack: boolean, timeSec: number): Date {
  return hasTrack && Number.isFinite(timeSec) ? new Date(timeSec * 1000) : new Date();
}

/**
 * Returns the UTC hour bucket for {@link getEffectiveAirspaceDate} so renderers
 * only rebuild across hourly override boundaries (e.g. Chambéry 11:00 UTC).
 */
export function getEffectiveAirspaceHour(hasTrack: boolean, timeSec: number): number {
  return Math.floor(getEffectiveAirspaceDate(hasTrack, timeSec).getTime() / 3_600_000);
}
