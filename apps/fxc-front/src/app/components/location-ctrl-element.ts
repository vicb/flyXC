import { toastController } from '@ionic/core/components';
import type { CSSResult, TemplateResult } from 'lit';
import { css, html, LitElement, nothing, svg } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import { isGeolocationSupported } from '../logic/geolocation';
import type { LocationMode } from '../redux/location-slice';
import { selectLocationMode, selectRequestingLocation, setLocationMode } from '../redux/location-slice';
import type { RootState } from '../redux/store';
import { store } from '../redux/store';

const NEXT_MODE: Record<LocationMode, LocationMode> = {
  off: 'show',
  show: 'follow',
  follow: 'off',
};

const MODE_LABELS: Record<LocationMode, string> = {
  off: 'Show my location',
  show: 'Center on my location',
  follow: 'Hide my location',
};

const TOAST_MESSAGES: Record<LocationMode, string> = {
  show: 'Showing your location',
  follow: 'Centering on your location',
  off: 'Location hidden',
};

/**
 * Shared 3-state on-map location control (`off` -> `show` -> `follow` -> `off`).
 *
 * Mounted on both the 2D Google Map and 3D ArcGIS SceneView.
 */
@customElement('location-ctrl-element')
export class LocationCtrlElement extends connect(store)(LitElement) {
  @state()
  private mode: LocationMode = 'show';

  @state()
  private requesting = false;

  private activeToast?: HTMLIonToastElement;

  static get styles(): CSSResult {
    return css`
      :host {
        display: block;
      }

      button {
        display: flex;
        align-items: center;
        justify-content: center;
        width: var(--location-ctrl-size, 40px);
        height: var(--location-ctrl-size, 40px);
        padding: 0;
        border: 0;
        border-radius: var(--location-ctrl-radius, 2px);
        background-color: #fff;
        color: #666;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
        cursor: pointer;
        transition:
          background-color 0.15s ease,
          color 0.15s ease;
      }

      button:hover {
        background-color: #f5f5f5;
      }

      button[data-mode='show'] {
        color: #4285f4;
      }

      button[data-mode='follow'] {
        background-color: #4285f4;
        color: #fff;
      }

      button[data-mode='follow']:hover {
        background-color: #3367d6;
      }

      svg {
        width: 20px;
        height: 20px;
        display: block;
      }

      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }

      .spinner {
        animation: spin 1s linear infinite;
      }
    `;
  }

  stateChanged(state: RootState): void {
    this.mode = selectLocationMode(state);
    this.requesting = selectRequestingLocation(state);
  }

  protected render(): TemplateResult | typeof nothing {
    if (!isGeolocationSupported()) {
      return nothing;
    }

    const label = MODE_LABELS[this.mode];

    return html`<button
      type="button"
      data-mode=${this.mode}
      title=${label}
      aria-label=${label}
      @click=${this.handleClick}
    >
      ${this.renderIcon()}
    </button>`;
  }

  private renderIcon(): TemplateResult {
    if (this.requesting) {
      return svg`<svg class="spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="8" stroke-opacity="0.25" />
        <path d="M12 4a8 8 0 0 1 8 8" stroke-linecap="round" />
      </svg>`;
    }

    const showCenterDot = this.mode !== 'off';
    return svg`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <circle cx="12" cy="12" r="6.5" />
      ${showCenterDot ? svg`<circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" />` : nothing}
      <line x1="12" y1="2" x2="12" y2="5.5" stroke-linecap="round" />
      <line x1="12" y1="18.5" x2="12" y2="22" stroke-linecap="round" />
      <line x1="2" y1="12" x2="5.5" y2="12" stroke-linecap="round" />
      <line x1="18.5" y1="12" x2="22" y2="12" stroke-linecap="round" />
    </svg>`;
  }

  private handleClick(e: Event): void {
    e.stopPropagation();
    const next = NEXT_MODE[this.mode];
    store.dispatch(setLocationMode(next));
    if (selectLocationMode(store.getState()) === next) {
      void this.showModeToast(TOAST_MESSAGES[next]);
    }
  }

  private async showModeToast(message: string): Promise<void> {
    if (this.activeToast) {
      await this.activeToast.dismiss().catch(() => undefined);
    }
    const toast = await toastController.create({
      message,
      duration: 1500,
    });
    this.activeToast = toast;
    await toast.present();
  }
}
