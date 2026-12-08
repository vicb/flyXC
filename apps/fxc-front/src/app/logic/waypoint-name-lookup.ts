import type { LatLon } from '@flyxc/common';
import { getDistance } from 'geolib';

import { getApiKeyAndHost, isConfiguredApiKey } from '../apikey';
import type { WaypointNameMatch, WaypointNameSuggestions } from './waypoint-names';

const OVERPASS_URL = import.meta.env.VITE_OVERPASS_API_URL?.trim() || 'https://overpass.private.coffee/api/interpreter';
const PHOTON_URL = 'https://geocode.versatiles.org/reverse';
const SEARCH_RADIUS_M = 3500;
const FLYING_SITE_TAG = /(^|;)(free_flying|paragliding)($|;)/;
const PHOTON_CATEGORIES = [
  'sport.free_flying',
  'sport.paragliding',
  'natural.peak',
  'natural.saddle',
  'natural.ridge',
  'natural.hill',
  'mountain_pass.yes',
  'place.locality',
  'place.hamlet',
  'place.village',
  'place.town',
  'place.city',
  'place.suburb',
  'place.neighbourhood',
];
const LOCALITY_TYPES = new Set(['block', 'sector', 'neighborhood', 'district', 'city', 'town', 'village', 'hamlet']);

type OsmFeature = {
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};

type NearbyOsmName = {
  name: string;
  rank: number;
  suitable: boolean;
  kind: 'flying' | 'terrain' | 'locality';
};

type PhotonFeature = {
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: { name?: string; osm_key: string; osm_value: string };
};

function rankOsmName(point: LatLon, location: LatLon, name: string, kind: NearbyOsmName['kind']): NearbyOsmName[] {
  const distance = getDistance(point, location);
  if (!Number.isFinite(distance) || distance > SEARCH_RADIUS_M) {
    return [];
  }
  const rank = kind === 'flying' ? distance * 0.75 : distance;
  const maxDistance = { flying: 800, terrain: 1200, locality: 1600 }[kind];
  return [{ name, rank, suitable: distance <= maxDistance, kind }];
}

async function lookupOverpass(point: LatLon, signal: AbortSignal): Promise<NearbyOsmName[]> {
  const around = `(around:${SEARCH_RADIUS_M},${point.lat},${point.lon})`;
  const query = `[out:json][timeout:5];(
    nwr${around}["name"]["sport"~"(^|;)(free_flying|paragliding)($|;)"];
    nwr${around}["name"]["natural"~"^(peak|saddle|ridge|hill)$"];
    nwr${around}["name"]["mountain_pass"="yes"];
  );out center;`;
  const url = new URL(OVERPASS_URL);
  url.searchParams.set('data', query);
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
  });
  if (!response.ok) {
    throw new Error(`Overpass returned ${response.status}`);
  }
  const { elements, remark } = (await response.json()) as { elements: OsmFeature[]; remark?: string };
  if (remark) {
    throw new Error('Overpass returned incomplete results');
  }
  return elements.flatMap(({ tags, lat, lon, center }) => {
    const name = tags?.name?.trim();
    const location = center ?? { lat, lon };
    if (!name || tags?.free_flying === 'unsafe' || location.lat == null || location.lon == null) {
      return [];
    }
    const kind = FLYING_SITE_TAG.test(tags?.sport ?? '') ? 'flying' : 'terrain';
    return rankOsmName(point, { lat: location.lat, lon: location.lon }, name, kind);
  });
}

async function lookupPhoton(point: LatLon, signal: AbortSignal): Promise<NearbyOsmName[]> {
  const url = new URL(PHOTON_URL);
  url.search = new URLSearchParams({
    lat: String(point.lat),
    lon: String(point.lon),
    radius: String(SEARCH_RADIUS_M / 1000),
    limit: '20',
    include: PHOTON_CATEGORIES.map((category) => `osm.${category}`).join(','),
  }).toString();
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) });
  if (!response.ok) {
    throw new Error(`VersaTiles returned ${response.status}`);
  }
  const { features } = (await response.json()) as { features: PhotonFeature[] };
  return features.flatMap(({ geometry, properties }) => {
    const name = properties.name?.trim();
    const { osm_key: key, osm_value: value } = properties;
    if (!name || geometry.type !== 'Point' || !PHOTON_CATEGORIES.includes(`${key}.${value}`)) {
      return [];
    }
    const [lon, lat] = geometry.coordinates;
    const kind = key === 'sport' ? 'flying' : key === 'place' ? 'locality' : 'terrain';
    return rankOsmName(point, { lat, lon }, name, kind);
  });
}

async function lookupArcGis(point: LatLon, signal: AbortSignal): Promise<string | undefined> {
  const { key } = getApiKeyAndHost('ARCGIS');
  if (!isConfiguredApiKey(key)) {
    return undefined;
  }
  const [{ reverseGeocode }, { ApiKeyManager }] = await Promise.all([
    import('@esri/arcgis-rest-geocoding'),
    import('@esri/arcgis-rest-request'),
  ]);
  const { address, location } = await reverseGeocode([point.lon, point.lat], {
    authentication: ApiKeyManager.fromKey(key),
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
    params: {
      featureTypes: 'Locality',
      forStorage: true,
      outFields: 'Addr_type,Type,PlaceName,ShortLabel',
      returnInputLocation: false,
    },
  });
  const { Addr_type: matchType, Type: localityType, PlaceName: placeName, ShortLabel: shortLabel } = address;
  if (
    matchType !== 'Locality' ||
    typeof localityType !== 'string' ||
    !LOCALITY_TYPES.has(localityType.toLowerCase()) ||
    getDistance(point, { lat: location.y, lon: location.x }) > 2500
  ) {
    return undefined;
  }
  return [placeName, shortLabel].find((name) => typeof name === 'string' && name.trim())?.trim();
}

export async function lookupWaypointNames(point: LatLon, signal: AbortSignal): Promise<WaypointNameSuggestions> {
  const overpass = await lookupOverpass(point, signal).catch(() => undefined);
  signal.throwIfAborted();
  const photon = overpass?.some(({ suitable }) => suitable)
    ? undefined
    : await lookupPhoton(point, signal).catch(() => undefined);
  signal.throwIfAborted();
  const nearby = [...(overpass ?? []), ...(photon ?? [])].sort(
    (a, b) => a.rank - b.rank || a.name.localeCompare(b.name),
  );
  const terrain = nearby.find(({ suitable, kind }) => suitable && kind !== 'locality');
  const arcgis = terrain ? undefined : await lookupArcGis(point, signal).catch(() => undefined);
  signal.throwIfAborted();
  const preferred = terrain?.name ?? arcgis ?? nearby.find(({ suitable }) => suitable)?.name;
  const matches: WaypointNameMatch[] = nearby.map(({ name }) => ({ name, source: 'osm' }));
  if (arcgis) {
    matches.unshift({ name: arcgis, source: 'arcgis' });
  }
  const seen = new Set<string>();
  return {
    preferred,
    unavailable: !overpass && !photon && !arcgis ? true : undefined,
    matches: matches
      .filter(({ name }) => {
        const key = name.toLowerCase();
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      })
      .slice(0, 6),
  };
}
