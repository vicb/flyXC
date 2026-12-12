## 1.3.0 (2026-12-12)

### 🚀 Features

- **vector-tile:** publish as @flyxc/vector-tile ([5e20af44](https://github.com/vicb/flyXC/commit/5e20af44))

### 🩹 Fixes

- **vector-tile:** throw on truncated geometries ([3a10e6e0](https://github.com/vicb/flyXC/commit/3a10e6e0))
- **vector-tile:** classify flat geo polygons from tile coordinates ([eccdf166](https://github.com/vicb/flyXC/commit/eccdf166))
- **vector-tile:** do not expose shared bbox tuples and typed arrays ([21021f40](https://github.com/vicb/flyXC/commit/21021f40))
- **vector-tile:** add .js extensions to relative imports ([14c6e43c](https://github.com/vicb/flyXC/commit/14c6e43c))

### 🔥 Performance

- **vector-tile:** do not copy the bbox in geoBbox() ([ed741760](https://github.com/vicb/flyXC/commit/ed741760))
- **vector-tile:** simplify toFlatGeoGeometry() ([3dd5c26b](https://github.com/vicb/flyXC/commit/3dd5c26b))

### ❤️ Thank You

- Victor Berchet @vicb

## 1.2.0

- Added `FlatGeoGeometry` and `FlatGeoPolygon` interfaces for zero-allocation contiguous TypedArray geometry pipelines.
- Added `classifyRingsFlat` and `signedAreaFlat` for flat coordinate ring winding calculation and polygon hierarchy determination.
- Added `Feature.toFlatGeoGeometry(x, y, zoom)` projecting geometries directly into `Float64Array` coords and `Uint32Array` ends.
- Added `Feature.toFlatGeoPolygons(x, y, zoom)` returning classified WGS84 polygons with `ringEnds` and `polygonEnds` in contiguous typed arrays.
- Re-exported `signedArea` and `signedAreaFlat` utilities.
- Optimized bundle for tree-shaking with `"sideEffects": false` and modular ESM chunk outputs.

## 1.1.0

- Added direct geographic coordinate accessors `Feature.toGeoPoints(x, y, zoom)`, `Feature.toGeoLines(x, y, zoom)`, and `Feature.toGeoPolygons(x, y, zoom)` returning WGS84 coordinates without GeoJSON wrapper allocations.
- Added fast geographic bounding box accessor `Feature.geoBbox(x, y, zoom)` returning `[minLon, minLat, maxLon, maxLat]` in $O(1)$ time by projecting bounding corners.
- Cached bounding box (`_bbox`) during geometry decoding (`readGeometry()`), enabling instant $O(1)$ `bbox()` and `geoBbox()` lookups after calling `loadGeometry`, `loadFlatGeometry`, `as*`, or `toGeo*`.
- Refactored `toGeoJSON()` to delegate internally to direct geographic coordinate accessors.
- Fixed `buildPolygons()` / `asPolygons()` to return an empty array `[]` instead of `[[]]` when a polygon feature contains no rings.

## 1.0.0

- Added generic property types for `VectorTile.getLayer<P>()`, `Layer.feature<P>()`, and `Feature.toGeoJSON<P>()`.
- Exported runtime `FeatureType` object alongside TypeScript union types.
- Made `Layer` iterable with `for (const feature of layer)` and `Array.from()`.
- Added inline coordinate transform callbacks `(x, y) => T` to geometry accessors (`loadGeometry`, `asPoints`, `asLines`, `asPolygons`).
- Added `Feature.loadFlatGeometry()` returning packed coordinates for WebGL and worker buffers.
- Hardened spec compliance and validation: layer bounds verification, integer index checks, bounded `ClosePath` commands, and prototype pollution protection.
- Reduced GC pressure with zero-`Point` GeoJSON projection, cached bounding boxes, and scratch buffer recycling.
- Optimized polygon area and bounding box calculations for CPU and register reuse.
- Migrated build and test toolchain to Vite (pure ESM output) and Vitest.
- Reorganized codebase into focused modules with colocated unit tests in `src/`.

## 0.3.0 - Oct 22, 2020

- Switch to [protobuf-ts](https://github.com/timostamm/protobuf-ts).
