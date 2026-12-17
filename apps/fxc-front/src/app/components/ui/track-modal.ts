import type { Track } from '@flyxc/common';
import { extractGroupId } from '@flyxc/common';
import { modalController } from '@ionic/core/components';
import type { TemplateResult } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import timesCircleIcon from '~icons/la/times-circle';
import userAstronautIcon from '~icons/la/user-astronaut';

import { maybeHideSidePane } from '../../../flyxc';
import { pushCurrentState } from '../../logic/history';
import * as msg from '../../logic/messages';
import * as app from '../../redux/app-slice';
import { selectTrackColor } from '../../redux/selectors/active-track';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import * as trackSlice from '../../redux/track-slice';
import { svgIcon } from '../icons';

@customElement('track-modal')
export class TrackModal extends connect(store)(LitElement) {
  @state()
  private tracks: Track[] = [];
  @state()
  private currentTrackId?: string;

  private state!: RootState;

  stateChanged(state: RootState): void {
    this.currentTrackId = trackSlice.selectCurrentTrackId(state);
    this.tracks = trackSlice.selectAllTracks(state);
    this.state = state;
  }

  render(): TemplateResult {
    return html`
      <ion-header>
        <ion-toolbar color="light">
          <ion-title>Tracks</ion-title>
        </ion-toolbar>
      </ion-header>
      <ion-content>
        <ion-list>
          ${this.tracks.map(
            (track: Track) =>
              html`<ion-item
                button
                lines="full"
                color=${track.id == this.currentTrackId ? 'primary' : ''}
                @click=${() => this.handleSelect(track)}
              >
                ${svgIcon(userAstronautIcon, {
                  size: '2x',
                  style: `color: ${selectTrackColor(this.state)(track)}`,
                })}${track.name}
                <ion-button
                  slot="end"
                  fill="clear"
                  color="dark"
                  title="Close track"
                  aria-label="Close track"
                  style="--padding-start: 4px; --padding-end: 0; margin: 0;"
                  @click=${(e: Event) => this.handleClose(e, track)}
                >
                  ${svgIcon(timesCircleIcon, { size: '2x' })}
                </ion-button>
              </ion-item>`,
          )}
        </ion-list>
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

  protected createRenderRoot(): HTMLElement {
    return this;
  }

  private async handleClose(e: Event, track: Track) {
    e.preventDefault();
    e.stopPropagation();
    pushCurrentState();
    const groupId = extractGroupId(track.id);
    store.dispatch(trackSlice.removeTracksByGroupIds([groupId]));
    app.updateAppTime(store);
    msg.trackGroupsRemoved.emit([groupId]);
    // Closes the modal and the menu when all tracks are closed.
    if (trackSlice.selectTrackTotal(store.getState()) == 0) {
      await this.dismiss();
      await maybeHideSidePane();
    }
  }

  private async handleSelect(track: Track) {
    store.dispatch(trackSlice.setCurrentTrackId(track.id));
    await this.dismiss();
    await maybeHideSidePane();
  }

  private async dismiss(): Promise<void> {
    const modal = await modalController.getTop();
    await modal?.dismiss();
  }
}
