import './ui/pref-modal';

import { modalController } from '@ionic/core/components';
import type { CSSResult, TemplateResult } from 'lit';
import { css, html, LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { when } from 'lit/directives/when.js';
import { connect } from 'pwa-helpers';

import * as units from '../logic/units';
import { requestGlideRatio, selectGlideRatioReady } from '../redux/app-slice';
import { selectActiveTrackWithoutMetrics } from '../redux/selectors/active-track';
import type { ActiveDashboardData } from '../redux/selectors/dashboard';
import { selectActiveDashboardData } from '../redux/selectors/dashboard';
import type { RootState } from '../redux/store';
import { store } from '../redux/store';
import * as unitsSlice from '../redux/units-slice';
import { controlStyle } from '../styles/control-style';

const timeFormatter = new Intl.DateTimeFormat([], { timeStyle: 'medium' });
const dateFormatter = new Intl.DateTimeFormat();

/**
 * Formats the circling indicator `↻`, followed by the average climb rate of the circling when known (with a `+` sign
 * when it is displayed as positive).
 */
const formatCircling = (climbRate: number | undefined, unit: units.SpeedUnit): string => {
  if (climbRate == null) {
    return '↻';
  }
  const formatted = units.formatUnit(climbRate, unit);
  return `↻ ${parseFloat(formatted) > 0 ? '+' : ''}${formatted}`;
};

/**
 * Presentational component displaying the flight dashboard metrics (Alt, AGL, Vz, Vx, averaged glide ratio or
 * circling climb rate, time, date).
 *
 * Driven entirely by input properties without direct store connection. Metrics that are
 * undefined (such as AGL when ground elevation is unavailable or Vz/Vx on single-fix tracks)
 * are omitted from display. Clicking the dashboard opens `<pref-modal>` to adjust unit preferences.
 */
@customElement('dashboard-element')
export class DashboardElement extends LitElement {
  @property({ attribute: false })
  data?: ActiveDashboardData;
  @property({ attribute: false })
  alt?: number;
  @property({ attribute: false })
  gndAlt?: number;
  @property({ attribute: false })
  vz?: number;
  @property({ attribute: false })
  vx?: number;
  @property({ attribute: false })
  timeSec?: number;
  @property({ attribute: false })
  units?: units.Units;
  @property({ type: Boolean })
  hasTrack?: boolean;

  static get styles(): CSSResult[] {
    return [
      controlStyle,
      css`
        ul {
          list-style-type: none;
          margin: 0;
          padding: 0;
        }
      `,
    ];
  }

  protected render(): TemplateResult {
    // Resolve metrics from either a bundled ActiveDashboardData object or individual properties.
    const hasTrack = this.data ? this.data.hasTrack : (this.hasTrack ?? true);
    const currentUnits = this.units;
    const isVisible = Boolean(hasTrack && currentUnits);
    this.hidden = !isVisible;
    this.style.display = isVisible ? 'block' : 'none';

    if (!isVisible || !currentUnits) {
      return html``;
    }

    const alt = this.data ? this.data.alt : (this.alt ?? 0);
    const gndAlt = this.data ? this.data.gndAlt : this.gndAlt;
    const vz = this.data ? this.data.vz : this.vz;
    const vx = this.data ? this.data.vx : this.vx;
    const timeMs = (this.data ? this.data.timeSec : (this.timeSec ?? 0)) * 1000;
    const gr = this.data?.gr;
    const circling = this.data?.circling === true;
    const circlingClimbRate = this.data?.circlingClimbRate;

    return html`
      <ul style="cursor: pointer" @click=${this.handlePreferences}>
        <li>${units.formatUnit(alt, currentUnits.altitude)} [Alt]</li>
        ${when(
          gndAlt != null,
          () => html`<li>${units.formatUnit(Math.max(0, alt - gndAlt!), currentUnits.altitude)} [AGL]</li>`,
        )}
        ${when(vz != null, () => html`<li>${units.formatUnit(vz!, currentUnits.vario)} [Vz]</li>`)}
        ${when(vx != null, () => html`<li>${units.formatUnit(vx!, currentUnits.speed)} [Vx]</li>`)}
        ${when(gr != null && !Number.isNaN(gr), () => {
          const text = circling
            ? formatCircling(circlingClimbRate, currentUnits.vario)
            : units.formatGlideRatio(gr!, 1);
          return html`<li title=${circling ? 'Circling: average climb rate' : ''}>${text} [GR]</li>`;
        })}
        <li>${timeFormatter.format(timeMs)}</li>
        <li>${dateFormatter.format(timeMs)}</li>
      </ul>
    `;
  }

  /**
   * Opens the user preferences modal to customize unit display.
   */
  private async handlePreferences(): Promise<void> {
    const modal = await modalController.create({
      component: 'pref-modal',
    });
    await modal.present();
  }
}

/**
 * Map control element connected to Redux that passes the active flight telemetry
 * down to the presentational `<dashboard-element>`.
 */
@customElement('dashboard-ctrl-element')
export class DashboardCtrlElement extends connect(store)(LitElement) {
  @state()
  private data?: ActiveDashboardData;
  @state()
  private units?: units.Units;
  // Active track for which the glide ratio module was last requested.
  private glideRatioRequestedFor?: string;

  /**
   * Updates component telemetry values and unit preferences from the Redux store.
   *
   * @param state - The current root state of the Redux store.
   */
  stateChanged(state: RootState): void {
    this.units = unitsSlice.selectUnits(state);
    this.data = selectActiveDashboardData(state);
    const trackId = selectActiveTrackWithoutMetrics(state)?.id;
    if (trackId != null && trackId !== this.glideRatioRequestedFor && !selectGlideRatioReady(state)) {
      // The glide ratio module is loaded lazily, when a track is displayed. It is requested again for each other
      // track as long as it is not loaded, as the previous loads may have failed.
      this.glideRatioRequestedFor = trackId;
      store.dispatch(requestGlideRatio());
    }
  }

  protected render(): TemplateResult {
    if (!this.data?.hasTrack || !this.units) {
      return html``;
    }
    return html`<dashboard-element .data=${this.data} .units=${this.units}></dashboard-element>`;
  }
}
