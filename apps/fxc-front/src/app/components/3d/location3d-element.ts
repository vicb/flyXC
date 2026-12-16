import Point from '@arcgis/core/geometry/Point';
import Graphic from '@arcgis/core/Graphic';
import type GraphicsLayer from '@arcgis/core/layers/GraphicsLayer';
import type { LatLon } from '@flyxc/common';
import type { PropertyValues } from 'lit';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import type { LocationMode } from '../../redux/location-slice';
import { selectGeolocation, selectLocationMode } from '../../redux/location-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';

const LOCATION_SYMBOL = {
  type: 'point-3d' as const,
  symbolLayers: [
    {
      type: 'icon' as const,
      size: '15px',
      resource: { primitive: 'circle' as const },
      material: { color: '#4285F4' },
      outline: { color: 'white', size: '2.5px' },
    },
  ],
};

/**
 * Renders and updates the user's current GPS location blue dot on the 3D ArcGIS SceneView
 * ground `GraphicsLayer`, controlled by `selectGeolocation` and `selectLocationMode`.
 */
@customElement('location3d-element')
export class Location3dElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  gndLayer?: GraphicsLayer;

  @state()
  private geolocation?: LatLon;

  @state()
  private mode: LocationMode = 'show';

  private graphic?: Graphic;
  private added = false;

  stateChanged(state: RootState): void {
    this.geolocation = selectGeolocation(state);
    this.mode = selectLocationMode(state);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeGraphic();
    this.graphic?.destroy();
    this.graphic = undefined;
  }

  protected override shouldUpdate(changedProps: PropertyValues): boolean {
    if (changedProps.has('gndLayer')) {
      this.removeGraphic(changedProps.get('gndLayer') as GraphicsLayer | undefined);
    }
    this.syncGraphic();
    return false;
  }

  private removeGraphic(layer = this.gndLayer): void {
    if (this.added && this.graphic && layer) {
      layer.remove(this.graphic);
      this.added = false;
    }
  }

  private syncGraphic(): void {
    if (!this.gndLayer || this.mode === 'off' || !this.geolocation) {
      this.removeGraphic();
      return;
    }

    const point = new Point({
      latitude: this.geolocation.lat,
      longitude: this.geolocation.lon,
    });

    if (!this.graphic) {
      this.graphic = new Graphic({
        geometry: point,
        symbol: LOCATION_SYMBOL as any,
      });
    } else {
      this.graphic.geometry = point;
    }

    if (!this.added) {
      this.gndLayer.add(this.graphic);
      this.added = true;
    }
  }
}
