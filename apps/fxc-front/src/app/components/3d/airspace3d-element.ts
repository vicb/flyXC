import { watch } from '@arcgis/core/core/reactiveUtils.js';
import Polyline from '@arcgis/core/geometry/Polyline';
import Graphic from '@arcgis/core/Graphic';
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer';
import type ElevationSampler from '@arcgis/core/layers/support/ElevationSampler';
import type ArcgisMap from '@arcgis/core/Map';
import type LineSymbol3D from '@arcgis/core/symbols/LineSymbol3D';
import type MeshSymbol3D from '@arcgis/core/symbols/MeshSymbol3D';
import type LayerView from '@arcgis/core/views/layers/LayerView';
import type SceneView from '@arcgis/core/views/SceneView';
import type { ArcgisScene } from '@arcgis/map-components/components/arcgis-scene';
import {
  AIRSPACE_DRAW_ORDER,
  AirspaceColorCategory,
  type AirspaceFilter,
  type AirspaceTyped,
  type Bounds2D,
  boundsDistanceSquaredKm,
  clamp,
  DEG_TO_RAD,
  FNV1A_OFFSET_BASIS,
  fnv1aMix,
  FREE_FLIGHT_FILTER,
  getEffectiveAirspaceDate,
  getEffectiveAirspaceHour,
  MAX_AIRSPACE_TILE_ZOOM,
  RESERVED_AIRSPACE_ID_MAX,
} from '@flyxc/common';
import type { PropertyValues } from 'lit';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import {
  createGroundSampler,
  getVisibleTileCoverage,
  MAX_TILES_3D,
  MIN_3D_ZOOM,
} from '../../logic/airspace3d-coverage';
import {
  type CachedAirspaceItem,
  createAirspaceFillSymbol,
  createAirspaceLineSymbol,
  destroyGraphics,
  destroyLayer,
  findMatching3dItem,
  openAirspacePopup,
  sortClickedAirspaces,
  syncCategoryGraphic,
} from '../../logic/airspace3d-graphics';
import {
  type AirspaceMeshData,
  computeGroundSignature,
  createMesh,
  extrudeAirspaceFootprint,
  mergeContourPaths,
  mergeMeshData,
} from '../../logic/airspace3d-mesh';
import { AirspaceMeshCache } from '../../logic/airspace3d-mesh-cache';
import { getAirspaceList, getAirspaceListHtml } from '../../logic/airspaces';
import { DistanceUnit } from '../../logic/units';
import * as airspaces from '../../redux/airspace-slice';
import * as app from '../../redux/app-slice';
import * as arcgis from '../../redux/arcgis-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { selectCurrentTrack } from '../../redux/track-slice';
import { selectAltitudeUnit } from '../../redux/units-slice';
import Airspace3dWorker from '../../workers/airspace3d?worker';
import {
  Airspace3dProcessor,
  type AirspaceWorkerRequest,
  type AirspaceWorkerResponse,
} from '../../workers/airspace3d-processor';

export { createGroundSampler, getVisibleTileCoverage, MAX_TILES_3D, MIN_3D_ZOOM };

// Debounce after camera settles (stationary) before querying/rebuilding airspaces.
const VIEW_REFRESH_DEBOUNCE_MS = 100;
// Throttle interval while actively panning so destination airspaces stream in mid-drag.
const PAN_REFRESH_THROTTLE_MS = 350;
// Debounce terrain DEM updates before re-extruding ground-referenced airspaces.
const SAMPLER_REFRESH_DEBOUNCE_MS = 450;

const FILTER_PROPS = ['map', 'view', 'enabled', 'showAirspace', 'maxAltitude', 'filter', 'effectiveHour'];

/**
 * Lit component managing 3D extruded airspace volumes in an ArcGIS SceneView when zoomed in >= {@link MIN_3D_ZOOM}.
 */
@customElement('airspace3d-element')
export class Airspace3dElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  map!: ArcgisMap;
  @property({ attribute: false })
  view?: SceneView;
  @property({ attribute: false })
  sampler?: ElevationSampler;
  @property({ type: Boolean })
  enabled = true;

  @state()
  private maxAltitude = 1000;
  @state()
  private showAirspace = false;
  @state()
  private filter: AirspaceFilter = FREE_FLIGHT_FILTER;
  @state()
  private opacity = 70;
  @state()
  private multiplier = 1;
  @state()
  private hasTrack = false;
  @state()
  private effectiveHour = 0;

  private timeSec = 0;
  private altitudeUnit = DistanceUnit.Meters;
  private graphicsLayer?: GraphicsLayer;
  private graphicsLayerView?: LayerView;
  private groundLineLayer?: GraphicsLayer;
  private groundLineLayerView?: LayerView;
  private categoryGraphics = new Map<AirspaceColorCategory, Graphic>();
  private categorySymbols = new Map<AirspaceColorCategory, MeshSymbol3D>();
  private categoryLineGraphics = new Map<AirspaceColorCategory, Graphic>();
  private categoryFloorLineGraphics = new Map<AirspaceColorCategory, Graphic>();
  private categoryGroundLineGraphics = new Map<AirspaceColorCategory, Graphic>();
  private categoryLineSymbols = new Map<AirspaceColorCategory, LineSymbol3D>();
  private categoryFloorLineSymbols = new Map<AirspaceColorCategory, LineSymbol3D>();
  private highlightGraphic?: Graphic;
  private highlightedAirspaceId?: number;
  // Incremented on each click so that a stale click does not highlight after a newer one.
  private clickSeq = 0;
  private highlightedMeshData?: AirspaceMeshData;
  private categoryBuckets = new Map(
    AIRSPACE_DRAW_ORDER.map((c) => [c, { parts: [] as AirspaceMeshData[], sigHash: 0 }]),
  );
  private meshCache = new AirspaceMeshCache();
  private currentAirspaces: CachedAirspaceItem[] = [];
  private lastQueryKey?: string;
  private viewHandles: Array<{ remove: () => void }> = [];
  private samplerHandle?: { remove: () => void };
  private refreshTimer?: number;
  private samplerTimer?: number;
  private buildGeneration = 0;
  private patchedDepthCache?: { cache: any; orig: (...args: unknown[]) => unknown };
  private worker?: Worker;
  private fallbackProcessor?: Airspace3dProcessor;
  private pendingWorkerResolvers = new Map<number, (res: AirspaceWorkerResponse) => void>();
  private workerCacheGeneration?: number;

  stateChanged(state: RootState): void {
    this.maxAltitude = airspaces.selectMaxAltitude(state);
    this.showAirspace = airspaces.selectShowAirspaces(state);
    this.filter = airspaces.selectAirspaceFilter(state);
    this.opacity = airspaces.selectOpacity(state);
    this.multiplier = arcgis.selectAltitudeMultiplier(state);
    const track = selectCurrentTrack(state);
    this.hasTrack = track != null;
    this.timeSec = app.selectTimeSec(state);
    this.effectiveHour = getEffectiveAirspaceHour(this.hasTrack, this.timeSec);
    this.altitudeUnit = selectAltitudeUnit(state);
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.has('view')) {
      this.restoreDepthCache();
      this.setupViewWatchers();
      this.graphicsLayerView = undefined;
    }

    if (changedProps.has('sampler')) {
      this.terrainRevision++;
      this.setupSamplerWatcher();
    }

    if (!this.map || !this.showAirspace || !this.enabled) {
      this.clearLayer();
      return false;
    }

    const filterOrMapChanged = FILTER_PROPS.some((k) => changedProps.has(k));

    if (filterOrMapChanged) {
      this.lastQueryKey = undefined;
      this.scheduleRefresh(true);
    } else if (changedProps.has('multiplier') || changedProps.has('sampler')) {
      if (this.currentAirspaces.length > 0) {
        this.rebuildMeshes(changedProps.has('multiplier') ? (changedProps.has('sampler') ? 'all' : 'rescale') : 'ground');
      } else {
        this.scheduleRefresh(true);
      }
    } else if (changedProps.has('opacity')) {
      this.updateGraphicOpacities();
    }

    return false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.setupViewWatchers();
    this.setupSamplerWatcher();
    if (this.map && this.view && this.showAirspace && this.enabled && !this.graphicsLayer) {
      this.scheduleRefresh(true);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.teardownViewWatchers();
    this.samplerHandle?.remove();
    this.samplerHandle = undefined;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    clearTimeout(this.samplerTimer);
    this.clearLayer();
    this.worker?.terminate();
    this.worker = undefined;
    this.fallbackProcessor?.clear();
    this.fallbackProcessor = undefined;
    this.pendingWorkerResolvers.clear();
    this.workerCacheGeneration = undefined;
  }

  /**
   * Controls whether 3D airspace graphics participate in SceneView raycasts and depth clamping.
   * Keep disabled during camera navigation so dragging always anchors to terrain.
   */
  public setPickable(pickable: boolean): void {
    if (pickable && !this.enabled) {
      return;
    }
    const uid = this.graphicsLayerView?.uid;
    const groundUid = this.groundLineLayerView?.uid;
    const stage = (this.view as any)?.stage;
    const stageLayers = stage?._layers as Record<string, any> | undefined;
    if ((!uid && !groundUid) || !stageLayers) {
      return;
    }
    for (const sl of Object.values(stageLayers)) {
      if (sl?.apiLayerViewUid === uid || (groundUid && sl?.apiLayerViewUid === groundUid)) {
        sl.pickable = pickable;
      }
    }
    const depthCache = stage?.renderer?.navigationDepthCache;
    if (!pickable && depthCache && this.patchedDepthCache?.cache !== depthCache) {
      this.restoreDepthCache();
      this.patchedDepthCache = { cache: depthCache, orig: depthCache.getMinimalDepthForArea };
      depthCache.getMinimalDepthForArea = () => null;
    }
  }

  private restoreDepthCache(): void {
    if (this.patchedDepthCache) {
      this.patchedDepthCache.cache.getMinimalDepthForArea = this.patchedDepthCache.orig;
      this.patchedDepthCache = undefined;
    }
  }

  /**
   * Clears any currently active 3D airspace highlight graphic.
   */
  public clearHighlight(cancelPending = true): void {
    if (cancelPending) {
      this.clickSeq++;
    }
    this.highlightedAirspaceId = undefined;
    this.highlightedMeshData = undefined;
    if (this.highlightGraphic) {
      const g = this.highlightGraphic;
      this.highlightGraphic = undefined;
      this.graphicsLayer?.remove(g);
      g.destroy?.();
    }
  }

  /**
   * Highlights the selected 3D airspace volume while its popup is displayed.
   */
  public highlightAirspace(item: CachedAirspaceItem): void {
    this.clearHighlight(false);
    const meshData =
      item.meshData ??
      (item.footprint
        ? extrudeAirspaceFootprint(
            item.footprint,
            item.airspace,
            createGroundSampler(this.sampler, this.multiplier),
            { cullBounds: this.getCullWindow(item.polygon.extent)?.cullBounds },
          )
        : null);
    if (!meshData || meshData.positions.length === 0 || meshData.faces.length === 0) {
      return;
    }
    this.highlightedAirspaceId = item.airspace.id;
    this.highlightedMeshData = meshData;
    this.highlightGraphic = new Graphic({
      geometry: createMesh(meshData.positions, meshData.faces, meshData.floorFaceStart, this.multiplier),
      symbol: createAirspaceFillSymbol(item.category ?? AirspaceColorCategory.Other, 0.8),
      attributes: { isAirspace: true, isAirspaceHighlight: true, multiplier: this.multiplier },
    });
    this.ensureGraphicsLayer().add(this.highlightGraphic);
  }

  /**
   * Queries 2D airspace vector tiles at the 3D hit locations returned by ArcGIS `SceneView.hitTest`,
   * opens a popup at the closest matching 3D hit point, then highlights the primary matched 3D volume.
   *
   * The highlight is deferred to the next macrotask after the popup opens because building its mesh
   * is synchronous and would otherwise delay the popup.
   */
  public async handleClick(
    hitPoints: Array<{ lat: number; lon: number; z?: number; category?: AirspaceColorCategory }>,
    scene: ArcgisScene,
  ): Promise<void> {
    if (!this.showAirspace || !this.enabled || hitPoints.length === 0) {
      return;
    }

    const clickSeq = ++this.clickSeq;
    const date = getEffectiveAirspaceDate(this.hasTrack, this.timeSec);
    const airspaces = new Map<number, AirspaceTyped>();
    let popupPoint: { lat: number; lon: number; z?: number; category?: AirspaceColorCategory } | undefined;

    for (const pt of hitPoints) {
      const list = await getAirspaceList({
        latLon: { lat: pt.lat, lon: pt.lon },
        altitude: this.maxAltitude,
        marginPx: Number.isFinite(pt.z) ? 3 : 0,
        filter: this.filter,
        date,
      });

      if (list.length > 0) {
        popupPoint ??= pt;
        for (const asp of list) {
          if (!airspaces.has(asp.id)) {
            airspaces.set(asp.id, asp);
          }
        }
      }
    }

    if (clickSeq !== this.clickSeq) {
      return;
    }
    this.clearHighlight();
    if (airspaces.size > 0 && popupPoint) {
      const highlightSeq = this.clickSeq;
      const list = Array.from(airspaces.values());
      const matches = new Map(list.map((asp) => [asp.id, findMatching3dItem(this.currentAirspaces, asp, popupPoint)]));
      const hasZ = Number.isFinite(popupPoint.z);
      const clickAltM = popupPoint.z! / (this.multiplier || 1);
      const gndAltM = hasZ ? createGroundSampler(this.sampler, this.multiplier)(popupPoint.lon, popupPoint.lat) : 0;
      sortClickedAirspaces(list, matches, hasZ, clickAltM, gndAltM, popupPoint);
      await openAirspacePopup(scene, popupPoint, getAirspaceListHtml(list, this.altitudeUnit), popupPoint.z);
      const hitItem = matches.get(list[0].id);
      if (hitItem && highlightSeq === this.clickSeq) {
        setTimeout(() => {
          if (highlightSeq === this.clickSeq) {
            const current = this.currentAirspaces.find((i) => i.airspace.id === hitItem.airspace.id);
            if (current) {
              this.highlightAirspace(current);
            }
          }
        });
      }
    } else {
      await scene.closePopup?.();
    }
  }

  private setupSamplerWatcher(): void {
    this.samplerHandle?.remove();
    this.samplerHandle = this.sampler?.on('changed', () => {
      this.terrainRevision++;
      if (!this.showAirspace || !this.currentAirspaces.some((a) => a.airspace.floorRefGnd || a.airspace.topRefGnd)) {
        return;
      }
      clearTimeout(this.samplerTimer);
      this.samplerTimer = window.setTimeout(() => this.rebuildMeshes('ground'), SAMPLER_REFRESH_DEBOUNCE_MS);
    });
  }

  private setupViewWatchers(): void {
    this.teardownViewWatchers();
    if (!this.view) {
      return;
    }
    this.viewHandles.push(
      watch(
        () => this.view?.stationary,
        (stationary) => {
          if (stationary && this.showAirspace) {
            this.scheduleRefresh(false);
          }
        },
      ),
      watch(
        () => this.view?.center,
        () => {
          // While actively panning (stationary === false), throttle refreshes using refreshTimer
          // so destination airspaces stream in instead of waiting until the pan stops.
          if (this.showAirspace && this.view && !this.view.stationary && this.refreshTimer == null) {
            this.refreshTimer = window.setTimeout(() => {
              this.refreshTimer = undefined;
              void this.refreshView();
            }, PAN_REFRESH_THROTTLE_MS);
          }
        },
      ),
      watch(
        () => {
          const z = this.view?.zoom;
          if (!Number.isFinite(z)) {
            return -2;
          }
          return (z ?? 0) < MIN_3D_ZOOM ? -1 : Math.floor(Math.min(z ?? 0, MAX_AIRSPACE_TILE_ZOOM));
        },
        (zoomBucket) => {
          if (this.showAirspace) {
            this.scheduleRefresh(zoomBucket < 0);
          }
        },
      ),
    );
  }

  private teardownViewWatchers(): void {
    for (const h of this.viewHandles) {
      h.remove();
    }
    this.viewHandles.length = 0;
  }

  private scheduleRefresh(immediate: boolean): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    if (immediate) {
      void this.refreshView();
    } else {
      this.refreshTimer = window.setTimeout(() => {
        this.refreshTimer = undefined;
        void this.refreshView();
      }, VIEW_REFRESH_DEBOUNCE_MS);
    }
  }

  private createManagedGraphicsLayer(
    mode: 'absolute-height' | 'on-the-ground',
    isCurrent: (layer: GraphicsLayer) => boolean,
    onLayerView: (layerView: LayerView) => void,
  ): GraphicsLayer {
    const layer = new GraphicsLayer({ elevationInfo: { mode } });
    this.map.add(layer);
    void this.view?.whenLayerView?.(layer)?.then((layerView) => {
      if (isCurrent(layer)) {
        onLayerView(layerView);
        this.setPickable(false);
      }
    });
    return layer;
  }

  private ensureGraphicsLayer(): GraphicsLayer {
    this.graphicsLayer ??= this.createManagedGraphicsLayer(
      'absolute-height',
      (layer) => this.graphicsLayer === layer,
      (layerView) => {
        this.graphicsLayerView = layerView;
      },
    );
    return this.graphicsLayer;
  }

  private ensureGroundLineLayer(): GraphicsLayer {
    this.groundLineLayer ??= this.createManagedGraphicsLayer(
      'on-the-ground',
      (layer) => this.groundLineLayer === layer,
      (layerView) => {
        this.groundLineLayerView = layerView;
      },
    );
    return this.groundLineLayer;
  }

  private removeGraphicsLayer(): void {
    this.clearHighlight();
    this.restoreDepthCache();
    this.currentAirspaces.length = 0;
    destroyGraphics(this.categoryGraphics.values());
    this.categoryGraphics.clear();
    destroyGraphics(this.categoryLineGraphics.values());
    this.categoryLineGraphics.clear();
    destroyGraphics(this.categoryFloorLineGraphics.values());
    this.categoryFloorLineGraphics.clear();
    destroyGraphics(this.categoryGroundLineGraphics.values());
    this.categoryGroundLineGraphics.clear();
    this.categorySymbols.clear();
    this.categoryLineSymbols.clear();
    this.categoryFloorLineSymbols.clear();
    this.graphicsLayerView = undefined;
    this.groundLineLayerView = undefined;
    this.lastQueryKey = undefined;
    this.graphicsLayer = destroyLayer(this.map, this.graphicsLayer);
    this.groundLineLayer = destroyLayer(this.map, this.groundLineLayer);
  }

  private resolvePendingWorkers(beforeGeneration?: number): void {
    for (const [gen, resolve] of this.pendingWorkerResolvers) {
      if (beforeGeneration == null || gen < beforeGeneration) {
        this.pendingWorkerResolvers.delete(gen);
        resolve({ id: gen, items: [] });
      }
    }
  }

  private clearLayer(): void {
    this.buildGeneration++;
    this.resolvePendingWorkers();
    this.removeGraphicsLayer();
  }

  private getWorker(): Worker | undefined {
    if (typeof Worker === 'undefined') {
      return undefined;
    }
    if (!this.worker) {
      this.worker = new Airspace3dWorker();
      this.worker.onmessage = (event: MessageEvent<AirspaceWorkerResponse>) => {
        const res = event.data;
        this.applyWorkerResponse(res);
        const resolver = this.pendingWorkerResolvers.get(res.id);
        if (resolver && (res.isFinal ?? true)) {
          this.pendingWorkerResolvers.delete(res.id);
          resolver(res);
        }
      };
      this.worker.onerror = (err) => {
        console.error('Airspace3d Worker error:', err);
        this.lastQueryKey = undefined;
        this.workerCacheGeneration = undefined;
        this.resolvePendingWorkers();
        this.worker?.terminate();
        this.worker = undefined;
      };
    }
    return this.worker;
  }

  private cachedCullWindow?: { cullKey: number; cullBounds: Bounds2D };
  private terrainRevision = 0;

  private hydrateFromCache(item: CachedAirspaceItem): void {
    const cullKey = this.getCullWindow(item.polygon.extent)?.cullKey;
    const cached = this.meshCache.get(item.airspace, item.footprint?.lod ?? 1, cullKey);
    item.meshData = cached?.meshData;
    item.groundSignature = cached?.groundSignature;
    item.meshLod = cached?.meshLod;
    item.cullKey = cached?.cullKey;
  }

  private applyWorkerResponse(response: AirspaceWorkerResponse): void {
    if (response.id !== this.buildGeneration || !this.showAirspace) {
      return;
    }

    if (response.error) {
      console.error('Airspace3d Worker error:', response.error);
      this.lastQueryKey = undefined;
      return;
    }

    if (response.cacheGeneration !== undefined && response.cacheGeneration !== this.workerCacheGeneration) {
      this.meshCache.clear();
      this.workerCacheGeneration = response.cacheGeneration;
    }

    if (response.isDelta) {
      const deltaMap = new Map<number, CachedAirspaceItem>();
      for (const item of response.items) {
        deltaMap.set(item.airspace.id, item);
      }
      for (const item of this.currentAirspaces) {
        const delta = deltaMap.get(item.airspace.id);
        if (delta) {
          item.footprint = delta.footprint;
          this.hydrateFromCache(item);
        }
      }
    } else if (response.keptIds && response.keptIds.length > 0) {
      const prevById = new Map<number, CachedAirspaceItem>();
      for (const item of this.currentAirspaces) {
        prevById.set(item.airspace.id, item);
      }
      const nextAirspaces: CachedAirspaceItem[] = [];
      for (const id of response.keptIds) {
        const existing = prevById.get(id);
        if (existing) {
          if (existing.meshData == null || this.getCullWindow(existing.polygon.extent)?.cullKey !== existing.cullKey) {
            this.hydrateFromCache(existing);
          }
          nextAirspaces.push(existing);
        }
      }
      for (const item of response.items as CachedAirspaceItem[]) {
        this.hydrateFromCache(item);
        nextAirspaces.push(item);
      }
      this.currentAirspaces = nextAirspaces;
    } else {
      this.currentAirspaces = response.items as CachedAirspaceItem[];
      for (const item of this.currentAirspaces) {
        this.hydrateFromCache(item);
      }
    }

    this.rebuildMeshes('all');
  }

  private async refreshView(): Promise<void> {
    if (!this.map || !this.showAirspace || !this.enabled) {
      return;
    }

    if (!this.view || !((this.view.zoom ?? 0) >= MIN_3D_ZOOM)) {
      this.clearLayer();
      return;
    }

    const { tiles, bounds } = getVisibleTileCoverage(this.view);
    if (tiles.length === 0 || !bounds) {
      return;
    }

    const date = getEffectiveAirspaceDate(this.hasTrack, this.timeSec);
    const tilesKey = tiles.map((t) => `${t.z}/${t.x}/${t.y}`).join(',');
    const boundsKey = [
      Math.round(bounds.xmin * 5),
      Math.round(bounds.ymin * 5),
      Math.round(bounds.xmax * 5),
      Math.round(bounds.ymax * 5),
    ].join(',');
    const dateKey = this.hasTrack ? String(this.effectiveHour) : '';
    const queryKey = `${tilesKey}|${boundsKey}|${this.maxAltitude}|${this.filter.classes.join(',')}|${this.filter.types.join(',')}|${this.filter.showOpenClassE ? 1 : 0}|${dateKey}`;
    if (queryKey === this.lastQueryKey && this.graphicsLayer) {
      if (this.currentAirspaces.some((i) => this.getCullWindow(i.polygon.extent)?.cullKey !== i.cullKey)) {
        this.rebuildMeshes('all');
      }
      return;
    }

    const generation = ++this.buildGeneration;
    this.resolvePendingWorkers(generation);

    let knownIds: Uint32Array | undefined;
    if (this.workerCacheGeneration !== undefined && this.currentAirspaces.length > 0) {
      const ids = new Uint32Array(this.currentAirspaces.length);
      let count = 0;
      for (const item of this.currentAirspaces) {
        if (item.airspace.id > RESERVED_AIRSPACE_ID_MAX && (item.footprint.lod ?? 1) >= 1) {
          ids[count++] = item.airspace.id;
        }
      }
      if (count > 0) {
        knownIds = count === ids.length ? ids : ids.subarray(0, count);
      }
    }

    const request: AirspaceWorkerRequest = {
      id: generation,
      tiles,
      bounds,
      maxAltitude: this.maxAltitude,
      filter: this.filter,
      dateMs: date.getTime(),
      tileServer: import.meta.env.VITE_AIRSPACE_SERVER,
      ...(knownIds ? { knownIds, cacheGeneration: this.workerCacheGeneration } : {}),
    };

    this.lastQueryKey = queryKey;
    const worker = this.getWorker();
    if (worker) {
      await new Promise<AirspaceWorkerResponse>((resolve) => {
        this.pendingWorkerResolvers.set(generation, resolve);
        worker.postMessage(request);
      });
    } else {
      this.fallbackProcessor ??= new Airspace3dProcessor();
      const response = await this.fallbackProcessor.process(request);
      this.applyWorkerResponse(response);
    }
  }

  private getCategorySymbol = (category: AirspaceColorCategory): MeshSymbol3D => {
    let symbol = this.categorySymbols.get(category);
    if (!symbol) {
      const alpha = clamp((this.opacity / 100) * 0.45, 0.05, 0.45);
      symbol = createAirspaceFillSymbol(category, alpha);
      this.categorySymbols.set(category, symbol);
    }
    return symbol;
  };

  private getCategoryLineSymbol = (category: AirspaceColorCategory): LineSymbol3D => {
    let symbol = this.categoryLineSymbols.get(category);
    if (!symbol) {
      symbol = createAirspaceLineSymbol(category, this.opacity);
      this.categoryLineSymbols.set(category, symbol);
    }
    return symbol;
  };

  private getCategoryFloorLineSymbol = (category: AirspaceColorCategory): LineSymbol3D => {
    let symbol = this.categoryFloorLineSymbols.get(category);
    if (!symbol) {
      symbol = createAirspaceLineSymbol(category, this.opacity, true);
      this.categoryFloorLineSymbols.set(category, symbol);
    }
    return symbol;
  };

  /**
   * Rebuilds 3D airspace geometry and updates GPU graphics layers.
   *
   * Performance Architecture:
   * 1. Selective re-extrusion, regional culling & Distance LOD: Pure MSL airspaces are extruded once and cached permanently.
   *    Ground-referenced airspaces re-extrude only when their terrain signature changes, oversized polygons (> 4°) cull
   *    to a quantized window around the view center, and distant airspaces skip ridge refinement (> 30 km) and contours (> 40 km).
   * 2. Category Batch Merging: Concatenates meshes and contours into at most 4 Mesh + 4 solid 3D ceiling
   *    Polyline + 4 dashed 3D floor Polyline + 4 dashed ground-draped Polyline graphics.
   * 3. FNV-1a Signature Hashing: Skips GPU graphic reallocation when a category's signature is unchanged.
   */
  private rebuildMeshes(mode: 'all' | 'ground' | 'rescale'): void {
    if (!this.map || !this.showAirspace) {
      return;
    }

    const layer = this.ensureGraphicsLayer();
    const onlyGroundRef = mode === 'ground';
    const dirtyCategories = mode === 'rescale' ? undefined : this.extrudeStaleItems(onlyGroundRef);
    if (dirtyCategories && onlyGroundRef && dirtyCategories.size === 0) {
      return;
    }

    if (this.highlightGraphic && this.highlightedAirspaceId != null) {
      const highlightedItem = this.currentAirspaces.find((i) => i.airspace.id === this.highlightedAirspaceId);
      if (!highlightedItem?.meshData) {
        this.clearHighlight();
      } else if (
        highlightedItem.meshData !== this.highlightedMeshData ||
        this.highlightGraphic.attributes?.multiplier !== this.multiplier
      ) {
        this.highlightAirspace(highlightedItem);
      }
    }

    this.populateCategoryBuckets();
    this.syncCategoryGraphics(layer, dirtyCategories && onlyGroundRef ? dirtyCategories : AIRSPACE_DRAW_ORDER);
  }

  private getCullWindow(extent?: Bounds2D | null): { cullKey: number; cullBounds: Bounds2D } | undefined {
    if (!extent || (extent.xmax - extent.xmin <= 4 && extent.ymax - extent.ymin <= 4)) {
      return undefined;
    }
    const lon = this.view?.center?.longitude ?? this.view?.camera?.position?.longitude;
    const lat = this.view?.center?.latitude ?? this.view?.camera?.position?.latitude;
    if (lon == null || lat == null) {
      return undefined;
    }
    const qLon = Math.round(lon / 2) * 2;
    const qLat = Math.round(lat / 2) * 2;
    const cullKey = (qLon + 180) * 1024 + (qLat + 90);
    if (this.cachedCullWindow?.cullKey !== cullKey) {
      this.cachedCullWindow = {
        cullKey,
        cullBounds: { xmin: qLon - 6.5, xmax: qLon + 6.5, ymin: qLat - 4.5, ymax: qLat + 4.5 },
      };
    }
    return this.cachedCullWindow;
  }

  /**
   * Re-extrudes cached footprints whose terrain signature, culling window, or LOD changed, returning the affected categories.
   */
  private extrudeStaleItems(onlyGroundRef: boolean): Set<AirspaceColorCategory> {
    const sampleGroundZ = createGroundSampler(this.sampler, this.multiplier);
    const dirtyCategories = new Set<AirspaceColorCategory>();
    const camLon = this.view?.camera?.position?.longitude ?? this.view?.center?.longitude;
    const camLat = this.view?.camera?.position?.latitude ?? this.view?.center?.latitude;
    const cosLat = camLat != null ? Math.cos(camLat * DEG_TO_RAD) : 0.707;
    const maxRidgeDistKm2 = 30 * 30;
    const maxContourDistKm2 = 40 * 40;

    for (const item of this.currentAirspaces) {
      if (!item.footprint) {
        continue;
      }
      const isGroundRef = item.airspace.floorRefGnd || item.airspace.topRefGnd;
      if (onlyGroundRef && !isGroundRef && item.meshData != null) {
        continue;
      }

      let maxRidgePasses: number | undefined;
      let skipContours = false;
      if (camLon != null && camLat != null && item.polygon.extent) {
        const dist2 = boundsDistanceSquaredKm(item.polygon.extent, camLon, camLat, cosLat);
        if (isGroundRef && dist2 > maxRidgeDistKm2) {
          maxRidgePasses = 0;
        }
        if (dist2 > maxContourDistKm2) {
          skipContours = true;
        }
      }

      const cullWindow = this.getCullWindow(item.polygon.extent);
      const cullKey = cullWindow?.cullKey;
      const cullBounds = cullWindow?.cullBounds;
      const sig = isGroundRef
        ? cullKey != null
          ? this.terrainRevision
          : computeGroundSignature(item.polygon, sampleGroundZ)
        : undefined;
      const targetLod = item.footprint.lod ?? 1;
      const hasContours =
        item.meshData?.topContourPaths != null ||
        item.meshData?.floorContourPaths != null ||
        item.meshData?.groundContourPaths != null;
      if (
        item.meshData != null &&
        item.meshLod === targetLod &&
        item.cullKey === cullKey &&
        (!isGroundRef || item.groundSignature === sig) &&
        (skipContours || hasContours)
      ) {
        continue;
      }

      const meshData = extrudeAirspaceFootprint(item.footprint, item.airspace, sampleGroundZ, {
        maxRidgePasses,
        skipContours,
        cullBounds,
      });
      dirtyCategories.add(item.category);
      if (meshData) {
        item.meshData = meshData;
        item.groundSignature = sig;
        item.meshLod = targetLod;
        item.cullKey = cullKey;
        this.meshCache.set(item.airspace, { meshData, groundSignature: sig, meshLod: targetLod, cullKey });
      } else {
        item.meshData = undefined;
        item.meshLod = undefined;
        item.cullKey = undefined;
      }
    }

    return dirtyCategories;
  }

  /**
   * Groups extruded meshes into per-category buckets and computes their FNV-1a signature hashes.
   */
  private populateCategoryBuckets(): void {
    const multInt = Math.round(this.multiplier * 100);
    const baseSig = fnv1aMix(fnv1aMix(FNV1A_OFFSET_BASIS, multInt), this.workerCacheGeneration ?? 0);
    for (const bucket of this.categoryBuckets.values()) {
      bucket.parts.length = 0;
      bucket.sigHash = baseSig;
    }
    for (const item of this.currentAirspaces) {
      if (!item.meshData) {
        continue;
      }
      const bucket = this.categoryBuckets.get(item.category);
      if (bucket) {
        bucket.parts.push(item.meshData);
        let h = fnv1aMix(bucket.sigHash, item.airspace.id);
        h = fnv1aMix(h, item.groundSignature ?? 0);
        h = fnv1aMix(h, item.meshLod ?? 0);
        h = fnv1aMix(h, item.cullKey ?? 0);
        h = fnv1aMix(h, item.airspace.floorM);
        h = fnv1aMix(h, item.airspace.topM);
        const hasContours =
          item.meshData.topContourPaths != null ||
          item.meshData.floorContourPaths != null ||
          item.meshData.groundContourPaths != null;
        bucket.sigHash = fnv1aMix(
          h,
          (item.airspace.floorRefGnd ? 1 : 0) | (item.airspace.topRefGnd ? 2 : 0) | (hasContours ? 4 : 0),
        );
      }
    }
  }

  /**
   * Reconciles merged mesh and contour graphics on `layer` for categories whose signature changed.
   */
  private syncCategoryGraphics(layer: GraphicsLayer, categoriesToUpdate: Iterable<AirspaceColorCategory>): void {
    const toRemove: Graphic[] = [];
    const toAdd: Graphic[] = [];
    const toGroundRemove: Graphic[] = [];
    const toGroundAdd: Graphic[] = [];

    for (const category of categoriesToUpdate) {
      const bucket = this.categoryBuckets.get(category);
      const parts = bucket && bucket.parts.length > 0 ? bucket.parts : null;
      const nextSig = parts ? bucket!.sigHash >>> 0 : 0;
      const prevGraphic = this.categoryGraphics.get(category);
      const prevLineGraphic = this.categoryLineGraphics.get(category);
      const prevFloorLineGraphic = this.categoryFloorLineGraphics.get(category);
      const prevGroundLineGraphic = this.categoryGroundLineGraphics.get(category);
      if (
        (nextSig === 0 && !prevGraphic && !prevLineGraphic && !prevFloorLineGraphic && !prevGroundLineGraphic) ||
        (nextSig !== 0 &&
          prevGraphic?.attributes?.sig === nextSig &&
          prevLineGraphic?.attributes?.sig === nextSig &&
          (!prevFloorLineGraphic || prevFloorLineGraphic.attributes?.sig === nextSig) &&
          (!prevGroundLineGraphic || prevGroundLineGraphic.attributes?.sig === nextSig))
      ) {
        continue;
      }

      const mergedMesh = parts ? mergeMeshData(parts, this.multiplier) : null;
      syncCategoryGraphic(
        this.categoryGraphics,
        category,
        mergedMesh,
        nextSig,
        this.getCategorySymbol,
        { isAirspace: true },
        toAdd,
        toRemove,
      );

      const topContourPaths = parts ? mergeContourPaths(parts, 'topContourPaths', this.multiplier) : [];
      const polyline =
        topContourPaths.length > 0
          ? new Polyline({ paths: topContourPaths, hasZ: true, spatialReference: { wkid: 4326 } })
          : null;
      syncCategoryGraphic(
        this.categoryLineGraphics,
        category,
        polyline,
        nextSig,
        this.getCategoryLineSymbol,
        { isAirspace: true, isAirspaceLine: true },
        toAdd,
        toRemove,
      );

      const floorContourPaths = parts ? mergeContourPaths(parts, 'floorContourPaths', this.multiplier) : [];
      const floorPolyline =
        floorContourPaths.length > 0
          ? new Polyline({ paths: floorContourPaths, hasZ: true, spatialReference: { wkid: 4326 } })
          : null;
      syncCategoryGraphic(
        this.categoryFloorLineGraphics,
        category,
        floorPolyline,
        nextSig,
        this.getCategoryFloorLineSymbol,
        { isAirspace: true, isAirspaceLine: true, isFloorLine: true },
        toAdd,
        toRemove,
      );

      const groundContourPaths = parts ? mergeContourPaths(parts, 'groundContourPaths') : [];
      const groundPolyline =
        groundContourPaths.length > 0
          ? new Polyline({ paths: groundContourPaths, hasZ: false, spatialReference: { wkid: 4326 } })
          : null;
      syncCategoryGraphic(
        this.categoryGroundLineGraphics,
        category,
        groundPolyline,
        nextSig,
        this.getCategoryFloorLineSymbol,
        { isAirspace: true, isAirspaceLine: true, isGroundLine: true },
        toGroundAdd,
        toGroundRemove,
      );
    }

    if (toRemove.length > 0) {
      layer.removeMany(toRemove);
      destroyGraphics(toRemove);
    }
    if (toAdd.length > 0) {
      layer.addMany(toAdd);
    }
    if (toGroundRemove.length > 0) {
      this.groundLineLayer?.removeMany(toGroundRemove);
      destroyGraphics(toGroundRemove);
    }
    if (toGroundAdd.length > 0) {
      this.ensureGroundLineLayer().addMany(toGroundAdd);
    }
    if (toRemove.length > 0 || toAdd.length > 0 || toGroundRemove.length > 0 || toGroundAdd.length > 0) {
      this.setPickable(false);
    }
  }

  private updateGraphicOpacities(): void {
    this.categorySymbols.clear();
    this.categoryLineSymbols.clear();
    this.categoryFloorLineSymbols.clear();
    for (const [category, graphic] of this.categoryGraphics.entries()) {
      graphic.symbol = this.getCategorySymbol(category);
    }
    for (const [category, lineGraphic] of this.categoryLineGraphics.entries()) {
      lineGraphic.symbol = this.getCategoryLineSymbol(category);
    }
    for (const map of [this.categoryFloorLineGraphics, this.categoryGroundLineGraphics]) {
      for (const [category, lineGraphic] of map.entries()) {
        lineGraphic.symbol = this.getCategoryFloorLineSymbol(category);
      }
    }
  }

  createRenderRoot(): HTMLElement {
    return this;
  }
}
