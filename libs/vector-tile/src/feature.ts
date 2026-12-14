import type { BinaryReader } from '@bufbuild/protobuf/wire';
import type { Feature as GeoJSONFeature, Geometry as GeoJSONGeometry, Position } from 'geojson';

import { classifyRingsFlat, signedAreaFlat } from './classify.js';
import { Command, COMMAND_ID_MASK, FeatureTag, WIRE_TYPE_MASK } from './constants.js';
import { Point } from './point.js';
import type { FlatGeoGeometry, FlatGeometry, FlatGeoPolygon, GeoJSONFeatureGeometry, PropValues } from './types.js';

/**
 * Mapbox Vector Tile geometry types as defined in the MVT specification.
 */
export const FeatureType = {
  /** Unknown geometry type. */
  UNKNOWN: 0,
  /** Point or MultiPoint geometry. */
  POINT: 1,
  /** LineString or MultiLineString geometry. */
  LINESTRING: 2,
  /** Polygon or MultiPolygon geometry. */
  POLYGON: 3,
} as const;

/**
 * Union of possible MVT feature type values (`0 | 1 | 2 | 3`).
 */
export type FeatureType = (typeof FeatureType)[keyof typeof FeatureType];

const DEG_TO_RAD = Math.PI / 180;
// Inverse Web Mercator: lat = 2 * atan(exp(y)) - 90°, with the factor 2 folded into the radians to degrees conversion.
const TWO_RAD_TO_DEG = 360 / Math.PI;
// Scratch buffers reused across decodes to avoid growing new arrays for every feature. A decode takes them (nested
// decodes, i.e. from a transform callback, allocate their own) and gives them back unless they grew too large.
const MAX_SCRATCH_COORDS = 8192;
const MAX_SCRATCH_ENDS = 1024;
let scratchCoords: number[] | null = [];
let scratchEnds: number[] | null = [];

function releaseScratch(coords: number[], ends: number[]): void {
  if (coords.length <= MAX_SCRATCH_COORDS) {
    scratchCoords = coords;
  }
  if (ends.length <= MAX_SCRATCH_ENDS) {
    scratchEnds = ends;
  }
}

/**
 * Converts a tile x coordinate to a longitude.
 *
 * @param px - X coordinate in the tile.
 * @param x0 - X coordinate of the tile origin in the world (`tileX * extent`).
 * @param degScale - Degrees per tile unit (`360 / (extent * 2 ** zoom)`).
 * @returns The longitude in degrees.
 */
function tileToLon(px: number, x0: number, degScale: number): number {
  return (px + x0) * degScale - 180;
}

/**
 * Converts a tile y coordinate to a latitude (inverse Web Mercator).
 *
 * @param py - Y coordinate in the tile.
 * @param y0 - Y coordinate of the tile origin in the world (`tileY * extent`).
 * @param degScale - Degrees per tile unit (`360 / (extent * 2 ** zoom)`).
 * @returns The latitude in degrees.
 */
function tileToLat(py: number, y0: number, degScale: number): number {
  return TWO_RAD_TO_DEG * Math.atan(Math.exp((180 - (py + y0) * degScale) * DEG_TO_RAD)) - 90;
}

function mapRing<T>(
  coords: number[],
  start: number,
  end: number,
  transform?: (x: number, y: number) => T,
): (Point | T)[] {
  const ring = new Array<Point | T>((end - start) >> 1);
  if (transform) {
    for (let i = start, j = 0; i < end; i += 2, j++) {
      ring[j] = transform(coords[i], coords[i + 1]);
    }
  } else {
    for (let i = start, j = 0; i < end; i += 2, j++) {
      ring[j] = new Point(coords[i], coords[i + 1]);
    }
  }
  return ring;
}

/**
 * Represents a single feature within a vector tile layer.
 *
 * @typeParam P - Shape of the feature properties object.
 */
export class Feature<P = Record<string, PropValues>> {
  /** Optional identifier of the feature (decoded as a string). */
  readonly id?: string;
  /** Geometry type of the feature (Unknown, Point, LineString, or Polygon). */
  readonly type: FeatureType = FeatureType.UNKNOWN;
  /** Decoded key-value properties dictionary. */
  readonly properties: P = Object.create(null);

  private geometryOffset = 0;

  constructor(
    private reader: BinaryReader,
    end: number,
    keys: string[],
    values: Array<PropValues>,
    /** Coordinate resolution extent inherited from the layer (e.g. 4096). */
    public readonly extent: number,
  ) {
    while (reader.pos < end) {
      const tag = reader.uint32();
      if (tag == FeatureTag.Id) {
        this.id = reader.uint64().toString();
      } else if (tag == FeatureTag.Tags) {
        const tagsEnd = reader.uint32() + reader.pos;
        const props = this.properties as unknown as Record<string, PropValues>;
        while (reader.pos < tagsEnd) {
          props[keys[reader.uint32()]] = values[reader.uint32()];
        }
      } else if (tag == FeatureTag.Type) {
        this.type = reader.uint32() as FeatureType;
      } else if (tag == FeatureTag.Geometry) {
        this.geometryOffset = reader.pos;
        reader.pos = reader.uint32() + reader.pos;
      } else {
        reader.skip(tag & WIRE_TYPE_MASK);
      }
    }
  }

  /**
   * Decodes the geometry commands into flat buffers.
   *
   * `LineTo` before the first `MoveTo` is ignored and `ClosePath` appends the first vertex of the current ring.
   * Caches the bounding box when not already cached.
   *
   * @param coords - Receives the interleaved `[x0, y0, x1, y1, ...]` tile coordinates (may be longer than the data).
   * @param ends - Receives the end index in `coords` of each ring / line / point (may be longer than the data).
   * @returns The number of rings / lines / points written to `ends`.
   * @throws Error if the feature has no geometry, on an unknown command or a truncated geometry.
   */
  private readGeometry(coords: number[], ends: number[]): number {
    if (!this.geometryOffset) {
      throw new Error('feature has no geometry');
    }
    const reader = this.reader;
    reader.pos = this.geometryOffset;

    const end = reader.uint32() + reader.pos;
    let x = 0;
    let y = 0;
    let ci = 0;
    let ei = 0;
    let ringStart = -1;
    const trackBbox = !this._bbox;
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;

    while (reader.pos < end) {
      const cmdLen = reader.uint32();
      const cmd = cmdLen & COMMAND_ID_MASK;
      let count = cmdLen >>> 3;
      if (count == 0) {
        continue;
      }

      if (cmd == Command.MoveTo) {
        while (count-- > 0 && reader.pos < end) {
          x += reader.sint32();
          y += reader.sint32();
          if (trackBbox) {
            if (x > xMax) xMax = x;
            if (x < xMin) xMin = x;
            if (y > yMax) yMax = y;
            if (y < yMin) yMin = y;
          }
          if (ringStart >= 0) {
            ends[ei++] = ci;
          }
          ringStart = ci;
          coords[ci++] = x;
          coords[ci++] = y;
        }
      } else if (cmd == Command.LineTo) {
        if (ringStart >= 0) {
          while (count-- > 0 && reader.pos < end) {
            x += reader.sint32();
            y += reader.sint32();
            if (trackBbox) {
              if (x > xMax) xMax = x;
              if (x < xMin) xMin = x;
              if (y > yMax) yMax = y;
              if (y < yMin) yMin = y;
            }
            coords[ci++] = x;
            coords[ci++] = y;
          }
        } else {
          while (count-- > 0 && reader.pos < end) {
            x += reader.sint32();
            y += reader.sint32();
          }
        }
      } else if (cmd == Command.ClosePath) {
        if (ringStart >= 0) {
          coords[ci++] = coords[ringStart];
          coords[ci++] = coords[ringStart + 1];
        }
      } else {
        throw new Error(`unknown command ${cmd}`);
      }
    }

    // The coordinate loops only check the bounds before reading x: y may have been read past the end.
    if (reader.pos !== end) {
      throw new Error('truncated geometry');
    }

    if (ringStart >= 0) {
      ends[ei++] = ci;
    }

    if (trackBbox) {
      this._bbox = [xMin, yMin, xMax, yMax];
    }

    return ei;
  }

  private buildPoints<T>(transform?: (x: number, y: number) => T): (Point | T)[] {
    const coords = scratchCoords || [];
    const ends = scratchEnds || [];
    scratchCoords = scratchEnds = null;
    try {
      const numPoints = this.readGeometry(coords, ends);
      const points = new Array<Point | T>(numPoints);
      let start = 0;
      if (transform) {
        for (let r = 0; r < numPoints; r++) {
          points[r] = transform(coords[start], coords[start + 1]);
          start = ends[r];
        }
      } else {
        for (let r = 0; r < numPoints; r++) {
          points[r] = new Point(coords[start], coords[start + 1]);
          start = ends[r];
        }
      }
      return points;
    } finally {
      releaseScratch(coords, ends);
    }
  }

  private buildRings<T>(transform?: (x: number, y: number) => T): (Point | T)[][] {
    const coords = scratchCoords || [];
    const ends = scratchEnds || [];
    scratchCoords = scratchEnds = null;
    try {
      const numRings = this.readGeometry(coords, ends);
      const lines = new Array<(Point | T)[]>(numRings);
      let start = 0;
      for (let r = 0; r < numRings; r++) {
        const end = ends[r];
        lines[r] = mapRing(coords, start, end, transform);
        start = end;
      }
      return lines;
    } finally {
      releaseScratch(coords, ends);
    }
  }

  private buildPolygons<T>(transform?: (x: number, y: number) => T): (Point | T)[][][] {
    const coords = scratchCoords || [];
    const ends = scratchEnds || [];
    scratchCoords = scratchEnds = null;
    try {
      const numRings = this.readGeometry(coords, ends);
      if (numRings == 0) {
        return [];
      }
      if (numRings == 1) {
        return [[mapRing(coords, 0, ends[0], transform)]];
      }

      const polygons: (Point | T)[][][] = [];
      let polygon: (Point | T)[][] | null = null;
      let ccw: boolean | undefined;
      let start = 0;

      for (let r = 0; r < numRings; r++) {
        const end = ends[r];
        const area = signedAreaFlat(coords, start, end);
        if (area != 0) {
          if (ccw === undefined) {
            ccw = area < 0;
          }
          if (ccw === area < 0) {
            if (polygon) {
              polygons.push(polygon);
            }
            polygon = [mapRing(coords, start, end, transform)];
          } else {
            polygon?.push(mapRing(coords, start, end, transform));
          }
        }
        start = end;
      }

      if (polygon) {
        polygons.push(polygon);
      }

      return polygons;
    } finally {
      releaseScratch(coords, ends);
    }
  }

  /**
   * Lazily decodes the feature geometry as a flat coordinate buffer.
   *
   * Highly optimized for WebGL buffers and worker serialization with minimal GC allocations.
   *
   * @returns An object with flat `coords` (`[x0, y0, x1, y1, ...]`) and `ends` indices.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  loadFlatGeometry(): FlatGeometry {
    const coords = scratchCoords || [];
    const ends = scratchEnds || [];
    scratchCoords = scratchEnds = null;
    try {
      const numRings = this.readGeometry(coords, ends);
      const numCoords = numRings ? ends[numRings - 1] : 0;
      return {
        coords: coords.slice(0, numCoords),
        ends: ends.slice(0, numRings),
      };
    } finally {
      releaseScratch(coords, ends);
    }
  }

  /**
   * Lazily decodes the feature geometry and projects it into flat WGS84 coordinates.
   *
   * Highly optimized for WebGL, WebAssembly, and Worker transfers with contiguous typed arrays.
   *
   * @param x - Tile column (X) in the Web Mercator tile pyramid.
   * @param y - Tile row (Y) in the Web Mercator tile pyramid.
   * @param zoom - Zoom level of the tile.
   * @returns An object with interleaved WGS84 `coords` (`Float64Array`) and component `ends` (`Uint32Array`).
   *   The arrays are newly allocated and safe to mutate or transfer.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  toFlatGeoGeometry(x: number, y: number, zoom: number): FlatGeoGeometry {
    return this.projectFlat(x, y, zoom, false);
  }

  /**
   * Decodes and projects the geometry into flat WGS84 typed arrays, optionally classifying the polygon rings.
   *
   * The rings are classified from the tile coordinates: the projection maps the vertices but not the straight edges,
   * so the winding of thin rings could flip once projected.
   *
   * @param x - Tile column (X) in the Web Mercator tile pyramid.
   * @param y - Tile row (Y) in the Web Mercator tile pyramid.
   * @param zoom - Zoom level of the tile.
   * @param classify - Whether to compute `polygonEnds`.
   * @returns The projected `coords`, the ring `ends` and, when `classify` is set, the `polygonEnds`.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  private projectFlat(
    x: number,
    y: number,
    zoom: number,
    classify: boolean,
  ): FlatGeoGeometry & { polygonEnds?: Uint32Array } {
    const coords = scratchCoords || [];
    const ends = scratchEnds || [];
    scratchCoords = scratchEnds = null;
    try {
      const numRings = this.readGeometry(coords, ends);
      const numCoords = numRings ? ends[numRings - 1] : 0;
      const geoCoords = new Float64Array(numCoords);
      const geoEnds = new Uint32Array(numRings);
      for (let r = 0; r < numRings; r++) {
        geoEnds[r] = ends[r];
      }

      const x0 = this.extent * x;
      const y0 = this.extent * y;
      const degScale = this.degScale(zoom);
      for (let i = 0; i < numCoords; i += 2) {
        geoCoords[i] = tileToLon(coords[i], x0, degScale);
        geoCoords[i + 1] = tileToLat(coords[i + 1], y0, degScale);
      }

      return classify
        ? { coords: geoCoords, ends: geoEnds, polygonEnds: classifyRingsFlat(coords, geoEnds) }
        : { coords: geoCoords, ends: geoEnds };
    } finally {
      releaseScratch(coords, ends);
    }
  }

  /**
   * Lazily decodes the feature geometry into rings of Points.
   *
   * @returns Array of rings where each ring is an array of `Point` instances.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  loadGeometry(): Point[][];
  /**
   * Lazily decodes the feature geometry, applying a coordinate transform callback to each vertex.
   *
   * @typeParam T - Target coordinate representation type.
   * @param transform - Callback mapping `(x, y)` tile coordinates to transformed vertex values.
   * @returns Array of rings where each ring is an array of transformed vertices `T`.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  loadGeometry<T>(transform: (x: number, y: number) => T): T[][];
  loadGeometry<T>(transform?: (x: number, y: number) => T): (Point | T)[][] {
    return this.buildRings(transform);
  }

  private _bbox?: [number, number, number, number];

  /**
   * Computes and returns the 2D bounding box of the geometry in tile coordinates as `[xMin, yMin, xMax, yMax]`.
   *
   * The computation is cached, a new tuple is returned on each call.
   * Coordinates that are not part of the decoded geometry (`LineTo` before the first `MoveTo`) are ignored.
   *
   * @returns The bounding box `[xMin, yMin, xMax, yMax]`, `[Infinity, Infinity, -Infinity, -Infinity]` for an empty geometry.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  bbox(): [number, number, number, number] {
    const bbox = this.cachedBbox();
    return [bbox[0], bbox[1], bbox[2], bbox[3]];
  }

  private cachedBbox(): [number, number, number, number] {
    return (this._bbox ??= this.computeBbox());
  }

  private computeBbox(): [number, number, number, number] {
    if (!this.geometryOffset) {
      throw new Error('feature has no geometry');
    }

    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;

    const reader = this.reader;
    reader.pos = this.geometryOffset;

    const end = reader.uint32() + reader.pos;
    let x = 0;
    let y = 0;
    // Matches `readGeometry()`: `LineTo` coordinates are only part of the geometry after a `MoveTo`.
    let started = false;

    while (reader.pos < end) {
      const cmdLen = reader.uint32();
      const cmd = cmdLen & COMMAND_ID_MASK;
      let count = cmdLen >>> 3;
      if (count == 0) {
        continue;
      }

      if (cmd == Command.MoveTo || cmd == Command.LineTo) {
        if (cmd == Command.MoveTo) {
          started = true;
        }
        while (count-- > 0 && reader.pos < end) {
          x += reader.sint32();
          y += reader.sint32();
          if (started) {
            if (x > xMax) xMax = x;
            if (x < xMin) xMin = x;
            if (y > yMax) yMax = y;
            if (y < yMin) yMin = y;
          }
        }
      } else if (cmd != Command.ClosePath) {
        throw new Error(`unknown command ${cmd}`);
      }
    }

    if (reader.pos !== end) {
      throw new Error('truncated geometry');
    }

    return [xMin, yMin, xMax, yMax];
  }

  /**
   * Computes and returns the 2D bounding box of the geometry in WGS84 coordinates
   * as `[minLon, minLat, maxLon, maxLat]`.
   *
   * Projects the corners of the tile bounding box (see `bbox()`, cached), without decoding the geometry again.
   *
   * @param x - Tile column (X) in the Web Mercator tile pyramid.
   * @param y - Tile row (Y) in the Web Mercator tile pyramid.
   * @param zoom - Zoom level of the tile.
   * @returns The bounding box `[minLon, minLat, maxLon, maxLat]`, `[Infinity, Infinity, -Infinity, -Infinity]` for an
   *   empty geometry.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  geoBbox(x: number, y: number, zoom: number): [minLon: number, minLat: number, maxLon: number, maxLat: number] {
    const [xMin, yMin, xMax, yMax] = this.cachedBbox();
    if (xMin > xMax) {
      return [Infinity, Infinity, -Infinity, -Infinity];
    }
    const x0 = this.extent * x;
    const y0 = this.extent * y;
    const degScale = this.degScale(zoom);
    // The tile y axis points south: yMin is the northernmost latitude.
    return [
      tileToLon(xMin, x0, degScale),
      tileToLat(yMax, y0, degScale),
      tileToLon(xMax, x0, degScale),
      tileToLat(yMin, y0, degScale),
    ];
  }

  private degScale(zoom: number): number {
    return 360 / (this.extent * 2 ** zoom);
  }

  private createProjector(x: number, y: number, zoom: number): (px: number, py: number) => Position {
    const x0 = this.extent * x;
    const y0 = this.extent * y;
    const degScale = this.degScale(zoom);
    return (px: number, py: number): Position => [tileToLon(px, x0, degScale), tileToLat(py, y0, degScale)];
  }

  /**
   * Projects and converts the feature to a GeoJSON Feature object in WGS84 coordinates.
   *
   * @typeParam Props - Type of the GeoJSON feature properties. Defaults to `P`.
   * @typeParam Geom - Type of the GeoJSON geometry. Defaults to `GeoJSONFeatureGeometry`.
   * @param x - Tile column (X) in the Web Mercator tile pyramid.
   * @param y - Tile row (Y) in the Web Mercator tile pyramid.
   * @param zoom - Zoom level of the tile.
   * @returns A GeoJSON `Feature` with projected WGS84 coordinates `[longitude, latitude]`.
   * @throws Error if the feature type is unknown, the feature has no geometry or the geometry is malformed.
   */
  toGeoJSON<Props = P, Geom extends GeoJSONGeometry | null = GeoJSONFeatureGeometry>(
    x: number,
    y: number,
    zoom: number,
  ): GeoJSONFeature<Geom, Props> {
    let coordinates: any;
    let type: string;

    switch (this.type) {
      case FeatureType.POINT:
        type = 'Point';
        coordinates = this.toGeoPoints(x, y, zoom)!;
        break;

      case FeatureType.LINESTRING:
        type = 'LineString';
        coordinates = this.toGeoLines(x, y, zoom)!;
        break;

      case FeatureType.POLYGON:
        type = 'Polygon';
        coordinates = this.toGeoPolygons(x, y, zoom)!;
        break;

      default:
        throw new Error('Unknown feature type');
    }

    if (coordinates.length == 1) {
      coordinates = coordinates[0];
    } else {
      type = 'Multi' + type;
    }

    const result = {
      type: 'Feature',
      geometry: {
        type,
        coordinates,
      },
      properties: this.properties,
    } as unknown as GeoJSONFeature<Geom, Props>;

    if (this.id != null) {
      result.id = this.id;
    }

    return result;
  }

  /**
   * Projects and returns the geometry as WGS84 points
   * if `type === FeatureType.POINT`, or `null` otherwise.
   *
   * @param x - Tile column (X) in the Web Mercator tile pyramid.
   * @param y - Tile row (Y) in the Web Mercator tile pyramid.
   * @param zoom - Zoom level of the tile.
   * @returns Array of points in [longitude, latitude] coordinates, or null.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  toGeoPoints(x: number, y: number, zoom: number): Position[] | null {
    return this.type === FeatureType.POINT ? (this.buildPoints(this.createProjector(x, y, zoom)) as Position[]) : null;
  }

  /**
   * Projects and returns the geometry as WGS84 line strings
   * if `type === FeatureType.LINESTRING`, or `null` otherwise.
   *
   * @param x - Tile column (X) in the Web Mercator tile pyramid.
   * @param y - Tile row (Y) in the Web Mercator tile pyramid.
   * @param zoom - Zoom level of the tile.
   * @returns Array of line strings in [longitude, latitude] coordinates, or null.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  toGeoLines(x: number, y: number, zoom: number): Position[][] | null {
    return this.type === FeatureType.LINESTRING
      ? (this.buildRings(this.createProjector(x, y, zoom)) as Position[][])
      : null;
  }

  /**
   * Projects and returns the geometry as classified WGS84 polygons (exterior rings followed by holes)
   * if `type === FeatureType.POLYGON`, or `null` otherwise.
   *
   * @param x - Tile column (X) in the Web Mercator tile pyramid.
   * @param y - Tile row (Y) in the Web Mercator tile pyramid.
   * @param zoom - Zoom level of the tile.
   * @returns Array of polygons in [longitude, latitude] coordinates, or null.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  toGeoPolygons(x: number, y: number, zoom: number): Position[][][] | null {
    return this.type === FeatureType.POLYGON
      ? (this.buildPolygons(this.createProjector(x, y, zoom)) as Position[][][])
      : null;
  }

  /**
   * Projects and returns the geometry as classified WGS84 polygons in contiguous typed arrays,
   * or `null` if `type !== FeatureType.POLYGON`.
   *
   * The rings are classified from the tile coordinates, like `asPolygons()` and `toGeoPolygons()`.
   *
   * @param x - Tile column (X) in the Web Mercator tile pyramid.
   * @param y - Tile row (Y) in the Web Mercator tile pyramid.
   * @param zoom - Zoom level of the tile.
   * @returns An object with WGS84 `coords` (`Float64Array`), `ringEnds` (`Uint32Array`), and `polygonEnds` (`Uint32Array`), or null.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  toFlatGeoPolygons(x: number, y: number, zoom: number): FlatGeoPolygon | null {
    if (this.type !== FeatureType.POLYGON) {
      return null;
    }
    const { coords, ends, polygonEnds } = this.projectFlat(x, y, zoom, true);
    return { coords, ringEnds: ends, polygonEnds: polygonEnds! };
  }

  /**
   * Returns the geometry as points if `type === FeatureType.POINT`, or `null` otherwise.
   *
   * @returns Array of `Point` instances, or `null` if the feature is not a point.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  asPoints(): Point[] | null;
  /**
   * Returns the geometry as transformed points if `type === FeatureType.POINT`, or `null` otherwise.
   *
   * @typeParam T - Target coordinate representation type.
   * @param transform - Callback mapping `(x, y)` tile coordinates to transformed vertex values.
   * @returns Array of transformed coordinates `T`, or `null` if the feature is not a point.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  asPoints<T>(transform: (x: number, y: number) => T): T[] | null;
  asPoints<T>(transform?: (x: number, y: number) => T): (Point | T)[] | null {
    return this.type == FeatureType.POINT ? this.buildPoints(transform) : null;
  }

  /**
   * Returns the geometry as line strings if `type === FeatureType.LINESTRING`, or `null` otherwise.
   *
   * @returns Array of lines (each an array of `Point` instances), or `null` if the feature is not a linestring.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  asLines(): Point[][] | null;
  /**
   * Returns the geometry as transformed line strings if `type === FeatureType.LINESTRING`, or `null` otherwise.
   *
   * @typeParam T - Target coordinate representation type.
   * @param transform - Callback mapping `(x, y)` tile coordinates to transformed vertex values.
   * @returns Array of lines (each an array of transformed coordinates `T`), or `null` if the feature is not a linestring.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  asLines<T>(transform: (x: number, y: number) => T): T[][] | null;
  asLines<T>(transform?: (x: number, y: number) => T): (Point | T)[][] | null {
    return this.type == FeatureType.LINESTRING ? this.buildRings(transform) : null;
  }

  /**
   * Returns the geometry as classified polygons if `type === FeatureType.POLYGON`, or `null` otherwise.
   *
   * Each polygon is an array of rings:
   * - Index 0: Exterior boundary ring.
   * - Index 1+: Interior hole rings.
   *
   * @returns Array of polygons, or `null` if the feature is not a polygon.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  asPolygons(): Point[][][] | null;
  /**
   * Returns the geometry as classified polygons with transformed vertices if `type === FeatureType.POLYGON`, or `null` otherwise.
   *
   * @typeParam T - Target coordinate representation type.
   * @param transform - Callback mapping `(x, y)` tile coordinates to transformed vertex values.
   * @returns Array of polygons, or `null` if the feature is not a polygon.
   * @throws Error if the feature has no geometry or the geometry is malformed.
   */
  asPolygons<T>(transform: (x: number, y: number) => T): T[][][] | null;
  asPolygons<T>(transform?: (x: number, y: number) => T): (Point | T)[][][] | null {
    return this.type == FeatureType.POLYGON ? this.buildPolygons(transform) : null;
  }
}
