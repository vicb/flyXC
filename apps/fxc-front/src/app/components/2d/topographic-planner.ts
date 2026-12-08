import './planner-element';
import '../ui/share-modal';
import '../ui/waypoint-modal';

import Polyline from '@arcgis/core/geometry/Polyline';
import { webMercatorToGeographic } from '@arcgis/core/geometry/support/webMercatorUtils';
import Graphic from '@arcgis/core/Graphic';
import type GraphicsLayer from '@arcgis/core/layers/GraphicsLayer';
import SimpleLineSymbol from '@arcgis/core/symbols/SimpleLineSymbol';
import type MapView from '@arcgis/core/views/MapView';
import SketchViewModel from '@arcgis/core/widgets/Sketch/SketchViewModel';
import { decodeDeltas, encodeDeltas, type LatLon, simplifyPath } from '@flyxc/common';
import { CircuitType } from '@flyxc/optimizer/src/lib/api';
import { modalController } from '@ionic/core/components';
import { getPreciseDistance } from 'geolib';

import { addAltitude } from '../../logic/elevation';
import { getCurrentUrl, pushCurrentState } from '../../logic/history';
import type { LeagueCode } from '../../logic/score/league/leagues';
import { Scorer } from '../../logic/score/scorer';
import {
  type PlannerState,
  setDistanceM,
  setEnabled,
  setIsFreeDrawing,
  setRoute,
  setScore,
  setSpeedKmh,
} from '../../redux/planner-slice';
import { store } from '../../redux/store';
import { selectCurrentTrack } from '../../redux/track-slice';

export class TopographicPlanner {
  private readonly sketch: SketchViewModel;
  private readonly handles: { remove(): void }[];
  private readonly routeSymbol = new SimpleLineSymbol({ color: '#0649d4', width: 3 });
  private readonly routeGraphic = new Graphic({ symbol: this.routeSymbol });
  private readonly scoreGraphic = new Graphic({ symbol: new SimpleLineSymbol({ color: '#ff9e1a', width: 2 }) });
  private points: LatLon[] = [];
  private controls?: HTMLElement;
  private previous?: PlannerState;
  private scorer?: Scorer;

  constructor(
    private view: MapView,
    private layer: GraphicsLayer,
    private scoreLayer: GraphicsLayer,
    private container: HTMLElement,
  ) {
    this.sketch = new SketchViewModel({
      view,
      layer,
      polylineSymbol: this.routeSymbol,
      defaultUpdateOptions: { tool: 'reshape' },
    });
    this.handles = [
      view.on('click', ({ button, mapPoint }) => {
        const { latitude, longitude } = mapPoint ?? {};
        if (
          button === 2 &&
          latitude != null &&
          longitude != null &&
          this.previous?.enabled &&
          !this.previous.isFreeDrawing
        ) {
          this.save([...this.points, { lat: latitude, lon: longitude }]);
        }
      }),
      this.sketch.on('create', ({ state, graphic }) => {
        if (state === 'complete' && graphic?.geometry?.type === 'polyline') {
          this.layer.remove(graphic);
          const line = graphic.geometry;
          const screenPath = line.paths[0].flatMap((_, index): [number, number][] => {
            const point = line.getPoint(0, index);
            const screenPoint = point && view.toScreen(point);
            return screenPoint ? [[screenPoint.x, screenPoint.y]] : [];
          });
          const points = this.getPoints(graphic);
          if (screenPath.length === points.length) {
            const pointsByScreenPosition = new Map(screenPath.map((position, index) => [position, points[index]]));
            this.save(simplifyPath(screenPath, 30).map((position) => pointsByScreenPosition.get(position)!));
          } else {
            this.save(points);
          }
        }
        if (state === 'complete' || state === 'cancel') {
          store.dispatch(setIsFreeDrawing(false));
        }
      }),
      this.sketch.on('update', ({ state, aborted, graphics }) => {
        if (state === 'complete' && !aborted && graphics.includes(this.routeGraphic)) {
          this.save(this.getPoints(this.routeGraphic));
        }
      }),
      this.sketch.on('delete', () => this.reset()),
    ];
  }

  update(state: PlannerState): void {
    const previous = this.previous;
    this.previous = state;
    if (!state.enabled) {
      if (previous?.enabled) {
        this.sketch.cancel();
        this.layer.removeAll();
        this.scoreLayer.remove(this.scoreGraphic);
        this.controls?.remove();
        this.controls = undefined;
        this.scorer?.cleanup();
        this.scorer = undefined;
      }
      return;
    }
    if (!previous?.enabled) {
      this.addControls();
    }
    if (!previous?.enabled || previous.route !== state.route || previous.league !== state.league) {
      this.renderRoute(state.route, state.league);
      if (!previous?.enabled && state.route) {
        void this.view.goTo(this.routeGraphic).catch(() => undefined);
      }
    }
    this.routeGraphic.visible = !state.isFreeDrawing;
    this.scoreGraphic.visible = !state.isFreeDrawing;
  }

  destroy(): void {
    this.handles.forEach((handle) => handle.remove());
    this.sketch.destroy();
    this.scoreLayer.remove(this.scoreGraphic);
    this.controls?.remove();
    this.scorer?.cleanup();
  }

  private renderRoute(route: string, league: LeagueCode): void {
    const coordinates = decodeDeltas(route, 2);
    const points: LatLon[] = [];
    for (let i = 0; i + 1 < coordinates.length; i += 2) {
      points.push({ lat: coordinates[i], lon: coordinates[i + 1] });
    }
    const lat = this.view.center?.latitude ?? 0;
    const lon = this.view.center?.longitude ?? 0;
    const edge = this.view.toMap({ x: this.view.width * 0.7, y: this.view.height / 2 })?.longitude;
    const delta = edge != null ? Math.abs(edge - lon) : 0.05;
    this.points =
      points.length > 1
        ? points
        : [
            { lat, lon: lon + delta },
            { lat, lon: lon - delta },
          ];

    const routePoints = this.points;
    this.routeGraphic.geometry = this.line(routePoints);
    if (!this.layer.graphics.includes(this.routeGraphic)) {
      this.layer.add(this.routeGraphic);
    }
    this.scoreLayer.remove(this.scoreGraphic);
    const distanceM = routePoints.reduce(
      (sum, point, i) => sum + (i ? getPreciseDistance(routePoints[i - 1], point) : 0),
      0,
    );
    store.dispatch(setDistanceM(distanceM));
    if (!this.previous?.score) {
      store.dispatch(
        setScore({
          circuitType: CircuitType.OpenDistance,
          lengthKm: distanceM / 1000,
          multiplier: 1,
          path: routePoints,
          score: distanceM / 1000,
        }),
      );
    }
    this.getScorer().score(routePoints, league, (result) => {
      if (result && this.previous?.enabled && this.points === routePoints) {
        this.scoreGraphic.geometry = this.line(result.path);
        this.scoreLayer.add(this.scoreGraphic);
        store.dispatch(setScore(result));
      }
    });
  }

  private getScorer(): Scorer {
    return (this.scorer ??= new Scorer());
  }

  private line(points: LatLon[]): Polyline {
    return new Polyline({ paths: [points.map(({ lat, lon }) => [lon, lat])], spatialReference: { wkid: 4326 } });
  }

  private getPoints(graphic: Graphic): LatLon[] {
    const line = graphic.geometry as Polyline;
    const geographic = line.spatialReference.isWebMercator ? (webMercatorToGeographic(line) as Polyline) : line;
    return geographic.paths[0].map(([lon, lat]) => ({ lat, lon }));
  }

  private save(points: LatLon[]): void {
    if (points.length < 2) {
      return;
    }
    const route = encodeDeltas(
      points.flatMap(({ lat, lon }) => [lat, lon]),
      2,
    );
    if (route !== this.previous?.route) {
      this.saveRoute(route);
    }
  }

  private addControls(): void {
    const controls = document.createElement('planner-element');
    this.controls = controls;
    this.container.append(controls);
    controls.addEventListener('close', () => store.dispatch(setEnabled(false)));
    controls.addEventListener('reset', () => this.reset());
    controls.addEventListener('draw-route', () => {
      store.dispatch(setIsFreeDrawing(true));
      void this.sketch.create('polyline', { mode: 'freehand' });
    });
    controls.addEventListener('close-flight', () => {
      const first = this.points[0];
      const last = this.points[this.points.length - 1];
      if (first.lat !== last.lat || first.lon !== last.lon) {
        this.save([...this.points, first]);
      }
    });
    controls.addEventListener('share', () => void this.openRouteModal('share-modal'));
    controls.addEventListener('download', () => void this.openRouteModal('waypoint-modal'));
    controls.addEventListener('score-track', () => {
      const state = store.getState();
      const track = selectCurrentTrack(state);
      if (track && track.timeSec.length > 1) {
        const points = track.lat.map((lat, i) => ({ lat, lon: track.lon[i] }));
        this.getScorer().score(points, state.planner.league, (result) => {
          if (result?.lengthKm && this.previous?.enabled) {
            const durationS = track.timeSec.at(-1)! - track.timeSec[0];
            store.dispatch(setSpeedKmh((result.lengthKm / durationS) * 3600));
            this.save(result.path);
          }
        });
      }
    });
  }

  private reset(): void {
    this.sketch.cancel();
    const { route, league } = store.getState().planner;
    if (route) {
      this.saveRoute('');
    } else {
      this.renderRoute('', league);
    }
  }

  private saveRoute(route: string): void {
    pushCurrentState();
    store.dispatch(setRoute(route));
  }

  private async openRouteModal(component: 'share-modal' | 'waypoint-modal'): Promise<void> {
    const points = await addAltitude(this.points);
    const modal = await modalController.create({ component, componentProps: { points, link: getCurrentUrl().href } });
    await modal.present();
  }
}
