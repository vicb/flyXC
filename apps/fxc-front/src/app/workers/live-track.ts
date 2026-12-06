// Process the live tracking info from the server.

import { isUfo, LiveTrackDurationSec, protos, removeBeforeFromLiveTrack, TRACK_GAP_MIN } from '@flyxc/common';

import { trackToFeatures, updateLiveTracks } from '../logic/live-track';

export interface Request {
  buffers: ArrayBuffer[];
  historySec: number;
  isIncremental: boolean;
}

export interface Response {
  tracks: protos.LiveTrack[];
  geojson: any;
}

/**
 * Creates a stateful message handler that owns the authoritative live-track map
 * and caches per-pilot GeoJSON features across incremental ticks.
 */
export function createLiveTrackMessageHandler() {
  let tracksById: { [id: string]: protos.LiveTrack } = {};
  const featuresById = new Map<string, any[]>();

  return (request: Request, nowSec = Math.round(Date.now() / 1000)): Response => {
    const updatedIds = new Set<string>();
    if (!request.isIncremental) {
      tracksById = {};
      featuresById.clear();
    }

    // Merge each incoming bucket (ordered oldest-to-newest) into tracksById.
    let merged: protos.LiveTrack[] = [];
    for (let i = 0; i < request.buffers.length; i++) {
      const updates = protos.LiveDifferentialTrackGroup.fromBinary(new Uint8Array(request.buffers[i]));
      if (request.isIncremental) {
        for (const t of updates.tracks) {
          updatedIds.add(String(t.id ?? t.idStr));
        }
      }
      merged = updateLiveTracks(tracksById, updates, true);
      if (i < request.buffers.length - 1) {
        tracksById = {};
        for (const t of merged) {
          tracksById[String(t.id ?? t.idStr)] = t;
        }
      }
    }

    const nextTracksById: { [id: string]: protos.LiveTrack } = {};
    const tracks: protos.LiveTrack[] = [];
    const features: any[] = [];

    for (const prevTrack of merged) {
      const id = String(prevTrack.id ?? prevTrack.idStr);
      const dropBeforeSec = nowSec - (isUfo(prevTrack.flags[0]) ? LiveTrackDurationSec.UfoH1 : request.historySec);
      const track = removeBeforeFromLiveTrack(prevTrack, dropBeforeSec);

      if (track.timeSec.length === 0) {
        featuresById.delete(id);
        continue;
      }

      nextTracksById[id] = track;
      tracks.push(track);

      // Reuse cached GeoJSON features when the pilot had neither new deltas nor trimmed fixes.
      let trackFeatures = !updatedIds.has(id) && track === prevTrack ? featuresById.get(id) : undefined;
      if (!trackFeatures) {
        trackFeatures = trackToFeatures(track, TRACK_GAP_MIN);
        featuresById.set(id, trackFeatures);
      }
      features.push(...trackFeatures);
    }

    tracksById = nextTracksById;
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
