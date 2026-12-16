import type { LatLon } from '@flyxc/common';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import type { LocationMode } from '../../redux/location-slice';
import { selectGeolocation, selectLocationMode } from '../../redux/location-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';

function createLocationContent(): HTMLElement {
  const container = document.createElement('div');
  container.className = 'fxc-location-dot';
  container.setAttribute('aria-label', 'Current location');
  container.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">
    <circle class="fxc-location-dot-core" cx="10" cy="10" r="6.5" fill="#4285F4" stroke="#ffffff" stroke-width="2.5"/>
  </svg>`;
  return container;
}

/**
 * Renders and updates the user's current GPS location blue dot on the 2D Google Map
 * via `AdvancedMarkerElement`, controlled by `selectGeolocation` and `selectLocationMode`.
 */
@customElement('location-element')
export class LocationElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  map?: google.maps.Map;

  @state()
  private geolocation?: LatLon;

  @state()
  private mode: LocationMode = 'show';

  private marker?: google.maps.marker.AdvancedMarkerElement;

  stateChanged(state: RootState): void {
    this.geolocation = selectGeolocation(state);
    this.mode = selectLocationMode(state);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.marker) {
      this.marker.map = null;
      this.marker = undefined;
    }
  }

  protected override shouldUpdate(): boolean {
    this.syncMarker();
    return false;
  }

  private syncMarker(): void {
    if (!this.map || this.mode === 'off' || !this.geolocation) {
      if (this.marker) {
        this.marker.map = null;
      }
      return;
    }

    const position = { lat: this.geolocation.lat, lng: this.geolocation.lon };

    if (!this.marker) {
      this.marker = new google.maps.marker.AdvancedMarkerElement({
        map: this.map,
        position,
        content: createLocationContent(),
        zIndex: 100000,
        gmpClickable: false,
      });
    } else {
      this.marker.position = position;
      if (this.marker.map !== this.map) {
        this.marker.map = this.map;
      }
    }
  }
}
