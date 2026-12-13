import Color from '@arcgis/core/Color';
import Point from '@arcgis/core/geometry/Point';
import Graphic from '@arcgis/core/Graphic';
import type GraphicsLayer from '@arcgis/core/layers/GraphicsLayer';
import type ElevationSampler from '@arcgis/core/layers/support/ElevationSampler';
import type { ArcgisScene } from '@arcgis/map-components/components/arcgis-scene';
import type { LatLon, LiveTrack } from '@flyxc/common';
import { sampleTrackLatLonAlt } from '@flyxc/common';
import type { PropertyValues } from 'lit';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { UnsubscribeHandle } from 'micro-typed-events';
import { connect } from 'pwa-helpers';

import { isValidElevation } from '../../logic/airspace3d-coverage';
import { destroyGraphics } from '../../logic/airspace3d-graphics';
import type { LiveLineProperties, LivePointProperties } from '../../logic/live-track-geojson';
import { FixType } from '../../logic/live-track-geojson';
import { popupContent } from '../../logic/live-track-popup';
import * as msg from '../../logic/messages';
import { selectLiveTrackAt } from '../../logic/track-click';
import type { Units } from '../../logic/units';
import { formatDurationMin } from '../../logic/units';
import * as app from '../../redux/app-slice';
import * as arcgis from '../../redux/arcgis-slice';
import * as liveTrack from '../../redux/live-track-slice';
import { isTrackChartable } from '../../redux/selectors/chart';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { selectTrackTotal } from '../../redux/track-slice';
import * as unitsSlice from '../../redux/units-slice';
import { getUniqueContrastColor } from '../../styles/track';
import { createPopupContent } from './popup-content';

// A track is considered recent if ended less than timeout ago.
const RECENT_TIMEOUT_MIN = 2 * 60;
const MSG_MARKER_HEIGHT = 30;
/** Debounce delay before re-sampling elevations after terrain tiles update. */
const SAMPLER_REFRESH_DEBOUNCE_MS = 150;

@customElement('tracking3d-element')
export class Tracking3DElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  layer?: GraphicsLayer;
  @property({ attribute: false })
  gndLayer?: GraphicsLayer;
  @property({ attribute: false })
  sampler?: ElevationSampler;

  @state()
  private geojson: any;
  @state()
  private multiplier = 1;
  @state()
  private displayLabels = true;
  // Id of the selected pilot.
  @state()
  private currentId?: string;
  @state()
  private numTracks = 0;
  @state()
  private timeSec = 0;
  @state()
  private liveTrack?: LiveTrack;

  // live tracks.
  private tracks: Graphic[] = [];
  // live track shadows.
  private trackShadows: Graphic[] = [];
  // messages, pilots and texts.
  private markers: Graphic[] = [];
  private positionMarker?: Graphic;
  private positionMarkerAdded = false;
  private positionPoint = new Point({ latitude: 0, longitude: 0, z: 0, hasZ: true });
  private subscriptions: UnsubscribeHandle[] = [];
  /** Subscription handle for terrain elevation updates from {@link sampler}. */
  private samplerHandle?: { remove: () => void };
  /** Pending debounce timer ID for {@link sampler} refresh updates. */
  private samplerTimer?: number;
  private units?: Units;

  private line = {
    type: 'polyline',
    paths: [] as number[][][],
    hasZ: true,
  };

  private trackSymbol = {
    type: 'line-3d',
    symbolLayers: [
      {
        type: 'line',
        size: 1,
        material: { color: [50, 50, 50, 0.6] },
        cap: 'round',
        join: 'round',
        pattern: {
          type: 'style',
          style: 'dash',
        },
      },
    ],
  };

  private msgSymbol = {
    type: 'point-3d',
    symbolLayers: [
      {
        type: 'object',
        width: MSG_MARKER_HEIGHT,
        resource: { href: '/static/models/msg.glb' },
        material: { color: [50, 50, 50, 0.6] },
        anchor: 'relative',
        anchorPosition: { x: 0.1, y: -0.45, z: 0 },
        tilt: 90,
      },
    ],
  };

  private santaSymbol = {
    type: 'point-3d',
    symbolLayers: [
      {
        type: 'object',
        width: MSG_MARKER_HEIGHT,
        resource: { href: '/static/models/santa.glb' },
        material: { color: [50, 50, 50, 0.6] },
        anchor: 'relative',
        tilt: 0,
        heading: 0,
      },
    ],
  };

  private ufoSymbol = {
    type: 'point-3d',
    symbolLayers: [
      {
        type: 'object',
        width: MSG_MARKER_HEIGHT,
        resource: { href: '/static/models/ufo.glb' },
        anchor: 'relative',
        tilt: 0,
        heading: 0,
      },
    ],
  };

  private txtSymbol = {
    type: 'point-3d',
    symbolLayers: [
      {
        type: 'text',
        material: { color: 'black' },
        halo: { color: 'white', size: 1 },
        size: 12,
        text: '',
      },
    ],
  };

  private positionSymbol = {
    type: 'point-3d' as const,
    symbolLayers: [
      {
        type: 'icon' as const,
        size: 12,
        resource: { primitive: 'circle' as const },
        material: { color: '#000' },
        outline: { color: 'white', size: 2 },
      },
    ],
  };

  private removePositionMarker(layer = this.layer): void {
    if (this.positionMarkerAdded && this.positionMarker && layer) {
      layer.removeMany([this.positionMarker]);
      this.positionMarkerAdded = false;
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.subscriptions.forEach((sub) => sub());
    this.subscriptions.length = 0;
    this.samplerHandle?.remove();
    this.samplerHandle = undefined;
    clearTimeout(this.samplerTimer);
    this.samplerTimer = undefined;
    this.removePositionMarker();
    this.positionMarker?.destroy();
    this.positionMarker = undefined;
    if (this.layer) {
      this.layer.removeMany(this.tracks);
      this.layer.removeMany(this.markers);
      destroyGraphics(this.tracks);
      destroyGraphics(this.markers);
      this.tracks.length = 0;
      this.markers.length = 0;
    }
    if (this.gndLayer) {
      this.gndLayer.removeMany(this.trackShadows);
      destroyGraphics(this.trackShadows);
      this.trackShadows.length = 0;
    }
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.subscriptions.push(
      msg.clickSceneView.subscribe((graphic, scene, hitPoint) => this.handleClick(graphic, scene, hitPoint)),
    );
  }

  stateChanged(state: RootState): void {
    this.displayLabels = liveTrack.selectDisplayLabels(state);
    this.geojson = liveTrack.selectGeojson(state);
    this.multiplier = arcgis.selectAltitudeMultiplier(state);
    this.units = unitsSlice.selectUnits(state);
    this.currentId = liveTrack.selectCurrentLiveId(state);
    this.numTracks = selectTrackTotal(state);
    this.timeSec = app.selectTimeSec(state);
    this.liveTrack = liveTrack.selectActiveLiveTrack(state);
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.has('layer')) {
      this.removePositionMarker(changedProps.get('layer') as GraphicsLayer | undefined);
    }

    if (changedProps.has('sampler')) {
      this.samplerHandle?.remove();
      this.samplerHandle = this.sampler?.on('changed', () => {
        clearTimeout(this.samplerTimer);
        this.samplerTimer = window.setTimeout(() => {
          this.updateMarkers();
          this.updatePositionMarker();
        }, SAMPLER_REFRESH_DEBOUNCE_MS);
      });
    }

    if (
      changedProps.has('layer') ||
      changedProps.has('gndLayer') ||
      changedProps.has('geojson') ||
      changedProps.has('multiplier') ||
      changedProps.has('currentId') ||
      changedProps.has('numTracks')
    ) {
      this.updateTracks();
    }

    if (
      changedProps.has('layer') ||
      changedProps.has('sampler') ||
      changedProps.has('geojson') ||
      changedProps.has('multiplier') ||
      changedProps.has('currentId') ||
      changedProps.has('displayLabels')
    ) {
      this.updateMarkers();
    }

    if (
      changedProps.has('layer') ||
      changedProps.has('sampler') ||
      changedProps.has('multiplier') ||
      changedProps.has('timeSec') ||
      changedProps.has('liveTrack')
    ) {
      this.updatePositionMarker();
    }

    return false;
  }

  createRenderRoot(): HTMLElement {
    return this;
  }

  /**
   * Computes the elevation for a marker point by clamping scaled GPS altitude to terrain height.
   *
   * @param point - Geographic location used to query terrain elevation.
   * @param rawAlt - Unscaled track altitude in meters.
   * @returns Clamped `z` coordinate in meters.
   */
  private clampElevation(point: Point, rawAlt: number): number {
    const scaledAlt = rawAlt * this.multiplier;
    const sampled = this.sampler?.queryElevation(point) as Point | null | undefined;
    const z = sampled?.z;
    return isValidElevation(z, this.sampler?.noDataValue) ? Math.max(z, scaledAlt) : scaledAlt;
  }

  // Updates the live tracks from the geojson.
  private updateTracks() {
    if (!this.layer || !this.gndLayer) {
      return;
    }

    const nowSec = Date.now() / 1000;
    const tracks: Graphic[] = [];
    const trackShadows: Graphic[] = [];

    for (const feature of this.geojson.features) {
      if (feature.geometry.type != 'LineString') {
        continue;
      }
      const lineProperties = feature.properties as LiveLineProperties;
      const id = lineProperties.id;
      const isEmergency = lineProperties.isEmergency;
      const ageMin = (nowSec - lineProperties.lastTimeSec) / 60;
      // Recent tracks should be more visible unless there are non-live tracks.
      const hasRecentStyle = ageMin < RECENT_TIMEOUT_MIN && this.numTracks == 0;
      const hasSelectedStyle = id === this.currentId;

      const graphic = new Graphic();
      const shadowGraphic = new Graphic();
      const path =
        this.multiplier === 1
          ? feature.geometry.coordinates
          : feature.geometry.coordinates.map(([lon, lat, z]: number[]) => [lon, lat, z * this.multiplier]);

      this.line.paths[0] = path;
      graphic.set('geometry', this.line);
      shadowGraphic.set('geometry', this.line);

      const color = new Color(lineProperties.isUfo ? '#aaa' : getUniqueContrastColor(id));
      color.a = isEmergency || hasRecentStyle || hasSelectedStyle ? 1 : 0.8;
      const rgba = color.toRgba();
      this.trackSymbol.symbolLayers[0].material.color = rgba;
      this.trackSymbol.symbolLayers[0].size = isEmergency ? 5 : hasSelectedStyle ? 3 : hasRecentStyle ? 2 : 1;
      this.trackSymbol.symbolLayers[0].pattern.style = lineProperties.last ? 'solid' : 'dash';
      graphic.set('symbol', this.trackSymbol);
      graphic.set('attributes', { liveTrackId: id });
      tracks.push(graphic);
      this.trackSymbol.symbolLayers[0].material.color = [50, 50, 50, hasSelectedStyle || hasRecentStyle ? 0.6 : 0.2];
      shadowGraphic.set('symbol', this.trackSymbol);
      trackShadows.push(shadowGraphic);
    }

    this.layer.addMany(tracks);
    this.layer.removeMany(this.tracks);
    destroyGraphics(this.tracks);
    this.tracks = tracks;
    this.gndLayer.addMany(trackShadows);
    this.gndLayer.removeMany(this.trackShadows);
    destroyGraphics(this.trackShadows);
    this.trackShadows = trackShadows;
  }

  /**
   * Updates live marker and label graphics, clamping markers above terrain via {@link sampler}.
   */
  private updateMarkers(): void {
    if (!this.layer) {
      return;
    }

    const nowSec = Date.now() / 1000;
    const markers: Graphic[] = [];

    for (const feature of this.geojson.features) {
      if (feature.geometry.type != 'Point') {
        continue;
      }

      const pointProperties = feature.properties as LivePointProperties;
      const pilotId = pointProperties.pilotId;
      const fixType = pointProperties.fixType;
      const ageMin = Math.round((nowSec - pointProperties.timeSec) / 60);
      const isRecentTrack = ageMin < RECENT_TIMEOUT_MIN;
      const isActive = pilotId === this.currentId;

      let symbol: any;
      let label: string | undefined;

      switch (fixType) {
        case FixType.emergency:
          this.msgSymbol.symbolLayers[0].material.color = [255, 0, 0, 1.0];
          symbol = this.msgSymbol;
          break;
        case FixType.message:
          this.msgSymbol.symbolLayers[0].material.color = [255, 255, 0, isActive || isRecentTrack ? 1 : 0.7];
          symbol = this.msgSymbol;
          break;
        case FixType.pilot:
          {
            const heading = pointProperties.heading ?? 0;
            if (pointProperties.isUfo) {
              this.ufoSymbol.symbolLayers[0].heading = heading + 180;
              symbol = this.ufoSymbol;
            } else {
              const color = new Color(getUniqueContrastColor(pilotId));
              color.a = isActive || isRecentTrack ? 1 : 0.7;
              const rgba = color.toRgba();
              this.santaSymbol.symbolLayers[0].material.color = rgba;
              this.santaSymbol.symbolLayers[0].heading = heading + 180;
              symbol = this.santaSymbol;
            }
            // Text.
            if (this.displayLabels && (isActive || ageMin < 12 * 60)) {
              label = pointProperties.name + ' -' + formatDurationMin(ageMin);
            }
          }
          break;
        default:
          continue;
      }

      const graphic = new Graphic();
      graphic.set('symbol', symbol);
      const [lon, lat, rawAlt] = feature.geometry.coordinates as [number, number, number];
      const point = new Point({
        latitude: lat,
        longitude: lon,
        z: 0,
        hasZ: true,
      });
      point.z = this.clampElevation(point, rawAlt);
      graphic.set('geometry', point);
      graphic.set('attributes', { liveTrackId: pilotId, liveTrackIndex: pointProperties.index });
      markers.push(graphic);

      if (label) {
        const labelGraphic = new Graphic();
        const labelPoint = point.clone();
        labelPoint.z! += MSG_MARKER_HEIGHT;
        labelGraphic.set('geometry', labelPoint);
        this.txtSymbol.symbolLayers[0].text = label;
        this.txtSymbol.symbolLayers[0].material.color = isActive ? '#BF1515' : 'black';
        labelGraphic.set('symbol', this.txtSymbol);
        labelGraphic.set('attributes', { liveTrackId: pilotId, liveTrackIndex: pointProperties.index, isLabel: true });
        markers.push(labelGraphic);
      }
    }

    this.layer.addMany(markers);
    this.layer.removeMany(this.markers);
    destroyGraphics(this.markers);
    this.markers = markers;
  }

  /**
   * Updates or hides the moving 3D position marker along the active live track segment.
   *
   * Reuses a single `Graphic` instance and assigns a cloned `Point` only when coordinates
   * actually change so ArcGIS triggers a re-render without unnecessary allocations.
   */
  private updatePositionMarker(): void {
    const track = this.liveTrack;
    if (!this.layer || !isTrackChartable(track) || this.timeSec < track.minTimeSec || this.timeSec > track.maxTimeSec) {
      this.removePositionMarker();
      return;
    }

    // Chartable tracks have at least 2 fixes: sampling always returns a position.
    const pos = sampleTrackLatLonAlt(track, this.timeSec)!;
    this.positionPoint.latitude = pos.lat;
    this.positionPoint.longitude = pos.lon;
    this.positionPoint.z = this.clampElevation(this.positionPoint, pos.alt);

    this.positionMarker ??= new Graphic();
    if (this.positionMarker.attributes?.liveTrackId !== track.id) {
      this.positionSymbol.symbolLayers[0].material.color = getUniqueContrastColor(track.id);
      this.positionMarker.set('symbol', this.positionSymbol);
      this.positionMarker.set('attributes', { liveTrackId: track.id });
    }
    const prev = this.positionMarker.geometry as Point | null | undefined;
    if (
      prev?.latitude !== this.positionPoint.latitude ||
      prev?.longitude !== this.positionPoint.longitude ||
      prev?.z !== this.positionPoint.z
    ) {
      this.positionMarker.set('geometry', this.positionPoint.clone());
    }

    if (!this.positionMarkerAdded) {
      this.layer.addMany([this.positionMarker]);
      this.positionMarkerAdded = true;
    }
  }

  /**
   * Opens the popup anchored to the clicked marker's clamped geometry, or scrubs to the clicked
   * position when a live track polyline is clicked. Clicks on the position marker are ignored.
   *
   * @param graphic - Clicked graphic from the scene hit test.
   * @param scene - Scene element displaying the popup.
   * @param hitPoint - Optional geographic coordinates of the 3D click hit.
   */
  private handleClick(graphic: Graphic, scene: ArcgisScene, hitPoint?: LatLon) {
    const attr = graphic.attributes;
    // The position marker belongs to the selected track: scrubbing to the nearest fix would move it.
    if (attr?.liveTrackId != null && graphic !== this.positionMarker) {
      if (attr.liveTrackIndex != null && this.units && graphic.geometry?.type === 'point') {
        store.dispatch(liveTrack.setCurrentLiveId(attr.liveTrackId));
        const popup = popupContent(attr.liveTrackId, attr.liveTrackIndex, this.units);
        if (!popup) {
          return;
        }

        const location = (graphic.geometry as Point).clone();
        if (!attr.isLabel && location.z != null) {
          location.z += MSG_MARKER_HEIGHT;
        }

        void scene.openPopup({
          location,
          title: popup.title,
          content: createPopupContent(popup.content),
        });
      } else {
        selectLiveTrackAt(store.dispatch, store.getState(), attr.liveTrackId, hitPoint?.lat, hitPoint?.lon);
      }
    }
  }
}
