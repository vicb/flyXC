import type { LatLon } from '@flyxc/common';
import { computeDestinationPoint, getDistance, getGreatCircleBearing } from 'geolib';

type ScreenPoint = { x: number; y: number };
type ProjectedPosition = ScreenPoint & { inView: boolean };

export class WaypointExtension {
  readonly element = document.createElement('div');
  private readonly line = document.createElement('div');
  private readonly button = document.createElement('button');
  private suggestion?: { destination: LatLon; offset: ScreenPoint };
  private drag?: { pointerId: number; start: ScreenPoint; position?: ScreenPoint };

  constructor(
    private readonly addWaypoint: (point: LatLon) => void,
    private readonly locationAt: (clientPosition: ScreenPoint) => LatLon | undefined,
  ) {
    this.element.className = 'waypoint-extension';
    this.element.hidden = true;
    this.line.className = 'waypoint-extension-line';
    this.button.className = 'waypoint-extension-button';
    this.button.type = 'button';
    this.button.setAttribute('aria-label', 'Add next waypoint');
    this.button.addEventListener('pointerdown', (event) => {
      if (event.button === 0 && this.suggestion && !this.drag) {
        this.button.setPointerCapture(event.pointerId);
        this.drag = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY } };
      }
    });
    this.button.addEventListener('pointermove', (event) => this.movePointer(event));
    this.button.addEventListener('pointerup', (event) => this.finishPointer(event));
    this.button.addEventListener('pointercancel', (event) => this.finishPointer(event));
    this.button.addEventListener('lostpointercapture', (event) => this.finishPointer(event));
    this.button.addEventListener('click', (event) => {
      event.stopPropagation();
      // Pointer gestures commit on release. The click also supports keyboard activation.
      if (event.detail === 0 && this.suggestion && !this.button.hidden) {
        this.addWaypoint(this.suggestion.destination);
      }
    });
    this.element.append(this.line, this.button);
  }

  update(
    previous: LatLon | undefined,
    last: LatLon | undefined,
    project: (point: LatLon) => ProjectedPosition | null | undefined,
  ): void {
    if (!previous || !last) {
      this.hide();
      return;
    }
    const distance = getDistance(previous, last, 0.01) / 2;
    if (!(distance > 0)) {
      this.hide();
      return;
    }
    // Reverse the bearing back to the previous waypoint to continue the leg at its finish.
    const bearing = getGreatCircleBearing(last, previous) + 180;
    const { latitude, longitude } = computeDestinationPoint(last, distance, bearing);
    const destination = { lat: latitude, lon: longitude };
    const start = project(last);
    const end = project(destination);
    if (!start || !end) {
      this.hide();
      return;
    }
    const offset = { x: end.x - start.x, y: end.y - start.y };
    const width = Math.hypot(offset.x, offset.y);
    if (!Number.isFinite(width) || width === 0) {
      this.hide();
      return;
    }
    this.element.style.left = `${start.x}px`;
    this.element.style.top = `${start.y}px`;
    this.suggestion = { destination, offset };
    this.element.hidden = false;
    this.button.hidden = !end.inView && !this.drag;
    if (this.drag?.position) {
      this.drawDragPosition(this.drag.position);
    } else {
      this.draw(offset);
    }
  }

  private movePointer(event: PointerEvent): void {
    const drag = this.drag;
    if (drag?.pointerId !== event.pointerId) {
      return;
    }
    const position = { x: event.clientX, y: event.clientY };
    if (!drag.position && Math.hypot(position.x - drag.start.x, position.y - drag.start.y) < 4) {
      return;
    }
    drag.position = position;
    this.button.dataset.dragging = '';
    this.drawDragPosition(position);
  }

  private finishPointer(event: PointerEvent): void {
    const drag = this.drag;
    if (drag?.pointerId !== event.pointerId) {
      return;
    }
    const released = event.type === 'pointerup';
    if (released) {
      this.movePointer(event);
    }
    this.drag = undefined;
    delete this.button.dataset.dragging;
    if (this.suggestion) {
      this.draw(this.suggestion.offset);
      if (released) {
        const point = drag.position ? this.locationAt(drag.position) : this.suggestion.destination;
        if (point) {
          this.addWaypoint(point);
        }
      }
    }
  }

  private drawDragPosition({ x, y }: ScreenPoint): void {
    const { left, top } = this.element.getBoundingClientRect();
    this.draw({ x: x - left, y: y - top });
  }

  private draw({ x, y }: ScreenPoint): void {
    this.line.style.width = `${Math.hypot(x, y)}px`;
    this.line.style.transform = `rotate(${Math.atan2(y, x)}rad)`;
    this.button.style.left = `${x}px`;
    this.button.style.top = `${y}px`;
  }

  private hide(): void {
    this.suggestion = undefined;
    this.drag = undefined;
    delete this.button.dataset.dragging;
    this.element.hidden = true;
  }
}
