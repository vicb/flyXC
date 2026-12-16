import '../location-ctrl-element';
import './airspace3d-element';
import './controls3d-element';
import './flat-airspace3d-element';
import './location3d-element';
import './skyways3d-element';
import './track3d-element';
import './tracking3d-element';
import '@arcgis/map-components/components/arcgis-compass';
import '@arcgis/map-components/components/arcgis-navigation-toggle';
import '@arcgis/map-components/components/arcgis-popup';
import '@arcgis/map-components/components/arcgis-scene';

import Basemap from '@arcgis/core/Basemap';
import esriConfig from '@arcgis/core/config';
import * as arcgisDecorators from '@arcgis/core/core/accessorSupport/decorators.js';
import type { AbortOptions } from '@arcgis/core/core/promiseUtils';
import { watch } from '@arcgis/core/core/reactiveUtils.js';
import Point from '@arcgis/core/geometry/Point';
import BaseElevationLayer, {
  type BaseElevationLayerProperties,
  type FetchTileOptions,
} from '@arcgis/core/layers/BaseElevationLayer';
import ElevationLayer from '@arcgis/core/layers/ElevationLayer';
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer';
import SceneLayer from '@arcgis/core/layers/SceneLayer';
import type ElevationSampler from '@arcgis/core/layers/support/ElevationSampler';
import type { ElevationTileData } from '@arcgis/core/layers/support/types';
import TileLayer from '@arcgis/core/layers/TileLayer';
import VectorTileLayer from '@arcgis/core/layers/VectorTileLayer';
import WebTileLayer from '@arcgis/core/layers/WebTileLayer';
import Map from '@arcgis/core/Map';
import SunLighting from '@arcgis/core/views/3d/environment/SunLighting';
import VirtualLighting from '@arcgis/core/views/3d/environment/VirtualLighting';
import type SceneView from '@arcgis/core/views/SceneView';
import type { ArcgisPopup } from '@arcgis/map-components/components/arcgis-popup';
import type { ArcgisScene } from '@arcgis/map-components/components/arcgis-scene';
import { clamp, type LatLon, type LatLonAlt, type Track } from '@flyxc/common';
import { alertController } from '@ionic/core/components';
import type { PropertyValues, TemplateResult } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, query, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { when } from 'lit/directives/when.js';
import type { UnsubscribeHandle } from 'micro-typed-events';
import { connect } from 'pwa-helpers';

import * as msg from '../../logic/messages';
import { selectUse3d } from '../../redux/airspace-slice';
import { selectLoadingApi, selectTimeSec, setApiLoading, setTimeSec, setView3d } from '../../redux/app-slice';
import { selectAltitudeMultiplier, selectUseSunLighting } from '../../redux/arcgis-slice';
import { selectCountry, selectIsFromFfvl, selectIsSmallScreen } from '../../redux/browser-slice';
import { setCurrentLiveId } from '../../redux/live-track-slice';
import {
  selectLocation,
  selectLocationMode,
  selectStartLocation,
  selectZoom,
  setCurrentLocation,
  setCurrentZoom,
  setLocationMode,
} from '../../redux/location-slice';
import { selectActiveTrackId } from '../../redux/selectors/active-track';
import { selectChartMaxTimeSec, selectChartMinTimeSec, selectHasChartTrack } from '../../redux/selectors/chart';
import { selectLookAtLatLonAlt, selectTrackLatLonAlt } from '../../redux/selectors/position';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { selectAllTracks, selectCurrentTrackId, selectLockOnPilot, setCurrentTrackId } from '../../redux/track-slice';
import { type Airspace3dElement, MIN_3D_ZOOM } from './airspace3d-element';
import type { FlatAirspace3dElement } from './flat-airspace3d-element';

const POPUP_DOCK_OPTIONS = { buttonEnabled: false };

@customElement('map3d-element')
export class Map3dElement extends connect(store)(LitElement) {
  @state()
  private tracks: Track[] = [];
  @state()
  protected currentTrackId?: string;
  @state()
  protected activeTrackId?: string;
  @state()
  private multiplier = 1;
  @state()
  private timeSec = 0;
  @state()
  private sunEnabled = false;
  @state()
  private graphicsLayer?: GraphicsLayer;
  @state()
  private gndGraphicsLayer?: GraphicsLayer;
  @state()
  private elevationSampler?: ElevationSampler;
  @state()
  private apiLoaded = false;
  @state()
  private country?: string;
  @state()
  private isFromFfvl = false;
  @state()
  private is3dAirspace = false;
  @state()
  private use3dAirspace = true;

  // ArcGis objects.
  private map?: Map;
  @state()
  private view?: SceneView;
  // Elevation layer with exaggeration.
  private elevationLayer?: BaseElevationLayer;
  @query('arcgis-scene')
  private scene?: ArcgisScene;
  @query('airspace3d-element')
  private airspace?: Airspace3dElement;
  @query('flat-airspace3d-element')
  private flatAirspace?: FlatAirspace3dElement;
  private basemaps: Record<string, string | Basemap | null> = {
    Satellite: null,
    OpenTopoMap: null,
    'IGN France': null,
    Topo: 'topo-3d',
  };

  private subscriptions: UnsubscribeHandle[] = [];
  private previousLookAt?: LatLonAlt;
  private cameraRafId?: number;
  private updateCamera = false;
  private lastSunTimeSec?: number;
  private handleLocationTimer?: number;
  private pendingLocation?: LatLon;
  private readonly adRatio = selectIsSmallScreen(store.getState()) ? 0.7 : 1;

  stateChanged(state: RootState): void {
    this.tracks = selectAllTracks(state);
    this.apiLoaded = !selectLoadingApi(state);
    this.timeSec = selectTimeSec(state);
    this.currentTrackId = selectCurrentTrackId(state);
    this.activeTrackId = selectActiveTrackId(state);
    this.multiplier = selectAltitudeMultiplier(state);
    this.updateCamera = selectLockOnPilot(state);
    this.sunEnabled = selectUseSunLighting(state);
    this.country = selectCountry(state);
    this.isFromFfvl = selectIsFromFfvl(state);
    this.use3dAirspace = selectUse3d(state);
    this.updateAirspaceMode();
  }

  private updateAirspaceMode(): void {
    const is3d = this.use3dAirspace && (this.view?.zoom ?? 0) >= MIN_3D_ZOOM;
    if (this.is3dAirspace !== is3d) {
      this.is3dAirspace = is3d;
    }
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.has('currentTrackId') && this.currentTrackId != null) {
      this.centerOnMarker(16);
    } else if (changedProps.has('activeTrackId')) {
      this.previousLookAt = selectLookAtLatLonAlt(store.getState())(this.timeSec);
    } else if (changedProps.has('timeSec')) {
      if (this.updateCamera && this.previousLookAt && this.view && !this.view.interacting) {
        this.cameraRafId ??= requestAnimationFrame(() => {
          this.cameraRafId = undefined;
          this.syncCameraToPilot();
        });
      } else {
        this.previousLookAt = selectLookAtLatLonAlt(store.getState())(this.timeSec);
      }
    }

    if (changedProps.has('sunEnabled')) {
      this.createLighting();
      changedProps.delete('sunEnabled');
    }

    if (this.sunEnabled && changedProps.has('timeSec')) {
      if (this.lastSunTimeSec == null || Math.abs(this.timeSec - this.lastSunTimeSec) >= 300) {
        this.lastSunTimeSec = this.timeSec;
        (this.view?.environment?.lighting as any)?.set('date', new Date(this.timeSec * 1000));
      }
    }

    if (changedProps.has('multiplier')) {
      changedProps.delete('multiplier');
      if (this.elevationLayer) {
        this.map?.ground.layers.remove(this.elevationLayer);
        this.elevationLayer = new ExaggeratedElevationLayer({ multiplier: this.multiplier });
        this.map?.ground.layers.add(this.elevationLayer);
      }
    }

    // Timestamp and active-track updates should not cause a template re-render.
    changedProps.delete('timeSec');
    changedProps.delete('activeTrackId');

    // Note: `LitElement#shouldUpdate()` is always true
    return changedProps.size === 0 ? false : super.shouldUpdate(changedProps);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.subscriptions.forEach((sub) => sub());
    this.subscriptions.length = 0;
    this.flushLocation();
    if (this.cameraRafId != null) {
      cancelAnimationFrame(this.cameraRafId);
      this.cameraRafId = undefined;
    }
    this.elevationSampler = undefined;
    this.view = undefined;
    this.is3dAirspace = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.apiLoaded = false;
    store.dispatch(setApiLoading(true));
    // Add Arcgis CSS
    const linkHref = `${esriConfig.assetsPath}/esri/themes/light/main.css`;
    if (document.querySelector(`link[href*="${linkHref}"]`) == null) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = linkHref;
      document.head.appendChild(link);
    }
  }

  protected willUpdate(): void {
    if (this.map) {
      return;
    }

    this.elevationLayer = new ExaggeratedElevationLayer({ multiplier: this.multiplier });

    const labelLayer = new SceneLayer({
      portalItem: { id: '002ce369070544f4ba55886efee41983' },
      elevationInfo: { mode: 'relative-to-ground', offset: 1 },
    });
    void labelLayer.when(() => {
      labelLayer.elevationInfo = { mode: 'relative-to-ground', offset: 1 };
    });

    this.basemaps.Satellite = new Basemap({
      baseLayers: [
        new TileLayer({
          portalItem: { id: '10df2279f9684e4a9f6a7f08febac2a9' },
          url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer',
        }),
      ],
      referenceLayers: [labelLayer],
      title: 'sat',
      id: 'sat',
    });

    this.map = new Map({
      basemap: this.basemaps.Satellite,
      ground: { layers: [this.elevationLayer] },
    });

    this.graphicsLayer = new GraphicsLayer({ elevationInfo: { mode: 'absolute-height' } });
    this.gndGraphicsLayer = new GraphicsLayer({
      elevationInfo: { mode: 'on-the-ground' },
      // Keep ground icons (e.g. location dot) at a constant pixel size across zoom levels.
      screenSizePerspectiveEnabled: false,
    });
    this.map.addMany([this.graphicsLayer, this.gndGraphicsLayer]);
  }

  firstUpdated(): void {
    const scene = this.scene;
    if (!scene) {
      return;
    }
    const view = scene.view;
    view.environment = {
      starsEnabled: false,
      atmosphereEnabled: true,
    } as any;
    this.view = view;
    this.createLighting();

    this.subscriptions.push(
      msg.centerMap.subscribe((ll) => this.center(ll)),
      msg.centerZoomMap.subscribe((ll, delta) => this.centerZoom(ll, delta)),
      msg.trackGroupsAdded.subscribe(() => this.centerOnMarker(view.zoom)),
      msg.trackGroupsRemoved.subscribe(() => this.centerOnMarker(view.zoom)),
      msg.geoLocation.subscribe((latLon, userInitiated) => this.geolocation(latLon, userInitiated)),
    );

    view
      .when(() => {
        store.dispatch(setApiLoading(false));
        if (!this.isConnected) {
          return;
        }

        if (this.tracks.length) {
          // Zoom to tracks when there are some.
          this.centerOnMarker(16);
        } else {
          const location = selectLocation(store.getState());
          const zoom = selectZoom(store.getState());
          this.center({ ...location, alt: 0 }, zoom);
        }

        const samplerWatch = watch(
          () => view.groundView?.elevationSampler,
          (sampler) => {
            this.elevationSampler = sampler ?? undefined;
          },
          { initial: true },
        );
        this.subscriptions.push(() => samplerWatch.remove());

        const centerWatch = watch(
          () => view.center,
          (point?: Point) => {
            if (point) {
              this.handleLocation({ lat: point.latitude ?? 0, lon: point.longitude ?? 0 });
            }
          },
        );
        this.subscriptions.push(() => centerWatch.remove());

        const zoomWatch = watch(
          () => (view.zoom ?? 0) >= MIN_3D_ZOOM,
          () => {
            this.updateAirspaceMode();
          },
          { initial: true },
        );
        this.subscriptions.push(() => zoomWatch.remove());
      })
      .catch(async (e) => {
        store.dispatch(setApiLoading(false));
        if (e.name.includes('webgl')) {
          const alert = await alertController.create({
            header: 'WebGL Error',
            message: 'Sorry, 3d requires WebGL which does not seem to be supported on your platform.',
            buttons: [
              {
                text: 'Ok',
                role: 'cancel',
              },
            ],
          });
          await alert.present();
          store.dispatch(setView3d(false));
        }
      });

    // Set the active track when clicking on a track, marker, label.
    view.on('click', async (e) => {
      this.airspace?.setPickable(true);
      let results: any[];
      try {
        ({ results } = await view.hitTest(e));
      } finally {
        this.airspace?.setPickable(false);
      }

      const trackHit = results.find(
        (r) => r.graphic?.attributes?.trackId != null || r.graphic?.attributes?.liveTrackId != null,
      );
      if (trackHit) {
        const graphic = trackHit.graphic;
        const hitPoint = trackHit.mapPoint
          ? { lat: trackHit.mapPoint.latitude ?? 0, lon: trackHit.mapPoint.longitude ?? 0 }
          : undefined;
        msg.clickSceneView.emit(graphic, scene, hitPoint);
        // The trackId is set on tracks and pilots (not on live tracks).
        const trackId = graphic.attributes?.trackId;
        if (trackId != null) {
          store.dispatch(setCurrentTrackId(trackId));
        }
      } else if (this.is3dAirspace) {
        const hitPoints: Parameters<Airspace3dElement['handleClick']>[0] = results
          .filter((r) => r.graphic?.attributes?.isAirspace && r.mapPoint)
          .map((r) => ({
            lat: r.mapPoint.latitude ?? 0,
            lon: r.mapPoint.longitude ?? 0,
            z: r.mapPoint.z,
            category: r.graphic.attributes.category,
          }));
        if (e.mapPoint) {
          hitPoints.push({
            lat: e.mapPoint.latitude ?? 0,
            lon: e.mapPoint.longitude ?? 0,
            z: e.mapPoint.z,
          });
        }
        void this.airspace?.handleClick(hitPoints, scene);
      } else if (e.mapPoint) {
        void this.flatAirspace?.handleClick({ lat: e.mapPoint.latitude ?? 0, lon: e.mapPoint.longitude ?? 0 }, scene);
      }
    });

    // Unlock follow mode when the user drags the 3D scene.
    view.on('drag', () => {
      if (selectLocationMode(store.getState()) === 'follow') {
        store.dispatch(setLocationMode('show'));
      }
    });

    // Horizontal wheel movements update the timestamp.
    view.on('mouse-wheel', (e) => {
      if (e.native.deltaX == 0 || e.native.deltaY != 0) {
        // Capture only X scroll (either physical of shift + wheel).
        return;
      }
      const state = store.getState();
      if (!selectHasChartTrack(state)) {
        return;
      }
      const direction = Math.sign(e.native.deltaX);
      const minTimeSec = selectChartMinTimeSec(state);
      const maxTimeSec = selectChartMaxTimeSec(state);
      const delta = direction * Math.max(1, Math.round((maxTimeSec - minTimeSec) / 300));
      const ts = clamp(selectTimeSec(state) + delta, minTimeSec, maxTimeSec);
      store.dispatch(setTimeSec(ts));
      e.stopPropagation();
    });

    this.basemaps.OpenTopoMap = new Basemap({
      baseLayers: [
        new WebTileLayer({
          urlTemplate: 'https://{subDomain}.tile.opentopomap.org/{level}/{col}/{row}.png',
          subDomains: ['a', 'b', 'c'],
          copyright:
            'Map tiles by <a href="https://opentopomap.org/">OpenTopoMap</a>, ' +
            'under <a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>. ' +
            'Data by <a href="http://openstreetmap.org/">OpenStreetMap</a>, ' +
            'under <a href="http://creativecommons.org/licenses/by-sa/3.0">CC BY SA</a>.',
        }),
      ],
      title: 'otm',
      id: 'otm',
    });

    this.basemaps['IGN France'] = new Basemap({
      baseLayers: [
        new VectorTileLayer({
          url: 'https://data.geopf.fr/annexes/ressources/vectorTiles/styles/PLAN.IGN/classique.json',
        }),
      ],
      title: 'IGN',
      id: 'ignfr',
    });
  }

  private createLighting() {
    this.lastSunTimeSec = this.timeSec;
    if (this.view?.environment) {
      if (this.sunEnabled) {
        this.view.environment.lighting = new SunLighting({
          date: new Date(this.timeSec * 1000),
          cameraTrackingEnabled: false,
        });
      } else {
        this.view.environment.lighting = new VirtualLighting();
      }
    }
  }

  private syncCameraToPilot(): void {
    const prev = this.previousLookAt;
    const lookAt = (this.previousLookAt = selectLookAtLatLonAlt(store.getState())(this.timeSec));
    if (!lookAt || !prev || !this.updateCamera || !this.view || this.view.interacting) {
      return;
    }
    const dLat = lookAt.lat - prev.lat;
    const dLon = lookAt.lon - prev.lon;
    const dAlt = lookAt.alt - prev.alt;
    if (dLat || dLon || dAlt) {
      const camera = this.view.camera.clone();
      camera.position.latitude = (camera.position.latitude ?? 0) + dLat;
      camera.position.longitude = (camera.position.longitude ?? 0) + dLon;
      camera.position.z = (camera.position.z ?? 0) + dAlt * this.multiplier;
      this.view.camera = camera;
    }
  }

  // Center the map on the position and optionally set the zoom.
  private center(latLon: LatLonAlt, zoom?: number): void {
    this.previousLookAt = latLon;
    if (this.view?.center) {
      const { lat, lon, alt } = latLon;
      this.view.center = new Point({ latitude: lat, longitude: lon, z: alt });
      if (zoom != null) {
        this.view.zoom = zoom;
      }
    }
  }

  private centerZoom(ll: LatLonAlt, delta: number): void {
    if (this.view) {
      this.center(ll, this.view.zoom + (delta < 0 ? 0.3 : -0.3));
    }
  }

  private centerOnMarker(zoom?: number): void {
    const latLon = selectTrackLatLonAlt(store.getState())(this.timeSec);
    this.previousLookAt = latLon;
    if (latLon && this.view) {
      const { lat, lon, alt } = latLon;
      this.view.goTo(
        {
          target: new Point({ latitude: lat, longitude: lon, z: this.multiplier * alt }),
          zoom: zoom ?? this.view.zoom,
          heading: this.view.camera.heading,
          tilt: this.view.camera.tilt,
        },
        {
          animate: false,
        },
      );
    }
  }

  // Center the map on the user location:
  // - if they have not yet interacted with the map,
  // - or if the request was initiated by them (i.e. from the menu).
  private geolocation({ lat, lon }: LatLon, userInitiated: boolean): void {
    if (this.view) {
      const center = this.view.center;
      const start = selectStartLocation(store.getState());
      if (userInitiated || (center?.latitude == start.lat && center?.longitude == start.lon)) {
        this.center({ lat, lon, alt: 0 });
      }
    }
  }

  protected render(): TemplateResult {
    return html`
      <style>
        #layers {
          font:
            18px Roboto,
            arial,
            sans-serif !important;
        }
        #map3d {
          --arcgis-view-color-focus: transparent;
        }
        .top-right-controls {
          position: absolute;
          top: 5px;
          right: 2px;
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 10px;
        }
        .top-right-controls location-ctrl-element {
          --location-ctrl-size: 32px;
          --location-ctrl-radius: 0px;
        }
        .ad {
          position: absolute;
          box-shadow: none;
          bottom: 10px;
          left: 50%;
          transform: translate(-50%, 0);
          z-index: 0;
        }
        .ad img {
          filter: drop-shadow(0 0 2px #fff) drop-shadow(0 0 4px #fff);
        }
      </style>
      <arcgis-scene id="map3d" .map=${this.map} camera-tilt="80" popup-disabled>
        <arcgis-popup
          slot="popup"
          .dockEnabled=${false}
          .dockOptions=${POPUP_DOCK_OPTIONS}
          include-default-actions-disabled
          hide-collapse-button
          @contextmenu=${(e: Event) => e.preventDefault()}
          @arcgisPropertyChange=${(e: CustomEvent<{ name: string }>) => {
            if (e.detail.name === 'open' && !(e.target as ArcgisPopup).open) {
              store.dispatch(setCurrentLiveId(undefined));
              this.airspace?.clearHighlight();
            }
          }}
        ></arcgis-popup>
        <controls3d-element></controls3d-element>
        <div class="top-right-controls">
          <select id="layers" @change=${(e: any) => this.map?.set('basemap', this.basemaps[e.target.value])}>
            ${Object.getOwnPropertyNames(this.basemaps).map((name) => html`<option value="${name}">${name}</option>`)}
          </select>
          <arcgis-compass></arcgis-compass>
          <arcgis-navigation-toggle></arcgis-navigation-toggle>
          <location-ctrl-element></location-ctrl-element>
        </div>
        ${when(
          this.country === 'FR' && !this.isFromFfvl,
          () =>
            html`<a class="ad" href="https://ruedelair.com/" target="_blank">
              <img
                width="${Math.round(220 * this.adRatio)}"
                height="${Math.round(42 * this.adRatio)}"
                src="/static/img/ruedelair.svg"
                alt="Rue de l'Air"
              />
            </a>`,
        )}
      </arcgis-scene>
      <skyways3d-element .map=${this.map}></skyways3d-element>
      <flat-airspace3d-element .map=${this.map} .enabled=${!this.is3dAirspace}></flat-airspace3d-element>
      <airspace3d-element
        .map=${this.map}
        .view=${this.view}
        .sampler=${this.elevationSampler}
        .enabled=${this.is3dAirspace}
      ></airspace3d-element>
      ${when(
        this.graphicsLayer != null && this.apiLoaded,
        () =>
          html`<location3d-element .gndLayer=${this.gndGraphicsLayer}></location3d-element>
            <tracking3d-element
              .layer=${this.graphicsLayer}
              .gndLayer=${this.gndGraphicsLayer}
              .sampler=${this.elevationSampler}
            >
            </tracking3d-element>
            ${repeat(
              this.tracks,
              (track) => track.id,
              (track) =>
                html`<track3d-element
                  .track=${track}
                  .layer=${this.graphicsLayer}
                  .gndLayer=${this.gndGraphicsLayer}
                ></track3d-element>`,
            )} `,
      )}
    `;
  }

  private handleLocation(center: LatLon): void {
    this.pendingLocation = center;
    clearTimeout(this.handleLocationTimer);
    this.handleLocationTimer = window.setTimeout(() => this.flushLocation(), 250);
  }

  private flushLocation(): void {
    clearTimeout(this.handleLocationTimer);
    this.handleLocationTimer = undefined;
    if (this.pendingLocation) {
      store.dispatch(setCurrentLocation(this.pendingLocation));
      store.dispatch(setCurrentZoom(this.view?.zoom ?? 10));
      this.pendingLocation = undefined;
    }
  }

  createRenderRoot(): HTMLElement {
    return this;
  }
}

@arcgisDecorators.subclass()
class ExaggeratedElevationLayer extends BaseElevationLayer {
  @arcgisDecorators.property()
  multiplier = 1;
  @arcgisDecorators.property()
  _elevation: ElevationLayer | undefined;

  constructor(properties: BaseElevationLayerProperties & { multiplier: number }) {
    super(properties);
    this.multiplier = properties.multiplier;
  }

  async load(options?: AbortOptions | null | undefined): Promise<this> {
    this._elevation = new ElevationLayer({
      url: 'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer',
    });
    const loadPromise = this._elevation.load(options);
    this.addResolvingPromise(loadPromise);
    return this;
  }

  async fetchTile(level: number, row: number, col: number, options?: FetchTileOptions): Promise<ElevationTileData> {
    if (!this._elevation) {
      return {} as any;
    }
    const data = await this._elevation.fetchTile(level, row, col, options);
    for (let i = 0; i < data.values.length; i++) {
      // Cast to make it writable, as the type is readonly.
      (data.values as any)[i] *= this.multiplier;
    }
    return data;
  }
}
