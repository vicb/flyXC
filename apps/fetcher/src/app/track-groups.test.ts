import * as zlib from 'node:zlib';

import { Keys, LiveTrackDurationSec, protos, trackerIdByName } from '@flyxc/common';
import { describe, expect, it, vi } from 'vitest';

import {
  createLiveTrackGroups,
  H12_IDLE_PRUNE_INTERVAL_SEC,
  H12_MIN_WRITE_INTERVAL_SEC,
  hashProto,
  HISTORICAL_WRITE_INTERVAL_SEC,
  LiveTrackPublisher,
  maybePushTrack,
  protoToBuffer,
} from './track-groups';

describe('protoToBuffer', () => {
  it('should create a zero-copy Buffer view over the Uint8Array', () => {
    const bytes = new Uint8Array([10, 20, 30, 40, 50]);
    const buf = protoToBuffer(bytes);

    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.buffer).toBe(bytes.buffer);
    expect(buf.byteOffset).toBe(bytes.byteOffset);
    expect(buf.byteLength).toBe(bytes.byteLength);
    expect(Array.from(buf)).toEqual([10, 20, 30, 40, 50]);

    // Modifying bytes is directly reflected in buf (zero-copy view sharing memory)
    bytes[0] = 99;
    expect(buf[0]).toBe(99);
  });

  it('should handle sliced Uint8Array with byteOffset correctly', () => {
    const underlying = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const sliced = underlying.subarray(2, 6); // [3, 4, 5, 6], offset=2, length=4
    const buf = protoToBuffer(sliced);

    expect(buf.buffer).toBe(underlying.buffer);
    expect(buf.byteOffset).toBe(2);
    expect(buf.byteLength).toBe(4);
    expect(Array.from(buf)).toEqual([3, 4, 5, 6]);
  });
});

describe('maybePushTrack', () => {
  const nowSec = 1700000000;

  it('should return empty track immediately and not push when input track is empty', () => {
    const dst = protos.LiveDifferentialTrackGroup.create();
    const emptyTrack = protos.LiveTrack.create();

    const res = maybePushTrack(dst, emptyTrack, LiveTrackDurationSec.H24, 1, 'pilot', nowSec);

    expect(res.timeSec).toEqual([]);
    expect(dst.tracks).toHaveLength(0);
  });

  it('should return empty track and not push when all points are older than historySec', () => {
    const dst = protos.LiveDifferentialTrackGroup.create();
    const oldTrack: protos.LiveTrack = {
      timeSec: [nowSec - 25 * 3600, nowSec - 24 * 3600 - 10],
      lat: [45, 45.1],
      lon: [6, 6.1],
      alt: [1000, 1100],
      gndAlt: [500, 600],
      flags: [0, 0],
      extra: {},
    };

    const res = maybePushTrack(dst, oldTrack, LiveTrackDurationSec.H24, 1, 'pilot', nowSec);

    expect(res.timeSec).toEqual([]);
    expect(dst.tracks).toHaveLength(0);
  });

  it('should prune points and push differential track when points fall within historySec', () => {
    const dst = protos.LiveDifferentialTrackGroup.create();
    const mixedTrack: protos.LiveTrack = {
      timeSec: [nowSec - 25 * 3600, nowSec - 100],
      lat: [45, 45.1],
      lon: [6, 6.1],
      alt: [1000, 1100],
      gndAlt: [500, 600],
      flags: [0, 0],
      extra: {},
    };

    const res = maybePushTrack(dst, mixedTrack, LiveTrackDurationSec.H24, 42, 'John', nowSec);

    expect(res.timeSec).toEqual([nowSec - 100]);
    expect(dst.tracks).toHaveLength(1);
    expect(dst.tracks[0].id).toBe(42);
    expect(dst.tracks[0].name).toBe('John');
  });

  it('should handle string IDs (UFOs) properly', () => {
    const dst = protos.LiveDifferentialTrackGroup.create();
    const track: protos.LiveTrack = {
      timeSec: [nowSec - 50],
      lat: [45],
      lon: [6],
      alt: [1000],
      gndAlt: [500],
      flags: [0],
      extra: {},
    };

    maybePushTrack(dst, track, LiveTrackDurationSec.H24, 'aviant-drone1', undefined, nowSec);

    expect(dst.tracks).toHaveLength(1);
    expect(dst.tracks[0].idStr).toBe('aviant-drone1');
  });
});

describe('createLiveTrackGroups', () => {
  const nowSec = 1700000000;

  it('should properly cascade and short-circuit track generation based on point ages', () => {
    const createTrack = (offsetSec: number, extraDevice = trackerIdByName.inreach): protos.LiveTrack => ({
      timeSec: [nowSec - offsetSec],
      lat: [45],
      lon: [6],
      alt: [1000],
      gndAlt: [500],
      flags: [extraDevice],
      extra: {},
    });

    const state = protos.FetcherState.create({
      pilots: {
        // Pilot 1: flew 30 hours ago (should ONLY be in bucketH48)
        1: {
          name: 'Pilot 30h',
          share: false,
          track: createTrack(30 * 3600),
        },
        // Pilot 2: flew 15 hours ago (should ONLY be in bucketH24)
        2: {
          name: 'Pilot 15h',
          share: false,
          track: createTrack(15 * 3600),
        },
        // Pilot 3: flew 1 hour ago (should be in H12, but NOT in bucketH24/H48/M20/M5)
        3: {
          name: 'Pilot 1h',
          share: false,
          track: createTrack(3600),
        },
        // Pilot 4: flew 10 minutes ago (should be in H12, M20, but NOT M5)
        4: {
          name: 'Pilot 10m',
          share: false,
          track: createTrack(10 * 60),
        },
        // Pilot 5: flew 1 minute ago (should be in H12, M20, M5, partnersM30)
        5: {
          name: 'Pilot 1m',
          share: true,
          track: createTrack(60),
        },
        // Pilot 6: empty track (should be in NO groups)
        6: {
          name: 'Pilot Empty',
          share: false,
          track: protos.LiveTrack.create(),
        },
        // Pilot 7: flew 45 minutes ago with share=true (in H12, but NOT in partnersM30 because > 30m)
        7: {
          name: 'Pilot 45m',
          share: true,
          track: createTrack(45 * 60),
        },
        // Pilot 8: flew 11h30m ago (in H12 AND in bucketH24 due to 2h overlap)
        8: {
          name: 'Pilot 11h30m',
          share: false,
          track: createTrack(11.5 * 3600),
        },
        // Pilot 9: flew 23h30m ago (in bucketH24 AND in bucketH48 due to 2h overlap)
        9: {
          name: 'Pilot 23h30m',
          share: false,
          track: createTrack(23.5 * 3600),
        },
      },
      ufoFleets: {
        aviant: {
          ufos: {
            // UFO 1: active 2 minutes ago (in H12, M20, M5; never in H24/H48)
            drone1: createTrack(120),
            // UFO 2: active 18 hours ago (retained 1h by UfoH1, so ignored in all buckets)
            drone2: createTrack(18 * 3600),
          },
        },
      },
    });

    const groups = createLiveTrackGroups(state, nowSec);

    // bucketH48 [22h..48h] should contain: Pilots 1 (30h), 9 (23.5h)
    const h48Ids = groups.bucketH48.tracks.map((t) => t.id ?? t.idStr);
    expect(h48Ids).toEqual([1, 9]);

    // bucketH24 [10h..24h] should contain: Pilots 2 (15h), 8 (11.5h), 9 (23.5h)
    const h24Ids = groups.bucketH24.tracks.map((t) => t.id ?? t.idStr);
    expect(h24Ids).toEqual([2, 8, 9]);

    // fullH12 [0..12h] should contain: Pilots 3, 4, 5, 7, 8 and aviant-drone1
    const h12Ids = groups.fullH12.tracks.map((t) => t.id ?? t.idStr);
    expect(h12Ids).toEqual([3, 4, 5, 7, 8, 'aviant-drone1']);

    // Long incremental (20m) should contain: Pilots 4, 5 and aviant-drone1
    const longIds = groups.incM20.tracks.map((t) => t.id ?? t.idStr);
    expect(longIds).toEqual([4, 5, 'aviant-drone1']);

    // Short incremental (5m) should contain: Pilot 5 and aviant-drone1
    const shortIds = groups.incM5.tracks.map((t) => t.id ?? t.idStr);
    expect(shortIds).toEqual([5, 'aviant-drone1']);

    // Partners (30m, share=true only): Pilot 5 only
    const partnerIds = groups.partnersM30.tracks.map((t) => t.id ?? t.idStr);
    expect(partnerIds).toEqual([5]);

    // Full-window counts include recent pilots/UFOs too (not just the 10-24h / 22-48h slices)
    // H24: Pilots 2, 3, 4, 5, 7, 8, 9 + aviant-drone1 + aviant-drone2 (18h fix) = 9
    // H48: H24 (9) + Pilot 1 (30h) = 10
    expect(groups.numTracksH24).toBe(9);
    expect(groups.numTracksH48).toBe(10);
  });
});

describe('hashProto', () => {
  it('computes a deterministic hash that changes on content or length changes', () => {
    const a = Buffer.from('hello');
    const b = Buffer.from('hello');
    const c = Buffer.from('hell0');
    const d = Buffer.from('hello!');

    expect(hashProto(a)).toBe(hashProto(b));
    expect(hashProto(a)).not.toBe(hashProto(c));
    expect(hashProto(a)).not.toBe(hashProto(d));
  });
});

describe('LiveTrackPublisher', () => {
  function createMockPipeline() {
    const setCalls: Array<[string, any]> = [];
    const hSetCalls: Array<[string, string, string]> = [];
    const pipeline: any = {
      set: vi.fn((k: string, v: any) => {
        setCalls.push([k, v]);
        return pipeline;
      }),
      hSet: vi.fn((k: string, f: string, v: string) => {
        hSetCalls.push([k, f, v]);
        return pipeline;
      }),
    };
    return { pipeline, setCalls, hSetCalls };
  }

  const baseNowSec = 1_700_000_000;

  function createState(offsetSec: number): protos.FetcherState {
    return protos.FetcherState.create({
      pilots: {
        1: {
          name: 'Pilot 1',
          share: true,
          track: {
            timeSec: [baseNowSec - offsetSec],
            lat: [45],
            lon: [6],
            alt: [1000],
            gndAlt: [500],
            flags: [trackerIdByName.inreach],
            extra: {},
          },
        },
      },
    });
  }

  it('writes all 6 blobs as Brotli + f:live:hashes on first tick and skips unchanged idle ticks', () => {
    const publisher = new LiveTrackPublisher();
    const state = createState(60);

    // Tick 1: first write -> all 6 blobs + hashes + track counts
    const m1 = createMockPipeline();
    const commit1 = publisher.publish(m1.pipeline, state, baseNowSec, false);
    expect(m1.hSetCalls.map(([, field]) => field)).toEqual([
      Keys.fetcherIncrementalProtoM5,
      Keys.fetcherIncrementalProtoM20,
      Keys.fetcherPartnersProtoM30,
      Keys.fetcherFullProtoH12,
      Keys.fetcherBucketProtoH24,
      Keys.fetcherBucketProtoH48,
    ]);
    for (const [, , val] of m1.hSetCalls) {
      expect(val.startsWith('br:')).toBe(true);
    }
    const h12Set = m1.setCalls.find(([k]) => k === Keys.fetcherFullProtoH12);
    expect(Buffer.isBuffer(h12Set?.[1])).toBe(true);
    expect(() => zlib.brotliDecompressSync(h12Set![1])).not.toThrow();
    expect(m1.setCalls).toContainEqual([Keys.fetcherFullNumTracksH12, 1]);
    commit1();

    // Tick 2: idle tick 60s later -> no blobs written (only M20 count updated)
    const m2 = createMockPipeline();
    publisher.publish(m2.pipeline, state, baseNowSec + 60, false)();
    expect(m2.hSetCalls).toHaveLength(0);
    expect(m2.setCalls).toEqual([[Keys.fetcherIncrementalNumTracksM20, 1]]);
  });

  it('throttles H12 to 5m with new fixes (30m when idle) and H24/H48 to 60m', () => {
    const publisher = new LiveTrackPublisher();
    const state = createState(100);

    // Initial write at t=0
    const m0 = createMockPipeline();
    publisher.publish(m0.pipeline, state, baseNowSec, true)();

    // Add a new fix at t=120s (< 5m): M5/M20/partners update, H12 does NOT yet
    state.pilots[1].track.timeSec.push(baseNowSec + 120);
    state.pilots[1].track.lat.push(45.1);
    state.pilots[1].track.lon.push(6.1);
    state.pilots[1].track.alt.push(1100);
    state.pilots[1].track.gndAlt.push(500);
    state.pilots[1].track.flags.push(trackerIdByName.inreach);

    const m1 = createMockPipeline();
    publisher.publish(m1.pipeline, state, baseNowSec + 120, true)();
    expect(m1.hSetCalls.map(([, f]) => f)).not.toContain(Keys.fetcherFullProtoH12);

    // At t=5m (even with hasNewFixes=false on this tick), pending H12 flushes
    const m2 = createMockPipeline();
    publisher.publish(m2.pipeline, state, baseNowSec + H12_MIN_WRITE_INTERVAL_SEC, false)();
    expect(m2.hSetCalls.map(([, f]) => f)).toContain(Keys.fetcherFullProtoH12);
    expect(m2.hSetCalls.map(([, f]) => f)).not.toContain(Keys.fetcherBucketProtoH24);

    // At t=30m with no new fixes, aged-out point is pruned; hash matches previous H12 -> no redundant write
    state.pilots[1].track.timeSec.unshift(baseNowSec + H12_IDLE_PRUNE_INTERVAL_SEC - 12 * 3600 - 10);
    state.pilots[1].track.lat.unshift(44.9);
    state.pilots[1].track.lon.unshift(5.9);
    state.pilots[1].track.alt.unshift(900);
    state.pilots[1].track.gndAlt.unshift(500);
    state.pilots[1].track.flags.unshift(trackerIdByName.inreach);

    const m3 = createMockPipeline();
    publisher.publish(m3.pipeline, state, baseNowSec + H12_IDLE_PRUNE_INTERVAL_SEC, false)();
    expect(m3.hSetCalls.map(([, f]) => f)).not.toContain(Keys.fetcherFullProtoH12);

    // At t=60m, historical buckets are evaluated and written when changed
    state.pilots[1].track.timeSec.unshift(baseNowSec + HISTORICAL_WRITE_INTERVAL_SEC - 15 * 3600);
    state.pilots[1].track.lat.unshift(44.8);
    state.pilots[1].track.lon.unshift(5.8);
    state.pilots[1].track.alt.unshift(800);
    state.pilots[1].track.gndAlt.unshift(500);
    state.pilots[1].track.flags.unshift(trackerIdByName.inreach);

    const m4 = createMockPipeline();
    publisher.publish(m4.pipeline, state, baseNowSec + HISTORICAL_WRITE_INTERVAL_SEC, false)();
    expect(m4.hSetCalls.map(([, f]) => f)).toContain(Keys.fetcherBucketProtoH24);
  });

  it('does not advance state when commit() is not called', () => {
    const publisher = new LiveTrackPublisher();
    const state = createState(60);

    // First call without committing (simulating Redis pipeline failure)
    const m1 = createMockPipeline();
    publisher.publish(m1.pipeline, state, baseNowSec, true);

    // Next call retries all 6 blobs
    const m2 = createMockPipeline();
    const commit2 = publisher.publish(m2.pipeline, state, baseNowSec + 60, false);
    expect(m2.hSetCalls).toHaveLength(6);
    commit2();

    // Subsequent idle tick skips all 6 blobs
    const m3 = createMockPipeline();
    publisher.publish(m3.pipeline, state, baseNowSec + 120, false)();
    expect(m3.hSetCalls).toHaveLength(0);
  });

  it('retains pending H12 updates if a non-H12 pipeline execution fails', () => {
    const publisher = new LiveTrackPublisher();
    const state = createState(100);

    // Initial committed write at t=0
    const m0 = createMockPipeline();
    publisher.publish(m0.pipeline, state, baseNowSec, true)();

    // New fix arrives at t=120s (< 5m), but commit() is NOT called (pipeline fails)
    state.pilots[1].track.timeSec.push(baseNowSec + 120);
    state.pilots[1].track.lat.push(45.1);
    state.pilots[1].track.lon.push(6.1);
    state.pilots[1].track.alt.push(1100);
    state.pilots[1].track.gndAlt.push(500);
    state.pilots[1].track.flags.push(trackerIdByName.inreach);

    const m1 = createMockPipeline();
    publisher.publish(m1.pipeline, state, baseNowSec + 120, true);

    // At t=5m with hasNewFixes=false, H12 still flushes because hasPendingH12Updates was latched
    const m2 = createMockPipeline();
    publisher.publish(m2.pipeline, state, baseNowSec + H12_MIN_WRITE_INTERVAL_SEC, false)();
    expect(m2.hSetCalls.map(([, f]) => f)).toContain(Keys.fetcherFullProtoH12);
  });

  it('republishes H12 and historical buckets on the next tick after invalidate()', () => {
    const publisher = new LiveTrackPublisher();
    const state = createState(100);

    // Initial write at t=0
    const m0 = createMockPipeline();
    publisher.publish(m0.pipeline, state, baseNowSec, true)();

    // Simulate pilot removal via datastore sync 60s later
    delete state.pilots[1];
    publisher.invalidate();

    const m1 = createMockPipeline();
    publisher.publish(m1.pipeline, state, baseNowSec + 60, false)();
    expect(m1.hSetCalls.map(([, f]) => f)).toContain(Keys.fetcherFullProtoH12);
    expect(m1.setCalls).toContainEqual([Keys.fetcherFullNumTracksH24, 0]);
    expect(m1.setCalls).toContainEqual([Keys.fetcherFullNumTracksH48, 0]);
  });

  it('preserves invalidate() called between publish() and commit()', () => {
    const publisher = new LiveTrackPublisher();
    const state = createState(100);

    // Prepare H12 + historical snapshot at t=0, then invalidate before commit() runs
    const m0 = createMockPipeline();
    const commit0 = publisher.publish(m0.pipeline, state, baseNowSec, true);
    delete state.pilots[1];
    publisher.invalidate();
    commit0();

    // Next tick 60s later must still republish H12 and historical counts
    const m1 = createMockPipeline();
    publisher.publish(m1.pipeline, state, baseNowSec + 60, false)();
    expect(m1.hSetCalls.map(([, f]) => f)).toContain(Keys.fetcherFullProtoH12);
    expect(m1.setCalls).toContainEqual([Keys.fetcherFullNumTracksH24, 0]);
    expect(m1.setCalls).toContainEqual([Keys.fetcherFullNumTracksH48, 0]);
  });
});
