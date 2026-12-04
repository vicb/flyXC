/**
 * Converts raw airspace source datasets into standardized GeoJSON files for vector tile generation.
 *
 * Source formats processed:
 * - OpenAIP JSON pages (`assets/openaip/openaip-*.json`)
 * - OpenAir text format (e.g. `UKRAINE (UK).txt`)
 *
 * Pipeline responsibilities:
 * 1. Upstream Overrides: Applies self-contained OpenAIP classification fixes (`openaip-overrides.ts`) and warns on unused rules.
 * 2. Normalization & Tagging: Normalizes Ukraine OpenAir types and tags VFR-open elevated Class E (`openClassE: true`).
 * 3. Filter: Drops administrative/radio regions (FIR/UIR/ACC/FISSector), airspaces with floor > 6000m, or unwanted patterns (e.g. ILS paths).
 * 4. Country & Dataset Audit: Verifies OpenAIP countries against the reviewed baseline (`country-audit.ts`).
 * 5. ID Assignment: Generates sequential 1-based integer feature IDs (reserving `1..RESERVED_AIRSPACE_ID_MAX` for overrides).
 * 6. Ramer-Douglas-Peucker (RDP) Simplification:
 *    - Raw airspace curves (such as circular CTRs/TMAs) frequently contain thousands of densely sampled
 *      vertices (e.g., 6,000+ vertices per boundary) that produce moiré/shimmering visual artifacts
 *      and high GPU/CPU overhead in 3D SceneViews, as well as bloating 2D vector tile sizes.
 *    - Applies metric RDP simplification (`simplifyCoords`, default 15m tolerance) with equirectangular
 *      latitude correction, reducing vertex counts by ~90% while preserving boundary fidelity, ring
 *      closure, and GeoJSON linear ring validity (minimum 4 coordinates).
 *    - Simplification can be adjusted via `-t, --tolerance <meters>` or disabled with `-t 0`.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AIRSPACE_OVERRIDES,
  matchAirspaceOverride,
  RESERVED_AIRSPACE_ID_MAX,
  simplifyCoords,
  Type,
} from '@flyxc/common';
import { program } from 'commander';
import GeoJSON from 'geojson';

import * as oaip from '../parser/openaip';
import * as oair from '../parser/openair';
import type { Airspace } from '../parser/parser';
import { getAppFolderFromDist } from '../util';
import { auditOpenAipDataset, isOpenClassE } from './country-audit';
import { applyOpenAipOverrides, OPENAIP_OVERRIDES } from './openaip-overrides';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Filter out airspaces above:
const MAX_FLOOR_METER = 6000;
const ILS_REGEX = /\bILS\b/;
// Administrative / flight-information regions (not physical restricted airspace).
const DROP_TYPES = new Set<Type>([Type.FIR, Type.UIR, Type.ACC, Type.FISSector]);
const UA_TYPE_OVERRIDES: readonly [name: string, regex: RegExp, type: Type][] = [
  ['CTR', /\bCTR\b/, Type.CTR],
  ['TMA', /\bTMA\b/, Type.TMA],
  ['TRA', /\bTRA\b/, Type.TRA],
  ['TSA', /\bTSA\b/, Type.TSA],
  ['FIR', /\bFIR\b/, Type.FIR],
  ['CTA', /\bCTA\b/, Type.CTA],
];

const defaultInputFolder = resolve(join(getAppFolderFromDist(__dirname), 'assets'));
const defaultOutputFolder = resolve(join(getAppFolderFromDist(__dirname), 'assets/geojson'));

program
  .option('-i, --input <folder>', 'input folder', defaultInputFolder)
  .option('-o, --output <folder>', 'output folder', defaultOutputFolder)
  .option('-t, --tolerance <meters>', 'simplification tolerance in meters (0 to disable)', '15')
  .parse();

const inputFolder = program.opts().input;
const outputFolder = program.opts().output;
const toleranceM = Number(program.opts().tolerance) || 0;

mkdirSync(outputFolder, { recursive: true });
cleanOutputDir(outputFolder);

const processLogs = new Map<string, number>();
const filterLogs = new Map<string, number>();
const filterFn = createFilter(filterLogs);
const processFn = createProcess(processLogs);

let nextId = RESERVED_AIRSPACE_ID_MAX + 1;
let totalOrigVertices = 0;
let totalSimpVertices = 0;
const overrideMatchCounts = new Map<number, number>();

function saveGeoJson(airspaces: Airspace[], outFile: string) {
  if (airspaces.length === 0) {
    return;
  }
  for (const a of airspaces) {
    const override = matchAirspaceOverride(a);
    if (override) {
      a.id = override.id;
      incMapKey(overrideMatchCounts, override.id);
    } else {
      a.id = nextId++;
    }
    if (toleranceM > 0) {
      a.polygon = a.polygon.map((ring) => {
        totalOrigVertices += ring.length;
        const simplified = simplifyCoords(ring, toleranceM);
        totalSimpVertices += simplified.length;
        return simplified;
      });
    }
  }
  const geojsonObj = GeoJSON.parse(airspaces, { Polygon: 'polygon' });
  for (const feature of geojsonObj.features) {
    feature.id = feature.properties.id;
    delete feature.properties.id;
  }
  writeFileSync(outFile, JSON.stringify(geojsonObj));
}

let totalAirspaces = 0;

// OpenAip — read and convert each page from the openaip/ subdirectory into GeoJSON.
console.log('# Open AIP airspaces');
const openaipDir = join(inputFolder, 'openaip');
const uaPath = join(inputFolder, 'UKRAINE (UK).txt');
const hasLocalUkraine = existsSync(uaPath);
if (existsSync(openaipDir)) {
  const openaipFiles = readdirSync(openaipDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  let openaipImported = 0;
  let openaipOutput = 0;
  const totalOverrideCounts = new Map<string, number>(OPENAIP_OVERRIDES.map((r) => [r.id, 0]));
  const allOpenAipProcessed: Airspace[] = [];

  for (const file of openaipFiles) {
    const content = readFileSync(join(openaipDir, file), 'utf-8');
    const parsed = oaip.parseAll(JSON.parse(content));
    openaipImported += parsed.length;

    const { airspaces: normalized, counts } = applyOpenAipOverrides(parsed);
    for (const [id, count] of counts) {
      totalOverrideCounts.set(id, (totalOverrideCounts.get(id) ?? 0) + count);
    }

    const processed = normalized.map(processFn).filter(filterFn);
    allOpenAipProcessed.push(...processed);
    openaipOutput += processed.length;

    const outFile = join(outputFolder, file.replace(/\.json$/, '.geojson'));
    saveGeoJson(processed, outFile);
  }

  console.log(`${openaipImported} airspaces imported`);
  printLogs('Overrides:', totalOverrideCounts);
  printLogs('Processed:', processLogs);
  printLogs('Filtered:', filterLogs);
  console.log(`-> ${openaipOutput} airspaces written across ${openaipFiles.length} files`);
  totalAirspaces += openaipOutput;

  const unusedRules = [...totalOverrideCounts.entries()].filter(([, c]) => c === 0).map(([id]) => id);
  if (unusedRules.length > 0) {
    console.warn(
      `\nWarning: The following OpenAIP overrides matched 0 features (OpenAIP may have fixed them upstream and they can be removed from openaip-overrides.ts):\n  - ${unusedRules.join('\n  - ')}`,
    );
  }

  const audit = auditOpenAipDataset(allOpenAipProcessed, { hasLocalUkraine });
  if (audit.hasUkraineOverlap) {
    console.warn(
      '\nWarning: OpenAIP now contains Ukraine (UA) airspaces while local UKRAINE (UK).txt is still present; consider retiring UKRAINE (UK).txt.',
    );
  }
  if (audit.newClassECountries.length > 0) {
    const details = audit.newClassECountries
      .map((s) => `  - ${s.country}: ${s.classECount} Class E (${s.breakdown})`)
      .join('\n');
    console.warn(`\nWarning: Existing OpenAIP countries newly introduced Class E airspaces:\n${details}`);
  }
  if (audit.newCountries.length > 0) {
    const details = audit.newCountries
      .map((s) => `  - ${s.country}: ${s.count} airspaces, ${s.classECount} Class E (${s.breakdown})`)
      .join('\n');
    console.error(
      `\nError: New unreviewed OpenAIP countries detected. Review free-flight rules and update country-audit.ts + AIRSPACE_CLASSIFICATION.md:\n${details}`,
    );
    process.exit(1);
  }
} else {
  console.warn(`Directory not found: ${openaipDir}`);
}

// Ukraine
console.log('\n# Ukraine airspaces');
if (hasLocalUkraine) {
  processLogs.clear();
  filterLogs.clear();
  const uaContent = readFileSync(uaPath, 'utf-8');
  const uaAirspaces = oair.parseAll(uaContent, 'UA');
  console.log(`${uaAirspaces.length} airspaces imported`);
  const processed = uaAirspaces.map(processFn).filter(filterFn);
  printLogs('Processed:', processLogs);
  printLogs('Filtered:', filterLogs);
  console.log(`-> ${processed.length} airspaces`);

  saveGeoJson(processed, join(outputFolder, 'ukraine.geojson'));
  totalAirspaces += processed.length;
}

console.log(`\n# Total: ${totalAirspaces} airspaces written to ${outputFolder}`);
if (totalOrigVertices > 0) {
  const reduction = (((totalOrigVertices - totalSimpVertices) / totalOrigVertices) * 100).toFixed(1);
  console.log(
    `# Geometry simplification (tolerance: ${toleranceM}m): ${totalOrigVertices.toLocaleString()} -> ${totalSimpVertices.toLocaleString()} vertices (-${reduction}%)`,
  );
}

// Verify that every override airspace matched exactly once in the source datasets.
const invalidOverrides = AIRSPACE_OVERRIDES.flatMap((spec) => {
  const count = overrideMatchCounts.get(spec.id) ?? 0;
  return count === 1 ? [] : [{ spec, count }];
});

if (invalidOverrides.length > 0) {
  const details = invalidOverrides
    .map(({ spec, count }) => `  - ID ${spec.id}: "${spec.name}" (matches: ${count})`)
    .join('\n');
  if (existsSync(openaipDir)) {
    console.error(`Error: The following airspaces with defined overrides did not match exactly once:\n${details}`);
    process.exit(1);
  } else {
    console.warn(`Warning: Override airspaces did not match exactly once (openaip directory not present):\n${details}`);
  }
}

function cleanOutputDir(dir: string) {
  try {
    for (const file of readdirSync(dir)) {
      if (file.endsWith('.geojson')) {
        rmSync(join(dir, file));
      }
    }
  } catch {
    // Directory doesn't exist yet
  }
}

// Filter unwanted airspaces.
function createFilter(logs: Map<string, number>) {
  return (airspace: Airspace) => {
    if (ILS_REGEX.test(airspace.name)) {
      incMapKey(logs, 'ILS');
      return false;
    }

    if (DROP_TYPES.has(airspace.type)) {
      incMapKey(logs, `administrative type ${Type[airspace.type]}`);
      return false;
    }

    if (airspace.floorM > MAX_FLOOR_METER) {
      incMapKey(logs, `floor higher than ${MAX_FLOOR_METER}m`);
      return false;
    }

    return true;
  };
}

// Process airspaces.
function createProcess(logs: Map<string, number>) {
  return (airspace: Airspace) => {
    airspace = { ...airspace };

    if (airspace.country == 'UA' && airspace.type == Type.Other) {
      for (const [name, regex, type] of UA_TYPE_OVERRIDES) {
        if (regex.test(airspace.name)) {
          incMapKey(logs, `Updated type because name contains "${name}" (${airspace.country})`);
          airspace.type = type;
        }
      }
    }

    if (isOpenClassE(airspace)) {
      airspace.openClassE = true;
      incMapKey(logs, 'Tagged openClassE');
    }

    return airspace;
  };
}

function incMapKey<K>(m: Map<K, number>, key: K) {
  m.set(key, (m.get(key) ?? 0) + 1);
}

function printLogs(title: string, m: Map<string, number>) {
  console.log(`${title} ${m.size == 0 ? ' -' : ''}`);
  for (const [key, count] of m.entries()) {
    console.log(`- ${key}: ${count}`);
  }
}
