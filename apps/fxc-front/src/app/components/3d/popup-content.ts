/**
 * Wraps popup HTML in a shadow DOM element so matching popup typography applies
 * inside ArcGIS's Shadow DOM.
 */
export function createPopupContent(body: string): HTMLElement {
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host {
        display: block;
        font-size: 14px;
        line-height: 1.3;
      }
      a {
        color: var(--calcite-color-text-link, #0054e9);
      }
    </style>
    ${body}
  `;
  return host;
}
