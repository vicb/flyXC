import { html } from 'lit';
import { ifDefined } from 'lit/directives/if-defined.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';

export interface LaIconOptions {
  size?: '1x' | 'lg' | '2x';
  className?: string;
  style?: string;
  slot?: string;
}

const SIZE_CSS = { '1x': '', lg: 'font-size:1.33em;', '2x': 'font-size:2em;' } as const;

/**
 * Renders a raw SVG icon from `unplugin-icons` (`~icons/la/...`) in a Lit template.
 */
export function svgIcon(rawSvg: string, { size = '1x', className, style, slot }: LaIconOptions = {}) {
  return html`<span
    class=${className ? `la-icon ${className}` : 'la-icon'}
    slot=${ifDefined(slot)}
    style=${`display:inline-flex;align-items:center;vertical-align:middle;${SIZE_CSS[size]}${style ?? ''}`}
    >${unsafeHTML(rawSvg)}</span
  >`;
}
