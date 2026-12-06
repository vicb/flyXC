/* eslint-disable @typescript-eslint/no-empty-function */
import * as zlib from 'node:zlib';

import { Keys, LiveTrackBucket, LiveTrackDurationSec, protos } from '@flyxc/common';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import {
  clearProtoCache,
  decompressProto,
  getCachedProto,
  getTrackerRouter,
  handlePartnerTokenRequest,
  LIVE_TRACK_CACHE_TTL_MS,
  parseHashEntry,
  resolveLiveTrackKey,
  sendProtobufResponse,
} from './live-track';

describe('live-track routes and helpers', () => {
  const rawData = Buffer.from('hello-live-track-data');
  const gzippedData = zlib.gzipSync(rawData);
  const brotliData = zlib.brotliCompressSync(rawData);

  describe('parseHashEntry', () => {
    it('should default to gzip with null hash when entry is null', () => {
      expect(parseHashEntry(null)).toEqual({ hash: null, encoding: 'gzip' });
    });

    it('should parse br: prefix', () => {
      expect(parseHashEntry('br:abc123')).toEqual({ hash: 'abc123', encoding: 'br' });
    });

    it('should parse unprefixed hashes as gzip', () => {
      expect(parseHashEntry('raw789')).toEqual({ hash: 'raw789', encoding: 'gzip' });
    });
  });

  describe('decompressProto', () => {
    it('should decompress gzipped buffers', () => {
      const result = decompressProto(gzippedData, 'gzip');
      expect(result).not.toBeNull();
      expect(result?.toString()).toBe('hello-live-track-data');
    });

    it('should decompress brotli buffers', () => {
      const result = decompressProto(brotliData, 'br');
      expect(result).not.toBeNull();
      expect(result?.toString()).toBe('hello-live-track-data');
    });

    it('should return null for null input', () => {
      expect(decompressProto(null)).toBeNull();
    });
  });

  describe('resolveLiveTrackKey', () => {
    it('should return ShortIncremental key when sec is M5', () => {
      expect(resolveLiveTrackKey(LiveTrackDurationSec.M5)).toBe(Keys.fetcherIncrementalProtoM5);
    });

    it('should return LongIncremental key when sec is M20', () => {
      expect(resolveLiveTrackKey(LiveTrackDurationSec.M20)).toBe(Keys.fetcherIncrementalProtoM20);
    });

    it('should resolve all buckets when bucket is specified', () => {
      expect(resolveLiveTrackKey(0, LiveTrackBucket.M5)).toBe(Keys.fetcherIncrementalProtoM5);
      expect(resolveLiveTrackKey(0, LiveTrackBucket.M20)).toBe(Keys.fetcherIncrementalProtoM20);
      expect(resolveLiveTrackKey(0, LiveTrackBucket.H12)).toBe(Keys.fetcherFullProtoH12);
      expect(resolveLiveTrackKey(0, LiveTrackBucket.H24)).toBe(Keys.fetcherBucketProtoH24);
      expect(resolveLiveTrackKey(0, LiveTrackBucket.H48)).toBe(Keys.fetcherBucketProtoH48);
    });

    it('should fall back legacy H24 and H48 to FullProtoH12', () => {
      expect(resolveLiveTrackKey(LiveTrackDurationSec.H24)).toBe(Keys.fetcherFullProtoH12);
      expect(resolveLiveTrackKey(LiveTrackDurationSec.H48)).toBe(Keys.fetcherFullProtoH12);
    });

    it('should ignore inherited Object.prototype property names in bucket', () => {
      expect(resolveLiveTrackKey(0, 'constructor')).toBe(Keys.fetcherFullProtoH12);
      expect(resolveLiveTrackKey(0, '__proto__')).toBe(Keys.fetcherFullProtoH12);
    });

    it('should default to FullProtoH12 for H12 or other values', () => {
      expect(resolveLiveTrackKey(LiveTrackDurationSec.H12)).toBe(Keys.fetcherFullProtoH12);
      expect(resolveLiveTrackKey(0)).toBe(Keys.fetcherFullProtoH12);
    });
  });

  describe('getCachedProto', () => {
    function createMockBufferRedis(execImpl: () => Promise<[Buffer | string | null, Buffer | null]>) {
      const execTyped = vi.fn(execImpl);
      const multiObj: any = {
        hGet: vi.fn(() => multiObj),
        get: vi.fn(() => multiObj),
        execTyped,
      };
      return {
        multi: vi.fn(() => multiObj),
        execTyped,
      } as any;
    }

    beforeEach(() => {
      clearProtoCache();
    });

    it('should fall back to normal GET (gzip) when f:live:hashes entry is null', async () => {
      const mockRedis = {
        hGet: vi.fn().mockResolvedValue(null),
      } as any;
      const mockBufferRedis = createMockBufferRedis(async () => [null, gzippedData]);

      const baseTimeMs = 1_000_000;

      // 1. Initial call (cache miss -> atomic multi())
      const res1 = await getCachedProto(mockRedis, mockBufferRedis, 'test:key', LIVE_TRACK_CACHE_TTL_MS, baseTimeMs);
      expect(res1).toEqual({ data: gzippedData, hash: null, encoding: 'gzip' });
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(1);
      expect(mockBufferRedis.execTyped).toHaveBeenCalledWith();

      // 2. Second call within TTL (cache hit)
      const res2 = await getCachedProto(
        mockRedis,
        mockBufferRedis,
        'test:key',
        LIVE_TRACK_CACHE_TTL_MS,
        baseTimeMs + 10_000,
      );
      expect(res2).toEqual({ data: gzippedData, hash: null, encoding: 'gzip' });
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(1);

      // 3. Third call after TTL expires (hGet is null -> re-fetches atomically)
      const res3 = await getCachedProto(
        mockRedis,
        mockBufferRedis,
        'test:key',
        LIVE_TRACK_CACHE_TTL_MS,
        baseTimeMs + LIVE_TRACK_CACHE_TTL_MS + 1000,
      );
      expect(res3).toEqual({ data: gzippedData, hash: null, encoding: 'gzip' });
      expect(mockRedis.hGet).toHaveBeenCalledTimes(1);
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(2);
    });

    it('should skip blob fetch when TTL expires and hash matches', async () => {
      const mockRedis = {
        hGet: vi.fn().mockResolvedValueOnce('br:hash1'),
      } as any;
      const mockBufferRedis = createMockBufferRedis(async () => [Buffer.from('br:hash1'), brotliData]);

      const baseTimeMs = 1_000_000;

      const res1 = await getCachedProto(mockRedis, mockBufferRedis, 'test:key', LIVE_TRACK_CACHE_TTL_MS, baseTimeMs);
      expect(res1).toEqual({ data: brotliData, hash: 'hash1', encoding: 'br' });
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(1);

      // TTL expired, hash unchanged -> should NOT call multi()
      const res2 = await getCachedProto(
        mockRedis,
        mockBufferRedis,
        'test:key',
        LIVE_TRACK_CACHE_TTL_MS,
        baseTimeMs + LIVE_TRACK_CACHE_TTL_MS + 1000,
      );
      expect(res2).toEqual({ data: brotliData, hash: 'hash1', encoding: 'br' });
      expect(mockRedis.hGet).toHaveBeenCalledTimes(1);
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(1);
    });

    it('should use the atomic multi() hash+payload snapshot when hash changes after TTL expires', async () => {
      const updatedBr = zlib.brotliCompressSync(Buffer.from('updated-data'));
      const mockRedis = {
        // Pre-check sees hash2, but another publication (hash3) lands before multi()
        hGet: vi.fn().mockResolvedValueOnce('br:hash2'),
      } as any;
      const mockBufferRedis = {
        multi: vi.fn(),
        execTyped: vi
          .fn()
          .mockResolvedValueOnce([Buffer.from('br:hash1'), brotliData])
          .mockResolvedValueOnce([Buffer.from('br:hash3'), updatedBr]),
      } as any;
      const multiObj: any = {
        hGet: vi.fn(() => multiObj),
        get: vi.fn(() => multiObj),
        execTyped: mockBufferRedis.execTyped,
      };
      mockBufferRedis.multi.mockReturnValue(multiObj);

      const baseTimeMs = 1_000_000;

      const res1 = await getCachedProto(mockRedis, mockBufferRedis, 'test:key', LIVE_TRACK_CACHE_TTL_MS, baseTimeMs);
      expect(res1.hash).toBe('hash1');

      const res2 = await getCachedProto(
        mockRedis,
        mockBufferRedis,
        'test:key',
        LIVE_TRACK_CACHE_TTL_MS,
        baseTimeMs + LIVE_TRACK_CACHE_TTL_MS + 1000,
      );
      expect(res2).toEqual({ data: updatedBr, hash: 'hash3', encoding: 'br' });
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(2);
    });

    it('should clear cache on clearProtoCache()', async () => {
      const mockRedis = {
        hGet: vi.fn().mockResolvedValue(null),
      } as any;
      const mockBufferRedis = createMockBufferRedis(async () => [null, rawData]);

      await getCachedProto(mockRedis, mockBufferRedis, 'test:key');
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(1);

      clearProtoCache();

      await getCachedProto(mockRedis, mockBufferRedis, 'test:key');
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(2);
    });

    it('should deduplicate concurrent in-flight requests for the same key', async () => {
      let resolveRedis: (val: [Buffer | null, Buffer]) => void;
      const delayedPromise = new Promise<[Buffer | null, Buffer]>((resolve) => {
        resolveRedis = resolve;
      });

      const mockRedis = {} as any;
      const mockBufferRedis = createMockBufferRedis(() => delayedPromise);

      const req1 = getCachedProto(mockRedis, mockBufferRedis, 'concurrent:key');
      const req2 = getCachedProto(mockRedis, mockBufferRedis, 'concurrent:key');
      const req3 = getCachedProto(mockRedis, mockBufferRedis, 'concurrent:key');

      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(1);

      resolveRedis!([null, gzippedData]);

      const [res1, res2, res3] = await Promise.all([req1, req2, req3]);
      expect(res1.data).toBe(gzippedData);
      expect(res2.data).toBe(gzippedData);
      expect(res3.data).toBe(gzippedData);
      expect(mockBufferRedis.execTyped).toHaveBeenCalledTimes(1);
    });

    it('should delete in-flight cache entry when Redis call fails and allow subsequent retries', async () => {
      const mockRedis = {} as any;
      const execTyped = vi
        .fn()
        .mockRejectedValueOnce(new Error('Redis connection failed'))
        .mockResolvedValueOnce([null, gzippedData]);
      const multiObj: any = {
        hGet: vi.fn(() => multiObj),
        get: vi.fn(() => multiObj),
        execTyped,
      };
      const mockBufferRedis = {
        multi: vi.fn(() => multiObj),
      } as any;

      await expect(getCachedProto(mockRedis, mockBufferRedis, 'error:key')).rejects.toThrow('Redis connection failed');
      expect(execTyped).toHaveBeenCalledTimes(1);

      const retryRes = await getCachedProto(mockRedis, mockBufferRedis, 'error:key');
      expect(retryRes.data).toBe(gzippedData);
      expect(execTyped).toHaveBeenCalledTimes(2);
    });
  });

  describe('sendProtobufResponse', () => {
    function createMockRes() {
      const headers: Record<string, string> = {};
      const res: Partial<Response> = {
        set: vi.fn((key: string | Record<string, string>, value?: string) => {
          if (typeof key === 'string' && value) {
            headers[key] = value;
          }
          return res as Response;
        }),
        status: vi.fn(() => res as Response),
        end: vi.fn(),
        send: vi.fn(),
        sendStatus: vi.fn(),
      };
      return { res: res as Response, headers };
    }

    it('should serve pre-gzipped buffer with Content-Encoding: gzip when client accepts gzip', () => {
      const req = {
        acceptsEncodings: vi.fn((encoding: string) => (encoding === 'gzip' ? 'gzip' : false)),
        header: vi.fn(),
      } as unknown as Request;

      const { res } = createMockRes();
      sendProtobufResponse(req, res, { data: gzippedData, hash: null, encoding: 'gzip' });

      expect(res.set).toHaveBeenCalledWith('Content-Type', 'application/x-protobuf');
      expect(res.set).toHaveBeenCalledWith('Content-Encoding', 'gzip');
      expect(res.send).toHaveBeenCalledWith(gzippedData);
    });

    it('should serve pre-compressed brotli buffer with Content-Encoding: br when client accepts br', () => {
      const req = {
        acceptsEncodings: vi.fn((encoding: string) => (encoding === 'br' ? 'br' : false)),
        header: vi.fn(),
      } as unknown as Request;

      const { res } = createMockRes();
      sendProtobufResponse(req, res, { data: brotliData, hash: 'h1', encoding: 'br' });

      expect(res.set).toHaveBeenCalledWith('Content-Type', 'application/x-protobuf');
      expect(res.set).toHaveBeenCalledWith('ETag', '"h1-br"');
      expect(res.set).toHaveBeenCalledWith('Content-Encoding', 'br');
      expect(res.send).toHaveBeenCalledWith(brotliData);
    });

    it('should decompress brotli buffer on the fly with raw ETag when client does not accept br', () => {
      const req = {
        acceptsEncodings: vi.fn(() => false),
        header: vi.fn(),
      } as unknown as Request;

      const { res, headers } = createMockRes();
      sendProtobufResponse(req, res, { data: brotliData, hash: 'h1', encoding: 'br' });

      expect(res.set).toHaveBeenCalledWith('Content-Type', 'application/x-protobuf');
      expect(res.set).toHaveBeenCalledWith('ETag', '"h1-raw"');
      expect(headers['Content-Encoding']).toBeUndefined();
      expect(res.send).toHaveBeenCalledWith(rawData);
    });

    it('should return 304 via status(304).end() when If-None-Match matches representation ETag', () => {
      const reqStrong = {
        acceptsEncodings: vi.fn(() => 'br'),
        header: vi.fn((h: string) => (h.toLowerCase() === 'if-none-match' ? '"other", "h1-br"' : undefined)),
      } as unknown as Request;

      const { res: resStrong } = createMockRes();
      sendProtobufResponse(reqStrong, resStrong, { data: brotliData, hash: 'h1', encoding: 'br' });
      expect(resStrong.status).toHaveBeenCalledWith(304);
      expect(resStrong.end).toHaveBeenCalled();
      expect(resStrong.sendStatus).not.toHaveBeenCalled();
      expect(resStrong.send).not.toHaveBeenCalled();

      const reqWeak = {
        acceptsEncodings: vi.fn(() => 'br'),
        header: vi.fn((h: string) => (h.toLowerCase() === 'if-none-match' ? 'W/"h1-br"' : undefined)),
      } as unknown as Request;

      const { res: resWeak } = createMockRes();
      sendProtobufResponse(reqWeak, resWeak, { data: brotliData, hash: 'h1', encoding: 'br' });
      expect(resWeak.status).toHaveBeenCalledWith(304);
      expect(resWeak.end).toHaveBeenCalled();
      expect(resWeak.send).not.toHaveBeenCalled();

      // Mismatched representation ETag ("h1-br" sent by client not accepting br) must NOT return 304
      const reqMismatch = {
        acceptsEncodings: vi.fn(() => false),
        header: vi.fn((h: string) => (h.toLowerCase() === 'if-none-match' ? '"h1-br"' : undefined)),
      } as unknown as Request;

      const { res: resMismatch } = createMockRes();
      sendProtobufResponse(reqMismatch, resMismatch, { data: brotliData, hash: 'h1', encoding: 'br' });
      expect(resMismatch.status).not.toHaveBeenCalledWith(304);
      expect(resMismatch.send).toHaveBeenCalledWith(rawData);
    });

    it('should decompress gzipped buffer on the fly when client does not accept gzip', () => {
      const req = {
        acceptsEncodings: vi.fn(() => false),
        header: vi.fn(),
      } as unknown as Request;

      const { res, headers } = createMockRes();
      sendProtobufResponse(req, res, { data: gzippedData, hash: null, encoding: 'gzip' });

      expect(res.set).toHaveBeenCalledWith('Content-Type', 'application/x-protobuf');
      expect(headers['Content-Encoding']).toBeUndefined();
      expect(res.send).toHaveBeenCalledWith(rawData);
    });

    it('should handle null buffer gracefully', () => {
      const req = {
        acceptsEncodings: vi.fn(() => false),
        header: vi.fn(),
      } as unknown as Request;

      const { res } = createMockRes();
      sendProtobufResponse(req, res, { data: null, hash: null, encoding: 'gzip' });

      expect(res.set).toHaveBeenCalledWith('Content-Type', 'application/x-protobuf');
      expect(res.send).toHaveBeenCalledWith(Buffer.alloc(0));
    });
  });

  describe('handlePartnerTokenRequest', () => {
    beforeEach(() => {
      clearProtoCache();
    });

    it('should return 400 for an unknown partner token', async () => {
      const req = {} as Request;
      const res = {
        sendStatus: vi.fn(),
      } as unknown as Response;

      await handlePartnerTokenRequest(req, res, 'invalid-token', {} as any, {} as any);
      expect(res.sendStatus).toHaveBeenCalledWith(400);
    });

    it('should fetch Keys.fetcherPartnersProtoM30 (brotli) and return anonymized tracks for valid partner tokens', async () => {
      const sampleGroup = protos.LiveDifferentialTrackGroup.create({
        tracks: [
          {
            id: 123,
            name: 'John Doe',
            flags: [1],
            extra: { 0: { speed: 20 } },
            lat: [100],
            lon: [200],
            alt: [300],
            gndAlt: [400],
            timeSec: [1000],
            lastOutlierFixSec: 500,
          },
        ],
      });
      const brotliProto = zlib.brotliCompressSync(Buffer.from(protos.LiveDifferentialTrackGroup.toBinary(sampleGroup)));

      const mockRedis = {} as any;
      const execTyped = vi.fn().mockResolvedValue([Buffer.from('br:partnerhash'), brotliProto]);
      const multiObj: any = {
        hGet: vi.fn(() => multiObj),
        get: vi.fn(() => multiObj),
        execTyped,
      };
      const mockBufferRedis = {
        multi: vi.fn(() => multiObj),
      } as any;

      const req = {
        header: vi.fn().mockReturnValue(undefined),
      } as unknown as Request;

      let sentBody: any = null;
      const res = {
        set: vi.fn().mockReturnThis(),
        send: vi.fn((body) => {
          sentBody = body;
          return res;
        }),
      } as unknown as Response;

      await handlePartnerTokenRequest(req, res, SECRETS.WING_TOKEN, mockRedis, mockBufferRedis);

      expect(multiObj.get).toHaveBeenCalledWith(Keys.fetcherPartnersProtoM30);
      expect(res.set).toHaveBeenCalledWith('Content-Type', 'application/x-protobuf');

      const parsedAnonGroup = protos.LiveDifferentialTrackGroup.fromBinary(sentBody);
      expect(parsedAnonGroup.tracks).toHaveLength(1);
      const track = parsedAnonGroup.tracks[0];
      expect(track.id).toBeUndefined();
      expect(typeof track.idStr).toBe('string');
      expect(track.idStr).not.toBe('123');
      expect(track.name).toBe('');
      expect(track.flags).toEqual([]);
      expect(track.extra).toEqual({});
      expect(track.lat).toEqual([100]);
      expect(track.lastOutlierFixSec).toBe(500);
    });

    it('should return JSON when accept header is application/json', async () => {
      const sampleGroup = protos.LiveDifferentialTrackGroup.create({
        tracks: [
          {
            id: 456,
            name: 'Jane Doe',
            flags: [2],
            extra: {},
            lat: [50],
            lon: [60],
            alt: [700],
            gndAlt: [800],
            timeSec: [2000],
          },
        ],
      });
      const gzippedProto = zlib.gzipSync(Buffer.from(protos.LiveDifferentialTrackGroup.toBinary(sampleGroup)));

      const mockRedis = {} as any;
      const execTyped = vi.fn().mockResolvedValue([null, gzippedProto]);
      const multiObj: any = {
        hGet: vi.fn(() => multiObj),
        get: vi.fn(() => multiObj),
        execTyped,
      };
      const mockBufferRedis = {
        multi: vi.fn(() => multiObj),
      } as any;

      const req = {
        header: vi.fn((name: string) => (name === 'accept' ? 'application/json' : undefined)),
      } as unknown as Request;

      let jsonBody: any = null;
      const res = {
        json: vi.fn((body) => {
          jsonBody = body;
          return res;
        }),
      } as unknown as Response;

      await handlePartnerTokenRequest(req, res, SECRETS.FLYME_TOKEN, mockRedis, mockBufferRedis);

      expect(multiObj.get).toHaveBeenCalledWith(Keys.fetcherPartnersProtoM30);
      expect(res.json).toHaveBeenCalled();
      expect(jsonBody.tracks).toHaveLength(1);
      expect(jsonBody.tracks[0].name).toBeFalsy();
      expect(jsonBody.tracks[0].idStr).toBeDefined();
    });
  });

  describe('/tracks.pbf route', () => {
    function createRouteMockRedis(rawHash: Buffer | null, data: Buffer) {
      const execTyped = vi.fn().mockResolvedValue([rawHash, data]);
      const multiObj: any = {
        hGet: vi.fn(() => multiObj),
        get: vi.fn(() => multiObj),
        execTyped,
      };
      const mockRedis: any = {
        hGet: vi.fn().mockResolvedValue(rawHash?.toString('utf8') ?? null),
        multi: vi.fn(() => multiObj),
        withTypeMapping: vi.fn(() => mockRedis),
      };
      return { mockRedis, multiObj };
    }

    beforeEach(() => {
      clearProtoCache();
    });

    it('should set public Cache-Control max-age=30 and resolve key based on sec query param', async () => {
      const { mockRedis, multiObj } = createRouteMockRedis(null, gzippedData);
      const router = getTrackerRouter(mockRedis, {} as any);
      const headers: Record<string, string> = {};
      const req = {
        method: 'GET',
        url: `/tracks.pbf?sec=${LiveTrackDurationSec.M5}`,
        query: { sec: String(LiveTrackDurationSec.M5) },
        header: vi.fn().mockReturnValue(undefined),
        acceptsEncodings: vi.fn().mockReturnValue('gzip'),
      } as any;
      let sentData: any = null;
      const res = {
        set: vi.fn((k: string, v: string) => {
          headers[k] = v;
          return res;
        }),
        vary: vi.fn((field: string) => {
          headers['Vary'] = field;
          return res;
        }),
        send: vi.fn((data) => {
          sentData = data;
          return res;
        }),
      } as any;

      router(req, res, () => {});
      await vi.waitFor(() => expect(res.send).toHaveBeenCalled());

      expect(headers['Cache-Control']).toBe(`public, max-age=30`);
      expect(headers['Vary']).toBe('Accept-Encoding');
      expect(multiObj.get).toHaveBeenCalledWith(Keys.fetcherIncrementalProtoM5);
      expect(sentData).toBe(gzippedData);
    });

    it('should set Cache-Control max-age=900 for historical bucket requests', async () => {
      const { mockRedis, multiObj } = createRouteMockRedis(Buffer.from('br:buckethash'), brotliData);
      const router = getTrackerRouter(mockRedis, {} as any);
      const headers: Record<string, string> = {};
      const req = {
        method: 'GET',
        url: `/tracks.pbf?bucket=${LiveTrackBucket.H24}`,
        query: { bucket: LiveTrackBucket.H24 },
        header: vi.fn().mockReturnValue(undefined),
        acceptsEncodings: vi.fn((enc: string) => (enc === 'br' ? 'br' : false)),
      } as any;
      let sentData: any = null;
      const res = {
        set: vi.fn((k: string, v: string) => {
          headers[k] = v;
          return res;
        }),
        vary: vi.fn((field: string) => {
          headers['Vary'] = field;
          return res;
        }),
        send: vi.fn((data) => {
          sentData = data;
          return res;
        }),
      } as any;

      router(req, res, () => {});
      await vi.waitFor(() => expect(res.send).toHaveBeenCalled());

      expect(headers['Cache-Control']).toBe('public, max-age=900');
      expect(headers['ETag']).toBe('"buckethash-br"');
      expect(multiObj.get).toHaveBeenCalledWith(Keys.fetcherBucketProtoH24);
      expect(sentData).toBe(brotliData);
    });

    it('should set no-store Cache-Control header for partner token requests', async () => {
      const emptyGroupGzip = zlib.gzipSync(
        Buffer.from(protos.LiveDifferentialTrackGroup.toBinary(protos.LiveDifferentialTrackGroup.create())),
      );
      const { mockRedis } = createRouteMockRedis(null, emptyGroupGzip);
      const router = getTrackerRouter(mockRedis, {} as any);
      const headers: Record<string, string> = {};
      const req = {
        method: 'GET',
        url: '/tracks.pbf',
        header: vi.fn((name: string) => (name === 'token' ? SECRETS.WING_TOKEN : undefined)),
        acceptsEncodings: vi.fn().mockReturnValue('gzip'),
      } as any;
      const res = {
        set: vi.fn((k: string, v: string) => {
          headers[k] = v;
          return res;
        }),
        send: vi.fn().mockReturnThis(),
      } as any;

      router(req, res, () => {});
      await vi.waitFor(() => expect(res.send).toHaveBeenCalled());

      expect(headers['Cache-Control']).toBe('no-store');
    });
  });
});
