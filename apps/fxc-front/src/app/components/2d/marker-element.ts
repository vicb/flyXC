import type * as common from '@flyxc/common';
import { round, sampleTrackLatLonAlt } from '@flyxc/common';
import type { PropertyValues } from 'lit';
import { html, LitElement, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import * as units from '../../logic/units';
import { selectTrackColor } from '../../redux/selectors/active-track';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import * as track from '../../redux/track-slice';
import * as unitsSlice from '../../redux/units-slice';

const INACTIVE_OPACITY = 0.5;

@customElement('marker-element')
export class MarkerElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  map!: google.maps.Map;

  @property({ attribute: false })
  timeSec = 0;
  @property({ attribute: false })
  track?: common.Track;

  @state()
  private active = false;
  @state()
  private units!: units.Units;
  @state()
  private displayLabels = true;
  @state()
  private color = 'white';

  @query('gmp-advanced-marker')
  private marker?: google.maps.marker.AdvancedMarkerElement;
  @query('svg path')
  private pathEl?: SVGPathElement;
  @query('p.max-content')
  private labelEl?: HTMLParagraphElement;

  private offsetSeconds = 0;

  stateChanged(state: RootState): void {
    if (this.track) {
      const id = this.track.id;
      this.offsetSeconds = track.selectOffsetSeconds(state)[id] ?? 0;
      this.color = selectTrackColor(state)(this.track);
      this.active = track.selectCurrentTrackId(state) == id;
    }
    this.units = unitsSlice.selectUnits(state);
    this.displayLabels = track.selectDisplayLabels(state);
  }

  shouldUpdate(changedProps: PropertyValues): boolean {
    // Skip updates if the element has been disconnected (e.g. when track was removed).
    if (!this.isConnected) {
      return false;
    }
    if (this.marker && this.pathEl && this.labelEl && this.track && !changedProps.has('track')) {
      const data = this.computeMarkerData();
      if (!data) {
        return true;
      }
      if (changedProps.has('map')) {
        this.marker.map = this.map;
      }
      this.applyMarkerUpdates(data, changedProps.has('color') || changedProps.has('active'));
      return false;
    }
    return true;
  }

  private applyMarkerUpdates(
    data: NonNullable<ReturnType<MarkerElement['computeMarkerData']>>,
    updateColors: boolean,
  ): void {
    if (this.marker) {
      this.marker.position = { lat: data.lat, lng: data.lon };
      this.marker.zIndex = data.zIndex;
      this.marker.title = data.label;
    }
    if (this.pathEl) {
      if (updateColors) {
        this.pathEl.setAttribute('fill', this.color);
        this.pathEl.setAttribute('stroke', this.active ? '#000' : '#555');
        this.pathEl.setAttribute('opacity', String(this.active ? 1 : INACTIVE_OPACITY));
      }
      this.pathEl.setAttribute('transform', `scale(${data.transformScale})`);
      this.pathEl.setAttribute('stroke-width', String(data.strokeWidth));
    }
    if (this.labelEl) {
      this.labelEl.textContent = data.label;
    }
  }

  private computeMarkerData() {
    if (!this.track) {
      return undefined;
    }
    const timeSec = this.timeSec + this.offsetSeconds;
    const pos = sampleTrackLatLonAlt(this.track, timeSec);
    if (!pos) {
      return undefined;
    }
    const { lat, lon, alt } = pos;
    const altAboveMin = (alt ?? 0) - this.track.minAlt;
    const altDelta = this.track.maxAlt - this.track.minAlt;
    const scale = 20 + (50 * altAboveMin) / Math.max(altDelta, 1);
    const transformScale = round(scale / 512, 4);
    const strokeWidth = round(2 / (scale / 512), 4);

    let label = '';
    if (this.displayLabels) {
      const altitude = `${units.formatUnit(alt ?? 0, this.units.altitude)}`;
      label = (this.track.name == 'unknown' ? '' : `${this.track.name} · `) + altitude;
    }
    return { lat, lon, zIndex: Math.floor(alt ?? 0), transformScale, strokeWidth, label };
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.marker && this.map) {
      this.marker.map = this.map;
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.marker) {
      this.marker.map = null;
    }
  }

  override willUpdate(changedProps: PropertyValues<this>): void {
    super.willUpdate(changedProps);
    // Detach the marker from the map if the track was cleared while the element remains connected.
    if (!this.track && this.marker) {
      this.marker.map = null;
    }
  }

  override updated(): void {
    const data = this.computeMarkerData();
    if (data) {
      this.applyMarkerUpdates(data, true);
    } else if (this.labelEl) {
      this.labelEl.textContent = '';
    }
  }

  render() {
    const data = this.computeMarkerData();
    if (!data) {
      return nothing;
    }

    return html`<gmp-advanced-marker
      .map=${this.map}
      .position=${{ lat: data.lat, lng: data.lon }}
      .zIndex=${data.zIndex}
      .title=${data.label}
      .gmpClickable=${true}
      @gmp-click=${this.onClick}
    >
      <div class="fxc-marker">
        <svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">
          <path
            fill=${this.color}
            stroke=${this.active ? '#000' : '#555'}
            opacity=${this.active ? 1 : INACTIVE_OPACITY}
            transform="scale(${data.transformScale})"
            stroke-width=${data.strokeWidth}
            d="M134.5-168.8A121.8 121.8 0 0 0 99-149.6C86.9-86 55.2-64 30.5-57a5.4 5.4 0 0 1-6.8-4c-.2-.8-.2-1 .2-25.4L11.6-78c-1 .7-2.3 1-3.5 1H-7.3c-1.2 0-2.5-.3-3.5-1l-12.3-8.4c.4 24.4.3 24.6.2 25.3a5.4 5.4 0 0 1-6.8 4.1c-24.6-7-56.3-29-68.4-92.5-3.6-3-15.4-11.9-35.6-19.2-21-7.5-55.2-14.6-102.7-8.2a118.3 118.3 0 0 1 41 93.2c11.9.2 23.7 2.4 34.8 6.6 18 7 40.5 22.6 50.3 57.3 10.9-8.7 27.8-12.6 53.8-12.6A60.8 60.8 0 0 1-8.5-10 71.9 71.9 0 0 1 .3 3.5 73 73 0 0 1 9.2-10a60.8 60.8 0 0 1 48-22.5c26 0 43 4 54 12.7A82.2 82.2 0 0 1 161.5-77a101 101 0 0 1 34.8-6.6 118.3 118.3 0 0 1 41-93.2c-47.5-6.4-81.8.7-102.7 8.2z"
          ></path>
        </svg>
        <p class="max-content" style="transform: translate(-50%, 5px)"></p>
      </div>
    </gmp-advanced-marker>`;
  }

  private onClick() {
    store.dispatch(track.setCurrentTrackId(this.track?.id));
  }

  createRenderRoot(): HTMLElement {
    return this;
  }
}
