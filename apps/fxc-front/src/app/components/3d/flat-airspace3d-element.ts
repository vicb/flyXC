import VectorTileLayer from '@arcgis/core/layers/VectorTileLayer';
import type Map from '@arcgis/core/Map';
import type MapView from '@arcgis/core/views/MapView';
import type { ArcgisScene } from '@arcgis/map-components/components/arcgis-scene';
import {
  type AirspaceFilter,
  type AirspaceTyped,
  ASP_COLOR_DANGER,
  ASP_COLOR_OTHER,
  ASP_COLOR_PROHIBITED,
  ASP_COLOR_RESTRICTED,
  buildAirspaceMapboxFilter,
  DANGER_TYPES,
  fetchPmtilesTile,
  FREE_FLIGHT_FILTER,
  getAirspaceOverrides,
  getAirspacePmtilesUrl,
  getEffectiveAirspaceDate,
  getEffectiveAirspaceHour,
  type LatLon,
  MAX_AIRSPACE_TILE_ZOOM,
  PROHIBITED_CLASSES,
  PROHIBITED_TYPES,
  RESTRICTED_CLASSES,
  RESTRICTED_TYPES,
} from '@flyxc/common';
import type { PropertyValues } from 'lit';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import { destroyLayer, openAirspacePopup } from '../../logic/airspace3d-graphics';
import {
  BASE_FILL_OPACITY,
  BASE_STROKE_OPACITY,
  getAirspaceLayerOpacity,
  getAirspaceList,
  getAirspaceListHtml,
} from '../../logic/airspaces';
import { DistanceUnit } from '../../logic/units';
import * as airspaces from '../../redux/airspace-slice';
import * as app from '../../redux/app-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { selectCurrentTrack } from '../../redux/track-slice';
import { selectAltitudeUnit } from '../../redux/units-slice';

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
  private filter: AirspaceFilter = FREE_FLIGHT_FILTER;
  @state()
  private opacity = 70;
  @state()
  private effectiveHour = 0;

  private hasTrack = false;
  private timeSec = 0;
  private altitudeUnit = DistanceUnit.Meters;
  private layer?: VectorTileLayer;

  stateChanged(state: RootState): void {
    this.maxAltitude = airspaces.selectMaxAltitude(state);
    this.showAirspace = airspaces.selectShowAirspaces(state);
    this.filter = airspaces.selectAirspaceFilter(state);
    this.opacity = airspaces.selectOpacity(state);
    this.hasTrack = selectCurrentTrack(state) != null;
    this.timeSec = app.selectTimeSec(state);
    // Overrides depend at most on the UTC hour (e.g. Chambery 11:00 UTC transition),
    // so bucketing by hour avoids tearing down the VectorTileLayer on every playback tick
    // or unrelated track reference change.
    this.effectiveHour = getEffectiveAirspaceHour(this.hasTrack, this.timeSec);
    this.altitudeUnit = selectAltitudeUnit(state);
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (!this.map || !this.showAirspace || !this.enabled) {
      this.removeLayer();
      return false;
    }
    const stylePropsChanged =
      changedProps.has('map') ||
      changedProps.has('enabled') ||
      changedProps.has('showAirspace') ||
      changedProps.has('maxAltitude') ||
      changedProps.has('filter') ||
      changedProps.has('effectiveHour');
    if (stylePropsChanged || !this.layer) {
      this.setupLayer();
    } else if (changedProps.has('opacity')) {
      this.layer.opacity = getAirspaceLayerOpacity(this.opacity);
    }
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

  public async handleClick(latLon: LatLon, view: ArcgisScene | MapView) {
    if (!this.showAirspace || !this.enabled) {
      return;
    }
    const airspaces = await getAirspaceList({
      latLon,
      altitude: this.maxAltitude,
      filter: this.filter,
      date: getEffectiveAirspaceDate(this.hasTrack, this.timeSec),
    });
    if (airspaces.length > 0) {
      await openAirspacePopup(view, latLon, getAirspaceListHtml(airspaces, this.altitudeUnit));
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

    // Use per-feature BASE_FILL_OPACITY + composited layer opacity (matching 2D) so overlapping
    // airspaces blend instead of later polygons occluding earlier ones.
    this.layer = new VectorTileLayer({
      opacity: getAirspaceLayerOpacity(this.opacity),
      style: buildAirspaceVectorTileStyle({
        maxAltitude: this.maxAltitude,
        filter: this.filter,
        opacity: BASE_FILL_OPACITY,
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
 * Bakes date-specific `icaoClass`, `type`, `floorM`, and `openClassE` overrides (by feature `id`) into
 * Mapbox `match` expressions so visibility (`floorM <= maxAltitude`, `openClassE`) and fill colors reflect the active date.
 */
export function buildAirspaceVectorTileStyle({
  maxAltitude,
  filter,
  opacity,
  date,
  overrides: overridesMap,
}: {
  maxAltitude: number;
  filter: AirspaceFilter;
  opacity: number;
  date: Date;
  overrides?: globalThis.Map<number, Partial<AirspaceTyped>>;
}) {
  const overrides = [...(overridesMap ?? getAirspaceOverrides(date))];
  const overrideExpr = (
    field: 'icaoClass' | 'type' | 'floorM' | 'openClassE',
    fallback: unknown = ['get', field],
  ): any => {
    const pairs = overrides.flatMap(([id, o]) => (o[field] !== undefined ? [id, o[field]] : []));
    return pairs.length > 0 ? ['match', ['id'], ...pairs, fallback] : fallback;
  };
  const openClassEExpr = overrideExpr('openClassE', ['==', ['get', 'openClassE'], true]);
  const icaoClassExpr = overrideExpr('icaoClass');
  const typeExpr = overrideExpr('type');
  const floorMExpr = overrideExpr('floorM');

  const visibilityFilter = buildAirspaceMapboxFilter({
    filter,
    icaoClassExpr,
    typeExpr,
    openClassEExpr,
  });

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
            [...PROHIBITED_CLASSES],
            ASP_COLOR_PROHIBITED,
            [...RESTRICTED_CLASSES],
            ASP_COLOR_RESTRICTED,
            [
              'match',
              typeExpr,
              [...PROHIBITED_TYPES],
              ASP_COLOR_PROHIBITED,
              [...RESTRICTED_TYPES],
              ASP_COLOR_RESTRICTED,
              [...DANGER_TYPES],
              ASP_COLOR_DANGER,
              ASP_COLOR_OTHER,
            ],
          ],
          'fill-opacity': opacity / 100,
          'fill-outline-color': `rgba(170, 170, 170, ${BASE_STROKE_OPACITY / 100})`,
        },
        filter: ['all', visibilityFilter, ['<=', floorMExpr, maxAltitude]],
      },
    ],
  };
}
