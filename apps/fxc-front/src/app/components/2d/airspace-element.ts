import * as common from '@flyxc/common';
import type { PropertyValues } from 'lit';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import { AspMapType, getAirspaceList, getAirspaceListHtml } from '../../logic/airspaces';
import { DistanceUnit } from '../../logic/units';
import * as airspaces from '../../redux/airspace-slice';
import * as app from '../../redux/app-slice';
import { selectActiveTrackWithoutMetrics } from '../../redux/selectors/active-track';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { selectAltitudeUnit } from '../../redux/units-slice';

@customElement('airspace-element')
export class AirspaceElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  map!: google.maps.Map;

  @state()
  private show = false;
  @state()
  private maxAltitude = 1000;
  @state()
  private filter: common.AirspaceFilter = common.FREE_FLIGHT_FILTER;
  @state()
  private opacity = 70;
  @state()
  private track?: common.Track;
  @state()
  private timeSec = 0;
  @state()
  private effectiveHour = 0;

  private overlay?: AspMapType;
  private info?: google.maps.InfoWindow;
  private clickListener?: google.maps.MapsEventListener;
  private altitudeUnit = DistanceUnit.Meters;

  // We want to display the airspaces at the click location.
  // However clicking the map also results in a timeSec update (for the closest fix).
  // isMapClick is used as a flag to discriminate the source of the timeSec update.
  private isMapClick = false;
  // Id of the track used for the last along-track airspace query.
  private trackId?: string;

  connectedCallback(): void {
    super.connectedCallback();
    this.overlay = new AspMapType(this.maxAltitude);
    this.info = new google.maps.InfoWindow({ disableAutoPan: true, headerDisabled: false, headerContent: 'Airspaces' });
    this.info.close();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.detachFromMap();
    this.overlay = undefined;
    this.info = undefined;
  }

  stateChanged(state: RootState): void {
    this.show = airspaces.selectShowAirspaces(state);
    this.filter = airspaces.selectAirspaceFilter(state);
    this.maxAltitude = airspaces.selectMaxAltitude(state);
    this.opacity = airspaces.selectOpacity(state);
    this.track = selectActiveTrackWithoutMetrics(state);
    this.timeSec = app.selectTimeSec(state);
    this.effectiveHour = common.getEffectiveAirspaceHour(Boolean(this.track), this.timeSec);
    this.altitudeUnit = selectAltitudeUnit(state);
  }

  protected shouldUpdate(changedProperties: PropertyValues): boolean {
    if (this.show) {
      // Need to remove and re-add the overlay to change the altitude / restricted visibility.
      if (
        !changedProperties.has('show') &&
        (changedProperties.has('maxAltitude') ||
          changedProperties.has('filter') ||
          changedProperties.has('effectiveHour'))
      ) {
        this.removeOverlay();
        this.addOverlay();
      } else if (changedProperties.has('opacity')) {
        this.overlay?.setOpacity(this.opacity);
      }
      // Refresh when the selected track changes but not on every update of the same track (i.e. a live track is
      // replaced on every refresh) which would override the result of a map click.
      // Note: `changedProperties` old values are always `undefined` as the element never renders (`hasUpdated`).
      const trackChanged = this.track?.id !== this.trackId;
      this.trackId = this.track?.id;
      if (this.track && (changedProperties.has('timeSec') || trackChanged) && !this.isMapClick) {
        // Never use the pilot altitude as terrain. When the ground altitude is unknown, ground referenced floors
        // use 0 (sea level) and tops are not checked so that the list errs toward listing more airspaces.
        const fix = common.sampleTrack(this.track, this.timeSec, false);
        if (fix) {
          this.showAirspaceInfo(fix, {
            gndAlt: fix.gndAlt,
            date: new Date(this.timeSec * 1000),
            alongTrack: fix.gndAlt != null,
          });
        }
      }
    }
    if (changedProperties.has('show')) {
      if (this.show) {
        this.addOverlay();
        this.clickListener = this.map.addListener('click', async (e: any) => this.handleMapClick(e.latLng));
      } else {
        this.detachFromMap();
      }
    }
    this.isMapClick = false;
    // Nothing to render.
    return false;
  }

  private async handleMapClick(latLng: google.maps.LatLng): Promise<void> {
    this.isMapClick = true;
    const date = common.getEffectiveAirspaceDate(Boolean(this.track), this.timeSec);
    this.showAirspaceInfo({ lat: latLng.lat(), lon: latLng.lng(), alt: this.maxAltitude }, { date });
  }

  private async showAirspaceInfo(point: common.LatLonAlt, { gndAlt = 0, date = new Date(), alongTrack = false } = {}) {
    if (this.show) {
      const airspaces = await getAirspaceList({
        latLon: point,
        zoom: Math.round(this.map.getZoom() ?? 10),
        altitude: point.alt,
        gndAltitude: gndAlt,
        // Along a track with a known ground altitude, only keep airspaces the pilot is inside.
        checkTop: alongTrack,
        altitudeMargin: alongTrack ? 75 : 0,
        filter: this.filter,
        date,
      });
      if (airspaces.length > 0) {
        this.info?.setContent(getAirspaceListHtml(airspaces, this.altitudeUnit));
        this.info?.setPosition({ lat: point.lat, lng: point.lon });
        this.info?.open(this.map);
      } else {
        this.info?.close();
      }
    }
  }

  private detachFromMap(): void {
    this.removeOverlay();
    this.info?.close();
    this.clickListener?.remove();
    this.clickListener = undefined;
  }

  private addOverlay(): void {
    if (!this.overlay || !this.map?.overlayMapTypes) {
      return;
    }
    const date = this.track ? new Date(this.effectiveHour * 3_600_000) : new Date();
    this.overlay.configure({
      altitude: this.maxAltitude,
      opacity: this.opacity,
      filter: this.filter,
      date,
    });
    this.map.overlayMapTypes.push(this.overlay as any);
  }

  private removeOverlay(): void {
    if (this.map?.overlayMapTypes) {
      for (let i = this.map.overlayMapTypes.getLength() - 1; i >= 0; i--) {
        const o = this.map.overlayMapTypes.getAt(i);
        if (o instanceof AspMapType) {
          this.map.overlayMapTypes.removeAt(i);
        }
      }
    }
    this.overlay?.clear();
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }
}
