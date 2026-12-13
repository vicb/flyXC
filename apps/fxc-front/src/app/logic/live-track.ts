import type { protos } from '@flyxc/common';
import {
  CLIENT_CONFIDENCE_RATIO,
  CLIENT_MIN_CONFIDENT_FIXES,
  differentialDecodeLiveTrack,
  filterLiveTrackOutliers,
  getLiveTrackId,
  LiveTrackBucket,
  LiveTrackDurationSec,
  LiveTrackPointIntervalSec,
  mergeLiveTracks,
  simplifyLiveTrack,
} from '@flyxc/common';

/**
 * Merges incoming differential live track groups into `tracksById` (mutating `tracksById` in place).
 *
 * Groups are merged in order (oldest bucket first so that newer fixes overlay older ones).
 * New pilots are added as decoded. Existing pilots are merged with their delta.
 * Once all the groups have been merged, each merged pilot is post-processed once (i.e. once per pilot for a
 * multi-bucket full load rather than after each merge):
 * - outliers are re-filtered when a merged delta carried a new `lastOutlierFixSec` (server-side prune),
 * - recent fixes are simplified.
 * A full refresh is an update of an empty map.
 *
 * The arrays of tracks already stored in `tracksById` are never mutated in place: updated pilots are replaced by
 * new objects (in-place filtering/simplification only applies to freshly merged tracks). This allows consumers
 * to share these arrays zero-copy (see `liveProtoToTrack`) and to detect changes by object identity.
 *
 * @param tracksById - Current protobuf `LiveTrack` map indexed by track ID (updated in place).
 * @param groups - Differential track groups received from the server, ordered oldest-to-newest.
 * @returns `tracksById` for convenient chaining.
 */
export function updateLiveTracks(
  tracksById: { [id: string]: protos.LiveTrack },
  groups: protos.LiveDifferentialTrackGroup[],
): { [id: string]: protos.LiveTrack } {
  // IDs of the pilots whose track is a freshly merged object (safe to filter and simplify in place).
  const mergedIds = new Set<string>();
  // IDs of the merged pilots for which the server signaled a new outlier prune.
  const outlierIds = new Set<string>();

  for (const updates of groups) {
    for (const diffTrack of updates.tracks) {
      const id = getLiveTrackId(diffTrack);
      const update = differentialDecodeLiveTrack(diffTrack);
      const existing = tracksById[id];
      if (!existing) {
        tracksById[id] = update;
        continue;
      }

      if (update.lastOutlierFixSec != null && update.lastOutlierFixSec !== existing.lastOutlierFixSec) {
        outlierIds.add(id);
      }
      // The merged track carries the latest server marker (the one from `update` when set).
      tracksById[id] = mergeLiveTracks(existing, update);
      mergedIds.add(id);
    }
  }

  for (const id of mergedIds) {
    let track = tracksById[id];
    if (outlierIds.has(id)) {
      // Server signaled an outlier prune: cached fixes may include outliers that the server has since dropped.
      // Re-filter with lower client thresholds (simplified deltas have fewer points) and restore the server marker
      // (the client filter may move it) so that subsequent incremental ticks skip filtering.
      // Filtering only the active session (see `filterLiveTrackOutliers`) once all the groups are merged is enough:
      // the fetcher only prunes the active session as fixes arrive, and the buckets are rewritten more often than
      // the session gap (H12 at least every 30 min vs a 1 h gap, H24/H48 only hold fixes older than 10 h), so the
      // earlier sessions they contain are already filtered.
      const serverOutlierFixSec = track.lastOutlierFixSec;
      track = filterLiveTrackOutliers(track, {
        minConfidentFixes: CLIENT_MIN_CONFIDENT_FIXES,
        confidenceRatio: CLIENT_CONFIDENCE_RATIO,
      });
      track.lastOutlierFixSec = serverOutlierFixSec;
      tracksById[id] = track;
    }
    simplifyLiveTrack(track, LiveTrackPointIntervalSec.Recent);
  }

  return tracksById;
}

/**
 * Determines the appropriate buckets to fetch based on the age of the last fetch and the history duration.
 *
 * Full loads are ordered oldest-to-newest (plus `M20`) so newer buckets overlay older ones during merging
 * and initial page loads cover up to 20m of recent fixes even when `H12` is throttled to 5m.
 */
export function getFetchParameters(
  lastFetchAgeSec: number,
  historySec: number,
): { isIncremental: boolean; buckets: LiveTrackBucket[] } {
  if (lastFetchAgeSec <= LiveTrackDurationSec.M5) {
    return { isIncremental: true, buckets: [LiveTrackBucket.M5] };
  }
  if (lastFetchAgeSec <= LiveTrackDurationSec.M20) {
    return { isIncremental: true, buckets: [LiveTrackBucket.M20] };
  }
  const buckets: LiveTrackBucket[] = [];
  if (historySec > LiveTrackDurationSec.H24) {
    buckets.push(LiveTrackBucket.H48);
  }
  if (historySec > LiveTrackDurationSec.H12) {
    buckets.push(LiveTrackBucket.H24);
  }
  buckets.push(LiveTrackBucket.H12, LiveTrackBucket.M20);
  return { isIncremental: false, buckets };
}
