import './about-modal';
import './airspace-modal';
import './live-modal';
import './pref-modal';
import './track-modal';
import './supporter-modal';

import type { AirspacePreset } from '@flyxc/common';
import { LiveTrackDurationSec } from '@flyxc/common';
import type { SearchbarCustomEvent, ToggleCustomEvent } from '@ionic/core/components';
import { modalController, toastController } from '@ionic/core/components';
import type { TemplateResult } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, query, state } from 'lit/decorators.js';
import { when } from 'lit/directives/when.js';
import type { UnsubscribeHandle } from 'micro-typed-events';
import { connect } from 'pwa-helpers';

import adjustIcon from '~icons/la/adjust';
import chartLineIcon from '~icons/la/chart-line';
import cogIcon from '~icons/la/cog';
import compressIcon from '~icons/la/compress';
import draftingCompassIcon from '~icons/la/drafting-compass';
import expandIcon from '~icons/la/expand';
import facebookIcon from '~icons/la/facebook';
import fighterJetIcon from '~icons/la/fighter-jet';
import githubIcon from '~icons/la/github';
import globeIcon from '~icons/la/globe';
import handHoldingUsdIcon from '~icons/la/hand-holding-usd';
import infoIcon from '~icons/la/info';
import mapIcon from '~icons/la/map';
import mountainIcon from '~icons/la/mountain';
import roadIcon from '~icons/la/road';
import routeIcon from '~icons/la/route';
import satelliteDishIcon from '~icons/la/satellite-dish';
import sunIcon from '~icons/la/sun';
import timesIcon from '~icons/la/times';

import { maybeHideSidePane } from '../../../flyxc';
import { getApiKeyAndHost } from '../../apikey';
import { addUrlParamValues, ParamNames, pushCurrentState } from '../../logic/history';
import * as msg from '../../logic/messages';
import { uploadTracks } from '../../logic/track';
import type { DistanceUnit } from '../../logic/units';
import { formatUnit } from '../../logic/units';
import * as airspaces from '../../redux/airspace-slice';
import * as app from '../../redux/app-slice';
import * as arcgis from '../../redux/arcgis-slice';
import * as browser from '../../redux/browser-slice';
import type { LivePilot } from '../../redux/live-track-slice';
import * as liveTrack from '../../redux/live-track-slice';
import * as locationSlice from '../../redux/location-slice';
import * as planner from '../../redux/planner-slice';
import * as skyways from '../../redux/skyways-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import * as track from '../../redux/track-slice';
import * as unitsSlice from '../../redux/units-slice';
import { svgIcon } from '../icons';

@customElement('main-menu')
export class MainMenu extends connect(store)(LitElement) {
  @state()
  private view3d = false;
  @state()
  private exaggeration = 1;
  @state()
  private plannerEnabled = false;
  @state()
  private sunEnabled = false;

  stateChanged(state: RootState): void {
    this.view3d = app.selectView3d(state);
    this.exaggeration = arcgis.selectAltitudeMultiplier(state);
    this.plannerEnabled = planner.selectEnabled(state);
    this.sunEnabled = arcgis.selectUseSunLighting(state);
  }

  render(): TemplateResult {
    return html`<ion-menu swipe-gesture="false" menu-id="main" content-id="main">
      <ion-header>
        <ion-toolbar color="light">
          <ion-title
            ><img
              src="/static/img/jumoplane.svg"
              alt="FlyXC"
              style="vertical-align:middle; margin-right: 8px"
              width="30"
              height="30"
            />flyXC</ion-title
          >
          <ion-buttons slot="end">
            <ion-button @click=${this.closeSplitPane} shape="round" title="Close menu" aria-label="Close menu">
              ${svgIcon(timesIcon)}
            </ion-button>
          </ion-buttons>
        </ion-toolbar>
      </ion-header>
      <ion-content>
        <ion-list>
          <view-items></view-items>
          <track-items></track-items>
          <live-items></live-items>
          ${when(
            !this.view3d,
            () =>
              html`<ion-item button lines="full" .detail=${false}>
                <ion-toggle .checked=${this.plannerEnabled} @ionChange=${this.handlePlanner}
                  >${svgIcon(draftingCompassIcon, { size: '2x' })}<span class="val-mid">XC planning</span></ion-toggle
                >
              </ion-item>`,
          )}
          <skyways-items></skyways-items>
          <airspace-items></airspace-items>
          ${when(
            this.view3d,
            () =>
              html`<ion-item lines="none">${svgIcon(mountainIcon, { size: '2x' })}Altitude exaggeration</ion-item>
                <ion-item @ionChange=${this.handleExaggeration}>
                  <ion-range
                    min="1"
                    max="2.6"
                    step="0.2"
                    debounce="50"
                    aria-label="Altitude exaggeration"
                    value=${this.exaggeration}
                    .pin=${true}
                    .pinFormatter=${this.formatTimes}
                  >
                    <ion-label slot="start">1.0x</ion-label>
                    <ion-label slot="end">2.6x</ion-label>
                  </ion-range>
                </ion-item>
                <ion-item button lines="full" .detail=${false}>
                  <ion-toggle .checked=${this.sunEnabled} @ionChange=${this.handleSun}
                    >${svgIcon(sunIcon, { size: '2x' })}<span class="val-mid">Sun lighting</span></ion-toggle
                  >
                </ion-item>`,
          )}
          <fullscreen-items></fullscreen-items>
          <ion-item button @click=${this.handleSounding} lines="full" .detail=${false}>
            ${svgIcon(chartLineIcon, { size: '2x', style: 'transform: rotate(90deg)' })}Sounding</ion-item
          >
          <ion-item button @click=${this.handlePreferences} lines="full" .detail=${true}>
            ${svgIcon(cogIcon, { size: '2x' })}Preferences</ion-item
          >
          <ion-item button @click=${this.handleAbout} lines="full" .detail=${false}>
            ${svgIcon(infoIcon, { size: '2x' })}About</ion-item
          >
          <ion-item button @click=${this.handleSupport} lines="full" .detail=${true}>
            ${svgIcon(handHoldingUsdIcon, { size: '2x' })}Support flyXC</ion-item
          >
          <ion-item @lines="full" .detail=${false} class="social">
            <a
              href="https://www.facebook.com/flyxcapp"
              target="_blank"
              title="Find us on facebook"
              slot="start"
              rel="external"
              >${svgIcon(facebookIcon, { size: '2x' })}</a
            >
            <a
              href="https://github.com/vicb/flyxc"
              target="_blank"
              title="Find us on github"
              slot="start"
              rel="external"
              >${svgIcon(githubIcon, { size: '2x' })}</a
            >
          </ion-item>
        </ion-list>
      </ion-content>
    </ion-menu>`;
  }

  protected closeSplitPane() {
    const splitPane = document.querySelector('ion-split-pane');
    if (splitPane) {
      splitPane.when = false;
    }
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }

  private formatTimes(value: number) {
    return `${value.toFixed(1)}x`;
  }

  private handleSounding() {
    const { lat, lon } = locationSlice.selectLocation(store.getState());
    window.open(`https://www.windy.com/plugin/sdg/${lat}/${lon}`, '_blank');
  }

  private async handleSupport() {
    const modal = await modalController.create({
      component: 'supporter-modal',
    });
    await modal.present();
  }

  private async handlePlanner() {
    if (!this.plannerEnabled) {
      await maybeHideSidePane();
    }
    store.dispatch(planner.setEnabled(!this.plannerEnabled));
  }

  private async handleSun() {
    store.dispatch(arcgis.setUseSunLighting(!this.sunEnabled));
  }

  private async handleAbout() {
    const modal = await modalController.create({
      component: 'about-modal',
    });
    await modal.present();
  }

  private async handlePreferences() {
    const modal = await modalController.create({
      component: 'pref-modal',
    });
    await modal.present();
  }

  private handleExaggeration(e: CustomEvent) {
    store.dispatch(arcgis.setAltitudeMultiplier(Number(e.detail.value ?? 1)));
  }
}

@customElement('airspace-items')
export class AirspaceItems extends connect(store)(LitElement) {
  @state()
  private unit!: DistanceUnit;
  @state()
  private maxAltitude = 1000;
  @state()
  private altitudeStops: number[] = [];
  @state()
  private show = false;
  @state()
  private activePreset: AirspacePreset = 'free-flight';
  @state()
  private opacity = 70;
  @state()
  private view3d = false;
  @state()
  private use3d = true;

  private subscriptions: UnsubscribeHandle[] = [];

  stateChanged(state: RootState): void {
    this.unit = unitsSlice.selectAltitudeUnit(state);
    this.maxAltitude = airspaces.selectMaxAltitude(state);
    this.altitudeStops = airspaces.selectAirspaceAltitudeStops(state);
    this.show = airspaces.selectShowAirspaces(state);
    this.activePreset = airspaces.selectActivePreset(state);
    this.opacity = airspaces.selectOpacity(state);
    this.view3d = app.selectView3d(state);
    this.use3d = airspaces.selectUse3d(state);
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.subscriptions.push(
      msg.trackGroupsAdded.subscribe(() => this.updateMaxAltitude()),
      msg.trackGroupsRemoved.subscribe(() => this.updateMaxAltitude()),
    );
    this.updateMaxAltitude();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const sub of this.subscriptions) {
      sub();
    }
    this.subscriptions.length = 0;
  }

  render(): TemplateResult {
    return html`<ion-item lines=${this.show ? 'none' : 'full'} button .detail=${false}>
        <ion-toggle .checked=${this.show} @ionChange=${this.handleShow}
          >${svgIcon(fighterJetIcon, { size: '2x' })}<span class="val-mid">Airspaces</span></ion-toggle
        >
      </ion-item>
      ${when(
        this.show,
        () =>
          html`${when(
              this.view3d,
              () =>
                html`<ion-item button lines="none" .detail=${false}>
                  <ion-toggle .checked=${this.use3d} @ionChange=${this.handleUse3d}>3D airspaces</ion-toggle>
                </ion-item>`,
            )}
            <ion-item lines="none">
              <ion-select
                aria-label="Airspace preset"
                interface="popover"
                .value=${this.activePreset}
                @ionChange=${this.onPresetChange}
              >
                <ion-select-option value="free-flight">Free flight</ion-select-option>
                <ion-select-option value="full-vfr">Full VFR</ion-select-option>
                ${when(
                  this.activePreset === 'custom',
                  () => html`<ion-select-option value="custom" disabled>Custom</ion-select-option>`,
                )}
              </ion-select>
              <ion-button
                slot="end"
                fill="clear"
                title="Customize airspaces"
                aria-label="Customize airspaces"
                style="--padding-start: 4px; --padding-end: 0; margin: 0;"
                @click=${this.openAirspaceModal}
              >
                ${svgIcon(cogIcon, { style: 'font-size: 1.5rem' })}
              </ion-button>
            </ion-item>
            <ion-item lines="none">
              <ion-select
                label="Floor below"
                @ionChange=${this.handleMaxAltitude}
                .value=${this.maxAltitude}
                interface="popover"
              >
                ${this.altitudeStops.map(
                  (altitude: number) =>
                    html`<ion-select-option .value=${altitude}>
                      ${formatUnit(altitude, this.unit)}</ion-select-option
                    > `,
                )}
              </ion-select>
            </ion-item>
            <ion-item @ionChange=${this.handleOpacity} .detail=${false} class="dense">
              <ion-range
                min="10"
                max="60"
                step="5"
                debounce="50"
                aria-label="Opacity"
                value=${this.opacity}
                .pin=${true}
                .pinFormatter=${this.formatPercent}
              >
                <ion-label slot="start">${svgIcon(adjustIcon)}</ion-label>
                <ion-label slot="end">${svgIcon(adjustIcon, { size: '2x' })}</ion-label>
              </ion-range>
            </ion-item>`,
      )}`;
  }

  private handleUse3d(e: ToggleCustomEvent) {
    store.dispatch(airspaces.setUse3d(e.detail.checked));
  }

  private onPresetChange(e: CustomEvent) {
    const value = e.detail.value as AirspacePreset;
    if (value === 'free-flight' || value === 'full-vfr') {
      store.dispatch(airspaces.applyPreset(value));
    }
  }

  private async openAirspaceModal(): Promise<void> {
    const modal = await modalController.create({
      component: 'airspace-modal',
    });
    await modal.present();
  }

  // Updates the altitude select with the max altitude across tracks.
  // Triggered on init and when tracks get added or removed.
  private updateMaxAltitude(): void {
    const stops = this.altitudeStops;
    const state = store.getState();

    if (stops.length > 0 && track.selectTrackTotal(state) > 0) {
      const maxAlt = track.selectMaxAlt(state);
      store.dispatch(airspaces.setMaxAltitude(stops.find((alt) => alt >= maxAlt) ?? stops[stops.length - 1]));
    }
  }

  private handleShow() {
    store.dispatch(airspaces.setShow(!this.show));
  }

  private handleMaxAltitude(event: CustomEvent) {
    store.dispatch(airspaces.setMaxAltitude(event.detail.value));
  }

  private handleOpacity(event: CustomEvent) {
    store.dispatch(airspaces.setOpacity(event.detail.value));
  }

  private formatPercent(value: number) {
    return `${value}%`;
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }
}

@customElement('skyways-items')
export class SkywaysItems extends connect(store)(LitElement) {
  @state()
  private opacity = 100;
  @state()
  private show = false;
  @state()
  private layer: skyways.Layer = 'skyways';
  @state()
  private month: skyways.Month = 'all';
  @state()
  private timeOfDay: skyways.TimeOfDay = 'all';

  stateChanged(state: RootState): void {
    this.opacity = skyways.selectOpacity(state);
    this.show = skyways.selectShow(state);
    this.layer = skyways.selectLayer(state);
    this.month = skyways.selectMonth(state);
    this.timeOfDay = skyways.selectTimeOfDay(state);
  }

  render(): TemplateResult {
    return html`<ion-item lines=${this.show ? 'none' : 'full'} button .detail=${false}>
        <ion-toggle .checked=${this.show} @ionChange=${this.handleShow}
          >${svgIcon(roadIcon, { size: '2x' })}<span class="val-mid">Skyways</span></ion-toggle
        >
      </ion-item>
      ${when(
        this.show,
        () =>
          html`<ion-item lines="none" .detail=${false}>
              <ion-select label="Type" @ionChange=${this.handleLayer} .value=${this.layer} interface="popover">
                ${Object.entries(skyways.layerMap).map(
                  ([value, label]: [string, string]) =>
                    html`<ion-select-option .value=${value}>${label}</ion-select-option> `,
                )}
              </ion-select>
            </ion-item>
            <ion-item lines="none" .detail=${false}>
              <ion-select label="Month" @ionChange=${this.handleMonth} .value=${this.month} interface="popover">
                ${Object.entries(skyways.monthMap).map(
                  ([value, label]: [string, string]) =>
                    html`<ion-select-option .value=${value}>${label}</ion-select-option> `,
                )}
              </ion-select>
            </ion-item>
            <ion-item lines="none" .detail=${false}>
              <ion-select label="Time" @ionChange=${this.handleTimeOfDay} .value=${this.timeOfDay} interface="popover">
                ${skyways.timeOfDayList.map(
                  (value: skyways.TimeOfDay) =>
                    html`<ion-select-option .value=${value}>${skyways.timeOfDayMap[value]}</ion-select-option> `,
                )}
              </ion-select>
            </ion-item>
            <ion-item @ionChange=${this.handleOpacity} .detail=${false} class="dense">
              <ion-range
                min="20"
                max="100"
                step="5"
                debounce="50"
                aria-label="Opacity"
                value=${this.opacity}
                .pin=${true}
                .pinFormatter=${this.formatPercent}
              >
                <ion-label slot="start">${svgIcon(adjustIcon)}</ion-label>
                <ion-label slot="end">${svgIcon(adjustIcon, { size: '2x' })}</ion-label>
              </ion-range>
            </ion-item>`,
      )}`;
  }

  private handleLayer(event: CustomEvent) {
    store.dispatch(skyways.setLayer(event.detail.value));
  }

  private handleMonth(event: CustomEvent) {
    store.dispatch(skyways.setMonth(event.detail.value));
  }

  private handleTimeOfDay(event: CustomEvent) {
    store.dispatch(skyways.setTimeOfDay(event.detail.value));
  }

  private handleShow() {
    store.dispatch(skyways.setShow(!this.show));
  }

  private handleOpacity(event: CustomEvent) {
    store.dispatch(skyways.setOpacity(event.detail.value));
  }

  private formatPercent(value: number) {
    return `${value}%`;
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }
}

@customElement('view-items')
export class ViewItems extends connect(store)(LitElement) {
  @state()
  private view3d = false;

  private pendingSearchQuery = '';
  private lastSearchQuery = '';
  private lastSearchAtMs = 0;
  private searchRequestId = 0;

  stateChanged(state: RootState): void {
    this.view3d = app.selectView3d(state);
  }

  render(): TemplateResult {
    const icon = this.view3d ? mapIcon : globeIcon;
    return html`<ion-item button @click=${this.handleSwitch} lines="none" .detail=${false}>
        ${svgIcon(icon, { size: '2x' })} View in ${this.view3d ? '2d' : '3d'}
      </ion-item>
      <ion-item>
        <ion-searchbar
          placeholder="Go to"
          lines="full"
          .detail=${false}
          debounce="800"
          @keydown=${(e: KeyboardEvent) =>
            e.key === 'Enter' &&
            this.handleSearch(e.target ? ((e.target as HTMLIonSearchbarElement).value ?? '') : '', true)}
          @ionChange=${(e: SearchbarCustomEvent) => this.handleSearch(e.detail.value ?? '')}
          @ionInput=${(e: SearchbarCustomEvent) => this.handleSearch(e.detail.value ?? '')}
        >
        </ion-searchbar>
      </ion-item> `;
  }

  private async handleSearch(place: string, force = false) {
    const query = place.trim();
    if (query.length < 2) {
      this.searchRequestId++;
      this.pendingSearchQuery = '';
      this.lastSearchQuery = '';
      return;
    }
    const now = Date.now();
    if (
      !force &&
      (query === this.pendingSearchQuery || (query === this.lastSearchQuery && now - this.lastSearchAtMs < 1000))
    ) {
      return;
    }
    this.pendingSearchQuery = query;
    this.lastSearchQuery = query;
    this.lastSearchAtMs = now;
    const requestId = ++this.searchRequestId;

    const { lat, lon } = locationSlice.selectLocation(store.getState());
    const { key } = getApiKeyAndHost('ARCGIS');
    if (!key) {
      return;
    }
    try {
      const [{ geocode }, { ApiKeyManager }] = await Promise.all([
        import('@esri/arcgis-rest-geocoding'),
        import('@esri/arcgis-rest-request'),
      ]);
      if (requestId !== this.searchRequestId) {
        return;
      }
      const { candidates } = await geocode({
        singleLine: query,
        authentication: ApiKeyManager.fromKey(key),
        params: {
          location: `${lon},${lat}`,
          maxLocations: 1,
        },
      });
      if (requestId !== this.searchRequestId || candidates.length === 0) {
        return;
      }
      const { address, score } = candidates[0];
      const { y, x } = candidates[0].location;
      if (score > 50) {
        const toast = await toastController.create({
          message: `Navigated to ${address}`,
          duration: 3000,
          buttons: [
            {
              text: 'Close',
              role: 'cancel',
            },
          ],
        });
        if (requestId !== this.searchRequestId) {
          return;
        }
        msg.centerMap.emit({ lat: y, lon: x, alt: 0 });
        await toast.present();
      }
    } catch (e) {
      if (requestId === this.searchRequestId) {
        this.lastSearchQuery = '';
      }
      console.error('Geocoding error:', e);
    } finally {
      if (requestId === this.searchRequestId) {
        this.pendingSearchQuery = '';
      }
    }
  }

  private async handleSwitch() {
    store.dispatch(app.setApiLoading(true));
    await maybeHideSidePane();
    await document.querySelector('ion-router')?.push(`${this.view3d ? '/' : '/3d'}${location.search}`);
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }
}

@customElement('fullscreen-items')
export class FullScreenItems extends connect(store)(LitElement) {
  @state()
  private fullscreen = true;

  stateChanged(state: RootState): void {
    this.fullscreen = browser.selectIsFullscreen(state);
  }

  render(): TemplateResult {
    const icon = this.fullscreen ? compressIcon : expandIcon;
    return html`<ion-item button @click=${this.handleSwitch} lines="full" .detail=${false}>
      ${svgIcon(icon, { size: '2x' })} ${this.fullscreen ? 'Exit full screen' : 'Full screen'}
    </ion-item>`;
  }

  private handleSwitch() {
    const element = document.querySelector('.fs-enabled');
    if (element) {
      if (!this.fullscreen) {
        const el = element as any;
        if (el.webkitRequestFullscreen) {
          el.webkitRequestFullscreen();
        } else {
          element.requestFullscreen();
        }
      } else {
        const doc = document as any;
        if (doc.webkitExitFullscreen) {
          doc.webkitExitFullscreen();
        } else {
          document.exitFullscreen();
        }
      }
    }
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }
}

@customElement('track-items')
export class TrackItems extends connect(store)(LitElement) {
  @query('#track')
  private trackInput?: HTMLInputElement;

  @state()
  private numTracks = 0;
  @state()
  private displayLabels = false;
  @state()
  private lockOnPilot = true;

  stateChanged(state: RootState): void {
    this.numTracks = track.selectTrackTotal(state);
    this.displayLabels = track.selectDisplayLabels(state);
    this.lockOnPilot = track.selectLockOnPilot(state);
  }

  render(): TemplateResult {
    const hasTracks = this.numTracks > 0;
    return html`<ion-item .button=${hasTracks} .detail=${hasTracks} @click=${this.handleSelect} lines="none">
        ${svgIcon(routeIcon, { size: '2x' })}Tracks
        ${when(hasTracks, () => html`<ion-badge slot="end" color="primary">${this.numTracks}</ion-badge>`)}
      </ion-item>
      <ion-item lines=${hasTracks ? 'none' : 'full'} button @click=${this.forwardClick}>
        Upload tracks and routes
        <input
          type="file"
          multiple
          id="track"
          tabindex="-1"
          style="position:absolute; left: 9999px;"
          @change=${this.handleUpload}
        />
      </ion-item>
      ${when(
        hasTracks,
        () =>
          html` <ion-item lines="none" button .detail=${false}>
              <ion-toggle .checked=${this.displayLabels} @ionChange=${this.handleDisplayNames}>Labels</ion-toggle>
            </ion-item>
            <ion-item lines="full" button .detail=${false}>
              <ion-toggle .checked=${this.lockOnPilot} @ionChange=${this.handleLock}>Lock on pilot</ion-toggle>
            </ion-item>`,
      )}`;
  }

  private handleLock() {
    store.dispatch(track.setLockOnPilot(!this.lockOnPilot));
  }

  // Programmatically opens the file dialog.
  private forwardClick(): void {
    this.trackInput?.click();
  }

  private async handleUpload(e: Event & { target: HTMLInputElement }): Promise<void> {
    if (e.target) {
      const input = e.target;
      if (input.files?.length) {
        const files: File[] = [];
        for (let i = 0; i < input.files.length; i++) {
          files.push(input.files[i]);
        }
        const ids = await uploadTracks(files);
        if (ids.length > 0) {
          pushCurrentState();
          addUrlParamValues(ParamNames.groupId, ids);
        }
        input.value = '';
      }
    }
  }

  // Shows/Hides pilot names next to the marker.
  private handleDisplayNames(): void {
    store.dispatch(track.setDisplayLabels(!this.displayLabels));
  }

  private async handleSelect() {
    if (this.numTracks == 0) {
      return;
    }
    const modal = await modalController.create({
      component: 'track-modal',
    });
    await modal.present();
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }
}

@customElement('live-items')
export class LiveTrackItems extends connect(store)(LitElement) {
  @state()
  private displayLabels = true;
  @state()
  private pilots: LivePilot[] = [];
  @state()
  private historySec = LiveTrackDurationSec.H12;

  stateChanged(state: RootState): void {
    this.displayLabels = liveTrack.selectDisplayLabels(state);
    this.pilots = liveTrack.getLivePilots(state);
    this.historySec = liveTrack.selectHistorySec(state);
  }

  render(): TemplateResult {
    const hasEmergency = this.pilots.some((p) => p.isEmergency == true);
    const numPilots = this.pilots.length;
    const hasPilots = numPilots > 0;

    return html`<ion-item lines="none" .button=${hasPilots} .detail=${hasPilots} @click=${this.handleSelect}>
        ${svgIcon(satelliteDishIcon, { size: '2x' })}Live tracks
        ${when(
          hasPilots,
          () => html`<ion-badge slot="end" color=${hasEmergency ? 'warning' : 'primary'}>${numPilots}</ion-badge>`,
        )}
      </ion-item>
      <ion-item button detail lines="none" @click=${this.handleConfig}>
        <ion-label>Settings</ion-label>
      </ion-item>
      <ion-item lines="none" button .detail=${false}>
        <ion-toggle .checked=${this.displayLabels} @ionChange=${this.handleDisplayNames}>Labels</ion-toggle>
      </ion-item>
      <ion-item lines="full" button .detail=${false}>
        <ion-select
          label="History"
          aria-label="History"
          id="history-select"
          placeholder="length"
          interface="popover"
          value=${this.historySec}
          @ionChange=${this.handleHistory}
        >
          <ion-select-option value=${40 * 60}>40min</ion-select-option>
          <ion-select-option value=${LiveTrackDurationSec.H12}>12h</ion-select-option>
          <ion-select-option value=${LiveTrackDurationSec.H24}>24h</ion-select-option>
          <ion-select-option value=${LiveTrackDurationSec.H48}>48h</ion-select-option>
        </ion-select>
      </ion-item> `;
  }

  private async handleSelect() {
    if (this.pilots.length > 0) {
      const modal = await modalController.create({
        component: 'live-modal',
      });
      await modal.present();
    }
  }

  // Shows/Hides pilot names next to the marker.
  private handleDisplayNames(): void {
    store.dispatch(liveTrack.setDisplayLabels(!this.displayLabels));
  }

  private handleHistory(e: CustomEvent): void {
    store.dispatch(liveTrack.setHistorySec(Number(e.detail.value)));
    store.dispatch(liveTrack.setFetchMillis(0));
    store.dispatch(liveTrack.updateTrackers());
  }

  private handleConfig() {
    store.dispatch(liveTrack.setReturnUrl(document.location.toString()));
    document.location.href = `${import.meta.env.VITE_APP_SERVER}/devices`;
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }
}
