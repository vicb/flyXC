import '../dashboard-element';
import '../menu-element';
import '../name-element';

import type { CSSResult, TemplateResult } from 'lit';
import { css, html, LitElement } from 'lit';
import { customElement } from 'lit/decorators.js';

/**
 * Top-left map controls container for the 3D view.
 *
 * Hosts menu, pilot name, and flight dashboard elements.
 */
@customElement('controls3d-element')
export class Controls3dElement extends LitElement {
  static get styles(): CSSResult {
    return css`
      :host {
        position: absolute;
        top: 0;
        left: 0;
        display: block;
        font:
          12px 'Nobile',
          verdana,
          sans-serif;
        height: 1px;
        margin: 3px 3px 0 0;
        box-shadow: none !important;
      }
    `;
  }

  protected render(): TemplateResult {
    return html`
      <menu-ctrl-element></menu-ctrl-element>
      <name-ctrl-element></name-ctrl-element>
      <dashboard-ctrl-element></dashboard-ctrl-element>
    `;
  }
}
