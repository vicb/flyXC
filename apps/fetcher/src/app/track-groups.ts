import * as zlib from 'node:zlib';

import {
  differentialEncodeLiveTrack,
  Keys,
  LiveTrackBucket,
  LiveTrackBucketWindowSec,
  LiveTrackDurationSec,
  protos,
  sliceLiveTrackByTime,
} from '@flyxc/common';
import type { RedisClientMultiCmd } from '@flyxc/common-node';

/** Minimum interval between `H12` Redis writes when new fixes have arrived. */
export const H12_MIN_WRITE_INTERVAL_SEC = 5 * 60;
/** Maximum interval before `H12` is re-evaluated for idle tail pruning. */
export const H12_IDLE_PRUNE_INTERVAL_SEC = 30 * 60;
/** Interval between `H24` and `H48` historical bucket writes. */
export const HISTORICAL_WRITE_INTERVAL_SEC = 60 * 60;
/** Brotli compression quality (fast enough for e2-micro while beating gzip). */
export const BROTLI_QUALITY = 4;
const BROTLI_OPTIONS = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } };

/**
 * Live-track protobuf groups categorized by their retention windows,
 * plus full-window 24h and 48h active track counts.
 */
export interface LiveTrackGroups {
  incM5: protos.LiveDifferentialTrackGroup;
  incM20: protos.LiveDifferentialTrackGroup;
  partnersM30: protos.LiveDifferentialTrackGroup;
  fullH12: protos.LiveDifferentialTrackGroup;
  bucketH24: protos.LiveDifferentialTrackGroup;
  bucketH48: protos.LiveDifferentialTrackGroup;
  /** Number of pilots and UFOs with fixes in the last 24 hours. */
  numTracksH24: number;
  /** Number of pilots and UFOs with fixes in the last 48 hours. */
  numTracksH48: number;
}

export interface LiveTrackGroupOptions {
  includeH12?: boolean;
  includeHistorical?: boolean;
}

/**
 * Converts a serialized protobuf `Uint8Array` payload into a zero-copy Node.js `Buffer` view.
 */
export function protoToBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Computes a compact content hash (`<length>-<crc32>`) for an uncompressed protobuf payload.
 */
export function hashProto(raw: Buffer): string {
  return `${raw.byteLength.toString(36)}-${zlib.crc32(raw).toString(36)}`;
}

/**
 * Conditionally adds a live track to `dstTracks` after keeping only fixes within `[nowSec - maxAgeSec, nowSec - minAgeSec]`.
 */
export function maybePushTrack(
  dstTracks: protos.LiveDifferentialTrackGroup,
  srcTrack: protos.LiveTrack,
  maxAgeSec: number,
  id: number | string,
  name?: string,
  nowSec = Math.round(Date.now() / 1000),
  minAgeSec = 0,
): protos.LiveTrack {
  if (srcTrack.timeSec.length === 0) {
    return srcTrack;
  }
  const fromSec = nowSec - maxAgeSec;
  const toSec = minAgeSec > 0 ? nowSec - minAgeSec : undefined;
  const sliced = sliceLiveTrackByTime(srcTrack, fromSec, toSec);
  if (sliced.timeSec.length > 0) {
    dstTracks.tracks.push(differentialEncodeLiveTrack(sliced, id, name));
  }
  return sliced;
}

/**
 * Cascades a track through `fullH12 -> partnersM30 -> incM20 -> incM5` for both pilots and UFOs.
 */
function pushRecentTrack(
  trackGroups: LiveTrackGroups,
  track: protos.LiveTrack,
  id: number | string,
  name: string | undefined,
  share: boolean,
  nowSec: number,
  includeH12: boolean,
): void {
  const maxRecentAgeSec = includeH12
    ? LiveTrackDurationSec.H12
    : share
      ? LiveTrackDurationSec.PartnersM30
      : LiveTrackDurationSec.M20;
  if (track.timeSec[track.timeSec.length - 1] < nowSec - maxRecentAgeSec) {
    return;
  }

  let baseTrack = track;
  if (includeH12) {
    baseTrack = sliceLiveTrackByTime(track, nowSec - LiveTrackDurationSec.H12);
    if (baseTrack.timeSec.length > 0) {
      trackGroups.fullH12.tracks.push(differentialEncodeLiveTrack(baseTrack, id, name));
    }
  }
  if (share) {
    baseTrack = maybePushTrack(trackGroups.partnersM30, baseTrack, LiveTrackDurationSec.PartnersM30, id, name, nowSec);
  }
  const incM20 = maybePushTrack(trackGroups.incM20, baseTrack, LiveTrackDurationSec.M20, id, name, nowSec);
  maybePushTrack(trackGroups.incM5, incM20, LiveTrackDurationSec.M5, id, name, nowSec);
}

/**
 * Creates differential live-track groups for pilots and UFOs.
 *
 * `bucketH24` (`10-24h`) and `bucketH48` (`22-48h`) are disjoint historical slices
 * with a 2h overlap so no points are lost between 60-minute refreshes and cache TTLs.
 */
export function createLiveTrackGroups(
  state: protos.FetcherState,
  nowSec = Math.round(Date.now() / 1000),
  { includeH12 = true, includeHistorical = true }: LiveTrackGroupOptions = {},
): LiveTrackGroups {
  const trackGroups: LiveTrackGroups = {
    incM5: protos.LiveDifferentialTrackGroup.create(),
    incM20: protos.LiveDifferentialTrackGroup.create(),
    partnersM30: protos.LiveDifferentialTrackGroup.create(),
    fullH12: protos.LiveDifferentialTrackGroup.create(),
    bucketH24: protos.LiveDifferentialTrackGroup.create(),
    bucketH48: protos.LiveDifferentialTrackGroup.create(),
    numTracksH24: 0,
    numTracksH48: 0,
  };

  const h24Window = LiveTrackBucketWindowSec[LiveTrackBucket.H24];
  const h48Window = LiveTrackBucketWindowSec[LiveTrackBucket.H48];
  const minH24Sec = nowSec - LiveTrackDurationSec.H24;
  const minH48Sec = nowSec - LiveTrackDurationSec.H48;

  // Pilots use numerical IDs.
  for (const pilotId in state.pilots) {
    const pilot = state.pilots[pilotId];
    const len = pilot.track.timeSec.length;
    if (len === 0) {
      continue;
    }
    const lastFixSec = pilot.track.timeSec[len - 1];
    if (lastFixSec >= minH48Sec) {
      trackGroups.numTracksH48++;
    }
    if (lastFixSec >= minH24Sec) {
      trackGroups.numTracksH24++;
    }
    const id = Number(pilotId);
    const name = pilot.name || 'unknown';

    if (includeHistorical) {
      maybePushTrack(trackGroups.bucketH48, pilot.track, h48Window.maxAgeSec, id, name, nowSec, h48Window.minAgeSec);
      maybePushTrack(trackGroups.bucketH24, pilot.track, h24Window.maxAgeSec, id, name, nowSec, h24Window.minAgeSec);
    }
    pushRecentTrack(trackGroups, pilot.track, id, name, pilot.share, nowSec, includeH12);
  }

  // UFOs use string IDs and are retained for 1h via UfoH1 (never in H24/H48).
  for (const fleetName in state.ufoFleets) {
    const ufos = state.ufoFleets[fleetName]?.ufos;
    if (!ufos) {
      continue;
    }
    for (const ufoId in ufos) {
      const track = ufos[ufoId];
      const len = track.timeSec.length;
      if (len > 0) {
        const lastFixSec = track.timeSec[len - 1];
        if (lastFixSec >= minH48Sec) {
          trackGroups.numTracksH48++;
        }
        if (lastFixSec >= minH24Sec) {
          trackGroups.numTracksH24++;
        }
        pushRecentTrack(trackGroups, track, `${fleetName}-${ufoId}`, undefined, false, nowSec, includeH12);
      }
    }
  }

  return trackGroups;
}

/**
 * Publishes live-track blobs to Redis with throttling, content-hash dirty checks, and Brotli compression.
 */
export class LiveTrackPublisher {
  private lastHashByKey = new Map<string, string>();
  private lastH12WriteSec = 0;
  private lastHistoricalWriteSec = 0;
  private hasPendingH12Updates = false;
  private generation = 0;

  /** Clears cached content hashes so the next tick reconciles Redis with local state. */
  clearHashes(): void {
    this.lastHashByKey.clear();
  }

  /** Resets write-throttle timers so the next tick republishes any changed H12 and historical buckets. */
  invalidate(): void {
    this.generation++;
    this.lastH12WriteSec = 0;
    this.lastHistoricalWriteSec = 0;
  }

  /**
   * Queues changed live-track blobs and track counts into `pipeline`.
   * Returns a `commit()` callback that must be called after `pipeline.execTyped()` succeeds.
   */
  publish(pipeline: RedisClientMultiCmd, state: protos.FetcherState, nowSec: number, hasNewFixes: boolean): () => void {
    const publishGen = this.generation;
    // Latch before pipeline execution so a failed exec() does not drop pending H12 updates.
    if (hasNewFixes) {
      this.hasPendingH12Updates = true;
    }
    const h12ElapsedSec = nowSec - this.lastH12WriteSec;
    const shouldWriteH12 =
      this.lastH12WriteSec === 0 ||
      (this.hasPendingH12Updates && h12ElapsedSec >= H12_MIN_WRITE_INTERVAL_SEC) ||
      h12ElapsedSec >= H12_IDLE_PRUNE_INTERVAL_SEC;

    const shouldWriteHistorical =
      this.lastHistoricalWriteSec === 0 || nowSec - this.lastHistoricalWriteSec >= HISTORICAL_WRITE_INTERVAL_SEC;

    const groups = createLiveTrackGroups(state, nowSec, {
      includeH12: shouldWriteH12,
      includeHistorical: shouldWriteHistorical,
    });

    const entries: Array<[Keys, protos.LiveDifferentialTrackGroup, Keys?]> = [
      [Keys.fetcherIncrementalProtoM5, groups.incM5],
      [Keys.fetcherIncrementalProtoM20, groups.incM20, Keys.fetcherIncrementalNumTracksM20],
      [Keys.fetcherPartnersProtoM30, groups.partnersM30],
    ];
    if (shouldWriteH12) {
      entries.push([Keys.fetcherFullProtoH12, groups.fullH12, Keys.fetcherFullNumTracksH12]);
    }
    if (shouldWriteHistorical) {
      entries.push([Keys.fetcherBucketProtoH24, groups.bucketH24], [Keys.fetcherBucketProtoH48, groups.bucketH48]);
    }

    const nextHashes = new Map<string, string>();

    for (const [key, group, countKey] of entries) {
      const raw = protoToBuffer(protos.LiveDifferentialTrackGroup.toBinary(group));
      const hash = hashProto(raw);
      if (this.lastHashByKey.get(key) !== hash) {
        const compressed = zlib.brotliCompressSync(raw, BROTLI_OPTIONS);
        pipeline.set(key, compressed).hSet(Keys.fetcherLiveHashes, key, `br:${hash}`);
        nextHashes.set(key, hash);
      }
      if (countKey) {
        pipeline.set(countKey, group.tracks.length);
      }
    }

    if (shouldWriteH12 || shouldWriteHistorical) {
      pipeline
        .set(Keys.fetcherFullNumTracksH24, groups.numTracksH24)
        .set(Keys.fetcherFullNumTracksH48, groups.numTracksH48);
    }

    return () => {
      for (const [key, hash] of nextHashes) {
        this.lastHashByKey.set(key, hash);
      }
      // Preserve any invalidate() called between publish() and commit().
      if (this.generation === publishGen) {
        if (shouldWriteH12) {
          this.lastH12WriteSec = nowSec;
          this.hasPendingH12Updates = false;
        }
        if (shouldWriteHistorical) {
          this.lastHistoricalWriteSec = nowSec;
        }
      }
    };
  }
}
