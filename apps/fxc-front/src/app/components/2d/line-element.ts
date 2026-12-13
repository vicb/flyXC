import type * as common from '@flyxc/common';
import type { PropertyValues } from 'lit';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import { selectTrackColor } from '../../redux/selectors/active-track';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { selectCurrentTrackId } from '../../redux/track-slice';

const INACTIVE_OPACITY = 0.5;

@customElement('line-element')
export class LineElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  map!: google.maps.Map;

  @property({ attribute: false })
  track?: common.Track;

  @state()
  private color = '';
  @state()
  private opacity = 1;

  private line?: google.maps.Polyline;
  private maskLine?: google.maps.Polyline;
  private lineOption?: google.maps.PolylineOptions;

  stateChanged(state: RootState): void {
    if (this.track) {
      this.color = selectTrackColor(state)(this.track);
      this.opacity = selectCurrentTrackId(state) == this.track.id ? 1 : INACTIVE_OPACITY;
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.destroyLines();
  }

  shouldUpdate(changedProps: PropertyValues): boolean {
    if (this.map == null || this.track == null) {
      this.destroyLines();
    }
    if (changedProps.has('map') || changedProps.has('track')) {
      this.destroyLines();
      if (this.map) {
        this.maybeCreateLines();
      }
    }
    if (this.lineOption && (changedProps.has('opacity') || changedProps.has('color'))) {
      this.lineOption.strokeColor = this.color;
      this.lineOption.strokeOpacity = this.opacity;
      this.line?.setOptions(this.lineOption);
    }

    return false;
  }

  // Creates the lines when there is a track.
  private maybeCreateLines() {
    if (this.track == null) {
      return;
    }

    const track = this.track;
    const path = track.lat.map((lat, i) => ({
      lat,
      lng: track.lon[i],
    }));

    this.maskLine = new google.maps.Polyline({
      path,
      clickable: false,
      map: this.map,
      strokeColor: '#fff',
      strokeOpacity: 0.6,
      strokeWeight: 6,
      zIndex: 50000,
    });

    this.lineOption = {
      path,
      clickable: false,
      map: this.map,
      strokeWeight: 2,
      strokeOpacity: this.opacity,
      strokeColor: this.color,
      zIndex: 60000,
    };

    this.line = new google.maps.Polyline(this.lineOption);
  }

  private destroyLines() {
    this.lineOption = undefined;
    this.line?.setMap(null);
    this.line = undefined;
    this.maskLine?.setMap(null);
    this.maskLine = undefined;
  }

  // There is not content - no need to create a shadow root.
  createRenderRoot(): HTMLElement {
    return this;
  }
}
