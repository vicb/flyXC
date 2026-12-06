import {
  Comparison,
  filterLiveTrackOutliers,
  findFirstIndex,
  Keys,
  LIVE_FETCH_TIMEOUT_SEC,
  LiveTrackDurationSec,
  LiveTrackFlag,
  LiveTrackPointIntervalSec,
  mergeLiveTracks,
  protos,
  removeBeforeFromLiveTrack,
  simplifyLiveTrack,
} from '@flyxc/common';
import type { RedisClient, RedisClientMultiCmd } from '@flyxc/common-node';
import { pushListCap } from '@flyxc/common-node';
import type { Datastore } from '@google-cloud/datastore';

import { patchTracksElevation, type TrackElevationPatch } from '../elevation/elevation';
import { addElevationLogs } from '../redis';
import { FlymasterFetcher } from './flymaster';
import { FlymeFetcher } from './flyme';
import { InreachFetcher } from './inreach';
import { getPilotStatusDescription, type PilotStatusUpdate } from './live-track';
import { MeshBirFetcher } from './meshbir';
import { OgnFetcher } from './ogn';
import { OGN_HOST, OGN_PORT, OgnClient } from './ogn-client';
import { SkylinesFetcher } from './skylines';
import { SpotFetcher } from './spot';
import type { TrackerUpdates } from './tracker';
import { XcontestFetcher } from './xcontest';
import { ZoleoFetcher } from './zoleo';

const ognClient = new OgnClient(OGN_HOST, OGN_PORT, SECRETS.APRS_USER, SECRETS.APRS_PASSWORD);

/**
 * Disconnects the OGN APRS client.
 */
export function disconnectOgnClient(): void {
  ognClient.disconnect();
}

/**
 * Refreshes all the trackers.
 *
 * Process:
 * - fetch live data
 * - update tracks (remove outdated point, decimates point according to their age),
 * - add elevation information.
 *
 * @param pipeline - The ChainableCommander instance for executing commands.
 * @param state - The FetcherState object containing current state information.
 * @param redis - The Redis client for caching data.
 * @param datastore - The Datastore instance for storing data.
 * @returns Whether any pilot received new fixes or status updates.
 */
export async function refreshTrackers(
  pipeline: RedisClientMultiCmd,
  state: protos.FetcherState,
  redis: RedisClient,
  datastore: Datastore,
): Promise<boolean> {
  const fetchers = [
    new InreachFetcher(state, pipeline),
    new SpotFetcher(state, pipeline),
    new SkylinesFetcher(state, pipeline),
    new FlymeFetcher(state, pipeline),
    new FlymasterFetcher(state, pipeline),
    new OgnFetcher(ognClient, state, pipeline),
    new ZoleoFetcher(state, pipeline, redis, datastore),
    new XcontestFetcher(state, pipeline),
    new MeshBirFetcher(state, pipeline, redis),
  ];

  const fetchResults = await Promise.allSettled(fetchers.map((f) => f.refresh(LIVE_FETCH_TIMEOUT_SEC)));

  const trackerUpdates: TrackerUpdates[] = [];

  for (const result of fetchResults) {
    if (result.status === 'fulfilled') {
      const updates = result.value;
      trackerUpdates.push(updates);
      addTrackerLogs(pipeline, updates, state);
    } else {
      console.error(`Tracker update error: ${result.reason}`);
    }
  }

  const nowSec = Math.round(Date.now() / 1000);
  const updatedPilots = applyTrackerUpdates(state, trackerUpdates, nowSec, pipeline);

  // Fetch ground elevation for newly added points in tracker updates.
  const tracksToPatch: TrackElevationPatch[] = [];
  for (const [id, fromSec] of updatedPilots) {
    const pilot = state.pilots[id];
    if (pilot?.track) {
      tracksToPatch.push({ track: pilot.track, fromSec });
    }
  }
  const elevationUpdates = await patchTracksElevation(tracksToPatch);
  addElevationLogs(pipeline, elevationUpdates, state.lastTickSec);
  return updatedPilots.size > 0 || trackerUpdates.some((u) => (u.trackerStatus?.size ?? 0) > 0);
}

/**
 * Applies tracker updates to the pilots in state:
 * - Merges incoming tracker deltas only for updated pilots.
 * - Drops points older than max retention for all tracks.
 * - Decimates/simplifies only the tracks of pilots that were updated in this cycle.
 *
 * @param state - The FetcherState object containing current state information.
 * @param trackerUpdates - Array of updates from tracker fetches.
 * @param nowSec - Current timestamp in seconds (defaults to now).
 * @returns Map of updated pilot IDs to their earliest patch timestamp in seconds.
 */
export function applyTrackerUpdates(
  state: protos.FetcherState,
  trackerUpdates: TrackerUpdates[],
  nowSec = Math.round(Date.now() / 1000),
  pipeline?: RedisClientMultiCmd,
): Map<number, number> {
  const dropBeforeSec = nowSec - LiveTrackDurationSec.Max;

  // Record the earliest timestamp of all patches for each updated pilot.
  const updatedPilots = new Map<number, number>();
  // Find the latest status update for each pilot across all tracker updates in this cycle.
  const latestStatusByPilotId = new Map<number, PilotStatusUpdate>();

  for (const updates of trackerUpdates) {
    // 1. Merge track deltas for pilots that have deltas in this cycle.
    for (const [id, delta] of updates.trackerDeltas) {
      const pilot = state.pilots[id];
      if (pilot) {
        pilot.track = mergeLiveTracks(pilot.track, delta);
        if (delta.timeSec.length > 0) {
          const deltaMinSec = delta.timeSec[0];
          const currentMinSec = updatedPilots.get(id);
          updatedPilots.set(id, currentMinSec != null ? Math.min(currentMinSec, deltaMinSec) : deltaMinSec);
        }
      }
    }

    // 2. Collect the latest status update per pilot across trackers.
    if (updates.trackerStatus) {
      for (const [id, update] of updates.trackerStatus) {
        const current = latestStatusByPilotId.get(id);
        if (current == null || update.statusTimeSec > current.statusTimeSec) {
          latestStatusByPilotId.set(id, update);
        }
      }
    }
  }

  // 3. The status is updated to the latest status if more recent than the pilot's current status.
  // When the status changes, a message "Status: <description>" is attached and emergency flags are set.
  // This runs before outlier filtering so emergency fixes and status messages are protected from being pruned.
  for (const [id, statusUpdate] of latestStatusByPilotId) {
    const pilot = state.pilots[id];
    if (pilot && statusUpdate.statusTimeSec > (pilot.statusTimeSec ?? 0)) {
      const statusChanged = pilot.status !== statusUpdate.status;
      pilot.status = statusUpdate.status;
      pilot.statusTimeSec = statusUpdate.statusTimeSec;

      if (statusChanged) {
        if (pilot.track && pilot.track.timeSec.length > 0) {
          const nextIndex = findFirstIndex(pilot.track.timeSec, statusUpdate.statusTimeSec, Comparison.GREATER);
          if (nextIndex > 0) {
            const index = nextIndex - 1;
            const statusMessage = `Status: ${getPilotStatusDescription(statusUpdate.status)}`;
            const existingMessage = pilot.track.extra?.[index]?.message?.trim();
            pilot.track.extra ??= {};
            pilot.track.extra[index] = {
              ...pilot.track.extra[index],
              message: existingMessage ? `${existingMessage} - ${statusMessage}` : statusMessage,
            };
            if (
              statusUpdate.status === protos.PilotStatus.NEED_HELP ||
              statusUpdate.status === protos.PilotStatus.SOS
            ) {
              pilot.track.flags[index] |= LiveTrackFlag.Emergency;
            }
          }
        }
      }
    }
  }

  // 4. Filter GPS speed outliers for updated pilots. Log only newly detected outliers to avoid duplicates during 5-min fetch overlap.
  const filteredLogs: string[] = [];
  for (const [id, deltaMinSec] of updatedPilots) {
    const pilot = state.pilots[id];
    if (pilot) {
      const prevOutlierSec = pilot.track.lastOutlierFixSec;
      const numFixesBefore = pilot.track.timeSec.length;
      pilot.track = filterLiveTrackOutliers(pilot.track, { filterFromSec: deltaMinSec });
      const numFiltered = numFixesBefore - pilot.track.timeSec.length;
      if (numFiltered > 0 && pilot.track.lastOutlierFixSec !== prevOutlierSec) {
        filteredLogs.push(`[${nowSec}] id=${id} ${numFiltered} fixes`);
      }
    }
  }
  if (pipeline && filteredLogs.length > 0) {
    pushListCap(pipeline, Keys.fetcherFilteredTracks, filteredLogs, 10);
  }

  // Drop points older than max retention for all tracks that have outdated points.
  // Guard check: removeBeforeFromLiveTrack clones all arrays and extra objects to ensure immutability.
  // Checking pilot.track.timeSec[0] < dropBeforeSec avoids expensive allocations and GC overhead
  // for the vast majority of pilots whose tracks have no points older than 48 hours.
  for (const id in state.pilots) {
    const pilot = state.pilots[id];
    if (pilot.track.timeSec.length > 0 && pilot.track.timeSec[0] < dropBeforeSec) {
      pilot.track = removeBeforeFromLiveTrack(pilot.track, dropBeforeSec);
    }
  }

  // Only simplify and decimate tracks for pilots that were updated in the current cycle.
  for (const id of updatedPilots.keys()) {
    const pilot = state.pilots[id];
    if (pilot) {
      simplifyLiveTrack(pilot.track, LiveTrackPointIntervalSec.AfterH24, {
        toSec: nowSec - 24 * 3600,
      });
      simplifyLiveTrack(pilot.track, LiveTrackPointIntervalSec.H12ToH24, {
        fromSec: nowSec - 24 * 3600,
        toSec: nowSec - 12 * 3600,
      });
      simplifyLiveTrack(pilot.track, LiveTrackPointIntervalSec.H6ToH12, {
        fromSec: nowSec - 12 * 3600,
        toSec: nowSec - 6 * 3600,
      });
      simplifyLiveTrack(pilot.track, LiveTrackPointIntervalSec.Recent, {
        fromSec: nowSec - 6 * 3600,
      });
    }
  }
  return updatedPilots;
}

/**
 * Logs updates for a tracker type.
 *
 * @param pipeline - Redis multi command pipeline.
 * @param updates - Updates from the tracker fetch.
 * @param state - Current fetcher state.
 */
export function addTrackerLogs(
  pipeline: RedisClientMultiCmd,
  updates: TrackerUpdates,
  state: protos.FetcherState,
): void {
  const { name, startFetchSec } = updates;

  pushListCap(
    pipeline,
    Keys.trackerErrorsByType.replace('{name}', name),
    updates.errors.map((e) => `[${startFetchSec}] ${e}`),
    20,
  );
  pushListCap(
    pipeline,
    Keys.trackerErrorsById.replace('{name}', name),
    [...updates.trackerErrors.entries()].map(([id, e]) => `[${startFetchSec}] id=${id} ${e}`),
    20,
  );
  pushListCap(pipeline, Keys.trackerNumFetches.replace('{name}', name), [updates.fetchedTracker.size], 20);
  pushListCap(pipeline, Keys.trackerNumUpdates.replace('{name}', name), [updates.trackerDeltas.size], 20);
  pushListCap(
    pipeline,
    Keys.trackerFetchDuration.replace('{name}', name),
    [updates.endFetchSec - updates.startFetchSec],
    20,
  );

  // Consecutive errors.
  for (const [id, error] of updates.trackerErrors) {
    const numConsErrors = state.pilots[id][name].numConsecutiveErrors;
    if (numConsErrors > 10) {
      pushListCap(
        pipeline,
        Keys.trackerConsecutiveErrorsById.replace('{name}', name),
        [`[${startFetchSec}] id=${id} ${error}`],
        20,
      );
    }
    const { numErrors } = state.pilots[id][name];
    if (numErrors > 300) {
      pushListCap(
        pipeline,
        Keys.trackerManyErrorsById.replace('{name}', name),
        [`[${startFetchSec}] id=${id} ${numErrors} errors`],
        20,
      );
    }
  }
}
