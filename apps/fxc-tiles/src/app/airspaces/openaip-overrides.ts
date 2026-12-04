import { Class, Type } from '@flyxc/common';

import type { Airspace } from '../parser/parser';

export interface OpenAipOverrideRule {
  id: string;
  description: string;
  apply: (airspace: Airspace) => Airspace | null;
}

export interface OpenAipOverrideResult {
  airspaces: Airspace[];
  counts: Map<string, number>;
  unusedRules: string[];
}

/**
 * Self-contained temporary overrides for upstream OpenAIP data classification issues.
 *
 * Each rule matches ONLY the buggy upstream state, so when OpenAIP fixes an issue upstream,
 * the rule automatically becomes a no-op and appears in `unusedRules` to signal safe removal.
 *
 * Issue report: https://docs.google.com/document/d/1RgDUzJSqegRMxLOpQ-dywaWugVDz5mg74OPajsT-sDA/edit
 */
export const OPENAIP_OVERRIDES: readonly OpenAipOverrideRule[] = [
  // AU Area VHF / FIA frequency sectors are uncontrolled Class G radio boundaries, not Class E.
  // Docs:
  // - https://www.airservicesaustralia.com/about-us/our-services/how-air-traffic-control-works/how-airspace-is-managed/
  // - https://www.casa.gov.au/sites/default/files/2021-05/radio-procedures-in-non-controlled-airspace.pdf
  {
    id: 'au-vhf-fis-sectors',
    description: 'AU VHF/FIA frequency sectors (CENTRE/EFREQUENCY) mis-tagged as Class E Other -> Class G FISSector',
    apply: (a) =>
      a.country === 'AU' && a.icaoClass === Class.E && a.type === Type.Other && /\b(CENTRE|EFREQUENCY)\b/i.test(a.name)
        ? { ...a, icaoClass: Class.G, type: Type.FISSector }
        : a,
  },
  // AU uncontrolled rural strips (UNCR) have no ICAO ATZ and CTAF vicinity procedures only apply in Class G.
  // Docs:
  // - https://www.airservicesaustralia.com/wp-content/uploads/CTAF-Safety-Net.pdf
  // - https://www.casa.gov.au/sites/default/files/2021-05/radio-procedures-in-non-controlled-airspace.pdf
  {
    id: 'au-uncr-atz',
    description: 'AU uncontrolled UNCR strips mis-tagged as Type.ATZ (FL999) -> drop',
    apply: (a) => (a.country === 'AU' && a.type === Type.ATZ && /\bUNCR\b/i.test(a.name) ? null : a),
  },
  // AU certified CTAF aerodromes (CERT) are published with FL999; clamp to 5000ft MSL to avoid 30km 3D columns.
  // Docs:
  // - https://www.airservicesaustralia.com/wp-content/uploads/CTAF-Safety-Net.pdf
  // - https://www.casa.gov.au/sites/default/files/2021-05/radio-procedures-in-non-controlled-airspace.pdf
  {
    id: 'au-cert-rmz-fl999',
    description: 'AU certified CERT CTAF RMZ with FL999 ceiling -> clamp to 5000ft MSL (1524m)',
    apply: (a) =>
      a.country === 'AU' && a.type === Type.RMZ && /\bCERT\b/i.test(a.name) && a.topM > 10000
        ? { ...a, topM: 1524, topLabel: '5000ft MSL', topRefGnd: false }
        : a,
  },
  // NZ Mandatory Broadcast Zones (MBZ) exist inside uncontrolled Class G airspace under CAR Part 71 (not Class A).
  // Docs:
  // - https://www.aviation.govt.nz/assets/rules/consolidations/Part_071_Consolidation.pdf
  // - https://www.aviation.govt.nz/assets/publications/gaps/caa-gap-new-zealand-airspace.pdf
  {
    id: 'nz-mbz-class-a',
    description: 'NZ Mandatory Broadcast Zones (MBZ) mis-tagged as Class A Other -> Class G RMZ',
    apply: (a) =>
      a.country === 'NZ' && a.icaoClass === Class.A && a.type === Type.Other && /\bMBZ\b/.test(a.name)
        ? { ...a, icaoClass: Class.G, type: Type.RMZ }
        : a,
  },
  // NZ Common Frequency Zones (CFZ) exist inside uncontrolled Class G airspace under CAR Part 71 (NZ has no Class B).
  // Docs:
  // - https://www.aviation.govt.nz/assets/rules/consolidations/Part_071_Consolidation.pdf
  // - https://www.aviation.govt.nz/assets/publications/gaps/caa-gap-new-zealand-airspace.pdf
  {
    id: 'nz-cfz-class-b',
    description: 'NZ Common Frequency Zones (CFZ) mis-tagged as Class B Other -> Class G Other',
    apply: (a) =>
      a.country === 'NZ' && a.icaoClass === Class.B && a.type === Type.Other && /\bCFZ\b/.test(a.name)
        ? { ...a, icaoClass: Class.G, type: Type.Other }
        : a,
  },
  // BR SBR/SBD/SBP are Restricted/Danger/Prohibited areas (AIP Brazil ENR 5.1), not Class F Other.
  // Docs:
  // - https://aisweb.decea.mil.br/eaip
  {
    id: 'br-class-f-sua',
    description: 'BR SBR/SBD/SBP restricted/danger/prohibited areas mis-tagged as Class F Other -> SUA + R/D/P',
    apply: (a) => {
      if (a.country !== 'BR' || a.icaoClass !== Class.F || a.type !== Type.Other) {
        return a;
      }
      if (/^SBR/.test(a.name)) {
        return { ...a, icaoClass: Class.SUA, type: Type.Restricted };
      }
      if (/^SBD/.test(a.name)) {
        return { ...a, icaoClass: Class.SUA, type: Type.Danger };
      }
      if (/^SBP/.test(a.name)) {
        return { ...a, icaoClass: Class.SUA, type: Type.Prohibited };
      }
      return a;
    },
  },
  {
    id: 'de-rmz-class-g-other',
    description: 'DE RMZ sectors mis-tagged as Class G Other -> Type.RMZ',
    apply: (a) =>
      a.country === 'DE' && a.icaoClass === Class.G && a.type === Type.Other && /^RMZ\b/i.test(a.name)
        ? { ...a, type: Type.RMZ }
        : a,
  },
  // Per ICAO Annex 11, an FIR is an administrative flight-information boundary, not a physical airspace.
  // Docs:
  // - https://www.icao.int/aeronautical-geospatial-data-services
  {
    id: 'other-fir',
    description: 'FIRs mis-tagged as Type.Other (e.g. COLOMBO FIR, MAURITIUS FIR) -> SUA FIR',
    apply: (a) =>
      a.type === Type.Other && /\bFIR\b/.test(a.name) && !/\b(CAE|CTA)\b/i.test(a.name)
        ? { ...a, icaoClass: Class.SUA, type: Type.FIR }
        : a,
  },
];

/**
 * Applies all {@link OPENAIP_OVERRIDES} to `airspaces` and tracks match counts per rule.
 */
export function applyOpenAipOverrides(airspaces: readonly Airspace[]): OpenAipOverrideResult {
  const counts = new Map<string, number>(OPENAIP_OVERRIDES.map((r) => [r.id, 0]));
  const result: Airspace[] = [];

  for (const original of airspaces) {
    let current: Airspace | null = original;
    for (const rule of OPENAIP_OVERRIDES) {
      if (!current) {
        break;
      }
      const next = rule.apply(current);
      if (next !== current) {
        counts.set(rule.id, (counts.get(rule.id) ?? 0) + 1);
      }
      current = next;
    }
    if (current) {
      result.push(current);
    }
  }

  const unusedRules = [...counts.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  return { airspaces: result, counts, unusedRules };
}
