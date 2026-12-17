import './styles.css';
// https://ionicframework.com/docs/intro/cdn
import '@ionic/core/css/core.css';
import '@ionic/core/css/normalize.css';
import '@ionic/core/css/padding.css';
import '@ionic/core/css/structure.css';
import '@ionic/core/css/text-alignment.css';
import '@ionic/core/css/typography.css';
import './app/components/2d/map-element';
import './app/components/loader-element';
import './app/components/ui/main-menu';

import type { AirspaceFilter } from '@flyxc/common';
import { FREE_FLIGHT_FILTER } from '@flyxc/common';
import type { NavigationHookCallback } from '@ionic/core';
import type { PropertyValues, TemplateResult } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, query, state } from 'lit/decorators.js';
import { classMap } from 'lit/directives/class-map.js';
import { when } from 'lit/directives/when.js';
import { connect } from 'pwa-helpers';
import { registerSW } from 'virtual:pwa-register';

import type { ChartElement } from './app/components/chart-element';
import type { ChartTrack } from './app/components/chart-types';
import { ChartYAxis } from './app/components/chart-types';
import type { PWAInstallComponent } from './app/components/pwa-install';
import { ionicInit } from './app/components/ui/ionic';
import { initGeolocation } from './app/logic/geolocation';
import {
  addUrlParamValues,
  deleteUrlParam,
  getCurrentUrl,
  getSearchParams,
  getUrlParamValues,
  ParamNames,
  pushCurrentState,
} from './app/logic/history';
import * as msg from './app/logic/messages';
import { handleServiceWorkerReload } from './app/logic/pwa-lifecycle';
import type { LeagueCode } from './app/logic/score/league/leagues';
import { downloadTracksByGroupIds, downloadTracksByUrls, uploadTracks } from './app/logic/track';
import type * as units from './app/logic/units';
import * as airspaces from './app/redux/airspace-slice';
import * as app from './app/redux/app-slice';
import { withUrlSyncPaused } from './app/redux/listeners/url-sync';
import * as liveTrack from './app/redux/live-track-slice';
import * as planner from './app/redux/planner-slice';
import { selectActiveTrackId } from './app/redux/selectors/active-track';
import {
  selectChartMaxTimeSec,
  selectChartMaxY,
  selectChartMinTimeSec,
  selectChartMinY,
  selectChartTracks,
  selectHasChartTrack,
} from './app/redux/selectors/chart';
import { selectTrackLatLonAlt } from './app/redux/selectors/position';
import type { RootState } from './app/redux/store';
import { store } from './app/redux/store';
import * as track from './app/redux/track-slice';
import * as unitsSlice from './app/redux/units-slice';

type NavigationHookResult = Awaited<ReturnType<NavigationHookCallback>>;

export const SHOW_SPLIT_PANE_WHEN = `(min-width: 992px)`;

const PWA_UPDATE_INTERVAL_DAYS = 2;

/* Hides the side plane on small screens */
export async function maybeHideSidePane() {
  const splitPane = document.querySelector('ion-split-pane');
  if (splitPane && (await splitPane.isVisible()) !== false) {
    splitPane.when = SHOW_SPLIT_PANE_WHEN;
  }
}
@customElement('fly-xc')
export class FlyXc extends connect(store)(LitElement) {
  @query('pwa-install')
  private pwaInstallComponent?: PWAInstallComponent;

  private showPwaInstall = false;

  stateChanged(): void {
    // TODO(vicb): install screen is confusing
    // this.showPwaInstall = !state.app.pwaInstallCancelled && !state.browser.isInIframe;
  }

  constructor() {
    super();
    // Sync tracks, view, and planner state when browser history changes.
    window.addEventListener('popstate', () => this.handlePopState());
    // Handle dropping tracks.
    document.body.ondrop = async (e: DragEvent): Promise<void> => await this.handleDrop(e);
    document.body.ondragover = (e: DragEvent): void => e.preventDefault();

    // Download initial tracks.
    Promise.allSettled([
      downloadTracksByGroupIds(getUrlParamValues(ParamNames.groupId)),
      downloadTracksByUrls(getUrlParamValues(ParamNames.trackUrl)).then((ids) =>
        addUrlParamValues(ParamNames.groupId, ids),
      ),
    ]).then(() => {
      store.dispatch(track.setTrackLoaded(true));
      const numTracks = track.selectTrackTotal(store.getState());
      store.dispatch(track.setDisplayLabels(numTracks > 1));
      store.dispatch(liveTrack.setDisplayLabels(numTracks === 0));
      // Remove the track urls now that they have been replaced with ids.
      deleteUrlParam(ParamNames.trackUrl);
    });
  }

  protected render(): TemplateResult {
    return html`
      <ion-app>
        <ion-router .useHash=${false}>
          <ion-route component="maps-element">
            <ion-route url="/" component="map-element" .beforeEnter=${this.before2d}></ion-route>
            <ion-route url="/3d" component="map3d-element" .beforeEnter=${this.before3d}></ion-route>
          </ion-route>
          <ion-route
            url="/devices"
            component="settings-page"
            .beforeEnter=${this.beforeDevices}
            .componentProps=${{ accountId: null }}
          ></ion-route>
          <ion-route
            url="/privacy-policy"
            component="privacy-policy-page"
            .beforeEnter=${this.beforePrivacyPolicy}
          ></ion-route>
          <ion-route url="/terms" component="terms-page" .beforeEnter=${this.beforeTermsConditions}></ion-route>
          <ion-route url="/adm" component="admin-page" .beforeEnter=${this.beforeAdmin}></ion-route>
          <ion-route
            url="/adm/account/:accountId"
            component="settings-page"
            .beforeEnter=${this.beforeDevices}
          ></ion-route>
          <ion-route url="/arc" component="archives-page" .beforeEnter=${this.beforeArchives}></ion-route>
          <ion-route url="*" .beforeEnter=${this.beforeFallback} component="x-301"></ion-route>
        </ion-router>
        <ion-router-outlet .animated=${false}></ion-router-outlet>
      </ion-app>
      ${when(this.showPwaInstall, () => {
        void import('./app/components/pwa-install');
        return html`<pwa-install
          manifestpath="/manifest.webmanifest"
          iconpath="/static/iconx/pwa-maskable-192x192.png"
          explainer="flyXC can be installed on your PC or mobile. This will allow this web app to look and behave like any other installed app. You will benefit from a richer and faster experience."
          .features=${[
            'Visualize multiple tracks',
            '2D and 3D views',
            'Plan your routes',
            'Aggregate your live tracking positions from the major platforms',
          ]}
          .deferredprompt=${window.deferredPrompt}
          @hide=${this.cancelInstall}
        ></pwa-install>`;
      })}
    `;
  }

  private cancelInstall(): void {
    store.dispatch(app.setPwaInstallCancelled(true));
  }

  private async beforeAdmin(): Promise<NavigationHookResult> {
    await import('./app/pages/admin');
    return true;
  }

  private async beforeArchives(): Promise<NavigationHookResult> {
    await import('./app/pages/archives');
    return true;
  }

  private async beforeDevices(): Promise<NavigationHookResult> {
    await import('./app/pages/settings');
    return true;
  }

  private async beforePrivacyPolicy(): Promise<NavigationHookResult> {
    await import('./app/pages/privacy-policy');
    return true;
  }

  private async beforeTermsConditions(): Promise<NavigationHookResult> {
    await import('./app/pages/terms');
    return true;
  }

  private before2d = async (): Promise<NavigationHookResult> => {
    const params = getSearchParams();
    if (params.has(ParamNames.view3d)) {
      params.delete(ParamNames.view3d);
      // Stock ion-router does not run beforeEnter on redirect targets (ionic-framework#23135).
      await this.before3d();
      const qs = params.toString();
      return { redirect: qs ? `/3d?${qs}` : '/3d' };
    }
    store.dispatch(app.setView3d(false));
    return true;
  };

  private before3d = async (): Promise<NavigationHookResult> => {
    await import('./app/components/3d/map3d-element');
    store.dispatch(app.setView3d(true));
    return true;
  };

  // Stock ion-router does not run beforeEnter on redirect targets (ionic-framework#23135).
  private beforeFallback = async (): Promise<NavigationHookResult> => {
    const result = await this.before2d();
    return result === true ? { redirect: '/' } : result;
  };

  protected firstUpdated(props: PropertyValues): void {
    super.firstUpdated(props);

    if (this.pwaInstallComponent?.getInstalledStatus() === false) {
      this.pwaInstallComponent?.openPrompt();
    }
  }

  createRenderRoot(): HTMLElement {
    return this;
  }

  private handlePopState(): void {
    // Handle added and removed tracks.
    const nextGroupIds = new Set(getUrlParamValues(ParamNames.groupId).map((txt) => Number(txt)));
    const currentGroupIds = track.selectGroupIds(store.getState());
    const removedTrackGroups = [...currentGroupIds].filter((id) => !nextGroupIds.has(id));
    withUrlSyncPaused(() => {
      // Close all the tracks that have been removed.
      if (removedTrackGroups.length) {
        store.dispatch(track.removeTracksByGroupIds(removedTrackGroups));
        app.updateAppTime(store);
        msg.trackGroupsRemoved.emit(removedTrackGroups);
      }
      store.dispatch(app.setView3d(getCurrentUrl().pathname == '/3d'));

      // Update the route, speed, and league.
      store.dispatch(planner.setRoute(getUrlParamValues(ParamNames.route)[0] ?? ''));
      store.dispatch(planner.setSpeedKmh(planner.parseSpeedParam(getUrlParamValues(ParamNames.speed)[0])));
      const league = getUrlParamValues(ParamNames.league)[0];
      if (league) {
        store.dispatch(planner.setLeague(league as LeagueCode));
      }
    });
    // Load all the tracks that have been added.
    downloadTracksByGroupIds([...nextGroupIds].filter((id) => !currentGroupIds.has(id)));
  }

  // Load tracks dropped on the map.
  private async handleDrop(e: DragEvent): Promise<void> {
    e.preventDefault();
    const files: Array<File | null> = [];
    if (e.dataTransfer?.items) {
      files.concat(Array.from(e.dataTransfer.items).map((i) => i.getAsFile()));
    } else if (e.dataTransfer?.files) {
      files.concat(Array.from(e.dataTransfer.files));
    }
    const actualFiles = files.filter((file) => file != null) as File[];
    if (actualFiles.length) {
      const ids = await uploadTracks(actualFiles);
      if (ids.length > 0) {
        pushCurrentState();
        addUrlParamValues(ParamNames.groupId, ids);
      }
    }
  }
}

@customElement('maps-element')
export class MapsElement extends connect(store)(LitElement) {
  @state()
  private hasTrack = false;

  @state()
  private showLoader = false;

  @state()
  private chartTracks: ChartTrack[] = [];

  @state()
  private chartActiveTrackId?: string;

  @state()
  private chartYAxis: ChartYAxis = ChartYAxis.Altitude;

  @state()
  private timeSec = 0;

  @state()
  private minTimeSec = 0;

  @state()
  private maxTimeSec = 1;

  @state()
  private minY = 0;

  @state()
  private maxY = 1;

  @state()
  private units?: units.Units;

  @state()
  private airspaceFilter: AirspaceFilter = FREE_FLIGHT_FILTER;

  @query('chart-element')
  private chartElement?: ChartElement;

  private chartElementLoaded = false;

  private readonly handleChartMove = (e: CustomEvent) => store.dispatch(app.setTimeSec(e.detail.timeSec));
  private readonly handleChartPin = (e: CustomEvent) => this.centerAt(e.detail.timeSec);
  private readonly handleChartZoom = (e: CustomEvent) => this.centerAt(e.detail.timeSec, e.detail.deltaY);
  private readonly handleChartSelectY = (e: CustomEvent) => store.dispatch(app.setChartYAxis(e.detail.y));

  /**
   * Responds to Redux state updates, synchronizing chart properties and airspace settings.
   *
   * @param state - The root application state.
   */
  stateChanged(state: RootState): void {
    this.hasTrack = selectHasChartTrack(state);
    if (this.hasTrack && !this.chartElementLoaded) {
      this.chartElementLoaded = true;
      import('./app/components/chart-element').catch((err) => {
        console.error('Failed to load chart-element', err);
        this.chartElementLoaded = false;
      });
    }
    this.showLoader = track.selectFetching(state) || app.selectLoadingApi(state);

    this.chartTracks = selectChartTracks(state);
    this.chartActiveTrackId = selectActiveTrackId(state);
    this.chartYAxis = app.selectChartYAxis(state);
    this.timeSec = app.selectTimeSec(state);
    this.minTimeSec = selectChartMinTimeSec(state);
    this.maxTimeSec = selectChartMaxTimeSec(state);
    this.minY = selectChartMinY(state);
    this.maxY = selectChartMaxY(state);
    this.units = unitsSlice.selectUnits(state);
    this.airspaceFilter = airspaces.selectAirspaceFilter(state);
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.has('timeSec')) {
      if (this.chartElement) {
        this.chartElement.timeSec = this.timeSec;
      }
      changedProps.delete('timeSec');
    }
    return changedProps.size > 0;
  }

  render(): TemplateResult {
    const clMap = classMap({ 'has-tracks': this.hasTrack });

    return html` <ion-split-pane content-id="main" when=${SHOW_SPLIT_PANE_WHEN}>
        <main-menu></main-menu>
        <ion-content id="main" @click=${this.contentClicked}>
          <ion-router-outlet class=${clMap}></ion-router-outlet>
          ${when(
            this.hasTrack,
            () =>
              html`<chart-element
                class=${clMap}
                .tracks=${this.chartTracks}
                .currentTrackId=${this.chartActiveTrackId}
                .chartYAxis=${this.chartYAxis}
                .timeSec=${this.timeSec}
                .minTimeSec=${this.minTimeSec}
                .maxTimeSec=${this.maxTimeSec}
                .minY=${this.minY}
                .maxY=${this.maxY}
                .units=${this.units}
                .airspaceFilter=${this.airspaceFilter}
                @move=${this.handleChartMove}
                @pin=${this.handleChartPin}
                @zoom=${this.handleChartZoom}
                @select-y=${this.handleChartSelectY}
              ></chart-element>`,
          )}
        </ion-content>
      </ion-split-pane>
      <loader-element .show=${this.showLoader}></loader-element>`;
  }

  private contentClicked() {
    maybeHideSidePane();
  }

  /**
   * Centers the map on the active track position at the given timestamp.
   *
   * Nothing happens when no track is selected (i.e. the chart displays all the tracks without a selection).
   *
   * @param timeSec - Timestamp in epoch seconds.
   * @param zoomDelta - Optional zoom direction (wheel `deltaY`), the zoom is unchanged when omitted.
   */
  private centerAt(timeSec: number, zoomDelta?: number): void {
    const position = selectTrackLatLonAlt(store.getState())(timeSec);
    if (position == null) {
      return;
    }
    if (zoomDelta == null) {
      msg.centerMap.emit(position);
    } else {
      msg.centerZoomMap.emit(position, zoomDelta);
    }
  }

  createRenderRoot(): HTMLElement {
    return this;
  }
}

initGeolocation();

ionicInit();

// Register the service worker with automatic updates without user prompt,
// while handling reloads safely to prevent redundant reloads and infinite loops.
registerSW({
  immediate: true,
  async onNeedReload() {
    await handleServiceWorkerReload();
  },
  onRegisteredSW(swUrl: string, registration: ServiceWorkerRegistration | undefined) {
    if (!registration) {
      return;
    }
    setInterval(
      async () => await updateServiceWorker(swUrl, registration),
      PWA_UPDATE_INTERVAL_DAYS * 24 * 3600 * 1000,
    );
  },
  onRegisterError(error) {
    console.error(error);
  },
});

// Also listen for SW activation broadcasts to catch background updates seamlessly.
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'SW_ACTIVATED') {
      handleServiceWorkerReload({ swVersion: event.data.version });
    }
  });
}

async function updateServiceWorker(swUrl: string, registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.installing || !navigator) {
    return;
  }

  if ('connection' in navigator && !navigator.onLine) {
    return;
  }

  try {
    const resp = await fetch(swUrl, {
      cache: 'no-store',
      headers: {
        cache: 'no-store',
        'cache-control': 'no-cache',
      },
    });

    if (resp?.status === 200) {
      await registration.update();
    }
  } catch (e) {
    console.error('Failed to update service worker.', e);
  }
}
