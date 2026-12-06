import crypto from 'node:crypto';
import * as zlib from 'node:zlib';

import csurf from '@dr.pogodin/csurf';
import type { AccountModel, LiveTrackEntity } from '@flyxc/common';
import { AccountFormModel, Keys, LiveTrackBucket, LiveTrackDurationSec, protos } from '@flyxc/common';
import type { BufferRedisClient, RedisClient } from '@flyxc/common-node';
import {
  FlyMeValidator,
  getBufferRedisClient,
  InreachValidator,
  LIVE_TRACK_TABLE,
  retrieveLiveTrackByGoogleId,
  SkylinesValidator,
  updateLiveTrackEntityFromModel,
} from '@flyxc/common-node';
import { Datastore } from '@google-cloud/datastore';
import type { Request, Response } from 'express';
import { Router } from 'express';
import { NoDomBinder } from 'vaadin-nodom';

import { getUserInfo, isLoggedIn, logout } from './session';

// Store the token in the session.
const csrfProtection = csurf();

export type ProtoEncoding = 'gzip' | 'br';

export interface CachedProto {
  data: Buffer | null;
  hash: string | null;
  encoding: ProtoEncoding;
}

/**
 * Parses a Redis hash entry (`"br:<hash>"`, or `null` when written by the legacy gzip fetcher).
 */
export function parseHashEntry(rawHash: string | null): { hash: string | null; encoding: ProtoEncoding } {
  return rawHash?.startsWith('br:') ? { hash: rawHash.slice(3), encoding: 'br' } : { hash: rawHash, encoding: 'gzip' };
}

/**
 * Decompresses a compressed protobuf buffer from Redis.
 *
 * @param buffer - Compressed buffer from Redis.
 * @param encoding - Compression encoding (`'gzip'` or `'br'`).
 * @returns Decompressed buffer, or `null` if the input was null.
 */
export function decompressProto(buffer: Buffer | null, encoding: ProtoEncoding = 'gzip'): Buffer | null {
  if (!buffer) {
    return null;
  }
  return encoding === 'br' ? zlib.brotliDecompressSync(buffer) : zlib.gunzipSync(buffer);
}

const BUCKET_TO_KEY = new Map<string, Keys>([
  [LiveTrackBucket.M5, Keys.fetcherIncrementalProtoM5],
  [LiveTrackBucket.M20, Keys.fetcherIncrementalProtoM20],
  [LiveTrackBucket.H12, Keys.fetcherFullProtoH12],
  [LiveTrackBucket.H24, Keys.fetcherBucketProtoH24],
  [LiveTrackBucket.H48, Keys.fetcherBucketProtoH48],
]);

// Temporary fallback for older clients polling ?sec=...; remove after fxc-front migrates to ?bucket=.
const LEGACY_SEC_TO_KEY = new Map<number, Keys>([
  [LiveTrackDurationSec.M5, Keys.fetcherIncrementalProtoM5],
  [LiveTrackDurationSec.M20, Keys.fetcherIncrementalProtoM20],
]);

/**
 * Resolves the appropriate Redis key for live tracks based on the requested
 * bucket or legacy duration in seconds.
 */
export function resolveLiveTrackKey(fetchSec: number, bucket?: string): Keys {
  return (
    (bucket ? BUCKET_TO_KEY.get(bucket) : undefined) ?? LEGACY_SEC_TO_KEY.get(fetchSec) ?? Keys.fetcherFullProtoH12
  );
}

/**
 * Sends a compressed protobuf buffer to the client:
 * - Sets `ETag` and returns `304 Not Modified` when `If-None-Match` matches.
 * - If the client accepts the stored encoding (`gzip` or `br`), sends it directly (zero server CPU decompression).
 * - Otherwise decompresses on the fly.
 *
 * @param req - Express request object used to check accepted encodings and `If-None-Match`.
 * @param res - Express response object.
 * @param proto - Cached protobuf buffer, hash, and encoding.
 */
export function sendProtobufResponse(req: Request, res: Response, proto: CachedProto): void {
  res.set('Content-Type', 'application/x-protobuf');
  const acceptsStored = req.acceptsEncodings(proto.encoding) === proto.encoding;

  if (proto.hash) {
    const etag = `"${proto.hash}-${acceptsStored ? proto.encoding : 'raw'}"`;
    res.set('ETag', etag);
    const ifNoneMatch = req.header?.('if-none-match');
    if (
      ifNoneMatch &&
      ifNoneMatch.split(',').some((tag) => {
        const trimmed = tag.trim();
        return trimmed === '*' || trimmed === etag || trimmed === `W/${etag}`;
      })
    ) {
      res.status(304).end();
      return;
    }
  }

  if (!proto.data) {
    res.send(Buffer.alloc(0));
    return;
  }

  if (acceptsStored) {
    res.set('Content-Encoding', proto.encoding);
    res.send(proto.data);
  } else {
    res.send(decompressProto(proto.data, proto.encoding));
  }
}

/** In-memory cache TTL for live track protobuf buffers in milliseconds. */
export const LIVE_TRACK_CACHE_TTL_MS = 20 * 1000;

/** In-memory cache TTL for historical bucket protobuf buffers in milliseconds. */
export const HISTORICAL_BUCKET_CACHE_TTL_MS = 10 * 60 * 1000;

type CacheEntry = { proto: CachedProto; expiresAtMs: number } | { inFlight: Promise<CachedProto> };

const protoCache = new Map<string, CacheEntry>();

/**
 * Retrieves a live track buffer from the in-memory cache or falls back to Redis.
 * On cache expiry, checks `f:live:hashes` first and skips the Redis blob `GET` if unchanged.
 * Deduplicates concurrent in-flight requests for the same key.
 *
 * @param redis - Standard Redis client (used for `hGet` on `f:live:hashes`).
 * @param bufferRedis - Redis client configured for binary buffers.
 * @param key - Redis key to retrieve.
 * @param ttlMs - Cache TTL in milliseconds (defaults to 20s).
 * @param nowMs - Current timestamp in milliseconds (defaults to Date.now()).
 * @returns The cached protobuf buffer, hash, and encoding.
 */
export async function getCachedProto(
  redis: RedisClient,
  bufferRedis: BufferRedisClient,
  key: string,
  ttlMs = LIVE_TRACK_CACHE_TTL_MS,
  nowMs = Date.now(),
): Promise<CachedProto> {
  const cached = protoCache.get(key);
  let prevProto: CachedProto | undefined;
  if (cached) {
    if ('proto' in cached) {
      if (cached.expiresAtMs > nowMs) {
        return cached.proto;
      }
      prevProto = cached.proto;
    } else {
      return cached.inFlight;
    }
  }

  const inFlightPromise = (async () => {
    try {
      if (prevProto != null) {
        const rawHash = ((await redis.hGet(Keys.fetcherLiveHashes, key)) as string | null) ?? null;
        const { hash, encoding } = parseHashEntry(rawHash);
        if (hash != null && prevProto.hash === hash && prevProto.encoding === encoding) {
          protoCache.set(key, { proto: prevProto, expiresAtMs: nowMs + ttlMs });
          return prevProto;
        }
      }

      // Read hash and payload atomically in a single transaction so ETag and bytes match.
      const [rawHashVal, data] = (await bufferRedis.multi().hGet(Keys.fetcherLiveHashes, key).get(key).execTyped()) as [
        Buffer | string | null,
        Buffer | null,
      ];
      const rawHash = rawHashVal != null ? rawHashVal.toString('utf8') : null;
      const { hash, encoding } = parseHashEntry(rawHash);
      const proto: CachedProto = { data, hash, encoding };

      protoCache.set(key, { proto, expiresAtMs: nowMs + ttlMs });
      return proto;
    } catch (err) {
      protoCache.delete(key);
      throw err;
    }
  })();

  protoCache.set(key, { inFlight: inFlightPromise });
  return inFlightPromise;
}

/**
 * Clears the in-memory live track buffer cache. Useful for testing.
 */
export function clearProtoCache(): void {
  protoCache.clear();
}

/**
 * Handles authorized partner token requests (e.g. FlyMe, Wing, Zipline).
 *
 * @param req - Express request object.
 * @param res - Express response object.
 * @param token - The partner authorization token.
 * @param redis - Standard Redis client (used for `hGet` on `f:live:hashes`).
 * @param bufferRedis - Redis client configured for binary buffers.
 */
export async function handlePartnerTokenRequest(
  req: Request,
  res: Response,
  token: string,
  redis: RedisClient,
  bufferRedis: BufferRedisClient,
): Promise<Response> {
  switch (token) {
    case SECRETS.FLYME_TOKEN:
    case SECRETS.WING_TOKEN:
    case SECRETS.ZIPLINE_TOKEN: {
      const cached = await getCachedProto(redis, bufferRedis, Keys.fetcherPartnersProtoM30);
      const liveGroupProto = decompressProto(cached.data, cached.encoding);

      const liveGroup = liveGroupProto
        ? protos.LiveDifferentialTrackGroup.fromBinary(liveGroupProto)
        : protos.LiveDifferentialTrackGroup.create();

      const idToSha = new Map<string, string>();

      const anonTracks: protos.LiveDifferentialTrack[] = liveGroup.tracks.map(
        ({ lat, lon, alt, gndAlt, timeSec, id, idStr, lastOutlierFixSec }) => {
          return {
            idStr: anonymizeId(idStr ?? id, idToSha),
            name: '',
            flags: [],
            extra: {},
            lat,
            lon,
            alt,
            gndAlt,
            timeSec,
            lastOutlierFixSec,
          };
        },
      );
      const anonGroup = protos.LiveDifferentialTrackGroup.create({
        tracks: anonTracks,
      });

      if (req.header('accept') === 'application/json') {
        return res.json(protos.LiveDifferentialTrackGroup.toJson(anonGroup));
      }

      return res
        .set('Content-Type', 'application/x-protobuf')
        .send(protos.LiveDifferentialTrackGroup.toBinary(anonGroup));
    }
    default:
      return res.sendStatus(400);
  }
}

/**
 * Anonymizes a track ID by hashing it with a salt to ensure privacy.
 *
 * @param id - The original track ID (string or number).
 * @param idToSha - A map storing previously anonymized IDs to avoid recomputation.
 * @returns The anonymized ID as a string.
 */
function anonymizeId(id: string | number, idToSha: Map<string, string>): string {
  const idStr = String(id);
  if (idToSha.has(idStr)) {
    return idToSha.get(idStr)!;
  }
  const sha1 = crypto.createHash('sha1');
  sha1.update(idStr + SECRETS.EXPORT_ID_SALT);
  const hashed = sha1.digest('hex');
  idToSha.set(idStr, hashed);
  return hashed;
}

/**
 * Creates and configures the Express router for live tracking endpoints.
 *
 * @param redis - Redis client instance.
 * @param datastore - Google Cloud Datastore client instance.
 * @returns Configured Express Router.
 */
export function getTrackerRouter(redis: RedisClient, datastore: Datastore): Router {
  const router = Router();
  const bufferRedis = getBufferRedisClient(redis);

  // Get the live tracks (in protobuf or JSON format).
  router.get('/tracks.pbf', async (req: Request, res: Response) => {
    // 1. Handle partner token requests (e.g. FlyMe, Wing, Zipline).
    const token = req.header('token');
    if (token) {
      res.set('Cache-Control', 'no-store');
      return await handlePartnerTokenRequest(req, res, token, redis, bufferRedis);
    }

    // 2. Handle public live track requests based on requested bucket or duration in seconds.
    const sec = Number(req.query.sec ?? 0);
    const bucket = typeof req.query.bucket === 'string' ? req.query.bucket : undefined;
    const key = resolveLiveTrackKey(sec, bucket);
    const isHistoricalBucket = key === Keys.fetcherBucketProtoH24 || key === Keys.fetcherBucketProtoH48;
    res.set('Cache-Control', isHistoricalBucket ? 'public, max-age=900' : 'public, max-age=30').vary('Accept-Encoding');
    const ttlMs = isHistoricalBucket ? HISTORICAL_BUCKET_CACHE_TTL_MS : LIVE_TRACK_CACHE_TTL_MS;
    const proto = await getCachedProto(redis, bufferRedis, key, ttlMs);
    sendProtobufResponse(req, res, proto);
  });

  // Get the account information.
  router.get('/account.json', csrfProtection, async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    if (!isLoggedIn(req)) {
      res.sendStatus(403);
      return;
    }

    try {
      const userInfo = getUserInfo(req);
      if (!userInfo) {
        res.sendStatus(500);
        return;
      }

      const { name, token } = userInfo;
      let account: AccountModel;
      const entity = await retrieveLiveTrackByGoogleId(datastore, token);

      if (!entity) {
        account = AccountFormModel.createEmptyValue();
        account.name = name;
      } else {
        account = AccountFormModel.createFromEntity(entity);
      }

      res.set('xsrf-token', (req as any).csrfToken());
      res.json(account);
    } catch (e) {
      res.sendStatus(400);
    }
  });

  // Updates the tracker information.
  router.post('/account.json', csrfProtection, async (req: Request, res: Response) => {
    if (!isLoggedIn(req)) {
      return res.sendStatus(403);
    }

    const userInfo = getUserInfo(req);
    if (!userInfo) {
      return res.sendStatus(500);
    }
    const { email, token } = userInfo;
    const entity = await retrieveLiveTrackByGoogleId(datastore, token);
    return createOrUpdateLiveTrack(datastore, entity, req, res, email, token, redis);
  });

  // Logout.
  router.post('/logout', async (req: Request, res: Response) => {
    await logout(req);
    return res.sendStatus(200);
  });

  return router;
}

/**
 * Creates or updates a LiveTrack entity from validated form POST data.
 *
 * @param datastore - Google Cloud Datastore client instance.
 * @param entity - Existing LiveTrack entity if available.
 * @param req - Express request object.
 * @param res - Express response object.
 * @param email - User email address.
 * @param googleId - User Google ID token.
 * @param redis - Redis client instance.
 * @returns JSON response indicating success or validation/server errors.
 */
export async function createOrUpdateLiveTrack(
  datastore: Datastore,
  entity: LiveTrackEntity | undefined,
  req: Request,
  res: Response,
  email: string,
  googleId: string,
  redis: RedisClient,
) {
  try {
    const account: AccountModel = req.body;
    const binder = new NoDomBinder(AccountFormModel);
    binder.read(account);

    // Server side validators.
    const model = binder.model;
    binder.for(model.flyme).addValidator(new FlyMeValidator(entity?.flyme, SECRETS.FLYME_TOKEN));
    binder.for(model.inreach).addValidator(new InreachValidator(entity?.inreach));
    binder.for(model.skylines).addValidator(new SkylinesValidator(entity?.skylines));

    // Sends error to the client.
    const validationErrorData = (await binder.validate()).map(({ property, message }) => ({
      parameterName: property,
      message,
    }));

    if (validationErrorData.length) {
      return res.json({
        error: `The form contains invalid values!`,
        validationErrorData,
      });
    }

    entity = updateLiveTrackEntityFromModel(entity, account, email, googleId);

    try {
      await datastore.save({
        key: entity[Datastore.KEY] ?? datastore.key([LIVE_TRACK_TABLE]),
        data: entity,
      });
      // Sends a command to the fetcher to sync from the DB.
      await redis.incr(Keys.fetcherCmdSyncIncCount);
      return res.json({ error: false });
    } catch (e) {
      console.error(`Error saving the account ${email}`);
      return res.json({ error: `An error has occurred, please try again later.` });
    }
  } catch (e) {
    console.error(`Error updating an account: ${e}`);
    return res.sendStatus(400);
  }
}
