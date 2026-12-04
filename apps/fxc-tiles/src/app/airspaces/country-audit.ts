import { Class, getClassName, getTypeName, Type } from '@flyxc/common';

import type { Airspace } from '../parser/parser';

/**
 * European (SERA) countries and overseas territories where elevated Class E (`floorM > 0`)
 * outside mandatory zones (`TMZ`, `RMZ`, `CTR`, `Restricted`, etc.) is VFR-open for free flight.
 */
export const SERA_COUNTRIES = new Set([
  // EU-27
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  // EFTA & UK
  'CH',
  'NO',
  'IS',
  'LI',
  'GB',
  // French / EU overseas territories
  'RE',
  'GP',
  'MQ',
  'GF',
  'YT',
  'NC',
  'PF',
]);

/**
 * Types that remain mandatory even when `icaoClass === Class.E` and `floorM > 0`.
 */
export const MANDATORY_CLASS_E_TYPES = new Set<Type>([
  Type.Prohibited,
  Type.Restricted,
  Type.Danger,
  Type.CTR,
  Type.TMZ,
  Type.RMZ,
  Type.ATZ,
  Type.MATZ,
  Type.TIZ,
  Type.TIA,
  Type.MilitaryControlledTowerRegion,
  Type.ProtectedArea,
  Type.LowAltitudeOverflightRestriction,
  Type.ADIZ,
]);

/**
 * Returns whether an airspace is VFR-open elevated Class E (hidden in the `Free flight` preset
 * when `showOpenClassE` is `false`, shown in `Full VFR`).
 */
export function isOpenClassE(airspace: Pick<Airspace, 'country' | 'icaoClass' | 'type' | 'floorM'>): boolean {
  if (airspace.icaoClass !== Class.E || airspace.floorM <= 0) {
    return false;
  }
  if (airspace.country === 'US' || airspace.country === 'JP' || SERA_COUNTRIES.has(airspace.country)) {
    return !MANDATORY_CLASS_E_TYPES.has(airspace.type);
  }
  return false;
}

/**
 * Reviewed OpenAIP country codes (130 countries in the 2026-12 snapshot).
 * Any new country appearing in OpenAIP fails the build-time audit until reviewed.
 */
export const KNOWN_OPENAIP_COUNTRIES = new Set([
  'AE',
  'AF',
  'AL',
  'AM',
  'AO',
  'AR',
  'AT',
  'AU',
  'AZ',
  'BA',
  'BE',
  'BF',
  'BG',
  'BH',
  'BJ',
  'BN',
  'BR',
  'BW',
  'BY',
  'CA',
  'CF',
  'CG',
  'CH',
  'CL',
  'CM',
  'CN',
  'CO',
  'CR',
  'CW',
  'CY',
  'CZ',
  'DE',
  'DJ',
  'DK',
  'DZ',
  'EE',
  'ES',
  'FI',
  'FK',
  'FO',
  'FR',
  'GA',
  'GB',
  'GE',
  'GL',
  'GQ',
  'GR',
  'GW',
  'GY',
  'HK',
  'HR',
  'HU',
  'ID',
  'IE',
  'IL',
  'IM',
  'IN',
  'IR',
  'IS',
  'IT',
  'JP',
  'KE',
  'KM',
  'KP',
  'KZ',
  'LA',
  'LK',
  'LT',
  'LU',
  'LV',
  'LY',
  'MA',
  'MD',
  'MG',
  'MK',
  'ML',
  'MM',
  'MN',
  'MR',
  'MT',
  'MU',
  'MV',
  'MW',
  'MX',
  'MY',
  'MZ',
  'NA',
  'NC',
  'NE',
  'NL',
  'NO',
  'NP',
  'NZ',
  'OM',
  'PF',
  'PG',
  'PH',
  'PK',
  'PL',
  'PR',
  'PT',
  'PY',
  'QA',
  'RE',
  'RO',
  'RS',
  'RU',
  'RW',
  'SA',
  'SC',
  'SE',
  'SI',
  'SK',
  'SN',
  'SO',
  'SS',
  'TD',
  'TG',
  'TH',
  'TJ',
  'TL',
  'TM',
  'TN',
  'TR',
  'US',
  'UY',
  'UZ',
  'VE',
  'VU',
  'ZA',
]);

/**
 * Reviewed countries that currently have `Class.E` airspaces in OpenAIP (after overrides).
 * Any already-known country newly introducing `Class.E` triggers a warning for free-flight review.
 */
export const KNOWN_CLASS_E_COUNTRIES = new Set([
  'AF',
  'AO',
  'AR',
  'AT',
  'AU',
  'BA',
  'BE',
  'BR',
  'CA',
  'CH',
  'CL',
  'CW',
  'CZ',
  'DE',
  'DK',
  'ES',
  'FR',
  'GB',
  'GL',
  'GR',
  'JP',
  'KE',
  'MK',
  'NL',
  'PK',
  'RE',
  'SI',
  'SS',
  'TL',
  'US',
  'UZ',
  'VE',
]);

export interface CountryAuditSummary {
  country: string;
  count: number;
  classECount: number;
  breakdown: string;
}

export interface DatasetAuditReport {
  newCountries: CountryAuditSummary[];
  newClassECountries: CountryAuditSummary[];
  hasUkraineOverlap: boolean;
}

function summarizeCountry(country: string, items: readonly Airspace[]): CountryAuditSummary {
  const counts = new Map<string, number>();
  let classECount = 0;
  for (const a of items) {
    if (a.icaoClass === Class.E) {
      classECount++;
    }
    const cls = getClassName(a.icaoClass) || 'SUA';
    const typ = getTypeName(a.type) || 'Other';
    const key = `${cls}/${typ}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const breakdown = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k, v]) => `${k}:${v}`)
    .join(', ');
  return { country, count: items.length, classECount, breakdown };
}

/**
 * Audits an OpenAIP dataset against {@link KNOWN_OPENAIP_COUNTRIES} and {@link KNOWN_CLASS_E_COUNTRIES}.
 */
export function auditOpenAipDataset(
  airspaces: readonly Airspace[],
  { hasLocalUkraine }: { hasLocalUkraine: boolean },
): DatasetAuditReport {
  const byCountry = new Map<string, Airspace[]>();
  for (const a of airspaces) {
    const c = a.country || '??';
    let list = byCountry.get(c);
    if (!list) {
      list = [];
      byCountry.set(c, list);
    }
    list.push(a);
  }

  const newCountries: CountryAuditSummary[] = [];
  const newClassECountries: CountryAuditSummary[] = [];

  for (const [country, items] of [...byCountry.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const summary = summarizeCountry(country, items);
    if (!KNOWN_OPENAIP_COUNTRIES.has(country)) {
      newCountries.push(summary);
    } else if (summary.classECount > 0 && !KNOWN_CLASS_E_COUNTRIES.has(country)) {
      newClassECountries.push(summary);
    }
  }

  return {
    newCountries,
    newClassECountries,
    hasUkraineOverlap: hasLocalUkraine && byCountry.has('UA'),
  };
}
