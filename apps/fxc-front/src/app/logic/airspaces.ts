import type { AirspaceFilter, AirspaceString, AirspaceTyped, LatLon, Point } from '@flyxc/common';
import {
  AIRSPACE_DRAW_ORDER,
  AIRSPACE_TILE_SIZE,
  AirspaceColorCategory,
  applyOverrides,
  ASP_CATEGORY_COLOR,
  fetchPmtilesTile,
  FREE_FLIGHT_FILTER,
  getAirspaceCategory,
  getAirspaceColorCategory,
  getAirspacePmtilesUrl,
  getPixelCoordinates,
  isAirspaceVisible,
  isInFeature,
  MAX_AIRSPACE_TILE_ZOOM,
  toTypedAirspace,
} from '@flyxc/common';
import { classifyRingsFlat, FeatureType, VectorTile } from '@flyxc/vector-tile';

import { DistanceUnit, formatUnit } from './units';

const KEY_X_MULTIPLIER = 2 ** 25;
/** Per-polygon fill alpha (%) baked into 2D canvas tiles and flat 3D vector style so overlapping zones blend. */
export const BASE_FILL_OPACITY = 60;
/** Per-polygon stroke/outline alpha (%) matching 2D strokes and flat 3D outlines. */
export const BASE_STROKE_OPACITY = 68;

function makeStyles(opacityPercent: number): Record<AirspaceColorCategory, string> {
  const alphaHex = Math.round((opacityPercent * 255) / 100)
    .toString(16)
    .padStart(2, '0');
  return {
    [AirspaceColorCategory.Prohibited]: `${ASP_CATEGORY_COLOR[AirspaceColorCategory.Prohibited]}${alphaHex}`,
    [AirspaceColorCategory.Restricted]: `${ASP_CATEGORY_COLOR[AirspaceColorCategory.Restricted]}${alphaHex}`,
    [AirspaceColorCategory.Danger]: `${ASP_CATEGORY_COLOR[AirspaceColorCategory.Danger]}${alphaHex}`,
    [AirspaceColorCategory.Other]: `${ASP_CATEGORY_COLOR[AirspaceColorCategory.Other]}${alphaHex}`,
  };
}

const FILL_STYLES = makeStyles(BASE_FILL_OPACITY);
const STROKE_STYLES = makeStyles(BASE_STROKE_OPACITY);

/** Maps the user's opacity slider (0–100%) to layer opacity relative to {@link BASE_FILL_OPACITY}. */
export function getAirspaceLayerOpacity(opacityPercent: number): number {
  return Math.min(1, Math.max(0, opacityPercent / BASE_FILL_OPACITY));
}

// Information about a tile fetch.
// A single tile can render to multiple canvas when mapZoom > MAX_AIRSPACE_TILE_ZOOM
type FetchInfo = {
  abort: AbortController;
  // The key is the position of the 256*256 tile in the fetched tile.
  // Fetched tiles can cover more than 256*256 when mapZoom > tileZoom.
  // If mapZoom is 12 and tileZoom is 10 then x and y are in [0, 3]
  renderTo: Map<number, HTMLCanvasElement>;
};

/** Parameters of {@link getAirspaceList}. */
export interface AirspaceListQuery {
  latLon: LatLon;
  /** Map zoom, capped to `MAX_AIRSPACE_TILE_ZOOM` to pick the tile. Defaults to `MAX_AIRSPACE_TILE_ZOOM`. */
  zoom?: number;

  /**
   * Altitude to compare with the airspace limits. Airspaces whose floor is above it are always
   * ignored (they are not reachable from this altitude).
   */
  altitude: number;
  /**
   * Whether to also check the top of the airspaces: when `true`, airspaces whose top is below `altitude`
   * are ignored (i.e. only the airspaces that contain `altitude` are kept).
   * Defaults to `false`: airspaces are kept whatever their top.
   * - `false`: e.g. a click on a map without a track, show everything above the point.
   * - `true`: e.g. a point along a track, show only the airspaces the pilot is in.
   */
  checkTop?: boolean;
  /** Margin in meters added around the floor / top when comparing with `altitude`. Defaults to 0. */
  altitudeMargin?: number;
  /** Margin in tile pixels (0..255) around the polygon outer boundary. Defaults to 0. */
  marginPx?: number;
  /** Ground elevation at `latLon`, added to the floors / tops referenced to GND. Defaults to 0. */
  gndAltitude?: number;

  // --- Visibility ---
  /** Airspace class, type, and open-Class-E filter. */
  filter: AirspaceFilter;
  /** Date used to apply the airspace overrides (e.g. temporary activation). */
  date: Date;
}

/**
 * Returns the airspaces at the given location matching the query.
 */
export async function getAirspaceList({
  latLon,
  zoom = MAX_AIRSPACE_TILE_ZOOM,
  altitude,
  checkTop = false,
  altitudeMargin = 0,
  marginPx = 0,
  gndAltitude = 0,
  filter,
  date,
}: AirspaceListQuery): Promise<AirspaceTyped[]> {
  const tileZoom = Math.min(zoom, MAX_AIRSPACE_TILE_ZOOM);
  const { tile: tileCoords, px } = getPixelCoordinates(latLon, tileZoom, AIRSPACE_TILE_SIZE);

  const pbf = await fetchPmtilesTile(
    getAirspacePmtilesUrl(import.meta.env.VITE_AIRSPACE_SERVER),
    tileZoom,
    tileCoords.x,
    tileCoords.y,
  );
  if (!pbf) {
    return [];
  }

  const layer = new VectorTile(new Uint8Array(pbf)).getLayer<AirspaceString>('asp');

  if (layer == null) {
    return [];
  }

  const airspaces: AirspaceTyped[] = [];
  for (const f of layer) {
    if (f.type !== FeatureType.POLYGON) {
      continue;
    }
    const airspace = applyOverrides(toTypedAirspace(f.properties, f.id), date);
    const floor = airspace.floorM + (airspace.floorRefGnd ? gndAltitude : 0);
    if (altitude < floor - altitudeMargin) {
      continue;
    }
    if (checkTop) {
      const top = airspace.topM + (airspace.topRefGnd ? gndAltitude : 0);
      if (altitude > top + altitudeMargin) {
        continue;
      }
    }
    if (!isAirspaceVisible(airspace, filter)) {
      continue;
    }
    if (!isInFeature(px, f, marginPx)) {
      continue;
    }
    airspaces.push(airspace);
  }

  // Return highest-severity airspaces first so MAX_AIRSPACE_LIST_ITEMS truncation keeps Prohibited/Danger zones.
  airspaces.sort(
    (a, b) =>
      AIRSPACE_DRAW_ORDER.indexOf(getAirspaceColorCategory(b)) -
      AIRSPACE_DRAW_ORDER.indexOf(getAirspaceColorCategory(a)),
  );

  return airspaces;
}

export const MAX_AIRSPACE_LIST_ITEMS = 5;

function formatMeters(meters: number): string {
  if (Math.round(meters) > 10_000) {
    return `${Number((meters / 1000).toFixed(1))}km`;
  }
  return formatUnit(meters, DistanceUnit.Meters);
}

/**
 * Formats an airspace floor or ceiling according to the user's altitude unit preference.
 */
export function formatAirspaceAltitude(
  meters: number,
  refGnd: boolean,
  sourceLabel: string,
  unit: DistanceUnit,
): string {
  const trimmed = (sourceLabel ?? '').trim();
  if ((refGnd && meters <= 0) || /^(GND|SFC)$/i.test(trimmed)) {
    return 'GND';
  }
  if (/^UNL/i.test(trimmed)) {
    return 'UNL';
  }

  const flMatch = trimmed.match(/^FL\s*(\d+)$/i);
  if (flMatch) {
    const fl = Number(flMatch[1]);
    if (fl >= 999) {
      return 'UNL';
    }
    if (unit === DistanceUnit.Feet) {
      return `FL ${fl}`;
    }
    return `${formatMeters(meters)} (FL ${fl})`;
  }

  const datum = refGnd ? 'GND' : /\bSTD$/i.test(trimmed) ? 'STD' : 'MSL';

  if (unit === DistanceUnit.Feet) {
    const ftMatch = trimmed.match(/^(\d+)\s*ft\b/i);
    const formatted = ftMatch ? `${Number(ftMatch[1])}ft` : formatUnit(meters, DistanceUnit.Feet);
    return `${formatted} ${datum}`;
  }

  return `${formatMeters(meters)} ${datum}`;
}

/**
 * Formats a list of airspaces as an HTML snippet, truncating after `maxItems`.
 */
export function getAirspaceListHtml(
  airspaces: AirspaceTyped[],
  unit: DistanceUnit = DistanceUnit.Meters,
  maxItems = MAX_AIRSPACE_LIST_ITEMS,
): string {
  const count = Math.min(airspaces.length, maxItems);
  const items: string[] = [];
  for (let i = 0; i < count; i++) {
    items.push(getAirspaceHtmlDescription(airspaces[i], unit));
  }
  if (airspaces.length > maxItems) {
    items.push('<i>more...</i>');
  }
  return items.join('<br>');
}

/**
 * Formats an airspace summary as an HTML snippet for map popups.
 *
 * @param airspace Typed airspace metadata to format.
 * @param unit Preferred altitude unit (`DistanceUnit.Meters` or `DistanceUnit.Feet`).
 * @returns HTML string describing category, name, floor, and ceiling.
 */
export function getAirspaceHtmlDescription(airspace: AirspaceTyped, unit: DistanceUnit = DistanceUnit.Meters): string {
  const category = getAirspaceCategory(airspace);
  const prefix = category ? `[${category}] ` : '';
  const floor = formatAirspaceAltitude(airspace.floorM, airspace.floorRefGnd, airspace.floorLabel, unit);
  const top = formatAirspaceAltitude(airspace.topM, airspace.topRefGnd, airspace.topLabel, unit);
  return `<b>${prefix}${airspace.name}</b><br>↧${floor} ↥${top}`;
}

// Airspaces Map Type covering `[minZoom, maxZoom]` using 256×256 tiles.
// Tiles above `MAX_AIRSPACE_TILE_ZOOM` are overzoomed from `MAX_AIRSPACE_TILE_ZOOM`.
export class AspMapType {
  altitude = 1000;
  opacity = 70;
  minZoom = 2;
  maxZoom = 17;
  tileSize: google.maps.Size;
  filter: AirspaceFilter = FREE_FLIGHT_FILTER;
  date = new Date();
  private tiles = new Set<HTMLCanvasElement>();

  // FetchInfo indexed by fetch key (`${mapZoom}/${fetchX}/${fetchY}`).
  fetchInfoMap: Map<string, FetchInfo> = new Map();

  constructor(altitude: number, minZoom = 2, maxZoom = 17) {
    this.altitude = altitude || 1000;
    this.minZoom = minZoom;
    this.maxZoom = maxZoom;
    this.tileSize = new google.maps.Size(AIRSPACE_TILE_SIZE, AIRSPACE_TILE_SIZE);
  }

  getTile(coord: Point, zoom: number, doc: Document): HTMLElement {
    if (zoom < this.minZoom || zoom > this.maxZoom) {
      return doc.createElement('div');
    }

    const tileZoom = Math.min(zoom, MAX_AIRSPACE_TILE_ZOOM);
    const renderZoom = 2 ** (zoom - tileZoom);
    const fetchX = Math.floor(coord.x / renderZoom);
    const fetchY = Math.floor(coord.y / renderZoom);
    const fetchKey = `${zoom}/${fetchX}/${fetchY}`;
    const modX = ((coord.x % renderZoom) + renderZoom) % renderZoom;
    const modY = ((coord.y % renderZoom) + renderZoom) % renderZoom;
    const renderKey = getCoordKey(modX * AIRSPACE_TILE_SIZE, modY * AIRSPACE_TILE_SIZE);

    const canvas = doc.createElement('canvas');
    // Start at 0x0 so empty/unrendered tiles allocate no backing bitmap until drawn.
    canvas.width = canvas.height = 0;
    canvas.dataset.fetchKey = fetchKey;
    canvas.dataset.renderKey = String(renderKey);
    canvas.style.opacity = String(getAirspaceLayerOpacity(this.opacity));
    this.tiles.add(canvas);

    const fetchInfo = this.fetchInfoMap.get(fetchKey);
    if (fetchInfo != null) {
      // Google Maps can request the same tile again before releasing it (e.g. fractional zoom).
      fetchInfo.renderTo.set(renderKey, canvas);
      return canvas;
    }

    const abort = new AbortController();
    this.fetchInfoMap.set(fetchKey, {
      abort,
      renderTo: new Map([[renderKey, canvas]]),
    });

    fetchPmtilesTile(
      getAirspacePmtilesUrl(import.meta.env.VITE_AIRSPACE_SERVER),
      tileZoom,
      fetchX,
      fetchY,
      abort.signal,
    )
      .then((buffer) => {
        if (buffer == null) {
          if (this.fetchInfoMap.get(fetchKey)?.abort === abort) {
            this.fetchInfoMap.delete(fetchKey);
          }
          return;
        }
        const vectorTile = new VectorTile(new Uint8Array(buffer));
        renderTiles(fetchKey, this.fetchInfoMap, vectorTile, this.altitude, this.filter, zoom, tileZoom, this.date);
      })
      .catch((e) => {
        if (this.fetchInfoMap.get(fetchKey)?.abort === abort) {
          this.fetchInfoMap.delete(fetchKey);
        }
        if (e.name !== 'AbortError') {
          throw e;
        }
      });

    return canvas;
  }

  clear(): void {
    for (const info of this.fetchInfoMap.values()) {
      info.abort.abort();
      info.renderTo.clear();
    }
    this.fetchInfoMap.clear();
    for (const tile of this.tiles) {
      tile.width = tile.height = 0;
    }
    this.tiles.clear();
  }

  releaseTile(el: HTMLElement): void {
    if (el instanceof HTMLCanvasElement) {
      this.tiles.delete(el);
      el.width = el.height = 0;
    }
    const fetchKey = el.dataset.fetchKey;
    if (fetchKey == null) {
      return;
    }
    const fetchInfo = this.fetchInfoMap.get(fetchKey);
    if (fetchInfo == null) {
      return;
    }
    const renderKeyStr = el.dataset.renderKey;
    if (renderKeyStr == null) {
      return;
    }
    const renderKey = Number(renderKeyStr);
    if (fetchInfo.renderTo.get(renderKey) === el) {
      fetchInfo.renderTo.delete(renderKey);
      if (fetchInfo.renderTo.size === 0) {
        fetchInfo.abort.abort();
        this.fetchInfoMap.delete(fetchKey);
      }
    }
  }

  setOpacity(opacity: number): void {
    this.opacity = opacity;
    const cssOpacity = String(getAirspaceLayerOpacity(opacity));
    for (const tile of this.tiles) {
      tile.style.opacity = cssOpacity;
    }
  }

  configure(options: { altitude: number; opacity: number; filter: AirspaceFilter; date: Date }): void {
    this.altitude = options.altitude;
    this.filter = options.filter;
    this.date = options.date;
    this.setOpacity(options.opacity);
  }
}

function initTileCanvas(canvas: HTMLCanvasElement, renderSize: number): CanvasRenderingContext2D {
  const dpr = typeof devicePixelRatio !== 'undefined' && devicePixelRatio === 2 ? 2 : 1;
  canvas.width = canvas.height = renderSize * dpr;
  canvas.style.imageRendering = 'crisp-edges';
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  if (dpr === 2) {
    canvas.style.width = canvas.style.height = `${renderSize}px`;
    ctx.scale(2, 2);
  }
  return ctx;
}

/**
 * Render tiles after a fetch.
 *
 * When the tileZoom is less than the mapZoom, the same tile can be rendered to multiple canvas.
 */
export function renderTiles(
  fetchKey: string,
  fetchInfoMap: Map<string, FetchInfo>,
  vectorTile: VectorTile,
  altitude: number,
  filter: AirspaceFilter,
  mapZoom: number,
  tileZoom: number,
  date: Date,
) {
  const fetchInfo = fetchInfoMap.get(fetchKey);
  if (fetchInfo == null) {
    // The tiles have already been released.
    return;
  }
  fetchInfoMap.delete(fetchKey);

  if (fetchInfo.renderTo.size === 0) {
    return;
  }

  const layer = vectorTile.getLayer<AirspaceString>('asp');
  if (!layer) {
    return;
  }

  const renderSize = AIRSPACE_TILE_SIZE;
  const renderZoom = 2 ** (mapZoom - tileZoom);

  const targets: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null; rx: number; ry: number }[] = [];
  let minRx = Infinity;
  let maxRx = -Infinity;
  let minRy = Infinity;
  let maxRy = -Infinity;

  for (const [renderKey, canvas] of fetchInfo.renderTo) {
    const rx = Math.floor(renderKey / KEY_X_MULTIPLIER);
    const ry = renderKey % KEY_X_MULTIPLIER;
    targets.push({ canvas, ctx: null, rx, ry });
    if (rx < minRx) minRx = rx;
    if (rx > maxRx) maxRx = rx;
    if (ry < minRy) minRy = ry;
    if (ry > maxRy) maxRy = ry;
  }

  for (const f of layer) {
    if (f.type !== FeatureType.POLYGON) {
      continue;
    }
    const airspace = applyOverrides(toTypedAirspace(f.properties, f.id), date);
    if (airspace.floorM > altitude || !isAirspaceVisible(airspace, filter)) {
      continue;
    }
    const scale = (renderSize / f.extent) * renderZoom;
    const [rawMinX, rawMinY, rawMaxX, rawMaxY] = f.bbox();
    const bMinX = rawMinX * scale;
    const bMinY = rawMinY * scale;
    const bMaxX = rawMaxX * scale;
    const bMaxY = rawMaxY * scale;
    if (bMaxX < minRx - 1 || bMinX > maxRx + renderSize + 1 || bMaxY < minRy - 1 || bMinY > maxRy + renderSize + 1) {
      continue;
    }

    let coords: ArrayLike<number> | undefined;
    let ends: ArrayLike<number> | undefined;
    let polygonEnds: ArrayLike<number> | undefined;
    let fillStyle = '';
    let strokeStyle = '';

    for (const target of targets) {
      const { rx, ry } = target;
      if (bMaxX < rx - 1 || bMinX > rx + renderSize + 1 || bMaxY < ry - 1 || bMinY > ry + renderSize + 1) {
        continue;
      }

      if (!coords) {
        ({ coords, ends } = f.loadFlatGeometry());
        polygonEnds = classifyRingsFlat(coords, ends);
        const cat = getAirspaceColorCategory(airspace);
        fillStyle = FILL_STYLES[cat];
        strokeStyle = STROKE_STYLES[cat];
      }

      const ctx = (target.ctx ??= initTileCanvas(target.canvas, renderSize));
      ctx.fillStyle = fillStyle;
      ctx.strokeStyle = strokeStyle;

      let ringIdx = 0;
      let coordIdx = 0;
      for (let p = 0; p < polygonEnds!.length; p++) {
        const polyEnd = polygonEnds![p];
        ctx.beginPath();
        while (ringIdx < polyEnd) {
          const ringEnd = ends![ringIdx++];
          ctx.moveTo(Math.round(coords[coordIdx] * scale) - rx, Math.round(coords[coordIdx + 1] * scale) - ry);
          for (let i = coordIdx + 2; i < ringEnd; i += 2) {
            ctx.lineTo(Math.round(coords[i] * scale) - rx, Math.round(coords[i + 1] * scale) - ry);
          }
          coordIdx = ringEnd;
        }
        ctx.closePath();
        ctx.fill('evenodd');
        ctx.stroke();
      }
    }
  }
}

// Computes a key from x and y.
function getCoordKey(x: number, y: number): number {
  return x * KEY_X_MULTIPLIER + y;
}
