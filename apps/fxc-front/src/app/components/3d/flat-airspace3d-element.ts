import VectorTileLayer from '@arcgis/core/layers/VectorTileLayer';
import type Map from '@arcgis/core/Map';
import type { ArcgisScene } from '@arcgis/map-components/components/arcgis-scene';
import type { AirspaceTyped, LatLon } from '@flyxc/common';
import {
  ASP_COLOR_DANGER,
  ASP_COLOR_OTHER,
  ASP_COLOR_PROHIBITED,
  ASP_COLOR_RESTRICTED,
  Class,
  fetchPmtilesTile,
  getAirspaceOverrides,
  getAirspacePmtilesUrl,
  getEffectiveAirspaceDate,
  MAX_AIRSPACE_TILE_ZOOM,
  Type,
} from '@flyxc/common';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import { destroyLayer, openAirspacePopup } from '../../logic/airspace3d-graphics';
import { getAirspaceList, getAirspaceListHtml } from '../../logic/airspaces';
import * as airspaces from '../../redux/airspace-slice';
import * as app from '../../redux/app-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { selectCurrentTrack } from '../../redux/track-slice';

@customElement('flat-airspace3d-element')
export class FlatAirspace3dElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  map!: Map;
  @property({ type: Boolean })
  enabled = false;

  @state()
  private maxAltitude = 1000;
  @state()
  private showAirspace = false;
  @state()
  private showClasses: Class[] = [];
  @state()
  private showTypes: Type[] = [];
  @state()
  private opacity = 70;
  @state()
  private effectiveHour = 0;

  private hasTrack = false;
  private timeSec = 0;
  private layer?: VectorTileLayer;

  stateChanged(state: RootState): void {
    this.maxAltitude = airspaces.selectMaxAltitude(state);
    this.showAirspace = airspaces.selectShowAirspaces(state);
    this.showClasses = airspaces.selectShowClasses(state);
    this.showTypes = airspaces.selectShowTypes(state);
    this.opacity = airspaces.selectOpacity(state);
    this.hasTrack = selectCurrentTrack(state) != null;
    this.timeSec = app.selectTimeSec(state);
    // Overrides depend at most on the UTC hour (e.g. Chambery 11:00 UTC transition),
    // so bucketing by hour avoids tearing down the VectorTileLayer on every playback tick
    // or unrelated track reference change.
    this.effectiveHour = Math.floor(getEffectiveAirspaceDate(this.hasTrack, this.timeSec).getTime() / 3_600_000);
  }

  protected shouldUpdate(): boolean {
    this.setupLayer();
    return false;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeLayer();
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.requestUpdate();
  }

  public async handleClick(latLon: LatLon, scene: ArcgisScene) {
    if (!this.showAirspace || !this.enabled) {
      return;
    }
    const airspaces = await getAirspaceList({
      latLon,
      altitude: this.maxAltitude,
      visibleClasses: this.showClasses,
      visibleTypes: this.showTypes,
      date: getEffectiveAirspaceDate(this.hasTrack, this.timeSec),
    });
    if (airspaces.length > 0) {
      await openAirspacePopup(scene, latLon, getAirspaceListHtml(airspaces));
    }
  }

  private removeLayer() {
    this.layer = destroyLayer(this.map, this.layer);
  }

  private setupLayer() {
    this.removeLayer();

    if (!this.map || !this.showAirspace || !this.enabled) {
      return;
    }

    this.layer = new VectorTileLayer({
      style: buildAirspaceVectorTileStyle({
        maxAltitude: this.maxAltitude,
        showClasses: this.showClasses,
        showTypes: this.showTypes,
        opacity: this.opacity,
        date: this.hasTrack ? new Date(this.effectiveHour * 3_600_000) : new Date(),
      }),
    });
    // `sourceNameToSource` is an internal ArcGIS property populated when the style loads.
    (this.layer as any).on?.('load-style', () => {
      const source = (this.layer as any)?.sourceNameToSource?.asp;
      if (source) {
        const url = getAirspacePmtilesUrl(import.meta.env.VITE_AIRSPACE_SERVER);
        source.requestTile = (level: number, row: number, col: number, options?: { signal?: AbortSignal }) =>
          fetchPmtilesTile(url, level, col, row, options?.signal);
      }
    });
    this.map.add(this.layer);
  }

  createRenderRoot(): HTMLElement {
    return this;
  }
}

/**
 * Builds the Mapbox v8 style specification for the 3D flat airspace VectorTileLayer.
 *
 * Bakes date-specific `icaoClass`, `type`, and `floorM` overrides (by feature `id`) into
 * Mapbox `match` expressions so visibility (`floorM <= maxAltitude`) and fill colors reflect the active date.
 */
export function buildAirspaceVectorTileStyle({
  maxAltitude,
  showClasses,
  showTypes,
  opacity,
  date,
  overrides: overridesMap,
}: {
  maxAltitude: number;
  showClasses: Class[];
  showTypes: Type[];
  opacity: number;
  date: Date;
  overrides?: globalThis.Map<number, Partial<AirspaceTyped>>;
}) {
  const overrides = [...(overridesMap ?? getAirspaceOverrides(date))];
  const overrideExpr = (field: 'icaoClass' | 'type' | 'floorM'): any => {
    const pairs = overrides.flatMap(([id, o]) => (o[field] !== undefined ? [id, o[field]] : []));
    return pairs.length > 0 ? ['match', ['id'], ...pairs, ['get', field]] : ['get', field];
  };
  const icaoClassExpr = overrideExpr('icaoClass');
  const typeExpr = overrideExpr('type');
  const floorMExpr = overrideExpr('floorM');

  const visibilityFilters: any[] = [];
  if (showTypes.includes(Type.Other)) {
    // https://community.esri.com/t5/arcgis-javascript-maps-sdk-questions/bug-in-vectortilelayer-stlyling-mapbox-styles/m-p/1334083#M82365
    visibilityFilters.push(['boolean', true]);
  } else {
    for (const cl of showClasses) {
      visibilityFilters.push(['==', icaoClassExpr, cl]);
    }
    for (const type of showTypes) {
      visibilityFilters.push(['==', typeExpr, type]);
    }
    if (showTypes.includes(Type.Restricted)) {
      visibilityFilters.push(['==', typeExpr, Type.LowAltitudeOverflightRestriction]);
    }
  }

  return {
    version: 8,
    sources: {
      asp: {
        type: 'vector',
        // Handled via `load-style` (`source.requestTile`), never fetched directly.
        tiles: ['https://pmtiles.local/{z}/{x}/{y}.pbf'],
        minzoom: 0,
        maxzoom: MAX_AIRSPACE_TILE_ZOOM,
      },
    },
    layers: [
      {
        id: 'asp',
        source: 'asp',
        'source-layer': 'asp',
        type: 'fill',
        paint: {
          'fill-color': [
            'match',
            icaoClassExpr,
            [Class.A, Class.B, Class.C, Class.D],
            ASP_COLOR_PROHIBITED,
            [Class.E, Class.F, Class.G],
            ASP_COLOR_RESTRICTED,
            [
              'match',
              typeExpr,
              [Type.CTR, Type.TMA, Type.ATZ, Type.CTA, Type.Prohibited],
              ASP_COLOR_PROHIBITED,
              [Type.TMZ, Type.RMZ, Type.GlidingSector, Type.Restricted, Type.LowAltitudeOverflightRestriction],
              ASP_COLOR_RESTRICTED,
              Type.Danger,
              ASP_COLOR_DANGER,
              ASP_COLOR_OTHER,
            ],
          ],
          'fill-opacity': opacity / 100,
          'fill-outline-color': '#aaaaaa',
        },
        filter: ['all', ['any', ...visibilityFilters], ['<=', floorMExpr, maxAltitude]],
      },
    ],
  };
}
