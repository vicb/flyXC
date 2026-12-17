import type * as common from '@flyxc/common';
import { modalController } from '@ionic/core/components';
import { getDistance } from 'geolib';
import type { PropertyValues, TemplateResult } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, queryAll, state } from 'lit/decorators.js';
import { when } from 'lit/directives/when.js';
import { connect } from 'pwa-helpers';

import arrowsAltVIcon from '~icons/la/arrows-alt-v';
import clockIcon from '~icons/la/clock';
import rulerIcon from '~icons/la/ruler';
import smsIcon from '~icons/la/sms';
import tachometerAltIcon from '~icons/la/tachometer-alt';
import userAstronautIcon from '~icons/la/user-astronaut';

import { maybeHideSidePane } from '../../../flyxc';
import * as msg from '../../logic/messages';
import * as units from '../../logic/units';
import type { LivePilot } from '../../redux/live-track-slice';
import * as liveTrack from '../../redux/live-track-slice';
import * as location from '../../redux/location-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import * as unitsSlice from '../../redux/units-slice';
import { getUniqueContrastColor } from '../../styles/track';
import { svgIcon } from '../icons';

// Maximum number of pilots to list.
const MAX_PILOTS = 200;

// How long tracks are considered recent.
const RECENT_PILOTS_HOUR = 3;

enum OrderBy {
  Time,
  Distance,
}

@customElement('live-modal')
export class LiveModal extends connect(store)(LitElement) {
  @state()
  private pilots: LivePilot[] = [];
  @state()
  private orderBy = OrderBy.Distance;
  @state()
  private units!: units.Units;
  @state()
  private location!: common.LatLon;
  @state()
  private currentLiveId?: string;
  @state()
  private filter = '';

  @queryAll('ion-fab-button[aria-pressed]')
  private sortButtons?: NodeListOf<HTMLElement>;

  stateChanged(state: RootState): void {
    this.pilots = liveTrack.getLivePilots(state);
    this.location = location.selectLocation(state);
    this.units = unitsSlice.selectUnits(state);
    this.currentLiveId = liveTrack.selectCurrentLiveId(state);
  }

  render(): TemplateResult {
    return html`
      <ion-header>
        <ion-toolbar color="light">
          <ion-title>Live Tracks</ion-title>
          <ion-buttons slot="end">
            <ion-fab-button
              size="small"
              title="Order by time"
              aria-label="Order by time"
              aria-pressed=${this.orderBy == OrderBy.Time}
              color=${this.orderBy == OrderBy.Time ? 'primary' : 'light'}
              @click=${() => (this.orderBy = OrderBy.Time)}
              >${svgIcon(clockIcon, { size: '2x' })}</ion-fab-button
            >
            <ion-fab-button
              size="small"
              title="Order by distance"
              aria-label="Order by distance"
              aria-pressed=${this.orderBy == OrderBy.Distance}
              color=${this.orderBy == OrderBy.Distance ? 'primary' : 'light'}
              @click=${() => (this.orderBy = OrderBy.Distance)}
              >${svgIcon(rulerIcon, { size: '2x' })}</ion-fab-button
            >
          </ion-buttons>
        </ion-toolbar>
        <ion-toolbar color="light">
          <ion-searchbar placeholder="Filter" debounce="300" @ionInput=${this.filterPilots}></ion-searchbar>
        </ion-toolbar>
      </ion-header>
      <ion-content>
        <ion-list>${this.getPilotItems()}</ion-list>
      </ion-content>
      <ion-footer>
        <ion-toolbar color="light">
          <ion-buttons slot="primary">
            <ion-button @click=${this.dismiss}>Close</ion-button>
          </ion-buttons>
        </ion-toolbar>
      </ion-footer>
    `;
  }

  protected updated(changedProps: PropertyValues): void {
    super.updated(changedProps);
    // ion-fab-button only copies aria-* to its shadow button on componentWillLoad; keep aria-pressed synced.
    this.sortButtons?.forEach((fab) => {
      const pressed = fab.getAttribute('aria-pressed');
      if (pressed != null) {
        fab.shadowRoot?.querySelector('button')?.setAttribute('aria-pressed', pressed);
      }
    });
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }

  private filterPilots(e: CustomEvent): void {
    this.filter = e.detail.value;
  }

  private async handleFlyTo(pilot: LivePilot) {
    msg.centerMap.emit(pilot.position);
    store.dispatch(liveTrack.setCurrentLiveId(pilot.id));
    await this.dismiss();
    await maybeHideSidePane();
  }

  // Returns the templates for all the pilots.
  private getPilotItems(): TemplateResult[] {
    const nowSec = Date.now() / 1000;
    let pilots = [...this.pilots];
    const distances = new Map<string, number>();

    if (this.filter.length > 0) {
      const escapedFilter = this.filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      pilots = pilots.filter((pilot) => {
        return pilot.isEmergency || pilot.name.match(new RegExp(escapedFilter, 'i'));
      });
    }

    pilots.forEach((pilot) => {
      const distance = Math.round(getDistance(this.location, pilot.position));
      distances.set(pilot.id, distance);
    });

    if (this.orderBy == OrderBy.Time) {
      pilots.sort((a, b) => (a.isEmergency ? -1 : b.timeSec - a.timeSec));
    } else {
      pilots.sort((a, b) => (a.isEmergency ? -1 : (distances.get(a.id) as number) - (distances.get(b.id) as number)));
    }

    pilots = pilots.slice(0, MAX_PILOTS - 1);

    if (this.orderBy == OrderBy.Time) {
      return pilots.map((pilot: LivePilot) => {
        const note = `-${units.formatDurationMin((nowSec - pilot.timeSec) / 60)}`;
        const sub = html`${svgIcon(rulerIcon)}${units.formatDistance(
          distances.get(pilot.id) as number,
          this.units.distance,
        )}`;
        return this.getPilotItem(pilot, note, sub, nowSec);
      });
    }

    const recent: TemplateResult[] = [];
    const old: TemplateResult[] = [];
    const recentTimeSec = nowSec - RECENT_PILOTS_HOUR * 3600;

    pilots.forEach((pilot) => {
      const note = units.formatDistance(distances.get(pilot.id) as number, this.units.distance);
      const sub = html`${svgIcon(clockIcon)}-${units.formatDurationMin((nowSec - pilot.timeSec) / 60)}`;
      const item = this.getPilotItem(pilot, note, sub, nowSec);

      if (pilot.timeSec < recentTimeSec) {
        old.push(item);
      } else {
        recent.push(item);
      }
    });

    const parts: TemplateResult[] = [];

    if (recent.length > 0) {
      parts.push(html`<ion-item-divider class="divider" sticky color="light">Recent</ion-item-divider>`, ...recent);
    }

    if (old.length > 0) {
      parts.push(
        html`<ion-item-divider class="divider" sticky color="light"
          >Older than ${RECENT_PILOTS_HOUR}h</ion-item-divider
        >`,
        ...old,
      );
    }

    return parts;
  }

  // Returns the template for a single pilot.
  private getPilotItem(pilot: LivePilot, note: string, sub: string | TemplateResult, nowSec: number): TemplateResult {
    return html`<ion-item
      button
      @click=${() => this.handleFlyTo(pilot)}
      lines="full"
      color=${pilot.isEmergency ? 'warning' : pilot.id == this.currentLiveId ? 'primary' : ''}
    >
      ${svgIcon(userAstronautIcon, {
        size: '2x',
        slot: 'start',
        style: `color: ${getUniqueContrastColor(pilot.id)}`,
      })}
      <ion-label class="ion-text-wrap">
        <h2>${pilot.name}</h2>
        <p>
          <span class="nobr">${sub}</span>
          <span class="nobr">
            ${svgIcon(arrowsAltVIcon)}${units.formatUnit(pilot.position.alt, this.units.altitude)}
            ${
              pilot.gndAlt == null
                ? ''
                : `(${units.formatUnit(Math.max(pilot.position.alt - pilot.gndAlt, 0), this.units.altitude)} AGL)`
            }
          </span>
          ${
            pilot.speed == null
              ? ''
              : html`<span class="nobr">
                  ${svgIcon(tachometerAltIcon)} ${units.formatUnit(pilot.speed, this.units.speed)}
                </span>`
          }
        </p>
        ${when(
          pilot.message,
          () =>
            html`<p>
              ${svgIcon(smsIcon)}“${pilot.message!.text}”
              (${units.formatDurationMin((nowSec - pilot.message!.timeSec) / 60)} ago)
            </p>`,
        )}
      </ion-label>
      <span slot="end">
        <ion-note
          color=${pilot.isEmergency || pilot.id == this.currentLiveId ? 'light' : 'primary'}
          style="margin-left: 5px"
          >${note}</ion-note
        >
      </span>
    </ion-item>`;
  }

  private async dismiss(): Promise<any> {
    const modal = await modalController.getTop();
    await modal?.dismiss();
  }
}
