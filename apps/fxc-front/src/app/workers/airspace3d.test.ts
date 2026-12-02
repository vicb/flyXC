import * as common from '@flyxc/common';
import { Class, Type } from '@flyxc/common';
import * as idb from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AirspacePolygonLike } from '../logic/airspace3d-mesh';
import { Airspace3dProcessor, MAX_TILE_CACHE_SIZE } from './airspace3d-processor';

vi.mock('idb', async (importOriginal) => {
  const actual = await importOriginal<typeof idb>();
  return { ...actual, openDB: vi.fn(actual.openDB) };
});

function makeTestPolygon(ring: [number, number][], extent?: any): AirspacePolygonLike {
  const coords = new Float64Array(ring.length * 2);
  for (let i = 0; i < ring.length; i++) {
    coords[i * 2] = ring[i][0];
    coords[i * 2 + 1] = ring[i][1];
  }
  return {
    coords,
    ends: new Uint32Array([coords.length]),
    extent,
  };
}

describe('airspace3d-processor', () => {
  describe('Airspace3dProcessor execution', () => {
    let processor: Airspace3dProcessor;

    beforeEach(() => {
      processor = new Airspace3dProcessor();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('drops obsolete requests when a newer request ID arrives', async () => {
      const req1 = {
        id: 1,
        tiles: [],
        bounds: { xmin: 5, ymin: 45, xmax: 6, ymax: 46 },
        maxAltitude: 3000,
        showClasses: [],
        showTypes: [],
        dateMs: Date.now(),
        tileServer: 'cloud' as const,
      };
      const req2 = { ...req1, id: 2 };

      // Dispatch req2 first so lastRequestId advances to 2
      const res2Promise = processor.process(req2);
      const res1 = await processor.process(req1);

      expect(res1.items).toEqual([]);
      const res2 = await res2Promise;
      expect(res2.id).toBe(2);
    });

    it('emits all items on LOD 0 and sends only refined higher-density deltas on LOD 1 for topRefGnd airspaces', async () => {
      const gndFeature = {
        id: 101,
        baseAirspace: {
          name: 'TEST PROGRESSIVE CTR',
          country: 'FR',
          floorM: 300,
          floorLabel: '300m AGL',
          floorRefGnd: true,
          topM: 1500,
          topLabel: '1500m AGL',
          topRefGnd: true,
          type: Type.CTR,
          icaoClass: Class.D,
          activity: 0,
        },
        polygon: makeTestPolygon(
          [
            [5.8, 45.1],
            [6.2, 45.1],
            [6.2, 45.5],
            [5.8, 45.5],
            [5.8, 45.1],
          ],
          { xmin: 5.8, ymin: 45.1, xmax: 6.2, ymax: 45.5 },
        ),
        extent: { xmin: 5.8, ymin: 45.1, xmax: 6.2, ymax: 45.5 },
      };

      const mslFeature = {
        id: 102,
        baseAirspace: {
          name: 'TEST MSL CTR',
          country: 'FR',
          floorM: 500,
          floorLabel: '500m MSL',
          floorRefGnd: false,
          topM: 2000,
          topLabel: '2000m MSL',
          topRefGnd: false,
          type: Type.CTR,
          icaoClass: Class.D,
          activity: 0,
        },
        polygon: makeTestPolygon(
          [
            [5.8, 45.1],
            [6.0, 45.1],
            [6.0, 45.3],
            [5.8, 45.3],
            [5.8, 45.1],
          ],
          { xmin: 5.8, ymin: 45.1, xmax: 6.0, ymax: 45.3 },
        ),
        extent: { xmin: 5.8, ymin: 45.1, xmax: 6.0, ymax: 45.3 },
      };

      (processor as any).fetchDecodedTile = vi.fn().mockResolvedValue([gndFeature, mslFeature]);

      const progressStages: any[] = [];
      const req = {
        id: 12,
        tiles: [{ x: 33, y: 22, z: 6 }],
        bounds: { xmin: 5, ymin: 45, xmax: 7, ymax: 46 },
        maxAltitude: 3000,
        showClasses: [Class.D],
        showTypes: [Type.CTR],
        dateMs: Date.now(),
        tileServer: 'cloud' as const,
      };

      const finalRes = await processor.process(req, (p) => {
        progressStages.push({
          id: p.id,
          isFinal: p.isFinal,
          isDelta: p.isDelta,
          itemIds: p.items.map((i) => i.airspace.id),
          gndFaces: p.items[0]?.footprint?.terrainCap?.faces.length ?? 0,
        });
      });

      expect(progressStages).toHaveLength(2);
      expect(progressStages[0]).toMatchObject({ id: 12, isFinal: false, itemIds: [101, 102] });
      expect(progressStages[1]).toMatchObject({ id: 12, isDelta: true, itemIds: [101] });
      expect(progressStages[1].gndFaces).toBeGreaterThan(progressStages[0].gndFaces);
      expect(finalRes.isDelta).toBe(true);
      expect(finalRes.items.map((i) => i.airspace.id)).toEqual([101]);
    });

    it('emits single final response without LOD 0 pass when no airspace has an AGL ceiling (topRefGnd)', async () => {
      const poly = makeTestPolygon(
        [
          [-88.2, 37.8],
          [-87.8, 37.8],
          [-87.8, 38.2],
          [-88.2, 38.2],
          [-88.2, 37.8],
        ],
        { xmin: -88.2, ymin: 37.8, xmax: -87.8, ymax: 38.2 },
      );
      const features = [
        {
          id: 102,
          baseAirspace: {
            name: 'TEST MSL CTR',
            country: 'US',
            floorM: 500,
            floorLabel: '500m MSL',
            floorRefGnd: false,
            topM: 2000,
            topLabel: '2000m MSL',
            topRefGnd: false,
            type: Type.CTR,
            icaoClass: Class.D,
            activity: 0,
          },
          polygon: poly,
          extent: poly.extent,
        },
        {
          id: 103,
          baseAirspace: {
            name: 'CLASS E5 700FT AGL',
            country: 'US',
            floorM: 213,
            floorLabel: '700ft AGL',
            floorRefGnd: true,
            topM: 18288,
            topLabel: 'FL 600',
            topRefGnd: false,
            type: Type.CTA,
            icaoClass: Class.E,
            activity: 0,
          },
          polygon: poly,
          extent: poly.extent,
        },
      ];

      (processor as any).fetchDecodedTile = vi.fn().mockResolvedValue(features);

      const progressStages: any[] = [];
      const res = await processor.process(
        {
          id: 13,
          tiles: [{ x: 16, y: 24, z: 6 }],
          bounds: { xmin: -89, ymin: 37, xmax: -87, ymax: 39 },
          maxAltitude: 3000,
          showClasses: [Class.D, Class.E],
          showTypes: [Type.CTR, Type.CTA],
          dateMs: Date.now(),
          tileServer: 'cloud' as const,
        },
        (p) => progressStages.push(p),
      );

      expect(progressStages).toHaveLength(1);
      expect(progressStages[0].isFinal).toBeUndefined();
      expect(progressStages[0].isDelta).toBeUndefined();
      expect(res.items.map((i) => i.airspace.id)).toEqual([102, 103]);
      expect(res.items.every((i) => i.footprint.lod === 1)).toBe(true);
    });

    it('deduplicates features across multiple Zoom 6 tiles by feature id without union', async () => {
      const featureTile1 = {
        id: 777,
        baseAirspace: {
          id: 777,
          name: 'CROSS TILE TMA',
          country: 'FR',
          floorM: 1000,
          floorLabel: '1000m MSL',
          floorRefGnd: false,
          topM: 3500,
          topLabel: '3500m MSL',
          topRefGnd: false,
          type: Type.TMA,
          icaoClass: Class.C,
          activity: 0,
        },
        polygon: makeTestPolygon(
          [
            [5.5, 45.0],
            [6.5, 45.0],
            [6.5, 46.0],
            [5.5, 46.0],
            [5.5, 45.0],
          ],
          { xmin: 5.5, ymin: 45.0, xmax: 6.5, ymax: 46.0 },
        ),
        extent: { xmin: 5.5, ymin: 45.0, xmax: 6.5, ymax: 46.0 },
      };

      // In unclipped Zoom 6 tiles, neighbor tile also returns the exact same full feature
      const featureTile2 = { ...featureTile1 };

      (processor as any).fetchDecodedTile = vi
        .fn()
        .mockImplementation((x: number) => Promise.resolve(x === 33 ? [featureTile1] : [featureTile2]));

      const req = {
        id: 12,
        tiles: [
          { x: 33, y: 22, z: 6 },
          { x: 34, y: 22, z: 6 },
        ],
        bounds: { xmin: 5, ymin: 44, xmax: 7, ymax: 47 },
        maxAltitude: 4000,
        showClasses: [Class.C],
        showTypes: [Type.TMA],
        dateMs: Date.now(),
        tileServer: 'cloud' as const,
      };

      const res = await processor.process(req);
      // Exactly 1 item despite being returned by both tiles
      expect(res.items).toHaveLength(1);
      expect(res.items[0].airspace.id).toBe(777);
      expect(res.items[0].airspace.name).toBe('CROSS TILE TMA');
    });

    function createMockDb(getImpl?: (store: string, key: string) => Promise<unknown>) {
      const clear = vi.fn().mockResolvedValue(undefined);
      const put = vi.fn().mockResolvedValue(undefined);
      return {
        get: vi.fn().mockImplementation(getImpl ?? (() => Promise.resolve(undefined))),
        clear,
        put,
        transaction: vi.fn().mockReturnValue({
          objectStore: () => ({ clear, put }),
          done: Promise.resolve(),
        }),
      };
    }

    it('clears cache when remote timestamp differs even if date is identical', async () => {
      const mockDb = createMockDb((store, key) => {
        if (store === 'metadata' && key === 'version') return Promise.resolve('1700000000000');
        return Promise.resolve(undefined);
      });

      (processor as any).getDb = vi.fn().mockResolvedValue(mockDb);

      vi.spyOn(common, 'getPmtilesVersion').mockResolvedValueOnce('1700000099000');

      await (processor as any).checkRemoteDate('cloud');

      expect(mockDb.clear).toHaveBeenCalledWith();
      expect(mockDb.put).toHaveBeenCalledWith('1700000099000', 'version');
    });

    it('allows retry on subsequent calls if remote date fetch fails', async () => {
      const mockDb = createMockDb();
      (processor as any).getDb = vi.fn().mockResolvedValue(mockDb);

      // First attempt fails
      vi.spyOn(common, 'getPmtilesVersion').mockRejectedValueOnce(new Error('HTTP 500'));

      await (processor as any).checkRemoteDate('cloud');
      expect(mockDb.clear).not.toHaveBeenCalled();

      // Second attempt succeeds
      vi.spyOn(common, 'getPmtilesVersion').mockResolvedValueOnce('1700000099000');

      await (processor as any).checkRemoteDate('cloud');
      expect(mockDb.clear).toHaveBeenCalledWith();
      expect(mockDb.put).toHaveBeenCalledWith('1700000099000', 'version');
    });

    it('releases rawFeature after lazy decoding in getDecodedPolygon to free PBF buffer', () => {
      const mockRawFeature = {
        toFlatGeoGeometry: vi.fn().mockReturnValue({
          coords: new Float64Array([5.8, 45.1, 6.2, 45.1]),
          ends: new Uint32Array([4]),
        }),
      };
      const feat: any = {
        id: 999,
        tileX: 33,
        tileY: 22,
        extent: { xmin: 5.8, ymin: 45.1, xmax: 6.2, ymax: 45.1 },
        rawFeature: mockRawFeature,
      };

      const poly = (processor as any).getDecodedPolygon(feat);

      expect(mockRawFeature.toFlatGeoGeometry).toHaveBeenCalledWith(33, 22, 6);
      expect(poly.coords).toBeInstanceOf(Float64Array);
      expect(poly.coords.length).toBe(4);
      expect(feat.rawFeature).toBeUndefined();
      expect(feat.polygon).toBe(poly);
    });

    it('invalidates memory caches on remote version change even when IndexedDB is unavailable', async () => {
      (processor as any).getDb = vi.fn().mockResolvedValue(null);
      (processor as any).tileCache.set('tile-1', Promise.resolve([]));
      (processor as any).footprintCache.set(1, {} as any);

      const getVersionSpy = vi.spyOn(common, 'getPmtilesVersion').mockResolvedValueOnce('1000');
      await (processor as any).checkRemoteDate('cloud');
      expect((processor as any).tileCache.size).toBe(1);

      // Force next check after throttle reset with a new timestamp
      (processor as any).lastDateCheckTime = 0;
      getVersionSpy.mockResolvedValueOnce('2000');
      await (processor as any).checkRemoteDate('cloud');
      expect((processor as any).tileCache.size).toBe(0);
      expect((processor as any).footprintCache.size).toBe(0);
    });

    it('evicts retryable HTTP failures (e.g. 503) from tileCache and propagates error while keeping 404 cached', async () => {
      vi.spyOn(common, 'getPmtilesVersion').mockResolvedValue('1000');
      vi.spyOn(common, 'fetchPmtilesTile').mockRejectedValueOnce(new Error('HTTP 503'));
      await expect(processor.fetchDecodedTile(1, 2, 6, 'cloud')).rejects.toThrow('HTTP 503');
      expect((processor as any).tileCache.size).toBe(0);

      vi.spyOn(common, 'fetchPmtilesTile').mockRejectedValueOnce(new Error('HTTP 503'));
      const errRes = await processor.process({
        id: 1,
        tiles: [{ x: 1, y: 2, z: 6 }],
        bounds: { xmin: 5, ymin: 45, xmax: 6, ymax: 46 },
        maxAltitude: 3000,
        showClasses: [],
        showTypes: [],
        dateMs: Date.now(),
        tileServer: 'cloud',
      });
      expect(errRes.error).toContain('HTTP 503');
      expect(errRes.items).toEqual([]);

      vi.spyOn(common, 'fetchPmtilesTile').mockResolvedValueOnce(null);
      const res404 = await processor.fetchDecodedTile(3, 4, 6, 'cloud');
      expect(res404).toBeNull();
      expect((processor as any).tileCache.size).toBe(1);
    });

    it('bypasses IndexedDB without hanging when openDB is blocked and closes connection on blocking', async () => {
      vi.stubGlobal('indexedDB', {});
      try {
        let callbacks: idb.OpenDBCallbacks<unknown> | undefined;
        let resolveOpen!: (db: any) => void;
        vi.mocked(idb.openDB).mockImplementationOnce((_name, _version, cb) => {
          callbacks = cb;
          return new Promise((res) => {
            resolveOpen = res;
          });
        });

        const dbPromise = (processor as any).getDb();
        callbacks?.blocked?.(1, 2, {} as any);
        expect(await dbPromise).toBeNull();

        // Once the older tab closes and upgrade finishes, connection is adopted and closes cleanly on future blocking
        const close = vi.fn();
        resolveOpen({ close });
        await Promise.resolve();
        expect(await (processor as any).getDb()).toEqual({ close });

        callbacks?.blocking?.(2, 3, { target: { close } } as any);
        expect(close).toHaveBeenCalled();
        expect((processor as any).dbPromise).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('bounds tileCache to MAX_TILE_CACHE_SIZE with LRU eviction', async () => {
      const fetchSpy = vi.spyOn(common, 'fetchPmtilesTile').mockResolvedValue(null);

      for (let x = 0; x < MAX_TILE_CACHE_SIZE; x++) {
        await processor.fetchDecodedTile(x, 0, 6, 'cloud');
      }
      expect(fetchSpy).toHaveBeenCalledTimes(MAX_TILE_CACHE_SIZE);
      expect((processor as any).tileCache.size).toBe(MAX_TILE_CACHE_SIZE);

      // Re-fetching tile 0 hits cache and promotes it as most recently used.
      await processor.fetchDecodedTile(0, 0, 6, 'cloud');
      expect(fetchSpy).toHaveBeenCalledTimes(MAX_TILE_CACHE_SIZE);

      // Fetching one more tile evicts tile 1 (the least recently used), not tile 0.
      await processor.fetchDecodedTile(MAX_TILE_CACHE_SIZE, 0, 6, 'cloud');
      expect(fetchSpy).toHaveBeenCalledTimes(MAX_TILE_CACHE_SIZE + 1);
      expect((processor as any).tileCache.size).toBe(MAX_TILE_CACHE_SIZE);

      await processor.fetchDecodedTile(0, 0, 6, 'cloud');
      expect(fetchSpy).toHaveBeenCalledTimes(MAX_TILE_CACHE_SIZE + 1);

      await processor.fetchDecodedTile(1, 0, 6, 'cloud');
      expect(fetchSpy).toHaveBeenCalledTimes(MAX_TILE_CACHE_SIZE + 2);
    });
  });
});
