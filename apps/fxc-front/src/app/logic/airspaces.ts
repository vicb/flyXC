import type { AirspaceString, AirspaceTyped, Class, LatLon, Point, Type } from '@flyxc/common';
import {
  AIRSPACE_TILE_SIZE,
  applyOverrides,
  fetchPmtilesTile,
  getAirspaceCategory,
  getAirspaceColor,
  getAirspacePmtilesUrl,
  getPixelCoordinates,
  isAirspaceVisible,
  isInFeature,
  MAX_AIRSPACE_TILE_ZOOM,
  toTypedAirspace,
} from '@flyxc/common';
import { classifyRingsFlat, FeatureType, VectorTile } from 'mapbox-vector-tile';

const KEY_X_MULTIPLIER = 2 ** 25;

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
  /** ICAO classes to show. */
  visibleClasses: Class[];
  /** Airspace types to show. */
  visibleTypes: Type[];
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
  visibleClasses,
  visibleTypes,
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
    if (f.type !== FeatureType.POLYGON || !isInFeature(px, f, marginPx)) {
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
    if (!isAirspaceVisible(airspace.icaoClass, visibleClasses, airspace.type, visibleTypes)) {
      continue;
    }
    airspaces.push(airspace);
  }

  return airspaces;
}

export const MAX_AIRSPACE_LIST_ITEMS = 5;

/**
 * Formats a list of airspaces as an HTML snippet, truncating after `maxItems`.
 */
export function getAirspaceListHtml(airspaces: AirspaceTyped[], maxItems = MAX_AIRSPACE_LIST_ITEMS): string {
  const count = Math.min(airspaces.length, maxItems);
  const items: string[] = [];
  for (let i = 0; i < count; i++) {
    items.push(getAirspaceHtmlDescription(airspaces[i]));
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
 * @returns HTML string describing category, name, floor, and ceiling.
 */
export function getAirspaceHtmlDescription(airspace: AirspaceTyped): string {
  const category = getAirspaceCategory(airspace);
  const prefix = category ? `[${category}] ` : '';
  return `<b>${prefix}${airspace.name}</b><br>↧${airspace.floorLabel} ↥${airspace.topLabel}`;
}

// Airspaces MapType.
// altitude is expressed in meters.
// Airspaces Map Type.
// When `fixedMapZoom` is provided, tiles from `tileZoom` (PMTiles max zoom) are overzoomed to `fixedMapZoom`.
export class AspMapType {
  altitude = 1000;
  opacity = 70;
  minZoom = 2;
  maxZoom = 0;
  tileSize: google.maps.Size;
  classes: Class[] = [];
  types: Type[] = [];
  active_ = true;
  date = new Date();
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
    canvas.dataset.fetchKey = fetchKey;
    canvas.dataset.renderKey = String(renderKey);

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
        renderTiles(
          fetchKey,
          this.fetchInfoMap,
          vectorTile,
          this.altitude,
          this.classes,
          this.types,
          zoom,
          tileZoom,
          this.date,
          this.opacity,
        );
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

  abortAll(): void {
    for (const info of this.fetchInfoMap.values()) {
      info.abort.abort();
      info.renderTo.clear();
    }
    this.fetchInfoMap.clear();
  }

  releaseTile(el: HTMLElement): void {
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

  configure(options: { altitude: number; opacity: number; classes: Class[]; types: Type[]; date: Date }): void {
    this.altitude = options.altitude;
    this.opacity = options.opacity;
    this.classes = options.classes;
    this.types = options.types;
    this.date = options.date;
  }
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
  showClasses: Class[],
  showTypes: Type[],
  mapZoom: number,
  tileZoom: number,
  date: Date,
  opacity: number,
) {
  const fetchInfo = fetchInfoMap.get(fetchKey);
  if (fetchInfo == null) {
    // The tiles have already been released.
    return;
  }
  fetchInfoMap.delete(fetchKey);

  const layer = vectorTile.getLayer<AirspaceString>('asp');
  if (!layer) {
    return;
  }

  const renderSize = AIRSPACE_TILE_SIZE;
  const renderZoom = 2 ** (mapZoom - tileZoom);

  for (const [renderKey, canvas] of fetchInfo.renderTo) {
    const [renderX, renderY] = getXYFromCoordKey(renderKey);
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    canvas.height = canvas.width = renderSize;
    canvas.style.imageRendering = 'crisp-edges';

    if (devicePixelRatio == 2) {
      canvas.style.width = `${canvas.width}px`;
      canvas.style.height = `${canvas.height}px`;
      canvas.width *= 2;
      canvas.height *= 2;
      ctx.scale(2, 2);
    }

    for (const f of layer) {
      if (f.type !== FeatureType.POLYGON) {
        continue;
      }
      const ratio = renderSize / f.extent;
      const scale = ratio * renderZoom;
      const [minX, minY, maxX, maxY] = f.bbox();
      if (
        maxX * scale < renderX - 1 ||
        minX * scale > renderX + renderSize + 1 ||
        maxY * scale < renderY - 1 ||
        minY * scale > renderY + renderSize + 1
      ) {
        continue;
      }

      const airspace = applyOverrides(toTypedAirspace(f.properties, f.id), date);
      if (
        airspace.floorM >= altitude ||
        !isAirspaceVisible(airspace.icaoClass, showClasses, airspace.type, showTypes)
      ) {
        continue;
      }

      ctx.fillStyle = getAirspaceColor(airspace, opacity);
      ctx.strokeStyle = getAirspaceColor(airspace, opacity + 5);

      const { coords, ends } = f.loadFlatGeometry();
      const polygonEnds = classifyRingsFlat(coords, ends);

      let ringIdx = 0;
      let coordIdx = 0;
      for (let p = 0; p < polygonEnds.length; p++) {
        const polyEnd = polygonEnds[p];
        ctx.beginPath();
        while (ringIdx < polyEnd) {
          const ringEnd = ends[ringIdx++];
          ctx.moveTo(
            Math.round(coords[coordIdx] * scale) - renderX,
            Math.round(coords[coordIdx + 1] * scale) - renderY,
          );
          for (let i = coordIdx + 2; i < ringEnd; i += 2) {
            ctx.lineTo(Math.round(coords[i] * scale) - renderX, Math.round(coords[i + 1] * scale) - renderY);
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

// Computes x and y from a key.
function getXYFromCoordKey(key: number): [x: number, y: number] {
  return [Math.floor(key / KEY_X_MULTIPLIER), key % KEY_X_MULTIPLIER];
}
