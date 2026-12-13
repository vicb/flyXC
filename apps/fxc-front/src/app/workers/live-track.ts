// Process the live tracking info from the server.

import type { LiveTrack } from '@flyxc/common';
import {
  isUfo,
  liveProtoToTrack,
  LiveTrackDurationSec,
  protos,
  removeBeforeFromLiveTrack,
  TRACK_GAP_MIN,
} from '@flyxc/common';

import { updateLiveTracks } from '../logic/live-track';
import { trackToFeatures } from '../logic/live-track-geojson';

export interface Request {
  buffers: ArrayBuffer[];
  historySec: number;
  isIncremental: boolean;
}

export interface Response {
  /** Unified LiveTrack objects ready for the Redux store. */
  tracks: LiveTrack[];
  /** GeoJSON FeatureCollection for all active live tracks. */
  geojson: any;
}

/** Unified track and GeoJSON features derived from a given protobuf track object. */
type DerivedTrack = {
  proto: protos.LiveTrack;
  track: LiveTrack;
  features: any[];
};

/**
 * Creates a stateful message handler that owns the authoritative protobuf live-track map.
 *
 * The merge/filter/simplify pipeline runs on `protos.LiveTrack` (shared with the fetcher).
 * The unified `LiveTrack` (zero-copy, single bounds pass) and its GeoJSON features are only derived
 * when a pilot's protobuf track object changes, and are reused as-is across ticks otherwise.
 */
export function createLiveTrackMessageHandler() {
  let tracksById: { [id: string]: protos.LiveTrack } = {};
  const derivedById = new Map<string, DerivedTrack>();

  return (request: Request, nowSec = Math.round(Date.now() / 1000)): Response => {
    if (!request.isIncremental) {
      tracksById = {};
      derivedById.clear();
    }

    // Merge the incoming buckets (ordered oldest-to-newest) into tracksById.
    updateLiveTracks(
      tracksById,
      request.buffers.map((buffer) => protos.LiveDifferentialTrackGroup.fromBinary(new Uint8Array(buffer))),
    );

    const tracks: LiveTrack[] = [];
    const features: any[] = [];

    for (const id in tracksById) {
      let proto = tracksById[id];
      const dropBeforeSec = nowSec - (isUfo(proto.flags[0]) ? LiveTrackDurationSec.UfoH1 : request.historySec);
      if (proto.timeSec.length > 0 && proto.timeSec[0] < dropBeforeSec) {
        // Returns a new track object (with copied arrays) as at least one fix is removed.
        proto = removeBeforeFromLiveTrack(proto, dropBeforeSec);
        tracksById[id] = proto;
      }

      if (proto.timeSec.length === 0) {
        delete tracksById[id];
        derivedById.delete(id);
        continue;
      }

      // Updated or trimmed pilots get a new protobuf object (see `updateLiveTracks`), invalidating the cache.
      let derived = derivedById.get(id);
      if (derived?.proto !== proto) {
        const track = liveProtoToTrack(proto);
        derived = { proto, track, features: trackToFeatures(track, TRACK_GAP_MIN) };
        derivedById.set(id, derived);
      }

      tracks.push(derived.track);
      const trackFeatures = derived.features;
      for (let j = 0; j < trackFeatures.length; j++) {
        features.push(trackFeatures[j]);
      }
    }

    return { tracks, geojson: { type: 'FeatureCollection', features } };
  };
}

declare const WorkerGlobalScope: any;

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  const w: Worker = self as any;
  const handleRequest = createLiveTrackMessageHandler();
  w.addEventListener('message', (message: MessageEvent<Request>) => {
    w.postMessage(handleRequest(message.data));
  });
}
