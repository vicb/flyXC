// Altitude functionality using ElevationService from @flyxc/common.

import { ElevationService, type TrackCoordinates } from '@flyxc/common';
import { nodeTileDecoder } from '@flyxc/common-node';

// Run app uses 160MB in-memory tile cache at zoom 9 (512x512 Mapterhorn WebP tiles).
const elevationService = new ElevationService({ cacheSizeMb: 160, zoom: 9, decoder: nodeTileDecoder });

export async function fetchGroundAltitude(track: TrackCoordinates) {
  return elevationService.fetchGroundAltitude(track);
}
