import Extent from '@arcgis/core/geometry/Extent';
import Point from '@arcgis/core/geometry/Point';
import SpatialReference from '@arcgis/core/geometry/SpatialReference';
import * as webMercatorUtils from '@arcgis/core/geometry/support/webMercatorUtils';
import { AIRSPACE_3D_TILE_ZOOM } from '@flyxc/common';
import { describe, expect, it, vi } from 'vitest';

import { createGroundSampler, getVisibleTileCoverage, MAX_TILES_3D } from './airspace3d-coverage';

function makeMockView(zoom: number, xmin = 5.5, ymin = 45.2, xmax = 6.5, ymax = 45.8) {
  return {
    zoom,
    center: new Point({ longitude: (xmin + xmax) / 2, latitude: (ymin + ymax) / 2, spatialReference: { wkid: 4326 } }),
    extent: new Extent({ xmin, ymin, xmax, ymax, spatialReference: { wkid: 4326 } }),
  } as any;
}

describe('getVisibleTileCoverage', () => {
  it('returns empty array when zoomed out below MIN_3D_ZOOM or missing extent', () => {
    expect(getVisibleTileCoverage(makeMockView(9.9)).tiles).toEqual([]);
    expect(getVisibleTileCoverage({ zoom: 10, extent: null, center: null } as any).tiles).toEqual([]);
    expect(getVisibleTileCoverage({ zoom: Number.NaN } as any).tiles).toEqual([]);
  });

  it('steps tile zoom down to cover wide/tilted frustum borders and caps at MAX_TILES_3D', () => {
    const view = makeMockView(10, 4.0, 44.0, 8.0, 47.0);
    const { tiles } = getVisibleTileCoverage(view);
    expect(tiles.length).toBeLessThanOrEqual(MAX_TILES_3D);
    expect(tiles[0].z).toBe(AIRSPACE_3D_TILE_ZOOM);

    // Very wide extent at zoom 10 uses AIRSPACE_3D_TILE_ZOOM (6) and still enforces MAX_TILES_3D sorted from center.
    const hugeView = makeMockView(10, -10.0, 35.0, 20.0, 55.0);
    const { tiles: cappedTiles } = getVisibleTileCoverage(hugeView);
    expect(cappedTiles).toHaveLength(MAX_TILES_3D);
    expect(cappedTiles[0].z).toBe(AIRSPACE_3D_TILE_ZOOM);

    // SceneView.visibleArea expands bounds beyond SceneView.extent alone while clamping horizon extremes.
    const tiltedView = {
      ...makeMockView(10, 5.5, 45.4, 6.5, 45.9),
      visibleArea: {
        extent: new Extent({ xmin: 5.5, ymin: 44.9, xmax: 6.5, ymax: 47.2, spatialReference: { wkid: 4326 } }),
      },
    } as any;
    const coverage = getVisibleTileCoverage(tiltedView);
    expect(coverage.bounds).not.toBeNull();
    // Clamped horizon ensures bounds expand towards the tilted visible area without overflowing the ~175km clamp
    expect(coverage.bounds!.ymax).toBeGreaterThan(46.0);
    expect(coverage.bounds!.ymin).toBeLessThanOrEqual(44.9);

    const horizonView = {
      ...makeMockView(10, 5.5, 45.4, 6.5, 45.9),
      visibleArea: {
        extent: new Extent({ xmin: -20, ymin: 30, xmax: 30, ymax: 60, spatialReference: { wkid: 4326 } }),
      },
    } as any;
    const clampedCoverage = getVisibleTileCoverage(horizonView);
    expect(clampedCoverage.bounds).not.toBeNull();
    expect(clampedCoverage.bounds!.xmin).toBeGreaterThan(-20);
    expect(clampedCoverage.bounds!.xmax).toBeLessThan(30);
    expect(clampedCoverage.bounds!.ymin).toBeGreaterThan(30);
    expect(clampedCoverage.bounds!.ymax).toBeLessThan(60);
  });

  it('converts WebMercator extents to geographic tile coordinates', () => {
    const [xmin, ymin] = webMercatorUtils.lngLatToXY(5.9, 45.4);
    const [xmax, ymax] = webMercatorUtils.lngLatToXY(6.2, 45.6);
    const view = {
      zoom: 10,
      center: new Point({ longitude: 6.05, latitude: 45.5, spatialReference: { wkid: 4326 } }),
      extent: new Extent({ xmin, ymin, xmax, ymax, spatialReference: SpatialReference.WebMercator }),
    } as any;

    const { tiles } = getVisibleTileCoverage(view);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles[0].z).toBe(AIRSPACE_3D_TILE_ZOOM);
  });
});

describe('createGroundSampler', () => {
  it('returns 0 when sampler is missing', () => {
    const sample = createGroundSampler(undefined);
    expect(sample(6, 45)).toBe(0);
  });

  it('reads WGS84 elevationAt directly and filters invalid/sentinel values', () => {
    const elevationAt = vi.fn((lon: number) => (lon === 1 ? -9999 : lon === 2 ? 25000 : lon === 3 ? Number.NaN : 850));
    const sample = createGroundSampler({
      noDataValue: -9999,
      spatialReference: { isWGS84: true, isWebMercator: false },
      elevationAt,
    } as any);

    expect(sample(6, 45)).toBe(850);
    expect(sample(1, 45)).toBe(0);
    expect(sample(2, 45)).toBe(0);
    expect(sample(3, 45)).toBe(0);

    const scaledSample = createGroundSampler(
      { noDataValue: -9999, spatialReference: { isWGS84: true, isWebMercator: false }, elevationAt } as any,
      2,
    );
    expect(scaledSample(6, 45)).toBe(425);
  });

  it('projects coordinates for WebMercator samplers and falls back to queryElevation for others', () => {
    const wmElevationAt = vi.fn(() => 420);
    const wmSample = createGroundSampler({
      noDataValue: -1,
      spatialReference: { isWGS84: false, isWebMercator: true },
      elevationAt: wmElevationAt,
    } as any);

    expect(wmSample(6, 45)).toBe(420);
    const [expectedX, expectedY] = webMercatorUtils.lngLatToXY(6, 45);
    expect(wmElevationAt).toHaveBeenCalledWith(expect.closeTo(expectedX, 4), expect.closeTo(expectedY, 4));

    const queryElevation = vi.fn(() => ({ z: 615 }));
    const otherSample = createGroundSampler({
      noDataValue: -1,
      spatialReference: { isWGS84: false, isWebMercator: false },
      queryElevation,
    } as any);

    expect(otherSample(6, 45)).toBe(615);
    expect(otherSample(7, 46)).toBe(615);
    expect(queryElevation).toHaveBeenCalledTimes(2);
    expect((queryElevation.mock.calls as any[][])[0][0]).toBe((queryElevation.mock.calls as any[][])[1][0]);
  });
});
