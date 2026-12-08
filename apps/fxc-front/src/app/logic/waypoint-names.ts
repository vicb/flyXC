import { decodeDeltas, type LatLon, type WaypointOptions } from '@flyxc/common';

export type WaypointNameMatch = {
  name: string;
  source: 'osm' | 'arcgis';
};

export type WaypointNameSuggestions = {
  preferred?: string;
  unavailable?: boolean;
  matches: WaypointNameMatch[];
};

export type WaypointNameLookups = Record<string, WaypointNameSuggestions>;

export function waypointLocationKey({ lat, lon }: LatLon): string {
  return `${Math.round(lat * 1e5)},${Math.round(lon * 1e5)}`;
}

export function decodeWaypointLocations(route: string): LatLon[] {
  const coordinates = decodeDeltas(route, 2);
  const points: LatLon[] = [];
  for (let i = 0; i + 1 < coordinates.length; i += 2) {
    points.push({ lat: coordinates[i], lon: coordinates[i + 1] });
  }
  return points;
}

export function routePositionName(index: number, count: number): string {
  if (index === 0) {
    return 'Start';
  }
  return index === count - 1 ? 'Finish' : `Turnpoint ${index}`;
}

export function namedWaypoints(
  points: readonly LatLon[],
  options: readonly (WaypointOptions | null)[],
  lookups: WaypointNameLookups,
) {
  const names = points.map((point, index) => {
    const name = options[index]?.name || lookups[waypointLocationKey(point)]?.preferred;
    return { point, name, key: name?.toLowerCase() };
  });
  const counts = new Map<string, number>();
  for (const { key } of names) {
    if (key) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return names.map(({ point, name, key }, index) => {
    const position = routePositionName(index, points.length);
    // Keep distinct automatic names usable in formats that identify waypoints by name.
    const automatic = name && key && (counts.get(key) ?? 0) > 1 ? `${name} (${position})` : name;
    return { ...point, ...options[index], name: options[index]?.name || automatic || position };
  });
}
