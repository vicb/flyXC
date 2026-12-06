import type { protos } from '@flyxc/common';
import {
  filterLiveTrackOutliers,
  Keys,
  LIVE_FETCH_TIMEOUT_SEC,
  LiveTrackDurationSec,
  LiveTrackPointIntervalSec,
  mergeLiveTracks,
  removeBeforeFromLiveTrack,
  simplifyLiveTrack,
} from '@flyxc/common';
import type { RedisClientMultiCmd } from '@flyxc/common-node';
import { pushListCap } from '@flyxc/common-node';

import { AviantFetcher } from './aviant';
import type { UfoFleetUpdates } from './ufo';

export async function refreshUfoFleets(pipeline: RedisClientMultiCmd, state: protos.FetcherState): Promise<boolean> {
  const fetchers = [new AviantFetcher(state, pipeline)];

  const updatePromises = await Promise.allSettled(fetchers.map((f) => f.refresh(LIVE_FETCH_TIMEOUT_SEC)));

  const fleetUpdates: UfoFleetUpdates[] = [];

  for (const p of updatePromises) {
    if (p.status === 'fulfilled') {
      const updates = p.value;
      fleetUpdates.push(updates);
      addUfoFleetLogs(pipeline, updates, state);
    } else {
      console.error(`Ufos update error: ${p.reason}`);
    }
  }

  applyUfoFleetUpdates(state, fleetUpdates, Math.round(Date.now() / 1000), pipeline);
  return fleetUpdates.some((u) => u.deltas.size > 0);
}

export function applyUfoFleetUpdates(
  state: protos.FetcherState,
  fleetUpdates: UfoFleetUpdates[],
  nowSec = Math.round(Date.now() / 1000),
  pipeline?: RedisClientMultiCmd,
): void {
  const ufoStartSec = nowSec - LiveTrackDurationSec.UfoH1;
  const filteredLogs: string[] = [];

  for (const fleetUpdate of fleetUpdates) {
    const { fleetName } = fleetUpdate;
    const ufoTracks = (state.ufoFleets[fleetName].ufos ??= {});

    for (const [id, track] of fleetUpdate.deltas.entries()) {
      if (ufoTracks[id] != null) {
        ufoTracks[id] = mergeLiveTracks(ufoTracks[id], track);
      } else {
        ufoTracks[id] = track;
      }
      const prevOutlierSec = ufoTracks[id].lastOutlierFixSec;
      const numFixesBefore = ufoTracks[id].timeSec.length;
      const filterFromSec = track.timeSec.length > 0 ? track.timeSec[0] : undefined;
      ufoTracks[id] = filterLiveTrackOutliers(ufoTracks[id], { filterFromSec });
      const numFiltered = numFixesBefore - ufoTracks[id].timeSec.length;
      if (numFiltered > 0 && ufoTracks[id].lastOutlierFixSec !== prevOutlierSec) {
        filteredLogs.push(`[${nowSec}] ${fleetName}:${id} ${numFiltered} fixes`);
      }
    }
  }

  if (pipeline && filteredLogs.length > 0) {
    pushListCap(pipeline, Keys.fetcherFilteredTracks, filteredLogs, 10);
  }

  for (const fleetName in state.ufoFleets) {
    const ufoTracks = state.ufoFleets[fleetName]?.ufos;
    if (!ufoTracks) {
      continue;
    }
    for (const id in ufoTracks) {
      let track = ufoTracks[id];
      simplifyLiveTrack(track, LiveTrackPointIntervalSec.Recent);
      track = removeBeforeFromLiveTrack(track, ufoStartSec);
      if (track.timeSec.length === 0) {
        delete ufoTracks[id];
      } else {
        ufoTracks[id] = track;
      }
    }
  }
}

export function addUfoFleetLogs(
  pipeline: RedisClientMultiCmd,
  updates: UfoFleetUpdates,
  _state: protos.FetcherState,
): void {
  const name = updates.fleetName;
  const time = updates.startFetchSec;

  pushListCap(
    pipeline,
    Keys.trackerErrorsByType.replace('{name}', name),
    updates.errors.map((e) => `[${time}] ${e}`),
    20,
  );
  pushListCap(pipeline, Keys.trackerNumUpdates.replace('{name}', name), [updates.deltas.size], 20);
  pushListCap(
    pipeline,
    Keys.trackerFetchDuration.replace('{name}', name),
    [updates.endFetchSec - updates.startFetchSec],
    20,
  );
}
