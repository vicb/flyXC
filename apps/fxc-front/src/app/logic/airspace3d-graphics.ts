import Color from '@arcgis/core/Color';
import type Geometry from '@arcgis/core/geometry/Geometry';
import Point from '@arcgis/core/geometry/Point';
import Graphic from '@arcgis/core/Graphic';
import type Layer from '@arcgis/core/layers/Layer';
import type ArcgisMap from '@arcgis/core/Map';
import FillSymbol3DLayer from '@arcgis/core/symbols/FillSymbol3DLayer';
import LineSymbol3D from '@arcgis/core/symbols/LineSymbol3D';
import LineSymbol3DLayer from '@arcgis/core/symbols/LineSymbol3DLayer';
import MeshSymbol3D from '@arcgis/core/symbols/MeshSymbol3D';
import type MapView from '@arcgis/core/views/MapView';
import type { ArcgisScene } from '@arcgis/map-components/components/arcgis-scene';
import {
  AirspaceColorCategory,
  type AirspaceTyped,
  ASP_CATEGORY_COLOR,
  clamp,
  distanceToFlatPolygonBoundaryM,
  getAirspaceColorCategory,
  type LatLon,
  MERGED_AIRSPACE_ID_MIN,
  pointInFlatPolygon,
} from '@flyxc/common';

import { createPopupContent } from '../components/3d/popup-content';
import type { AirspaceWorkerItem } from '../workers/airspace3d-processor';
import type { CachedMeshEntry } from './airspace3d-mesh-cache';

export type CachedAirspaceItem = AirspaceWorkerItem & Partial<CachedMeshEntry>;

/**
 * Removes an ArcGIS `layer` from `map` (if attached) and destroys it, returning `undefined`.
 */
export function destroyLayer(map: ArcgisMap | undefined, layer: Layer | undefined): undefined {
  if (layer) {
    map?.remove(layer);
    layer.destroy();
  }
  return undefined;
}

/**
 * Destroys ArcGIS geometries and graphic instances to release WebGL GPU buffers.
 */
export function destroyGraphics(graphics: Iterable<Graphic | undefined>): void {
  for (const g of graphics) {
    if (!g) {
      continue;
    }
    (g.geometry as any)?.destroy?.();
    (g as any).destroy?.();
  }
}

/**
 * Creates a fill `MeshSymbol3D` for an airspace color category at the given alpha (0..1).
 */
export function createAirspaceFillSymbol(category: AirspaceColorCategory, alpha: number): MeshSymbol3D {
  const hex = ASP_CATEGORY_COLOR[category] ?? ASP_CATEGORY_COLOR[AirspaceColorCategory.Other];
  const fill = new Color(hex);
  fill.a = alpha;
  return new MeshSymbol3D({
    symbolLayers: [
      new FillSymbol3DLayer({
        material: { color: fill.toRgba(), colorMixMode: 'multiply' },
        castShadows: false,
      }),
    ],
  });
}

/**
 * Creates a 3D perimeter contour `LineSymbol3D` for an airspace color category.
 * Ceilings use a solid stroke; floors use a dashed pattern to distinguish floor vs ceiling.
 */
export function createAirspaceLineSymbol(
  category: AirspaceColorCategory,
  opacityPercent: number,
  isFloor = false,
): LineSymbol3D {
  const hex = ASP_CATEGORY_COLOR[category] ?? ASP_CATEGORY_COLOR[AirspaceColorCategory.Other];
  const color = new Color(hex);
  color.a = clamp((opacityPercent / 100) * 0.9, 0.2, 0.9);
  return new LineSymbol3D({
    symbolLayers: [
      new LineSymbol3DLayer({
        material: { color: color.toRgba() },
        size: 1.5,
        cap: 'round',
        join: 'round',
        ...(isFloor ? { pattern: { type: 'style', style: 'dash' } } : {}),
      }),
    ],
  });
}

/**
 * Opens the airspace info popup at `latLon` (and optional `clickZ`).
 */
export async function openAirspacePopup(
  view: ArcgisScene | MapView,
  latLon: LatLon,
  html: string,
  clickZ?: number,
): Promise<void> {
  await view.openPopup({
    location: new Point({
      latitude: latLon.lat,
      longitude: latLon.lon,
      ...(clickZ != null ? { z: clickZ, hasZ: true } : {}),
    }),
    title: 'Airspaces',
    content: createPopupContent(html),
  });
}

/**
 * Finds the loaded 3D airspace volume matching a 2D vector-tile airspace at `latLon` for highlighting.
 * Unmerged and reserved 3D airspaces share the exact 2D `id` (`< MERGED_AIRSPACE_ID_MIN`) and match directly;
 * coplanar-merged 3D volumes (`id >= MERGED_AIRSPACE_ID_MIN`) fall back to vertical bounds, color category,
 * and 2D polygon containment.
 */
export function findMatching3dItem(
  items: readonly CachedAirspaceItem[],
  target: AirspaceTyped,
  latLon: LatLon,
): CachedAirspaceItem | undefined {
  const byId = items.find((item) => item.airspace.id === target.id);
  if (byId) {
    return byId;
  }

  const targetCategory = getAirspaceColorCategory(target);
  const pad = 0.005;
  for (const item of items) {
    const a = item.airspace;
    if (
      a.id < MERGED_AIRSPACE_ID_MIN ||
      a.floorM !== target.floorM ||
      a.topM !== target.topM ||
      a.floorRefGnd !== target.floorRefGnd ||
      a.topRefGnd !== target.topRefGnd ||
      item.category !== targetCategory
    ) {
      continue;
    }
    const ext = item.polygon.extent;
    if (
      ext &&
      (latLon.lon < ext.xmin - pad ||
        latLon.lon > ext.xmax + pad ||
        latLon.lat < ext.ymin - pad ||
        latLon.lat > ext.ymax + pad)
    ) {
      continue;
    }
    if (pointInFlatPolygon(latLon.lon, latLon.lat, item.polygon.coords, item.polygon.ends)) {
      return item;
    }
  }
  return undefined;
}

const SURFACE_TOLERANCE_M = 10;

/**
 * Returns the vertical distance in meters from `clickAltM` to `[floor, top]` of `asp` (`0` when inside).
 */
function verticalDistanceM(asp: AirspaceTyped, clickAltM: number, gndAltM: number): number {
  const floor = asp.floorM + (asp.floorRefGnd ? gndAltM : 0);
  const top = asp.topM + (asp.topRefGnd ? gndAltM : 0);
  return Math.max(0, floor - clickAltM, clickAltM - top);
}

/**
 * Estimates the distance in meters from the 3D click point to the nearest boundary surface
 * (side wall, floor cap, or top cap) of an airspace volume.
 *
 * Distances within {@link SURFACE_TOLERANCE_M} are snapped to `0` so airspaces that share
 * a boundary tie cleanly on surface proximity and fall through to area/floor tie-breakers,
 * while keeping a strict weak ordering for `Array.prototype.sort`.
 */
function surfaceDistanceM(
  asp: AirspaceTyped,
  item: CachedAirspaceItem | undefined,
  clickPoint: LatLon,
  hasZ: boolean,
  clickAltM: number,
  gndAltM: number,
): number {
  const poly = item?.polygon;
  const hasPoly = Boolean(poly?.coords && poly.ends);
  const wallDist = hasPoly
    ? distanceToFlatPolygonBoundaryM(clickPoint.lon, clickPoint.lat, poly!.coords!, poly!.ends!)
    : Infinity;
  let minDist = wallDist;
  if (hasZ) {
    const floor = asp.floorM + (asp.floorRefGnd ? gndAltM : 0);
    const top = asp.topM + (asp.topRefGnd ? gndAltM : 0);
    const vDist = Math.max(0, floor - clickAltM, clickAltM - top);
    const sideDist = Math.hypot(wallDist, vDist);
    const inside = hasPoly && pointInFlatPolygon(clickPoint.lon, clickPoint.lat, poly!.coords!, poly!.ends!);
    const capDist = Math.hypot(inside ? 0 : wallDist, Math.min(Math.abs(clickAltM - floor), Math.abs(clickAltM - top)));
    minDist = Math.min(sideDist, capDist);
  }
  return minDist <= SURFACE_TOLERANCE_M ? 0 : minDist;
}

/**
 * Sorts clicked airspaces in-place so the most likely intended 3D volume comes first (for popup order
 * and highlighting).
 *
 * Ranking criteria (in priority order):
 * 1. When clicking a 3D airspace mesh (`clickPoint.category != null`):
 *    a. Hit color category: airspaces matching `clickPoint.category` from `SceneView.hitTest` first, since
 *       3D airspaces are merged per category graphic.
 *    b. 3D surface proximity (`surfaceDistanceM`): prefers the airspace whose wall or cap was actually
 *       clicked over a larger enclosing airspace of the same category (even on sloped terrain where a
 *       single-point ground sample exceeds the interpolated wall's ceiling).
 * 2. Vertical containment/proximity (`verticalDistanceM`): airspaces containing `clickAltM` (`0`) first.
 * 3. 2D bounding-box area: prefers nested/smaller volumes when surfaces tie (e.g. shared walls/caps).
 * 4. Floor altitude (`floorM`): prefers the lower volume when footprints are identical (stacked airspaces).
 */
export function sortClickedAirspaces(
  list: AirspaceTyped[],
  matches: Map<number, CachedAirspaceItem | undefined>,
  hasZ: boolean,
  clickAltM: number,
  gndAltM: number,
  clickPoint?: LatLon & { category?: AirspaceColorCategory },
): void {
  if (list.length <= 1) {
    return;
  }
  const area = (id: number) => {
    const ext = matches.get(id)?.polygon?.extent;
    return ext ? (ext.xmax - ext.xmin) * (ext.ymax - ext.ymin) : Infinity;
  };
  const floorM = (asp: AirspaceTyped) => asp.floorM + (asp.floorRefGnd ? gndAltM : 0);
  const categoryMismatch = (asp: AirspaceTyped) =>
    clickPoint?.category == null
      ? 0
      : (matches.get(asp.id)?.category ?? getAirspaceColorCategory(asp)) === clickPoint.category
        ? 0
        : 1;
  let surfDist: Map<number, number> | undefined;
  const getSurfDist = (asp: AirspaceTyped) => {
    if (!clickPoint) {
      return 0;
    }
    let d = surfDist?.get(asp.id);
    if (d === undefined) {
      d = surfaceDistanceM(asp, matches.get(asp.id), clickPoint, hasZ, clickAltM, gndAltM);
      (surfDist ??= new Map()).set(asp.id, d);
    }
    return d;
  };
  const isMeshHit = clickPoint?.category != null;
  list.sort(
    (a, b) =>
      (isMeshHit ? categoryMismatch(a) - categoryMismatch(b) || getSurfDist(a) - getSurfDist(b) : 0) ||
      (hasZ ? verticalDistanceM(a, clickAltM, gndAltM) - verticalDistanceM(b, clickAltM, gndAltM) : 0) ||
      area(a.id) - area(b.id) ||
      (hasZ ? floorM(a) - floorM(b) : 0),
  );
}

/**
 * Synchronizes a category's cached `Graphic` in `graphicMap` with its new `geometry` and `sig`,
 * destroying replaced geometries or queueing removed graphics into `toRemove` / newly created ones into `toAdd`.
 */
export function syncCategoryGraphic(
  graphicMap: Map<AirspaceColorCategory, Graphic>,
  category: AirspaceColorCategory,
  geometry: Geometry | null,
  sig: number,
  getSymbol: (category: AirspaceColorCategory) => MeshSymbol3D | LineSymbol3D,
  attributes: Record<string, unknown>,
  toAdd: Graphic[],
  toRemove: Graphic[],
): void {
  const prev = graphicMap.get(category);
  if (prev && geometry) {
    const oldGeom = prev.geometry;
    prev.geometry = geometry;
    prev.attributes.sig = sig;
    if (oldGeom && oldGeom !== geometry) {
      (oldGeom as any).destroy?.();
    }
  } else if (prev && !geometry) {
    toRemove.push(prev);
    graphicMap.delete(category);
  } else if (!prev && geometry) {
    const graphic = new Graphic({
      geometry,
      symbol: getSymbol(category),
      attributes: { ...attributes, category, sig },
    });
    graphicMap.set(category, graphic);
    toAdd.push(graphic);
  }
}
