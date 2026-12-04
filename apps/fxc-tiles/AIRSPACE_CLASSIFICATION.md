# Airspace Classification & Filtering Rules

This document describes how FlyXC classifies, normalizes, and filters airspaces across tile generation (`apps/fxc-tiles`), shared filtering (`libs/common`), track analysis (`apps/run`), and the client UI (`apps/fxc-front`).

---

## 1. Presets & Evaluation Order

FlyXC uses a single source of truth for filtering: `(classes, types, showOpenClassE)`. Presets (`Free flight`, `Full VFR`, `Custom`) are **purely derived** via `resolveAirspacePreset(...)` in [libs/common/src/lib/airspaces.ts](../../libs/common/src/lib/airspaces.ts).

| Preset                        | Classes         | Types                                                                    | `showOpenClassE` |
| :---------------------------- | :-------------- | :----------------------------------------------------------------------- | :--------------: |
| **`Free flight`** _(default)_ | `A, B, C, D, E` | `Prohibited, Restricted, Danger, CTR, TMA, TMZ, RMZ, ATZ, MATZ`          |     `false`      |
| **`Full VFR`**                | `A, B, C, D, E` | `Prohibited, Restricted, Danger, CTR, TMA, TMZ, RMZ, ATZ, MATZ, Gliding` |      `true`      |

### Precedence in `isAirspaceVisible` & `buildAirspaceMapboxFilter`

1. **`openClassE` gate runs first**: if `!showOpenClassE && openClassE`, the airspace is hidden immediately — even if `Class.E` or `Type.TMA` is enabled (e.g., French Class E TMAs and US Class E5).
2. **`Classes` / `Types` union**: otherwise, the airspace is visible if `visibleTypes` contains `Type.Other`, `visibleClasses` contains `icaoClass`, or `visibleTypes` (expanded via `GROUPED_TYPES`) contains `type`.

### Grouped Type Equivalences (`GROUPED_TYPES`)

- **`Restricted`** also matches `LowAltitudeOverflightRestriction`, `ProtectedArea` (US `NSA` wildlife/park areas), and `ADIZ` (SUA air defense identification zones).
- **`CTR`** also matches `MilitaryControlledTowerRegion` (`MCTR` in `HU`, `LV`).
- **`RMZ`** also matches `TIZ` and `TIA` (Nordic AFIS mandatory radio zones in `NO`, `SE`, `GL`).

---

## 2. Build-Time Drops (`create-geojson.ts`)

During tile generation (`createFilter`), the following features are dropped from both 2D and 3D tiles:

- **`ILS`** paths (`/\bILS\b/` in name).
- **Administrative / flight-information regions (`DROP_TYPES`)**: `Type.FIR`, `Type.UIR`, `Type.ACC`, `Type.FISSector` (continent/ocean-scale polygons that carry no physical entry restriction). `Type.ADIZ` is intentionally kept.
- **High-altitude airspaces**: `floorM > 6000` (`MAX_FLOOR_METER`).

Note: `apps/run` records airspaces from the generated 2D tiles (inheriting these drops and `openaip-overrides.ts` normalizations) and stores `icaoClass`, `type`, `activity`, and `flags`.

---

## 3. `openClassE: true` Tagging Rules & Rationale

`isOpenClassE` in [country-audit.ts](src/app/airspaces/country-audit.ts) tags elevated (`floorM > 0`) Class E airspaces that are VFR-open without clearance, radio, or transponder for free-flight pilots:

- **US (`US`, `floorM > 0`)**: US `E5` (`700ft` / `1200ft` transitions) and `E6` are open to Part 103 free flight; surface Class E (`E2`/`E3`/`E4`, `floorM === 0`) remains `openClassE: false` as mandatory under FAR §103.17.
- **Japan (`JP`, `floorM > 0`)**: Japanese elevated `ACA` Class E zones (`floorM > 0`).
- **Europe / SERA (`SERA_COUNTRIES`, `floorM > 0`, excluding `MANDATORY_CLASS_E_TYPES`)**: EU-27 + `CH, NO, IS, LI, GB` + EU/French overseas territories (`RE, GP, MQ, GF, YT, NC, PF`). Under SERA, elevated Class E is open to VFR/free flight without clearance, whereas `MANDATORY_CLASS_E_TYPES` (`TMZ`, `RMZ`, `CTR`, `Restricted`, `Danger`, `Prohibited`, `ATZ`, `MATZ`, `TIZ`, `TIA`, `MCTR`, `ProtectedArea`, `LowAltitudeOverflightRestriction`, and `ADIZ`) remain `openClassE: false` (across US, JP, and SERA).
  - **Chambéry TMAs (`TMA CHAMBERY 1/2/3`)**: temporal overrides in [airspace-overrides.ts](../../libs/common/src/lib/airspace-overrides.ts) dynamically set `openClassE: true` when Class E and `openClassE: false` when upgraded to Class D on winter weekends.
- **Canada (`CA`) & Australia (`AU`)**: intentionally NOT tagged `openClassE: true`. Under CAR 602.29, Canadian Class E requires a HAGAR rating + medical for PG/HG; Australian `CTA E1/E2` terminal steps are mandatory controlled airspace.

> **Track chart backward compatibility**: `apps/run` encodes `openClassE` into `Flags.OpenClassE` (`1 << 6`) on track `protos.Airspaces`. Older persisted tracks processed before `Flags.OpenClassE` have bit 6 as `0` and gracefully continue showing Class E on the altitude chart until reprocessed.

---

## 4. Temporary OpenAIP Upstream Overrides (`openaip-overrides.ts`)

Upstream OpenAIP classification bugs are isolated in [openaip-overrides.ts](src/app/airspaces/openaip-overrides.ts):

1. `au-vhf-fis-sectors`: AU `CENTRE` / `EFREQUENCY` sectors tagged `(Class E, Other)` → `(Class G, FISSector)` (dropped by `DROP_TYPES`).
2. `au-uncr-atz`: AU uncontrolled `UNCR` strips tagged `Type.ATZ` (`FL 999`) → dropped.
3. `au-cert-rmz-fl999`: AU `CERT` CTAF `Type.RMZ` with `topM > 10000` (`FL 999`) → clamped to `1524m` (`5000ft MSL`).
4. `nz-mbz-class-a`: NZ `MBZ` tagged `(Class A, Other)` → `(Class G, RMZ)`.
5. `nz-cfz-class-b`: NZ `CFZ` tagged `(Class B, Other)` → `(Class G, Other)`.
6. `br-class-f-sua`: BR `SBR`/`SBD`/`SBP` tagged `(Class F, Other)` → `(SUA, Restricted/Danger/Prohibited)`.
7. `de-rmz-class-g-other`: DE `RMZ ...` tagged `(Class G, Other)` → `(Class G, RMZ)`.
8. `other-fir`: `FIR`s tagged `Type.Other` (excluding `CAE`/`CTA`) → `(SUA, FIR)` (dropped by `DROP_TYPES`).

Each rule matches **only** the buggy upstream state. When a rule matches `0` features during `create-geojson.js`, a warning is logged so it can be removed cleanly.

---

## 5. Build-Time Country & Dataset Audit (`country-audit.ts`)

`create-geojson.ts` audits the parsed OpenAIP dataset against `KNOWN_OPENAIP_COUNTRIES` (`130` reviewed countries) and `KNOWN_CLASS_E_COUNTRIES` (`32` countries):

- **New country**: exits non-zero with a per-country breakdown so free-flight/SERA rules can be reviewed before adding the country code to `KNOWN_OPENAIP_COUNTRIES`.
- **New `Class.E` in an existing country**: prints a warning so VFR/free-flight rules can be checked.
- **Ukraine overlap**: warns if OpenAIP introduces `UA` coverage while `UKRAINE (UK).txt` is still present.
