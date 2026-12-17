import type { AirspaceFilter } from '@flyxc/common';
import { Class, FREE_FLIGHT_FILTER, getClassName, getTypeName, Type } from '@flyxc/common';
import { modalController } from '@ionic/core/components';
import type { TemplateResult } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import checkIcon from '~icons/la/check';

import * as airspaces from '../../redux/airspace-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { svgIcon } from '../icons';

const CLASSES: readonly Class[] = [Class.A, Class.B, Class.C, Class.D, Class.E, Class.F, Class.G];
const TYPES: readonly Type[] = [
  Type.Prohibited,
  Type.Restricted,
  Type.Danger,
  Type.CTR,
  Type.TMA,
  Type.TMZ,
  Type.RMZ,
  Type.ATZ,
  Type.MATZ,
  Type.GlidingSector,
  Type.Other,
];

@customElement('airspace-modal')
export class AirspaceModal extends connect(store)(LitElement) {
  @state()
  private filter: AirspaceFilter = FREE_FLIGHT_FILTER;

  stateChanged(state: RootState): void {
    this.filter = airspaces.selectAirspaceFilter(state);
  }

  render(): TemplateResult {
    return html`<style>
        .asp-section {
          padding: 12px 16px 4px;
        }
        .asp-section-title {
          font-size: 0.85rem;
          font-weight: 600;
          color: var(--ion-color-medium);
          margin-bottom: 8px;
        }
        .asp-chips {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }
        ion-chip.asp-chip {
          --background: #fff;
          --color: #444;
          border: 1px solid #ccc;
          margin: 0;
        }
        ion-chip.asp-chip.selected {
          --background: var(--ion-color-primary);
          --color: var(--ion-color-primary-contrast);
          border-color: var(--ion-color-primary);
        }
        ion-chip.asp-chip i {
          margin-right: 4px;
        }
        .asp-init-row {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 16px;
          border-bottom: 1px solid var(--ion-border-color, #e0e0e0);
        }
        .asp-init-label {
          font-size: 0.85rem;
          color: var(--ion-color-medium);
          margin-right: auto;
        }
      </style>
      <ion-header>
        <ion-toolbar color="light">
          <ion-title>Airspace filters</ion-title>
        </ion-toolbar>
      </ion-header>
      <ion-content>
        <div class="asp-init-row">
          <span class="asp-init-label">Initialize from:</span>
          <ion-button size="small" fill="outline" @click=${() => store.dispatch(airspaces.applyPreset('free-flight'))}
            >Free flight</ion-button
          >
          <ion-button size="small" fill="outline" @click=${() => store.dispatch(airspaces.applyPreset('full-vfr'))}
            >Full VFR</ion-button
          >
        </div>

        <div class="asp-section">
          <div class="asp-section-title">Classes</div>
          <div class="asp-chips">
            ${CLASSES.map((icaoClass) => {
              const selected = this.filter.classes.includes(icaoClass);
              return html`<ion-chip
                class=${selected ? 'asp-chip selected' : 'asp-chip'}
                @click=${() => this.toggleClass(icaoClass)}
              >
                ${selected ? svgIcon(checkIcon) : ''}
                <ion-label>${getClassName(icaoClass)}</ion-label>
              </ion-chip>`;
            })}
          </div>
        </div>

        <div class="asp-section">
          <div class="asp-section-title">Types</div>
          <div class="asp-chips">
            ${TYPES.map((type) => {
              const selected = this.filter.types.includes(type);
              return html`<ion-chip
                class=${selected ? 'asp-chip selected' : 'asp-chip'}
                @click=${() => this.toggleType(type)}
              >
                ${selected ? svgIcon(checkIcon) : ''}
                <ion-label>${type === Type.Other ? 'Other' : getTypeName(type)}</ion-label>
              </ion-chip>`;
            })}
          </div>
        </div>

        <ion-list lines="none">
          <ion-item>
            <ion-toggle
              .checked=${this.filter.showOpenClassE}
              @ionChange=${(e: CustomEvent) => store.dispatch(airspaces.setShowOpenClassE(e.detail.checked))}
            >
              <ion-label class="ion-text-wrap">
                <div>VFR-open Class E</div>
                <ion-note class="small-text">
                  Elevated Class E open to free flight without clearance (US E5/E6, Europe/SERA, Japan). Surface and
                  mandatory Class E follow the E chip.
                </ion-note>
              </ion-label>
            </ion-toggle>
          </ion-item>
        </ion-list>
      </ion-content>
      <ion-footer>
        <ion-toolbar color="light">
          <ion-buttons slot="primary">
            <ion-button @click=${this.dismiss}>Close</ion-button>
          </ion-buttons>
        </ion-toolbar>
      </ion-footer>`;
  }

  private toggleClass(icaoClass: Class): void {
    const next = this.filter.classes.includes(icaoClass)
      ? this.filter.classes.filter((c) => c !== icaoClass)
      : [...this.filter.classes, icaoClass];
    store.dispatch(airspaces.showClasses(next));
  }

  private toggleType(type: Type): void {
    const next = this.filter.types.includes(type)
      ? this.filter.types.filter((t) => t !== type)
      : [...this.filter.types, type];
    store.dispatch(airspaces.showTypes(next));
  }

  private async dismiss(): Promise<void> {
    const modal = await modalController.getTop();
    await modal?.dismiss();
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }
}
