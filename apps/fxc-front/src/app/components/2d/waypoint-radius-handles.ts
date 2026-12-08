import {
  DEFAULT_WAYPOINT_RADIUS_M,
  lerpAngleDegree,
  MAX_WAYPOINT_RADIUS_M,
  type LatLon,
  type WaypointOptions,
} from '@flyxc/common';
import { getRhumbLineBearing } from 'geolib';

type ScreenPoint = { x: number; y: number };
type CirclePosition = {
  center: ScreenPoint;
  edge: ScreenPoint | null;
  outline: readonly (ScreenPoint | null | undefined)[];
  worldWidth?: number;
  radiusAt: (point: ScreenPoint) => number | undefined;
};
type RadiusControl = { handle: HTMLButtonElement; outline: SVGPathElement };

const SVG_NS = 'http://www.w3.org/2000/svg';

function clampRadius(radiusM: number): number {
  return Math.min(MAX_WAYPOINT_RADIUS_M, Math.max(1, Math.round(radiusM)));
}

export function getWaypointRadiusBearing(
  waypoint: LatLon,
  previous: LatLon | undefined,
  next: LatLon | undefined,
): number | undefined {
  if (
    !previous ||
    !next ||
    (previous.lat === waypoint.lat && previous.lon === waypoint.lon) ||
    (next.lat === waypoint.lat && next.lon === waypoint.lon)
  ) {
    return undefined;
  }
  const incoming = getRhumbLineBearing(waypoint, previous);
  const outgoing = getRhumbLineBearing(waypoint, next);
  // The route legs are straight on the map. The larger angle bisects opposite the smaller one.
  return (lerpAngleDegree(incoming, outgoing, 0.5) + 180) % 360;
}

export function updateWaypointRadius(
  options: readonly (WaypointOptions | null)[],
  index: number,
  radiusM: number,
): (WaypointOptions | null)[] | undefined {
  const current = options[index];
  if ((current?.radiusM ?? DEFAULT_WAYPOINT_RADIUS_M) === radiusM) {
    return undefined;
  }
  const updated = Array.from({ length: Math.max(options.length, index + 1) }, (_, i) => options[i] ?? null);
  const name = current?.name;
  updated[index] = radiusM === DEFAULT_WAYPOINT_RADIUS_M ? (name ? { name } : null) : { name, radiusM };
  return updated;
}

export class WaypointRadiusHandles {
  readonly element = document.createElement('div');
  private readonly outlineLayer = document.createElementNS(SVG_NS, 'svg');
  private readonly controls: RadiusControl[] = [];
  private positions: (CirclePosition | null)[] = [];
  private radii: number[] = [];
  private preview?: { index: number; radiusM: number };
  private drag?: {
    index: number;
    pointerId: number;
    start: ScreenPoint;
    anchor: ScreenPoint;
    position: CirclePosition;
    edgeDistanceM: number;
    startRadiusM: number;
    radiusM: number;
  };

  constructor(
    private readonly redraw: () => void,
    private readonly save: (index: number, radiusM: number) => void,
  ) {
    this.element.className = 'waypoint-radius-handles';
    this.outlineLayer.classList.add('waypoint-radius-outlines');
    this.outlineLayer.setAttribute('aria-hidden', 'true');
    this.element.append(this.outlineLayer);
  }

  getRadius(index: number, option: WaypointOptions | null | undefined): number {
    if (this.drag?.index === index) {
      return this.drag.radiusM;
    }
    return this.preview?.index === index ? this.preview.radiusM : (option?.radiusM ?? DEFAULT_WAYPOINT_RADIUS_M);
  }

  setPreview(index: number, radiusM?: number): void {
    const previous = this.preview?.index === index ? this.preview.radiusM : undefined;
    if (previous !== radiusM) {
      this.preview = radiusM === undefined ? undefined : { index, radiusM };
      this.redraw();
    }
  }

  update(
    count: number,
    options: readonly (WaypointOptions | null)[],
    project: (index: number, radiusM: number) => CirclePosition | null,
  ): void {
    if (this.drag && this.drag.index >= count) {
      this.drag = undefined;
    }
    if (this.preview && this.preview.index >= count) {
      this.preview = undefined;
    }
    for (const { handle, outline } of this.controls.splice(count)) {
      handle.remove();
      outline.remove();
    }
    this.radii = Array.from({ length: count }, (_, index) => this.getRadius(index, options[index]));
    this.positions = this.radii.map((radiusM, index) => project(index, radiusM));
    this.positions.forEach((position, index) => {
      const { handle, outline } = (this.controls[index] ??= this.createControl(index));
      this.updateOutline(outline, position);
      handle.hidden = !position?.edge;
      if (!position?.edge) {
        return;
      }
      const { center, edge } = position;
      const dx = edge.x - center.x;
      const dy = edge.y - center.y;
      const distance = Math.hypot(dx, dy);
      // Keep small circles' handles clear of the route's vertex handles.
      const x = distance ? center.x + (dx / distance) * Math.max(distance, 18) : center.x + 18;
      const y = distance ? center.y + (dy / distance) * Math.max(distance, 18) : center.y;
      handle.style.left = `${x}px`;
      handle.style.top = `${y}px`;
      handle.style.setProperty('--radius-grip-angle', `${Math.atan2(dy, dx)}rad`);
      handle.setAttribute('aria-valuenow', String(this.radii[index]));
      handle.setAttribute('aria-valuetext', `${this.radii[index]} meters`);
      handle.dataset.radius = `${this.radii[index]} m`;
    });
  }

  private updateOutline(outline: SVGPathElement, position: CirclePosition | null): void {
    if (!position) {
      outline.removeAttribute('d');
      return;
    }
    const { center, worldWidth = Infinity } = position;
    const path: string[] = [];
    let previous: ScreenPoint | null = null;
    let minRadius = Infinity;
    for (const point of position.outline) {
      if (!point) {
        previous = null;
        continue;
      }
      // Keep wrapped map copies from being joined by a line across the viewport.
      const connected = previous && Math.hypot(point.x - previous.x, point.y - previous.y) < worldWidth / 2;
      path.push(`${connected ? 'L' : 'M'}${point.x},${point.y}`);
      minRadius = Math.min(minRadius, Math.hypot(point.x - center.x, point.y - center.y));
      previous = point;
    }
    outline.setAttribute('d', path.join(' '));
    // Leave the waypoint itself clickable when the circle appears small.
    outline.setAttribute('stroke-width', String(Math.min(14, minRadius)));
  }

  private createControl(index: number): RadiusControl {
    const outline = document.createElementNS(SVG_NS, 'path');
    outline.classList.add('waypoint-radius-outline');
    this.outlineLayer.append(outline);

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'waypoint-radius-handle';
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', `Waypoint ${index + 1} radius`);
    handle.setAttribute('aria-valuemin', '1');
    handle.setAttribute('aria-valuemax', String(MAX_WAYPOINT_RADIUS_M));
    handle.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 100 : 10;
      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowUp':
          this.save(index, clampRadius(this.radii[index] + step));
          break;
        case 'ArrowLeft':
        case 'ArrowDown':
          this.save(index, clampRadius(this.radii[index] - step));
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
    });
    this.element.append(handle);

    this.bindDrag(handle, handle, index);
    this.bindDrag(outline, handle, index);
    return { handle, outline };
  }

  private bindDrag(target: HTMLButtonElement | SVGPathElement, handle: HTMLButtonElement, index: number): void {
    const events: GlobalEventHandlers = target;
    events.addEventListener('pointerdown', (event) => {
      const position = this.positions[index];
      if (event.button !== 0 || !position || this.drag) {
        return;
      }
      const start = { x: event.clientX, y: event.clientY };
      const { left, top } = this.outlineLayer.getBoundingClientRect();
      const anchor = target === handle ? position.edge : { x: start.x - left, y: start.y - top };
      if (!anchor) {
        return;
      }
      const edgeDistanceM = position.radiusAt(anchor);
      if (edgeDistanceM === undefined || !Number.isFinite(edgeDistanceM)) {
        return;
      }
      target.setPointerCapture(event.pointerId);
      target.dataset.resizing = '';
      handle.dataset.resizing = '';
      this.drag = {
        index,
        pointerId: event.pointerId,
        start,
        anchor,
        position,
        edgeDistanceM,
        startRadiusM: this.radii[index],
        radiusM: this.radii[index],
      };
    });
    events.addEventListener('pointermove', (event) => {
      const drag = this.drag;
      if (drag?.pointerId !== event.pointerId) {
        return;
      }
      const distance = drag.position.radiusAt({
        x: drag.anchor.x + event.clientX - drag.start.x,
        y: drag.anchor.y + event.clientY - drag.start.y,
      });
      if (distance === undefined || !Number.isFinite(distance)) {
        return;
      }
      const radiusM = clampRadius(drag.startRadiusM + distance - drag.edgeDistanceM);
      if (radiusM !== drag.radiusM) {
        drag.radiusM = radiusM;
        this.redraw();
      }
    });
    const finish = (event: PointerEvent) => {
      const drag = this.drag;
      if (drag?.pointerId !== event.pointerId) {
        return;
      }
      this.drag = undefined;
      delete target.dataset.resizing;
      delete handle.dataset.resizing;
      if (event.type === 'pointerup') {
        this.save(index, drag.radiusM);
      }
      this.redraw();
    };
    events.addEventListener('pointerup', finish);
    events.addEventListener('pointercancel', finish);
    events.addEventListener('lostpointercapture', finish);
  }
}
