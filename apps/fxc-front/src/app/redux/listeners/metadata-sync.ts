import { extractGroupId, protos } from '@flyxc/common';

import type { AppDispatch, AppStartListening } from '../store';
import { applyServerMetadata, fetchTrack, removeTracksByGroupIds } from '../track-slice';

export const METADATA_FETCH_EVERY_SEC = 15;
export const METADATA_FETCH_FOR_MIN = 3;

/**
 * Registers a self-contained listener that polls `/api/track/metadata.pbf` every 15 seconds
 * for newly uploaded tracks whose server post-processing (`!track.isPostProcessed`) has not yet completed.
 *
 * Keeps all polling state (`pendingStartMs` and timer handle) outside Redux store state.
 *
 * @param startListening - The typed `startListening` function from the Redux store.
 */
export function setupMetadataSyncListener(startListening: AppStartListening): void {
  const pendingStartMs = new Map<number, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;

  const schedulePoll = (dispatch: AppDispatch) => {
    if (timer != null || inFlight || pendingStartMs.size === 0) {
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      void pollMetadata(dispatch);
    }, METADATA_FETCH_EVERY_SEC * 1000);
  };

  const pollMetadata = async (dispatch: AppDispatch) => {
    const dropBefore = Date.now() - METADATA_FETCH_FOR_MIN * 60 * 1000;
    for (const [id, startedOn] of pendingStartMs) {
      if (startedOn <= dropBefore) {
        pendingStartMs.delete(id);
      }
    }

    if (pendingStartMs.size === 0) {
      return;
    }

    inFlight = true;
    try {
      const ids = Array.from(pendingStartMs.keys()).join(',');
      const response = await fetch(`${import.meta.env.VITE_API_SERVER}/api/track/metadata.pbf?ids=${ids}`, {
        signal: AbortSignal.timeout(10_000),
      });
      // The server returns 204 (No Content) while post-processing is still running.
      if (response.status === 200) {
        const buffer = await response.arrayBuffer();
        const { metaTrackGroupsBin } = protos.MetaTracks.fromBinary(new Uint8Array(buffer));
        const metaGroups = metaTrackGroupsBin.map((bin) => protos.MetaTrackGroup.fromBinary(bin));
        for (const group of metaGroups) {
          pendingStartMs.delete(group.id);
        }
        if (metaGroups.length > 0) {
          dispatch(applyServerMetadata(metaGroups));
        }
      }
    } catch {
      // Retry on the next polling interval.
    } finally {
      inFlight = false;
      schedulePoll(dispatch);
    }
  };

  startListening({
    actionCreator: fetchTrack.fulfilled,
    effect: (action, listenerApi) => {
      const now = Date.now();
      for (const track of action.payload) {
        if (!track.isPostProcessed) {
          const groupId = extractGroupId(track.id);
          if (!pendingStartMs.has(groupId)) {
            pendingStartMs.set(groupId, now);
          }
        }
      }
      schedulePoll(listenerApi.dispatch);
    },
  });

  startListening({
    actionCreator: removeTracksByGroupIds,
    effect: (action) => {
      for (const groupId of action.payload) {
        pendingStartMs.delete(groupId);
      }
      if (pendingStartMs.size === 0 && timer != null) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  });
}
