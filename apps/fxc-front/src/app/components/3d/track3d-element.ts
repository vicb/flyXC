import Color from '@arcgis/core/Color';
import Graphic from '@arcgis/core/Graphic';
import type GraphicsLayer from '@arcgis/core/layers/GraphicsLayer';
import LineSymbol3D from '@arcgis/core/symbols/LineSymbol3D';
import LineSymbol3DLayer from '@arcgis/core/symbols/LineSymbol3DLayer';
import ObjectSymbol3DLayer from '@arcgis/core/symbols/ObjectSymbol3DLayer';
import PointSymbol3D from '@arcgis/core/symbols/PointSymbol3D';
import TextSymbol3DLayer from '@arcgis/core/symbols/TextSymbol3DLayer';
import * as common from '@flyxc/common';
import type { PropertyValues } from 'lit';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import { destroyGraphics as destroyArcgisGraphics } from '../../logic/airspace3d-graphics';
import * as app from '../../redux/app-slice';
import * as arcgis from '../../redux/arcgis-slice';
import { selectTrackColor } from '../../redux/selectors/active-track';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import * as track from '../../redux/track-slice';

const INACTIVE_ALPHA = 0.7;
const MARKER_HEIGHT = 30;
// The marker heading is quantized to limit symbol allocations.
// ArcGIS renders a clone of the symbol assigned to a graphic: mutating `objectLayer.heading` in place is not rendered,
// a new symbol must be assigned. ArcGIS then diffs the old and new symbols and only patches the model transform
// (no GPU resource re-creation), so the cost is a few small JS objects per change.
// Lower this value (e.g. 1) for smoother rotations at the cost of more frequent allocations.
const HEADING_STEP_DEG = 5;

/**
 * Renders and synchronously updates a track's 3D polyline, ground shadow, pilot model, and label.
 */
@customElement('track3d-element')
export class Track3dElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  track?: common.Track;
  @property({ attribute: false })
  layer?: GraphicsLayer;
  @property({ attribute: false })
  gndLayer?: GraphicsLayer;

  @state()
  private active = false;
  @state()
  private opacity = 1;
  @state()
  private timeSec = 0;
  @state()
  private multiplier = 1;
  @state()
  private offsetSeconds = 0;
  @state()
  private color = '';
  @state()
  private displayLabels = true;

  private line = {
    type: 'polyline',
    paths: [] as number[][][],
    hasZ: true,
  };

  private point = {
    type: 'point',
    latitude: 0,
    longitude: 0,
    z: 0,
    hasZ: true,
  };

  private lineLayer?: LineSymbol3DLayer;
  private objectLayer?: ObjectSymbol3DLayer;
  private textLayer?: TextSymbol3DLayer;
  private lineGraphic?: Graphic;
  private gndGraphic?: Graphic;
  private markerGraphic?: Graphic;
  private txtGraphic?: Graphic;
  private path3d: number[][] = [];

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.destroyGraphics();
  }

  /**
   * Synchronizes track offset, color, active state, opacity, timestamp, multiplier, and label visibility from Redux state.
   *
   * @param state - The current root state of the Redux store.
   */
  stateChanged(state: RootState): void {
    if (this.track) {
      const id = this.track.id;
      // Fall back to 0 if the track has no offset (e.g. single day or not yet computed).
      this.offsetSeconds = track.selectOffsetSeconds(state)[id] ?? 0;
      this.color = selectTrackColor(state)(this.track);
      this.active = id == track.selectCurrentTrackId(state);
      this.opacity = this.active ? 1 : INACTIVE_ALPHA;
    }
    this.timeSec = app.selectTimeSec(state);
    this.multiplier = arcgis.selectAltitudeMultiplier(state);
    this.displayLabels = track.selectDisplayLabels(state);
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (this.layer == null || this.gndLayer == null) {
      this.destroyGraphics();
      return false;
    }

    const recreated =
      changedProps.has('track') ||
      changedProps.has('multiplier') ||
      changedProps.has('layer') ||
      changedProps.has('gndLayer');

    if (recreated) {
      this.destroyGraphics();
      this.createGraphics();
    }

    if (this.lineGraphic && this.markerGraphic && this.track) {
      if (recreated || changedProps.has('timeSec') || changedProps.has('offsetSeconds')) {
        this.updateGeometry(this.track);
      }
      if (!recreated) {
        this.updateStyles(changedProps, this.track);
      }
    }

    return false;
  }

  private get trackColor(): string {
    return this.color || 'red';
  }

  private getLineRgba(): number[] {
    const color = new Color(this.trackColor);
    color.a = this.opacity;
    return color.toRgba();
  }

  private updateGeometry(currentTrack: common.Track): void {
    const timeSecs = currentTrack.timeSec;
    if (timeSecs.length === 0) {
      return;
    }
    const timeSec = this.timeSec + this.offsetSeconds;
    const { beforeIndex, afterIndex } = common.findIndexes(timeSecs, timeSec);
    const t1 = timeSecs[beforeIndex];
    const t2 = timeSecs[afterIndex];
    const w = t1 === t2 ? 0 : (timeSec - t1) / (t2 - t1);

    const lat = common.lerp(currentTrack.lat[beforeIndex], currentTrack.lat[afterIndex], w);
    const lon = common.lerpLonDegree(currentTrack.lon[beforeIndex], currentTrack.lon[afterIndex], w);
    const z = this.multiplier * common.lerp(currentTrack.alt[beforeIndex], currentTrack.alt[afterIndex], w);

    const start = Math.min(common.findIndexes(timeSecs, timeSec - 15 * 60).beforeIndex, timeSecs.length - 4);
    const end = Math.max(beforeIndex + 1, 4);
    const path = this.path3d.slice(start, end);
    // The last point must match the marker position and needs to be interpolated.
    path.push([lon, lat, z]);
    this.line.paths[0] = path;
    this.lineGraphic!.set('geometry', this.line);
    this.gndGraphic?.set('geometry', this.line);

    this.point.latitude = lat;
    this.point.longitude = lon;
    this.point.z = z;
    this.markerGraphic!.set('geometry', this.point);

    this.point.z = z + MARKER_HEIGHT;
    this.txtGraphic?.set('geometry', this.point);

    if (this.objectLayer && currentTrack.heading && currentTrack.heading.length === timeSecs.length) {
      const trackHeading = common.lerpAngleDegree(
        currentTrack.heading[beforeIndex],
        currentTrack.heading[afterIndex],
        w,
      );
      // The model faces backward: add 180°.
      const heading = (Math.round(trackHeading / HEADING_STEP_DEG) * HEADING_STEP_DEG + 180) % 360;
      if (this.objectLayer.heading !== heading) {
        // Assign a new symbol as in-place symbol mutations are not rendered (see `HEADING_STEP_DEG`).
        this.objectLayer.heading = heading;
        this.markerGraphic?.set('symbol', new PointSymbol3D({ symbolLayers: [this.objectLayer] }));
      }
    }
  }

  private updateStyles(changedProps: PropertyValues, currentTrack: common.Track): void {
    const color = this.trackColor;
    if (this.lineLayer && (changedProps.has('color') || changedProps.has('opacity'))) {
      this.lineLayer.material = { color: this.getLineRgba() };
      this.lineGraphic?.set('symbol', new LineSymbol3D({ symbolLayers: [this.lineLayer] }));
    }
    if (this.objectLayer && changedProps.has('color')) {
      this.objectLayer.material = { color };
      this.markerGraphic?.set('symbol', new PointSymbol3D({ symbolLayers: [this.objectLayer] }));
    }
    if (this.textLayer && (changedProps.has('color') || changedProps.has('active'))) {
      this.textLayer.halo = { color: this.active ? color : 'white', size: 1 };
      this.txtGraphic?.set('symbol', new PointSymbol3D({ symbolLayers: [this.textLayer] }));
    }
    if (this.txtGraphic && changedProps.has('displayLabels')) {
      const label = currentTrack.name ?? 'unknown';
      this.txtGraphic.visible = this.displayLabels && label !== 'unknown';
    }
  }

  private createGraphics(): void {
    if (this.layer == null || this.gndLayer == null || this.track == null) {
      return;
    }

    const currentTrack = this.track;
    const color = this.trackColor;
    const label = currentTrack.name ?? 'unknown';
    const attributes = { trackId: currentTrack.id };

    this.path3d.length = 0;
    currentTrack.lat.forEach((lat, i) =>
      this.path3d.push([currentTrack.lon[i], lat, this.multiplier * currentTrack.alt[i]]),
    );

    this.lineLayer = new LineSymbol3DLayer({
      size: 2,
      material: { color: this.getLineRgba() },
      cap: 'round',
      join: 'round',
    });

    this.lineGraphic = new Graphic({
      symbol: new LineSymbol3D({ symbolLayers: [this.lineLayer] }),
      attributes,
    });

    this.gndGraphic = new Graphic({
      symbol: new LineSymbol3D({
        symbolLayers: [
          new LineSymbol3DLayer({
            size: 2,
            material: { color: [50, 50, 50, 0.6] },
            cap: 'round',
            join: 'round',
          }),
        ],
      }),
      attributes,
    });

    this.objectLayer = new ObjectSymbol3DLayer({
      height: MARKER_HEIGHT,
      resource: { href: '/static/models/angry.glb' },
      material: { color },
      anchor: 'relative',
      anchorPosition: { x: 0, y: 0, z: -0.3 },
      heading: 0,
    });

    this.markerGraphic = new Graphic({
      symbol: new PointSymbol3D({ symbolLayers: [this.objectLayer] }),
      attributes,
    });

    this.textLayer = new TextSymbol3DLayer({
      material: { color: 'black' },
      halo: { color: this.active ? color : 'white', size: 1 },
      size: 12,
      text: label,
    });

    this.txtGraphic = new Graphic({
      symbol: new PointSymbol3D({ symbolLayers: [this.textLayer] }),
      attributes,
      visible: this.displayLabels && label != 'unknown',
    });

    this.layer.addMany([this.lineGraphic, this.markerGraphic, this.txtGraphic]);
    this.gndLayer.add(this.gndGraphic);
  }

  private destroyGraphics(): void {
    const graphicsToRemove = [this.lineGraphic, this.markerGraphic, this.txtGraphic].filter(
      (g): g is Graphic => g != null,
    );
    if (graphicsToRemove.length > 0) {
      this.layer?.removeMany(graphicsToRemove);
    }
    if (this.gndGraphic) {
      this.gndLayer?.remove(this.gndGraphic);
    }
    destroyArcgisGraphics([...graphicsToRemove, this.gndGraphic]);

    this.lineLayer = undefined;
    this.objectLayer = undefined;
    this.textLayer = undefined;
    this.lineGraphic = undefined;
    this.gndGraphic = undefined;
    this.markerGraphic = undefined;
    this.txtGraphic = undefined;
    this.path3d.length = 0;
  }

  // There is no content - no need to create a shadow root.
  createRenderRoot(): HTMLElement {
    return this;
  }
}
