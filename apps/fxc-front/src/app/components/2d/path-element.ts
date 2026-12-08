import '../ui/waypoint-modal';

import type { LatLon, RuntimeTrack, WaypointOptions } from '@flyxc/common';
import { CircuitType } from '@flyxc/optimizer/src/lib/api';
import type { ScoringResult } from '@flyxc/optimizer/src/lib/optimizer';
import { modalController, toastController } from '@ionic/core/components';
import { getDistance, getPreciseDistance } from 'geolib';
import type { PropertyValues } from 'lit';
import { LitElement } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { connect } from 'pwa-helpers';

import { ClosingSector } from '../../gm/closing-sector';
import { FaiSectors } from '../../gm/fai-sectors';
import { addAltitude } from '../../logic/elevation';
import { getCurrentUrl, pushCurrentState } from '../../logic/history';
import { drawRoute } from '../../logic/messages';
import type { LeagueCode } from '../../logic/score/league/leagues';
import { Scorer } from '../../logic/score/scorer';
import { namedWaypoints, type WaypointNameLookups } from '../../logic/waypoint-names';
import * as plannerSlice from '../../redux/planner-slice';
import type { RootState } from '../../redux/store';
import { store } from '../../redux/store';
import { selectCurrentTrack } from '../../redux/track-slice';
import { ROUTE_STROKE_COLORS } from '../../styles/planner';
import { editWaypoint } from '../ui/waypoint-editor';
import type { PlannerElement } from './planner-element';
import { WaypointLabels } from './waypoint-labels';
import { getWaypointRadiusBearing, updateWaypointRadius, WaypointRadiusHandles } from './waypoint-radius-handles';

// Circuit abbreviation by circuit type.
const CIRCUIT_SHORT_NAME = {
  [CircuitType.OpenDistance]: 'od',
  [CircuitType.OutAndReturn]: 'oar',
  [CircuitType.FlatTriangle]: 'triangle',
  [CircuitType.FaiTriangle]: 'fai',
};

@customElement('path-element')
export class PathElement extends connect(store)(LitElement) {
  @property({ attribute: false })
  map!: google.maps.Map;

  @state()
  private enabled = false;
  @state()
  private league: LeagueCode = 'xc';
  @state()
  private encodedRoute = '';
  @state()
  private isFreeDrawing = false;
  @state()
  private waypointOptions: (WaypointOptions | null)[] = [];
  @state()
  private waypointNameLookups: WaypointNameLookups = {};

  private currentTrack?: RuntimeTrack;
  private line?: google.maps.Polyline;
  private labelOverlay?: google.maps.OverlayView;
  private readonly radiusCircles = new Map<number, google.maps.Circle>();
  private readonly radiusHandles = new WaypointRadiusHandles(
    () => {
      this.updateRadiusCircles();
      this.labelOverlay?.draw();
    },
    (index, radiusM) => this.saveWaypointRadius(index, radiusM),
  );
  private optimizedLine?: google.maps.Polyline;
  // Set to true to block updating the state.
  // i.e. when the line is being created from the state.
  private doNotSyncState = false;
  private onPointAdded?: google.maps.MapsEventListener;
  private onBoundsChanged?: google.maps.MapsEventListener;
  private closingSector?: ClosingSector;
  private faiSectors?: FaiSectors;
  private plannerElement?: PlannerElement;
  private scorer?: Scorer;
  private toastScoring?: HTMLIonToastElement;
  private renameClick?: ReturnType<typeof setTimeout>;
  private editingWaypoint = false;

  stateChanged(state: RootState): void {
    this.currentTrack = selectCurrentTrack(state);
    this.league = plannerSlice.selectLeague(state);
    this.enabled = plannerSlice.selectEnabled(state);
    this.encodedRoute = plannerSlice.selectRoute(state);
    this.isFreeDrawing = plannerSlice.selectIsFreeDrawing(state);
    this.waypointOptions = state.planner.waypointOptions;
    this.waypointNameLookups = state.planner.waypointNameLookups;
  }

  shouldUpdate(changedProperties: PropertyValues): boolean {
    if (changedProperties.has('enabled')) {
      if (this.enabled) {
        this.createPlannerElement(this.map);
        this.line = this.createLine();
        this.labelOverlay = this.createLabelOverlay();
        this.updateLineFromState();
        if (this.encodedRoute.length > 0) {
          const bounds = new google.maps.LatLngBounds();
          this.line.getPath().forEach((p) => {
            bounds.extend(p);
          });
          this.map.fitBounds(bounds);
        }
      } else {
        this.destroy();
      }
    }
    if (changedProperties.has('league') && this.enabled) {
      this.optimize();
    }
    if ((changedProperties.has('encodedRoute') || changedProperties.has('isFreeDrawing')) && this.enabled) {
      this.updateLineFromState();
    }
    if (changedProperties.has('waypointOptions') && this.enabled) {
      this.labelOverlay?.draw();
      this.updateRadiusCircles();
    } else if (changedProperties.has('waypointNameLookups') && this.enabled) {
      this.labelOverlay?.draw();
    }
    return super.shouldUpdate(changedProperties);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.destroy();
  }

  private updateLineFromState() {
    if (!this.line) {
      return;
    }
    this.line.setVisible(!this.isFreeDrawing);
    this.optimizedLine?.setVisible(!this.isFreeDrawing);
    this.doNotSyncState = true;
    if (this.encodedRoute.length === 0) {
      this.setDefaultPath();
    } else {
      const path = this.line.getPath();
      path.clear();
      const coords = google.maps.geometry.encoding.decodePath(this.encodedRoute);
      coords.forEach((latLon) => {
        path.push(latLon);
      });
    }
    this.doNotSyncState = false;
    this.labelOverlay?.draw();
    this.updateRadiusCircles();
    this.optimize();
  }

  private createLabelOverlay(): google.maps.OverlayView {
    const overlay = new google.maps.OverlayView();
    const labels = new WaypointLabels((index) => void this.editWaypoint(index));
    const { element } = labels;
    element.append(this.radiusHandles.element);
    google.maps.OverlayView.preventMapHitsAndGesturesFrom(element);
    overlay.onAdd = () => {
      overlay.getPanes()?.overlayMouseTarget.append(element);
    };
    overlay.draw = () => {
      const projection = overlay.getProjection();
      const path = this.isFreeDrawing ? undefined : this.line?.getPath();
      const points = path ? this.getPathPoints() : [];
      const bounds = this.map.getBounds();
      labels.update(namedWaypoints(points, this.waypointOptions, this.waypointNameLookups), (index) =>
        projection && path && index < path.getLength() ? projection.fromLatLngToDivPixel(path.getAt(index)) : null,
      );
      this.radiusHandles.update(path?.getLength() ?? 0, this.waypointOptions, (index, radiusM) => {
        if (!projection || !path) {
          return null;
        }
        const waypoint = path.getAt(index);
        const center = projection.fromLatLngToDivPixel(waypoint);
        const offset = (heading: number) => google.maps.geometry.spherical.computeOffset(waypoint, radiusM, heading);
        const bearing = getWaypointRadiusBearing(points[index], points[index - 1], points[index + 1]);
        const offsets = (bearing === undefined ? [90, 270, 0, 180] : [bearing]).map(offset);
        const edge = projection.fromLatLngToDivPixel(offsets.find((point) => bounds?.contains(point)) ?? offsets[0]);
        if (!center) {
          return null;
        }
        const screenRadius = edge ? Math.hypot(edge.x - center.x, edge.y - center.y) : 0;
        // Sample more densely for large circles so the hit area follows the rendered edge.
        const samples = Math.min(256, Math.max(32, Math.ceil(Math.PI * Math.sqrt(screenRadius / 2))));
        const outline = Array.from({ length: samples }, (_, i) =>
          projection.fromLatLngToDivPixel(offset((360 * i) / samples)),
        );
        outline.push(outline[0]);
        return {
          center,
          edge,
          outline,
          worldWidth: projection.getWorldWidth(),
          radiusAt: ({ x, y }) => {
            const point = projection.fromDivPixelToLatLng(new google.maps.Point(x, y));
            return point ? getDistance(waypoint.toJSON(), point.toJSON()) : undefined;
          },
        };
      });
    };
    overlay.onRemove = () => element.remove();
    overlay.setMap(this.map);
    return overlay;
  }

  private updateRadiusCircles(): void {
    const path = this.isFreeDrawing ? undefined : this.line?.getPath();
    const count = path?.getLength() ?? 0;
    for (const [index, circle] of this.radiusCircles) {
      if (index >= count) {
        circle.setMap(null);
        this.radiusCircles.delete(index);
      }
    }
    path?.forEach((point, index) => {
      let circle = this.radiusCircles.get(index);
      if (!circle) {
        circle = new google.maps.Circle({
          map: this.map,
          clickable: false,
          strokeColor: '#0649d4',
          strokeWeight: 1.5,
          fillColor: '#0649d4',
          fillOpacity: 0.12,
        });
        this.radiusCircles.set(index, circle);
      }
      circle.setCenter(point);
      circle.setRadius(this.radiusHandles.getRadius(index, this.waypointOptions[index]));
    });
  }

  private saveWaypointRadius(index: number, radiusM: number): void {
    const path = this.line?.getPath();
    if (!this.enabled || this.isFreeDrawing || !path || index >= path.getLength()) {
      return;
    }
    const options = updateWaypointRadius(store.getState().planner.waypointOptions, index, radiusM);
    if (options) {
      pushCurrentState();
      store.dispatch(plannerSlice.setRoute(google.maps.geometry.encoding.encodePath(path), options));
      this.updateRadiusCircles();
    }
  }

  private setDefaultPath() {
    if (this.line) {
      const path = this.line.getPath();
      path.clear();
      const center = this.map.getCenter() as google.maps.LatLng;
      const mapViewSpan = (this.map.getBounds() as google.maps.LatLngBounds).toSpan();
      path.push(new google.maps.LatLng(center.lat(), center.lng() + mapViewSpan.lng() / 5));
      path.push(new google.maps.LatLng(center.lat(), center.lng() - mapViewSpan.lng() / 5));
    }
  }

  private appendToPath(coord: google.maps.LatLng): void {
    this.line?.getPath().push(coord);
  }

  private createLine(): google.maps.Polyline {
    const line = new google.maps.Polyline({
      editable: true,
      map: this.map,
      strokeColor: 'black',
      strokeWeight: 1,
      path: new google.maps.MVCArray(),
      zIndex: 100,
      icons: [
        {
          icon: { path: google.maps.SymbolPath.FORWARD_OPEN_ARROW, scale: 1.5 },
          repeat: '100px',
        },
      ],
    });

    const path = line.getPath();
    google.maps.event.addListener(path, 'set_at', () => this.handlePathUpdates());
    google.maps.event.addListener(path, 'remove_at', (index: number) => this.handleVertexChange(index, false));
    google.maps.event.addListener(path, 'insert_at', (index: number) => this.handleVertexChange(index, true));
    google.maps.event.addListener(line, 'click', ({ vertex }: google.maps.PolyMouseEvent) => {
      if (vertex !== undefined) {
        clearTimeout(this.renameClick);
        // A double-click still removes a vertex.
        this.renameClick = setTimeout(() => void this.editWaypoint(vertex), 300);
      }
    });
    google.maps.event.addListener(line, 'rightclick', (event: google.maps.PolyMouseEvent): void => {
      if (event.vertex !== undefined) {
        const path = line.getPath();
        if (path.getLength() > 2) {
          path.removeAt(event.vertex);
        }
      }
    });
    google.maps.event.addListener(line, 'dblclick', (event: google.maps.PolyMouseEvent): void => {
      clearTimeout(this.renameClick);
      if (event.vertex !== undefined) {
        const path = line.getPath();
        if (path.getLength() > 2) {
          path.removeAt(event.vertex);
        }
      }
    });
    this.onPointAdded = google.maps.event.addListener(this.map, 'rightclick', (e: google.maps.MapMouseEvent) =>
      this.appendToPath(e.latLng as google.maps.LatLng),
    );
    this.onBoundsChanged = google.maps.event.addListener(this.map, 'bounds_changed', () => {
      if (this.enabled && this.encodedRoute.length === 0) {
        this.updateLineFromState();
      }
    });

    return line;
  }

  // Returns the route as an array of points.
  private getPathPoints(): LatLon[] {
    return this.line
      ? this.line
          .getPath()
          .getArray()
          .map((latLng) => ({ lat: latLng.lat(), lon: latLng.lng() }))
      : [];
  }

  private async editWaypoint(index: number): Promise<void> {
    const path = this.line?.getPath();
    if (this.editingWaypoint || this.isFreeDrawing || !path || index >= path.getLength()) {
      return;
    }
    const { route, waypointOptions } = store.getState().planner;
    const encoded = google.maps.geometry.encoding.encodePath(path);
    const canEdit = () => {
      const state = store.getState().planner;
      return (
        state.enabled &&
        !state.isFreeDrawing &&
        state.route === route &&
        state.waypointOptions === waypointOptions &&
        this.line?.getPath() === path &&
        google.maps.geometry.encoding.encodePath(path) === encoded
      );
    };
    this.editingWaypoint = true;
    try {
      const points = this.getPathPoints();
      const options = await editWaypoint(points, index, waypointOptions, (radiusM) => {
        if (canEdit()) {
          this.radiusHandles.setPreview(index, radiusM);
        }
      });
      if (options !== undefined && canEdit()) {
        const updated = this.getPathPoints().map((_, i) => (i === index ? options : (waypointOptions[i] ?? null)));
        pushCurrentState();
        store.dispatch(plannerSlice.setRoute(encoded, updated));
      }
    } finally {
      this.editingWaypoint = false;
      this.radiusHandles.setPreview(index);
    }
  }

  private getWaypoints() {
    return namedWaypoints(this.getPathPoints(), this.waypointOptions, this.waypointNameLookups);
  }

  // Optimize the route.
  private optimize(): void {
    const { line } = this;
    if (!line || line.getPath().getLength() < 2 || this.doNotSyncState) {
      return;
    }

    const points = this.getPathPoints();

    this.getScorer().score(points, this.league, (result) => {
      if (result) {
        this.drawOptimization(result);
      }
    });
  }

  // Lazily create and get scorer
  private getScorer() {
    this.scorer ??= new Scorer();
    return this.scorer;
  }

  private drawOptimization(result: ScoringResult): void {
    this.optimizedLine ??= new google.maps.Polyline();

    this.optimizedLine.setOptions({
      map: this.map,
      clickable: false,
      path: result.path.map(({ lat, lon }) => ({ lat, lng: lon })),
      strokeColor: ROUTE_STROKE_COLORS[result.circuitType],
      strokeOpacity: 0.8,
      strokeWeight: 3,
      zIndex: 1000,
    });

    if (!this.closingSector) {
      this.closingSector = new ClosingSector();
      this.closingSector.addListener('rightclick', (e) => this.appendToPath(e.latLng));
    }

    if (result.closing) {
      this.closingSector.center = result.closing.startPoint;
      this.closingSector.radiusM = result.closing.radiusKm * 1000;
      this.closingSector.update();
      this.closingSector.setMap(this.map);
    } else {
      this.closingSector.setMap(null);
    }

    if (!this.faiSectors) {
      this.faiSectors = new FaiSectors();
      this.faiSectors.addListeners('rightclick', (e) => this.appendToPath(e.latLng));
    }
    if (result.circuitType === CircuitType.FlatTriangle || result.circuitType === CircuitType.FaiTriangle) {
      this.faiSectors.update(result.path.slice(1, -1));
      this.faiSectors.setMap(this.map);
    } else {
      this.faiSectors.setMap(null);
    }

    store.dispatch(plannerSlice.setScore(result));
    // FFVL/CFD
    this.postScoreToHost(result);
  }

  // Sends a message to the iframe host with the changes.
  private postScoreToHost(scoringResult: ScoringResult) {
    if (scoringResult.lengthKm !== 0 && window.parent) {
      const kms = scoringResult.lengthKm.toFixed(1);
      // add number of turn points for an open distance
      const numTurnpoints = Math.max(0, scoringResult.path.length - 2);
      const circuit =
        scoringResult.circuitType === CircuitType.OpenDistance
          ? CIRCUIT_SHORT_NAME[scoringResult.circuitType] + String(numTurnpoints)
          : CIRCUIT_SHORT_NAME[scoringResult.circuitType];
      window.parent.postMessage(
        JSON.stringify({
          kms,
          circuit,
          l: this.league,
          p: this.encodedRoute,
        }),
        '*',
      );
    }
  }

  private async openDownloadModal(): Promise<void> {
    const points = await addAltitude(this.getWaypoints());
    const modal = await modalController.create({
      component: 'waypoint-modal',
      componentProps: { points },
    });
    await modal.present();
  }

  private handleVertexChange(index: number, inserted: boolean): void {
    if (this.doNotSyncState) {
      this.handlePathUpdates();
      return;
    }
    const options = [...store.getState().planner.waypointOptions];
    if (inserted) {
      options.splice(index, 0, null);
    } else {
      options.splice(index, 1);
    }
    this.handlePathUpdates(options);
  }

  private handlePathUpdates(options = store.getState().planner.waypointOptions): void {
    clearTimeout(this.renameClick);
    if (!this.line) {
      return;
    }
    const path = this.line.getPath();
    if (!this.doNotSyncState) {
      pushCurrentState();
      store.dispatch(plannerSlice.setRoute(google.maps.geometry.encoding.encodePath(path), options));
      this.labelOverlay?.draw();
      this.updateRadiusCircles();
    }
    let distanceM = 0;
    const latlonPath = path.getArray().map((latLng: google.maps.LatLng) => ({ lat: latLng.lat(), lon: latLng.lng() }));
    for (let i = 1; i < latlonPath.length; i++) {
      distanceM += getPreciseDistance(latlonPath[i - 1], latlonPath[i]);
    }
    store.dispatch(plannerSlice.setDistanceM(distanceM));
    this.optimize();
  }

  // Creates the planner element lazily.
  private createPlannerElement(map: google.maps.Map): void {
    if (this.plannerElement) {
      return;
    }
    if (!this.plannerElement) {
      const el = (this.plannerElement = document.createElement('planner-element') as PlannerElement);
      map.controls[google.maps.ControlPosition.RIGHT_TOP].push(el);
      el.addEventListener('close-flight', () => {
        const path = (this.line as google.maps.Polyline).getPath();
        const last = path.getAt(path.getLength() - 1);
        const first = path.getAt(0);
        if (!first.equals(last)) {
          path.push(first);
        }
      });
      el.addEventListener('share', async () => {
        const [points] = await Promise.all([addAltitude(this.getWaypoints()), import('../ui/share-modal')]);
        const modal = await modalController.create({
          component: 'share-modal',
          componentProps: {
            link: getCurrentUrl().href,
            points,
          },
        });
        await modal.present();
      });
      el.addEventListener('download', async () => {
        await this.openDownloadModal();
      });
      el.addEventListener('reset', () => store.dispatch(plannerSlice.setRoute('')));
      el.addEventListener('draw-route', () => {
        drawRoute.emit();
        store.dispatch(plannerSlice.setRoute(''));
      });
      el.addEventListener('close', () => store.dispatch(plannerSlice.setEnabled(false)));
      el.addEventListener('score-track', async () => {
        // TODO: return if already running
        if (!this.currentTrack) {
          return;
        }

        // TODO: dialog if too long
        this.toastScoring = await toastController.create({
          message: 'Scoring in progress',
          position: 'middle',
          duration: 30000,
        });
        await this.toastScoring.present();

        const track = this.currentTrack;
        const points = track.lat.map((lat, index) => ({
          lat,
          lon: track.lon[index],
        }));
        this.getScorer().score(points, this.league, async (result, error) => {
          await this.toastScoring?.dismiss();
          this.toastScoring = undefined;
          if (result) {
            this.handleScoringResult(result);
          } else {
            const toast = await toastController.create({
              message: `Scoring failed${error ? `: ${error}` : ''}`,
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
        });
      });
    }
  }

  private handleScoringResult(result: ScoringResult) {
    if (this.currentTrack && this.currentTrack.timeSec.length > 1) {
      const lastTimeSec = this.currentTrack.timeSec.at(-1)!;
      const durationS = lastTimeSec - this.currentTrack.timeSec[0];
      store.dispatch(plannerSlice.setSpeedKmh((result.lengthKm / durationS) * 3600));
      store.dispatch(
        plannerSlice.setRoute(
          google.maps.geometry.encoding.encodePath(result.path.map(({ lat, lon }) => ({ lat, lng: lon }))),
        ),
      );
    }
  }

  // Cleanup resources when the planner control gets closed.
  private destroy(): void {
    clearTimeout(this.renameClick);
    this.labelOverlay?.setMap(null);
    this.labelOverlay = undefined;
    this.radiusHandles.update(0, [], () => null);
    this.onPointAdded?.remove();
    this.onPointAdded = undefined;
    this.onBoundsChanged?.remove();
    this.onBoundsChanged = undefined;
    this.line?.setMap(null);
    this.line = undefined;
    this.updateRadiusCircles();
    this.optimizedLine?.setMap(null);
    this.optimizedLine = undefined;
    this.closingSector?.setMap(null);
    this.closingSector = undefined;
    this.faiSectors?.setMap(null);
    this.faiSectors = undefined;
    this.plannerElement?.remove();
    this.plannerElement = undefined;
    this.toastScoring?.dismiss();
    this.toastScoring = undefined;
    this.scorer?.cleanup();
    this.scorer = undefined;
  }
}
