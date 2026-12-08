import { getSearchParams } from './history';

export type TopographicBasemap = 'opentopomap' | 'ign';

export function topographicMapPath(basemap: TopographicBasemap): string {
  const params = getSearchParams();
  params.set('basemap', basemap);
  return `/topo?${params}`;
}
