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
  setBoundedCache,
  toTypedAirspace,
  type Type,
} from '@flyxc/common';
import { type IDBPDatabase, openDB } from 'idb';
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
 * so features culled by viewport/altitude/visibility filters or served from IndexedDB skip PBF decoding.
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
 * - Two-tier footprint cache (in-memory L1 + IndexedDB L2, invalidated when remote PMTiles metadata changes).
 * - Progressive LOD (`LOD 0 → LOD 1`) and clearance-scaled grids (`computeTargetGridM`, down to 400m) for
 *   AGL ceilings (`topRefGnd`); single-pass 2000m grids for elevated AGL floors under MSL ceilings; dynamic
 *   ridge subdivision (`refineTerrainCapForRidges`) during DEM extrusion.
 */
export class Airspace3dProcessor {
  private tileCache = new Map<string, Promise<DecodedTileFeature[] | null>>();
  private footprintCache = new Map<number, { polygon: AirspacePolygonLike; footprint: AirspaceFootprint }>();
  private lastRequestId = 0;
  private dbPromise: Promise<IDBPDatabase | null> | null = null;
  private lastDateCheckTime = 0;
  private lastCheckedServer?: AirspaceServer;
  private lastObservedVersion?: string;
  private cacheGeneration = 0;

  private invalidateMemoryCaches(): void {
    this.cacheGeneration++;
    this.footprintCache.clear();
    this.tileCache.clear();
  }

  private invalidateAllCaches(): void {
    this.invalidateMemoryCaches();
    this.lastDateCheckTime = 0;
    void this.withDb((db) => db.clear('footprints'));
  }

  private getDb(): Promise<IDBPDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBPDatabase | null>((resolve) => {
        let openedDb: IDBPDatabase | null = null;
        openDB('flyxc-airspaces-3d', 2, {
          upgrade(db, oldVersion) {
            if (oldVersion < 1) {
              db.createObjectStore('metadata');
              db.createObjectStore('footprints');
            } else {
              // Drop persisted v1 footprints when grid spacing / flatCap reuse rules change.
              if (db.objectStoreNames.contains('footprints')) {
                db.deleteObjectStore('footprints');
              }
              db.createObjectStore('footprints');
            }
          },
          blocked() {
            // Older tab holds v1 open without versionchange handler; bypass IDB rather than hanging tile loads.
            resolve(null);
          },
          blocking: (_currentVersion, _blockedVersion, event) => {
            (event.target as IDBDatabase | null)?.close?.();
            openedDb?.close();
            this.dbPromise = null;
          },
          terminated: () => {
            this.dbPromise = null;
          },
        })
          .then((db) => {
            openedDb = db;
            this.dbPromise = Promise.resolve(db);
            resolve(db);
          })
          .catch(() => {
            this.dbPromise = null;
            resolve(null);
          });
      });
    }
    return this.dbPromise;
  }

  private async checkRemoteDate(server: AirspaceServer): Promise<void> {
    const now = Date.now();
    if (this.lastCheckedServer === server && now - this.lastDateCheckTime < 60_000) {
      return;
    }
    this.lastCheckedServer = server;
    this.lastDateCheckTime = now;
    try {
      const db = await this.getDb();
      const remoteVersion = await getPmtilesVersion(getAirspace3dPmtilesUrl(server));
      if (!remoteVersion) {
        return;
      }
      const storedVersion = db ? await db.get('metadata', 'version') : undefined;
      const hadPreviousVersion = storedVersion != null || this.lastObservedVersion != null;
      const versionChanged = db
        ? storedVersion !== remoteVersion
        : this.lastObservedVersion != null && this.lastObservedVersion !== remoteVersion;

      if (versionChanged) {
        if (hadPreviousVersion) {
          // Bust the client URL only when replacing a known previous version so first-time loads hit CDN cache.
          getPmtilesClient(getAirspace3dPmtilesUrl(server), true);
        }
        this.invalidateMemoryCaches();
        if (db) {
          const tx = db.transaction(['footprints', 'metadata'], 'readwrite');
          await Promise.all([
            tx.objectStore('footprints').clear(),
            tx.objectStore('metadata').put(remoteVersion, 'version'),
            tx.done,
          ]);
        }
      }
      this.lastObservedVersion = remoteVersion;
    } catch {
      // Allow retry on subsequent calls if network threw
      this.lastDateCheckTime = 0;
    }
  }

  private async withDb<T>(fn: (db: IDBPDatabase) => Promise<T>): Promise<T | null> {
    try {
      const db = await this.getDb();
      return db ? await fn(db) : null;
    } catch {
      return null;
    }
  }

  private cacheFootprint(
    id: number,
    entry: { polygon: AirspacePolygonLike; footprint: AirspaceFootprint },
    generation: number,
  ): void {
    if (generation !== this.cacheGeneration) {
      return;
    }
    setBoundedCache(this.footprintCache, MAX_FOOTPRINT_CACHE_SIZE, id, entry);
    void this.withDb((db) => db.put('footprints', entry, id));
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

    // Sync IndexedDB cache with remote PMTiles metadata/ETag
    await this.checkRemoteDate(tileServer);

    let fetchGeneration = this.cacheGeneration;
    let decodedTiles: (DecodedTileFeature[] | null)[];
    const fetchAll = () => Promise.all(tiles.map((t) => this.fetchDecodedTile(t.x, t.y, t.z, tileServer)));
    try {
      decodedTiles = await fetchAll();
      if (fetchGeneration !== this.cacheGeneration && requestId === this.lastRequestId) {
        fetchGeneration = this.cacheGeneration;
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
        if (requestId < this.lastRequestId) {
          return { id: requestId, items: [] };
        }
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

        let cachedFp = this.footprintCache.get(feat.id);
        if (!cachedFp) {
          const idbRecord = await this.withDb<
            { polygon: AirspacePolygonLike; footprint: AirspaceFootprint } | undefined
          >((db) => db.get('footprints', feat.id));
          if (idbRecord && fetchGeneration === this.cacheGeneration) {
            cachedFp = idbRecord;
            setBoundedCache(this.footprintCache, MAX_FOOTPRINT_CACHE_SIZE, feat.id, cachedFp);
          }
        }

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
                this.cacheFootprint(feat.id, { polygon, footprint }, fetchGeneration);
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

    if (onProgress && pendingRefinements.length > 0) {
      onProgress({ id: requestId, items: [...items], isFinal: false });

      const refinedItems: AirspaceWorkerItem[] = [];
      for (const pending of pendingRefinements) {
        if (requestId < this.lastRequestId) {
          return { id: requestId, items: [] };
        }
        const fineFootprint = buildAirspaceFootprint(pending.polygon, pending.airspace, { coarse: false });
        if (fineFootprint) {
          pending.item.footprint = fineFootprint;
          this.cacheFootprint(
            pending.item.airspace.id,
            {
              polygon: pending.polygon,
              footprint: fineFootprint,
            },
            fetchGeneration,
          );
          refinedItems.push(pending.item);
        }
      }

      if (requestId < this.lastRequestId) {
        return { id: requestId, items: [] };
      }

      const finalResponse: AirspaceWorkerResponse = {
        id: requestId,
        items: refinedItems,
        isDelta: true,
      };
      onProgress(finalResponse);
      return finalResponse;
    }

    const singleResponse: AirspaceWorkerResponse = { id: requestId, items };
    onProgress?.(singleResponse);
    return singleResponse;
  }

  public async clear(): Promise<void> {
    this.invalidateMemoryCaches();
    await this.withDb((db) => db.clear('footprints'));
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
          this.invalidateAllCaches();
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
