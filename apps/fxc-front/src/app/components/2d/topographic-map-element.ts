import '../3d/controls3d-element';
import '../3d/flat-airspace3d-element';
import '../3d/skyways3d-element';

import esriConfig from '@arcgis/core/config';
import { watch } from '@arcgis/core/core/reactiveUtils.js';
import Extent from '@arcgis/core/geometry/Extent';
import Point from '@arcgis/core/geometry/Point';
import Polyline from '@arcgis/core/geometry/Polyline';
import Graphic from '@arcgis/core/Graphic';
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer';
import WebTileLayer from '@arcgis/core/layers/WebTileLayer';
import Map from '@arcgis/core/Map';
import SimpleLineSymbol from '@arcgis/core/symbols/SimpleLineSymbol';
import SimpleMarkerSymbol from '@arcgis/core/symbols/SimpleMarkerSymbol';
import MapView from '@arcgis/core/views/MapView';
import { findClosestFix } from '@flyxc/common';
import type { TemplateResult } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import { hasGoogleMapsKey } from '../../apikey';
import { getSearchParams, setUrlParamValue } from '../../logic/history';
import * as msg from '../../logic/messages';
import type { TopographicBasemap } from '../../logic/topographic-map';
import { selectTimeSec, setApiLoading, setTimeSec } from '../../redux/app-slice';
import { setCurrentLocation, setCurrentZoom } from '../../redux/location-slice';
import { selectTrackLatLonAlt } from '../../redux/selectors/position';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import {
  selectAllTracks,
  selectCurrentTrackId,
  selectLockOnPilot,
  selectTrackColors,
  selectTracksExtent,
  setCurrentTrackId,
} from '../../redux/track-slice';
import type { FlatAirspace3dElement } from '../3d/flat-airspace3d-element';
import type { Skyways3dElement } from '../3d/skyways3d-element';
import { TopographicPlanner } from './topographic-planner';

const BASEMAPS = {
  opentopomap: {
    title: 'OpenTopoMap',
    urlTemplate: 'https://a.tile.opentopomap.org/{level}/{col}/{row}.png',
    copyright:
      'Map data © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>, SRTM. ' +
      'Map style © <a href="https://opentopomap.org/">OpenTopoMap</a> (CC BY-SA).',
  },
  ign: {
    title: 'France (IGN)',
    urlTemplate:
      'https://data.geopf.fr/wmts?SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetTile' +
      '&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&FORMAT=image/png&TILEMATRIXSET=PM' +
      '&TILEMATRIX={level}&TILECOL={col}&TILEROW={row}',
    copyright: '© <a href="https://geoservices.ign.fr/planign">IGN — Plan IGN</a>',
  },
};

@customElement('topographic-map-element')
export class TopographicMapElement extends connect(store)(LitElement) {
  @state()
  private basemap: TopographicBasemap = 'opentopomap';
  @state()
  private error = '';

  private view?: MapView;
  private tiles?: WebTileLayer;
  private planner?: TopographicPlanner;
  private trackLayer?: GraphicsLayer;
  private trackMarker?: Graphic;
  private previousState?: RootState;
  private disconnectMapEvents?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this.basemap = getSearchParams().get('basemap') === 'ign' ? 'ign' : 'opentopomap';
    const stylesheet = `${esriConfig.assetsPath}/esri/themes/light/main.css`;
    if (!document.querySelector(`link[href="${stylesheet}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = stylesheet;
      document.head.append(link);
    }
    void this.updateComplete.then(() => {
      if (this.isConnected && !this.view) {
        this.createMap();
      }
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.disconnectMapEvents?.();
    this.disconnectMapEvents = undefined;
    this.planner?.destroy();
    this.view?.destroy();
    this.view = undefined;
    this.planner = undefined;
    this.trackLayer = undefined;
    this.previousState = undefined;
    store.dispatch(setApiLoading(false));
  }

  stateChanged(state: RootState): void {
    if (!this.view?.ready || !this.trackLayer || !this.trackMarker) {
      return;
    }
    const previous = this.previousState;
    this.previousState = state;
    const tracks = selectAllTracks(state);
    const currentTrackId = selectCurrentTrackId(state);
    if (!previous || tracks !== selectAllTracks(previous) || selectCurrentTrackId(previous) !== currentTrackId) {
      const colors = selectTrackColors(state);
      this.trackLayer.removeAll();
      this.trackLayer.addMany(
        tracks
          .filter((track) => track.lat.length > 1)
          .map(
            (track) =>
              new Graphic({
                geometry: new Polyline({
                  paths: [track.lat.map((lat, i) => [track.lon[i], lat])],
                  spatialReference: { wkid: 4326 },
                }),
                symbol: new SimpleLineSymbol({
                  color: colors[track.id],
                  width: track.id === currentTrackId ? 3 : 1.5,
                }),
              }),
          ),
      );
      this.trackLayer.add(this.trackMarker);
    }
    const timeSec = selectTimeSec(state);
    const position = selectTrackLatLonAlt(state)(timeSec);
    this.trackMarker.visible = position != null;
    if (position) {
      this.trackMarker.geometry = new Point({ latitude: position.lat, longitude: position.lon });
      if (selectLockOnPilot(state) && (!previous || selectTimeSec(previous) !== timeSec)) {
        this.view.center = this.trackMarker.geometry as Point;
      }
    }
    this.planner?.update(state.planner);
  }

  createRenderRoot(): HTMLElement {
    return this;
  }

  protected render(): TemplateResult {
    return html`
      <div style="position:absolute;inset:0" data-topographic-view></div>
      <div style="position:absolute;z-index:1;right:12px;top:12px;display:flex;align-items:flex-start;gap:8px">
        <select aria-label="Base map" @change=${this.changeBasemap}>
          <option value="opentopomap" ?selected=${this.basemap === 'opentopomap'}>OpenTopoMap</option>
          <option value="ign" ?selected=${this.basemap === 'ign'}>France (IGN)</option>
          ${hasGoogleMapsKey() ? html`<option value="google">Google Maps</option>` : null}
        </select>
      </div>
      <controls3d-element></controls3d-element>
      <div style="position:absolute;z-index:1;left:8px;top:85px" data-topographic-planner></div>
      ${
        this.error
          ? html`<p role="alert" style="position:absolute;z-index:1;top:45px;right:12px;background:white;padding:8px">
              ${this.error}
            </p>`
          : null
      }
    `;
  }

  private createMap(): void {
    this.error = '';
    this.tiles = new WebTileLayer(BASEMAPS[this.basemap]);
    this.trackLayer = new GraphicsLayer();
    this.trackMarker = new Graphic({
      symbol: new SimpleMarkerSymbol({ color: '#222', size: 9, outline: { color: '#fff' } }),
    });
    const scoreLayer = new GraphicsLayer();
    const routeLayer = new GraphicsLayer();
    const { geolocation, location, start, zoom } = store.getState().location;
    const center = geolocation && location.lat === start.lat && location.lon === start.lon ? geolocation : location;
    const view = (this.view = new MapView({
      container: this.querySelector<HTMLDivElement>('[data-topographic-view]') as HTMLDivElement,
      map: new Map({ basemap: { baseLayers: [this.tiles] }, layers: [this.trackLayer, scoreLayer, routeLayer] }),
      center: [center.lon, center.lat],
      zoom,
      constraints: { minZoom: 3, maxZoom: this.basemap === 'ign' ? 19 : 17, rotationEnabled: false },
    }));
    store.dispatch(setApiLoading(true));
    void view.when(
      () => {
        if (this.view !== view) {
          return;
        }
        this.planner = new TopographicPlanner(
          view,
          routeLayer,
          scoreLayer,
          this.querySelector('[data-topographic-planner]') as HTMLElement,
        );
        this.connectMapEvents(view);
        this.stateChanged(store.getState());
        if (!store.getState().planner.route) {
          this.fitTracks();
        }
        store.dispatch(setApiLoading(false));
      },
      () => {
        if (this.view === view) {
          this.error = 'Could not load the topographic map.';
          store.dispatch(setApiLoading(false));
        }
      },
    );
  }

  private connectMapEvents(view: MapView): void {
    const skyways = document.createElement('skyways3d-element') as Skyways3dElement;
    const airspace = document.createElement('flat-airspace3d-element') as FlatAirspace3dElement;
    if (!view.map) {
      return;
    }
    skyways.map = view.map;
    airspace.map = view.map;
    airspace.enabled = true;
    this.append(skyways, airspace);
    const center = msg.centerMap.subscribe(
      ({ lat, lon }) => (view.center = new Point({ latitude: lat, longitude: lon })),
    );
    const zoom = msg.centerZoomMap.subscribe(({ lat, lon }, delta) => {
      view.center = new Point({ latitude: lat, longitude: lon });
      view.zoom += delta < 0 ? 1 : -1;
    });
    const location = msg.geoLocation.subscribe(({ lat, lon }, userInitiated) => {
      const { location, start } = store.getState().location;
      if (userInitiated || (location.lat === start.lat && location.lon === start.lon)) {
        view.center = new Point({ latitude: lat, longitude: lon });
      }
    });
    const tracks = msg.trackGroupsAdded.subscribe(() => this.fitTracks());
    const click = view.on('click', ({ button, mapPoint }) => {
      if (button === 0 && mapPoint && !store.getState().planner.enabled) {
        const { latitude: lat, longitude: lon } = mapPoint;
        if (lat == null || lon == null) {
          return;
        }
        const found = findClosestFix(selectAllTracks(store.getState()), lat, lon);
        if (found) {
          store.dispatch(setCurrentTrackId(found.track.id));
          store.dispatch(setTimeSec(found.timeSec));
        } else {
          void airspace.handleClick({ lat, lon }, view).catch(() => undefined);
        }
      }
    });
    const stationary = watch(
      () => view.stationary,
      (stationary) => {
        const { latitude, longitude } = view.center ?? {};
        if (stationary && latitude != null && longitude != null) {
          store.dispatch(setCurrentLocation({ lat: latitude, lon: longitude }));
          store.dispatch(setCurrentZoom(view.zoom));
        }
      },
    );
    this.disconnectMapEvents = () => {
      center();
      zoom();
      location();
      tracks();
      click.remove();
      stationary.remove();
      skyways.remove();
      airspace.remove();
    };
  }

  private fitTracks(): void {
    const extent = selectTracksExtent(store.getState());
    if (extent && this.view) {
      void this.view
        .goTo(
          new Extent({
            xmin: extent.sw.lon,
            ymin: extent.sw.lat,
            xmax: extent.ne.lon,
            ymax: extent.ne.lat,
            spatialReference: { wkid: 4326 },
          }),
        )
        .catch(() => undefined);
    }
  }

  private changeBasemap(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'google') {
      const params = getSearchParams();
      params.delete('basemap');
      const query = params.toString();
      void document.querySelector('ion-router')?.push(query ? `/?${query}` : '/');
    } else if ((value === 'ign' || value === 'opentopomap') && this.view?.map?.basemap) {
      this.basemap = value;
      setUrlParamValue('basemap', value);
      const previous = this.tiles;
      this.tiles = new WebTileLayer(BASEMAPS[value]);
      this.view.map.basemap.baseLayers.splice(0, 1, this.tiles);
      previous?.destroy();
      this.view.constraints.maxZoom = value === 'ign' ? 19 : 17;
      this.view.zoom = Math.min(this.view.zoom, this.view.constraints.maxZoom);
    }
  }
}
