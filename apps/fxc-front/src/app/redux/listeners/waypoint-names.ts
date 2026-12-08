import { lookupWaypointNames } from '../../logic/waypoint-name-lookup';
import { decodeWaypointLocations, waypointLocationKey } from '../../logic/waypoint-names';
import { requestWaypointNames, setWaypointNameSuggestions } from '../planner-slice';
import type { AppStartListening } from '../store';

export function setupWaypointNameListener(startListening: AppStartListening): void {
  startListening({
    predicate: (action, { planner }, { planner: previous }) =>
      requestWaypointNames.match(action) ||
      planner.route !== previous.route ||
      planner.enabled !== previous.enabled ||
      planner.isFreeDrawing !== previous.isFreeDrawing,
    effect: async (action, api) => {
      const { enabled, isFreeDrawing, route, waypointNameLookups } = api.getState().planner;
      const requestedPoint = requestWaypointNames.match(action) ? action.payload : undefined;
      const requestedKey = requestedPoint && waypointLocationKey(requestedPoint);
      const existing = requestedKey && waypointNameLookups[requestedKey];
      if (existing && !existing.unavailable) {
        return;
      }
      api.cancelActiveListeners();
      if (!enabled || isFreeDrawing || (!route && !requestedPoint)) {
        return;
      }
      const points = decodeWaypointLocations(route);
      if (requestedPoint) {
        points.unshift(requestedPoint);
      } else {
        // Wait until the route settles so dragging a waypoint doesn't send a request on every movement.
        await api.delay(400);
      }
      const seen = new Set<string>();
      for (const point of points) {
        const key = waypointLocationKey(point);
        if (Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180 || seen.has(key)) {
          continue;
        }
        seen.add(key);
        if (key !== requestedKey && api.getState().planner.waypointNameLookups[key]) {
          continue;
        }
        try {
          const suggestions = await lookupWaypointNames(point, api.signal);
          api.throwIfCancelled();
          api.dispatch(setWaypointNameSuggestions({ key, suggestions }));
        } catch (error) {
          if (api.signal.aborted) {
            return;
          }
          throw error;
        }
      }
    },
  });
}
