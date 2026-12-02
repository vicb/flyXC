import {
  AIRSPACE_3D_TILE_ZOOM,
  type AirspaceColorCategory,
  type AirspaceServer,
  type AirspaceString,
  type AirspaceTyped,
  applyOverrides,
  type Bounds2D,
  boundsOverlap,
  type Class,
  fetchPmtilesTile,
  getAirspace3dPmtilesUrl,
  getAirspaceColorCategory,
  getPmtilesClient,
  getPmtilesVersion,
  isAirspaceVisible,
  RESERVED_AIRSPACE_ID_MAX,
  setBoundedCache,
  toTypedAirspace,
  type Type,
} from '@flyxc/common';
import { type Feature, FeatureType, VectorTile } from 'mapbox-vector-tile';

import {
  type AirspaceFootprint,
  type AirspacePolygonLike,
  buildAirspaceFootprint,
} from '../logic/airspace3d-footprint';

export interface TileCoord {
  x: number;
  y: number;
  z: number;
}

/**
 * Intermediate airspace feature parsed from a zoom-6 vector tile.
 * Full polygon coordinate extraction (`toFlatGeoGeometry`) is deferred until needed (`getDecodedPolygon`)
 * so features culled by viewport/altitude/visibility filters or already in `footprintCache` skip PBF decoding.
 */
export interface DecodedTileFeature {
  id: number;
  baseAirspace: AirspaceTyped;
  polygon?: AirspacePolygonLike;
  extent?: Bounds2D;
  rawFeature?: Feature<AirspaceString>;
  tileX?: number;
  tileY?: number;
}

export interface AirspaceWorkerRequest {
  id: number;
  tiles: TileCoord[];
  bounds: Bounds2D;
  maxAltitude: number;
  showClasses: Class[];
  showTypes: Type[];
  dateMs: number;
  tileServer: AirspaceServer;
  /**
   * Feature IDs of non-overridable airspaces (`id > RESERVED_AIRSPACE_ID_MAX`) whose final LOD 1
   * footprint is already held by the caller from `cacheGeneration`. The worker returns matching
   * visible IDs in `keptIds` instead of re-cloning their geometry and footprints.
   */
  knownIds?: Uint32Array;
  /** Worker cache generation that produced `knownIds`. Ignored if the worker invalidated its caches. */
  cacheGeneration?: number;
}

export interface AirspaceWorkerItem {
  category: AirspaceColorCategory;
  airspace: AirspaceTyped;
  polygon: AirspacePolygonLike;
  footprint: AirspaceFootprint;
}

export interface AirspaceWorkerResponse {
  id: number;
  items: AirspaceWorkerItem[];
  /** Visible feature IDs from `request.knownIds` that the caller should reuse without re-cloning. */
  keptIds?: Uint32Array;
  /** Current worker cache generation; callers pass this back with `knownIds` and clear mesh caches if it changes. */
  cacheGeneration?: number;
  /** Whether processing for this request ID is fully complete (default: true). */
  isFinal?: boolean;
  /** Whether items are deltas to merge into existing items rather than replacing them (default: false). */
  isDelta?: boolean;
  error?: string;
}

export const MAX_TILE_CACHE_SIZE = 24;
const MAX_FOOTPRINT_CACHE_SIZE = 1500;
const EMPTY_COORDS = new Float64Array(0);
const EMPTY_ENDS = new Uint32Array(0);

/**
 * Background pipeline for fetching, decoding, caching, and triangulating 3D airspace volumes.
 *
 * - Unclipped Zoom-6 PMTiles deduplicated by feature ID.
 * - Bounded in-memory caches for decoded tiles (LRU) and 2D footprints, invalidated when remote PMTiles metadata changes.
 * - Incremental `knownIds`/`keptIds` protocol to skip re-cloning unchanged footprints across worker boundaries.
 * - Progressive LOD (`LOD 0 → LOD 1`) and clearance-scaled grids (`computeTargetGridM`, down to 400m) for
 *   AGL ceilings (`topRefGnd`); single-pass 2000m grids for elevated AGL floors under MSL ceilings; dynamic
 *   ridge subdivision (`refineTerrainCapForRidges`) during DEM extrusion.
 */
export class Airspace3dProcessor {
  private tileCache = new Map<string, Promise<DecodedTileFeature[] | null>>();
  private footprintCache = new Map<number, { polygon: AirspacePolygonLike; footprint: AirspaceFootprint }>();
  private lastRequestId = 0;
  private lastDateCheckTime = 0;
  private lastCheckedServer?: AirspaceServer;
  private lastObservedVersion?: string;
  private cacheGeneration = 0;

  private invalidateCaches(): void {
    this.cacheGeneration++;
    this.footprintCache.clear();
    this.tileCache.clear();
  }

  private async checkRemoteDate(server: AirspaceServer): Promise<void> {
    const now = Date.now();
    if (this.lastCheckedServer === server && now - this.lastDateCheckTime < 60_000) {
      return;
    }
    this.lastCheckedServer = server;
    this.lastDateCheckTime = now;
    try {
      const url = getAirspace3dPmtilesUrl(server);
      const remoteVersion = await getPmtilesVersion(url);
      if (!remoteVersion) {
        return;
      }
      if (this.lastObservedVersion != null && this.lastObservedVersion !== remoteVersion) {
        // Bust the client URL only when replacing a known previous version so first-time loads hit CDN cache.
        getPmtilesClient(url, true);
        this.invalidateCaches();
      }
      this.lastObservedVersion = remoteVersion;
    } catch {
      // Allow retry on subsequent calls if network threw
      this.lastDateCheckTime = 0;
    }
  }

  public async process(
    request: AirspaceWorkerRequest,
    onProgress?: (response: AirspaceWorkerResponse) => void,
  ): Promise<AirspaceWorkerResponse> {
    const requestId = request.id;
    if (requestId < this.lastRequestId) {
      return { id: requestId, items: [] };
    }
    this.lastRequestId = requestId;

    const { tiles, bounds, maxAltitude, showClasses, showTypes, dateMs, tileServer } = request;
    const date = new Date(dateMs);

    // Check remote PMTiles metadata/ETag and invalidate caches on version change.
    await this.checkRemoteDate(tileServer);

    const fetchGeneration = this.cacheGeneration;
    let decodedTiles: (DecodedTileFeature[] | null)[];
    const fetchAll = () => Promise.all(tiles.map((t) => this.fetchDecodedTile(t.x, t.y, t.z, tileServer)));
    try {
      decodedTiles = await fetchAll();
      if (fetchGeneration !== this.cacheGeneration && requestId === this.lastRequestId) {
        decodedTiles = await fetchAll();
      }
    } catch (error) {
      const errResponse: AirspaceWorkerResponse = {
        id: requestId,
        items: [],
        error: error instanceof Error ? error.message : String(error),
      };
      onProgress?.(errResponse);
      return errResponse;
    }
    if (requestId < this.lastRequestId) {
      return { id: requestId, items: [] };
    }

    const seenIds = new Set<number>();
    const knownSet =
      (request.cacheGeneration == null || request.cacheGeneration === this.cacheGeneration) && request.knownIds?.length
        ? new Set(request.knownIds)
        : undefined;
    const keptBuf = knownSet ? new Uint32Array(knownSet.size) : undefined;
    let keptCount = 0;
    const items: AirspaceWorkerItem[] = [];
    const pendingRefinements: {
      item: AirspaceWorkerItem;
      airspace: AirspaceTyped;
      polygon: AirspacePolygonLike;
    }[] = [];

    for (const features of decodedTiles) {
      if (!features) {
        continue;
      }
      for (const feat of features) {
        if (seenIds.has(feat.id)) {
          continue;
        }
        seenIds.add(feat.id);

        const airspace = applyOverrides(feat.baseAirspace, date);
        airspace.id ??= feat.id;
        if (
          airspace.floorM > maxAltitude ||
          !isAirspaceVisible(airspace.icaoClass, showClasses, airspace.type, showTypes) ||
          (!airspace.floorRefGnd && !airspace.topRefGnd && airspace.topM <= airspace.floorM) ||
          !boundsOverlap(feat.extent, bounds)
        ) {
          continue;
        }

        if (knownSet && keptBuf && feat.id > RESERVED_AIRSPACE_ID_MAX && knownSet.has(feat.id)) {
          keptBuf[keptCount++] = feat.id;
          continue;
        }

        const cachedFp = this.footprintCache.get(feat.id);

        const polygon: AirspacePolygonLike = cachedFp?.polygon ?? feat.polygon ?? this.getDecodedPolygon(feat);

        if (polygon.ends.length > 0) {
          let footprint: AirspaceFootprint | undefined = cachedFp?.footprint;
          const isProgressive =
            onProgress != null && Boolean(airspace.topRefGnd) && (!footprint || footprint.lod === 0);

          if (!footprint) {
            const built = buildAirspaceFootprint(polygon, airspace, { coarse: isProgressive });
            if (built) {
              footprint = built;
              if (!isProgressive) {
                setBoundedCache(this.footprintCache, MAX_FOOTPRINT_CACHE_SIZE, feat.id, { polygon, footprint });
              }
            }
          }

          if (footprint) {
            const item: AirspaceWorkerItem = {
              category: getAirspaceColorCategory(airspace),
              airspace,
              polygon,
              footprint,
            };
            items.push(item);

            if (isProgressive) {
              pendingRefinements.push({ item, airspace, polygon });
            }
          }
        }
      }
    }

    const keptIds =
      keptBuf && keptCount > 0 ? (keptCount === keptBuf.length ? keptBuf : keptBuf.subarray(0, keptCount)) : undefined;
    const cacheGeneration = this.cacheGeneration;

    if (onProgress && pendingRefinements.length > 0) {
      onProgress({ id: requestId, items: [...items], keptIds, cacheGeneration, isFinal: false });

      const refinedItems: AirspaceWorkerItem[] = [];
      for (const pending of pendingRefinements) {
        const fineFootprint = buildAirspaceFootprint(pending.polygon, pending.airspace, { coarse: false });
        if (fineFootprint) {
          pending.item.footprint = fineFootprint;
          setBoundedCache(this.footprintCache, MAX_FOOTPRINT_CACHE_SIZE, pending.item.airspace.id, {
            polygon: pending.polygon,
            footprint: fineFootprint,
          });
          refinedItems.push(pending.item);
        }
      }

      const finalResponse: AirspaceWorkerResponse = {
        id: requestId,
        items: refinedItems,
        cacheGeneration,
        isDelta: true,
      };
      onProgress(finalResponse);
      return finalResponse;
    }

    const singleResponse: AirspaceWorkerResponse = { id: requestId, items, keptIds, cacheGeneration };
    onProgress?.(singleResponse);
    return singleResponse;
  }

  public clear(): void {
    this.invalidateCaches();
    this.lastDateCheckTime = 0;
    this.lastObservedVersion = undefined;
  }

  private getDecodedPolygon(feat: DecodedTileFeature): AirspacePolygonLike {
    if (feat.polygon) {
      return feat.polygon;
    }
    if (feat.rawFeature && feat.tileX !== undefined && feat.tileY !== undefined) {
      const flat = feat.rawFeature.toFlatGeoGeometry(feat.tileX, feat.tileY, AIRSPACE_3D_TILE_ZOOM);
      feat.polygon = { coords: flat.coords, ends: flat.ends, extent: feat.extent };
      // Release raw vector tile feature to free its internal geometry cache; the underlying PBF buffer is freed once all features in the tile are decoded or the tile is evicted from tileCache.
      feat.rawFeature = undefined;
      return feat.polygon;
    }
    return { coords: EMPTY_COORDS, ends: EMPTY_ENDS, extent: feat.extent };
  }

  public fetchDecodedTile(
    x: number,
    y: number,
    _z: number,
    server: AirspaceServer,
  ): Promise<DecodedTileFeature[] | null> {
    const url = getAirspace3dPmtilesUrl(server);
    const cacheKey = `${server}/${x}/${y}`;
    const cached = this.tileCache.get(cacheKey);
    if (cached) {
      // Promote on hit so tileCache acts as an LRU cache.
      this.tileCache.delete(cacheKey);
      this.tileCache.set(cacheKey, cached);
      return cached;
    }

    const gen = this.cacheGeneration;
    const promise = (async (): Promise<DecodedTileFeature[] | null> => {
      try {
        const buffer = await fetchPmtilesTile(url, AIRSPACE_3D_TILE_ZOOM, x, y, undefined, () => {
          this.clear();
        });
        if (buffer == null) {
          return null;
        }
        const tile = new VectorTile(new Uint8Array(buffer));
        const layer = tile.getLayer<AirspaceString>('asp');
        if (!layer) {
          return null;
        }
        const features: DecodedTileFeature[] = [];
        for (const feature of layer) {
          if (feature.type !== FeatureType.POLYGON) {
            continue;
          }
          const [xmin, ymin, xmax, ymax] = feature.geoBbox(x, y, AIRSPACE_3D_TILE_ZOOM);
          const id = Number(feature.id);
          features.push({
            id,
            baseAirspace: toTypedAirspace(feature.properties, id),
            extent: { xmin, ymin, xmax, ymax },
            rawFeature: feature,
            tileX: x,
            tileY: y,
          });
        }
        return features;
      } catch (error) {
        if (gen === this.cacheGeneration) {
          this.tileCache.delete(cacheKey);
        }
        throw error;
      }
    })();

    setBoundedCache(this.tileCache, MAX_TILE_CACHE_SIZE, cacheKey, promise);
    return promise;
  }
}
