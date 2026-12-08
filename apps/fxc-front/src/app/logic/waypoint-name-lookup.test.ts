import { afterEach, describe, expect, it, vi } from 'vitest';

import { lookupWaypointNames } from './waypoint-name-lookup';
import { namedWaypoints, waypointLocationKey } from './waypoint-names';

const { reverseGeocode, getApiKeyAndHost } = vi.hoisted(() => ({
  reverseGeocode: vi.fn(),
  getApiKeyAndHost: vi.fn(() => ({ key: 'test-key' })),
}));
vi.mock('@esri/arcgis-rest-geocoding', () => ({ reverseGeocode }));
vi.mock('../apikey', () => ({
  getApiKeyAndHost,
  isConfiguredApiKey: (key: string) => key === 'test-key',
}));

const point = { lat: 45, lon: 6 };

function osmResponse(elements: { lat: number; lon: number; tags: Record<string, string> }[]) {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ elements }))
      .mockResolvedValueOnce(Response.json({ features: [] })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  getApiKeyAndHost.mockReset();
  reverseGeocode.mockReset();
});

describe('lookupWaypointNames', () => {
  it('prefers a close flying site and keeps distinct terrain alternatives', async () => {
    osmResponse([
      { lat: 45.004, lon: 6, tags: { name: 'South Ridge', natural: 'ridge' } },
      { lat: 45.005, lon: 6, tags: { name: 'South Launch', sport: 'free_flying' } },
      { lat: 45.006, lon: 6, tags: { name: 'South Ridge', natural: 'ridge' } },
    ]);

    await expect(lookupWaypointNames(point, new AbortController().signal)).resolves.toEqual({
      preferred: 'South Launch',
      matches: [
        { name: 'South Launch', source: 'osm' },
        { name: 'South Ridge', source: 'osm' },
      ],
    });
    expect(reverseGeocode).not.toHaveBeenCalled();
  });

  it('uses a nearby ArcGIS locality when the terrain candidate is too far for an automatic name', async () => {
    osmResponse([{ lat: 45.025, lon: 6, tags: { name: 'High Peak', natural: 'peak' } }]);
    reverseGeocode.mockResolvedValue({
      location: { x: 6, y: 45.002 },
      address: { Addr_type: 'Locality', Type: 'City', PlaceName: 'Nearby Village' },
    });

    await expect(lookupWaypointNames(point, new AbortController().signal)).resolves.toEqual({
      preferred: 'Nearby Village',
      matches: [
        { name: 'Nearby Village', source: 'arcgis' },
        { name: 'High Peak', source: 'osm' },
      ],
    });
    expect(reverseGeocode).toHaveBeenCalledWith(
      [6, 45],
      expect.objectContaining({
        params: expect.objectContaining({ forStorage: true }),
      }),
    );
  });

  it('keeps the positional default for a generic ArcGIS result', async () => {
    osmResponse([]);
    reverseGeocode.mockResolvedValue({
      location: { x: 6, y: 45 },
      address: { Addr_type: 'Locality', Type: 'County', PlaceName: 'County' },
    });

    await expect(lookupWaypointNames(point, new AbortController().signal)).resolves.toEqual({ matches: [] });
  });

  it('uses OSM terrain and locality names without a key when Overpass responds with HTML', async () => {
    getApiKeyAndHost.mockReturnValue({ key: '' });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('<p>Overpass runtime error</p>'))
      .mockResolvedValueOnce(
        Response.json({
          features: [
            {
              geometry: { type: 'Point', coordinates: [6, 45.002] },
              properties: { name: 'South Village', osm_key: 'place', osm_value: 'village' },
            },
            {
              geometry: { type: 'Point', coordinates: [6, 45.005] },
              properties: { name: 'South Peak', osm_key: 'natural', osm_value: 'peak' },
            },
            {
              geometry: { type: 'Point', coordinates: [6, 45.001] },
              properties: { name: 'A cafe', osm_key: 'amenity', osm_value: 'cafe' },
            },
          ],
        }),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(lookupWaypointNames(point, new AbortController().signal)).resolves.toEqual({
      preferred: 'South Peak',
      matches: [
        { name: 'South Village', source: 'osm' },
        { name: 'South Peak', source: 'osm' },
      ],
    });
    expect(fetch.mock.calls[1][0].hostname).toBe('geocode.versatiles.org');
    expect(reverseGeocode).not.toHaveBeenCalled();
  });

  it('distinguishes a key-free provider outage from an empty search', async () => {
    getApiKeyAndHost.mockReturnValue({ key: '' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline')));
    await expect(lookupWaypointNames(point, new AbortController().signal)).resolves.toEqual({
      matches: [],
      unavailable: true,
    });
  });
});

it('keeps manual names and uses route positions to distinguish repeated automatic names', () => {
  const second = { lat: 45.002, lon: 6 };
  const third = { lat: 45.004, lon: 6 };
  const route = [point, second, third, point];
  const options = [null, { name: 'Pilot choice', radiusM: 700 }, null];
  const lookups = { [waypointLocationKey(point)]: { preferred: 'South Launch', matches: [] } };

  const points = namedWaypoints(route, options, lookups);
  expect(points.map(({ name }) => name)).toEqual([
    'South Launch (Start)',
    'Pilot choice',
    'Turnpoint 2',
    'South Launch (Finish)',
  ]);
  expect(points[1].radiusM).toBe(700);
  expect(namedWaypoints([second, third, point], options, lookups)[0].name).toBe('Start');
});
