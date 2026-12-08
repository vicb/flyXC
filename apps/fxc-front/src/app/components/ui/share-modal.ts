import type { Waypoint } from '@flyxc/common';
import { encodeXCTrackTask, encodeXCTrackTaskQr } from '@flyxc/common';
import type { SegmentCustomEvent } from '@ionic/core';
import { modalController, toastController } from '@ionic/core/components';
import type { TemplateResult } from 'lit';
import { html, LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { renderSVG } from 'uqr';

@customElement('share-modal')
export class ShareModal extends LitElement {
  @property({ attribute: false })
  link = '';
  @property({ attribute: false })
  points: Waypoint[] = [];

  @state()
  private type: 'task' | 'link' = 'task';

  render(): TemplateResult {
    const task = encodeXCTrackTask(this.points);
    const file = new File([task.file], task.filename, { type: task.mime });
    const canShareFile = typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true;
    let qrDataUrl: string | undefined;
    try {
      const svg = renderSVG(this.type === 'link' ? this.link : encodeXCTrackTaskQr(this.points));
      qrDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
    } catch (e) {
      console.warn('Failed to render QR code', e);
    }

    return html`
      <ion-header>
        <ion-toolbar color="light">
          <ion-title>Share the route</ion-title>
        </ion-toolbar>
      </ion-header>
      <ion-content>
        <ion-item button @click=${this.handleCopy} lines="full">
          <ion-input readonly value=${this.link} color="medium" label="Link"></ion-input>
          <ion-label slot="end"><i class="la la-copy la-2x"></i></ion-label>
        </ion-item>

        <ion-item button @click=${() => void this.openXCTrackTask(file, canShareFile)} lines="full">
          <i class="las la-external-link-alt la-2x" aria-hidden="true"></i>
          <ion-label>
            Open with XCTrack ${canShareFile ? null : html`<p>Open the downloaded task file in XCTrack.</p>`}
          </ion-label>
        </ion-item>

        <ion-item lines="none">
          <ion-segment @ionChange=${this.onTypeChanged} value=${this.type}>
            <ion-segment-button value="task">
              <ion-label>Task (XCTrack)</ion-label>
            </ion-segment-button>
            <ion-segment-button value="link">
              <ion-label>Link</ion-label>
            </ion-segment-button>
          </ion-segment>
        </ion-item>
        <ion-item lines="full">
          ${
            qrDataUrl
              ? html`<img width="200" height="200" src=${qrDataUrl} style="margin: 0 auto" />`
              : html`<ion-text color="medium" style="margin: 0 auto">Too many waypoints for a QR code</ion-text>`
          }
        </ion-item>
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

  private onTypeChanged(e: SegmentCustomEvent): void {
    this.type = e.detail.value as any;
  }

  private async openXCTrackTask(file: File, canShareFile: boolean): Promise<void> {
    if (canShareFile) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
      }
    }

    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    // Keep the URL available until the browser has started the download.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  protected createRenderRoot(): HTMLElement {
    return this;
  }

  private async handleCopy() {
    await navigator.clipboard.writeText(this.link);
    const toast = await toastController.create({
      message: 'Link copied to the clipboard',
      duration: 3000,
      buttons: [
        {
          text: 'Close',
          role: 'cancel',
        },
      ],
    });
    await toast.present();
  }

  private async dismiss(): Promise<void> {
    const modal = await modalController.getTop();
    await modal?.dismiss();
  }
}
