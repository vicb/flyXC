# @flyxc/terrarium-webp

[![npm](https://img.shields.io/npm/v/@flyxc/terrarium-webp)](https://www.npmjs.com/package/@flyxc/terrarium-webp)
[![license](https://img.shields.io/npm/l/@flyxc/terrarium-webp)](./LICENSE)

Fast WebAssembly decoder for [Terrarium](https://github.com/tilezen/joerd/blob/master/docs/formats.md#terrarium)
elevation tiles encoded as lossless WebP (e.g. [Mapterhorn](https://mapterhorn.com/) tiles). Tiles are decoded to an
`Int16Array` of elevations in meters, in Node.js, browsers and Cloudflare Workers.

- **Small**: 35 KiB of wasm, 15 KiB brotli including the JavaScript. A lossless only build of
  [libwebp](https://chromium.googlesource.com/webm/libwebp) 1.6.0, without Emscripten glue code.
- **Fast**: WebAssembly SIMD, the Terrarium to elevation conversion runs inside wasm. ~3.2 ms per 512x512 tile, 1.2x
  to 1.3x faster than `@jsquash/webp` + a JavaScript conversion.
- **Low garbage**: the wasm buffers are reused across calls. `decodeTerrariumInto()` writes to a caller provided array
  instead of allocating a new elevation array.
- **Zero config**: the right way to load the wasm is selected for each environment (Node.js, Vite, webpack, Workers).
- Used by [flyXC](https://flyxc.app) to compute the ground elevation of flight tracks.

## Install

```sh
npm install @flyxc/terrarium-webp
```

## Quick start

```ts
import { createDecoder } from '@flyxc/terrarium-webp';

// Create one decoder and reuse it for all the tiles.
const decoder = await createDecoder();

const response = await fetch('https://tiles.mapterhorn.com/12/2126/1461.webp');
const tile = decoder.decodeTerrarium(await response.arrayBuffer());
if (tile) {
  const { width, height, elevations } = tile; // elevations: Int16Array, row major, in meters
  console.log(elevations[(height / 2) * width + width / 2]);
}
```

The same code works in Node.js, browsers and web workers. Cloudflare Workers use the same API but must fetch the tiles
inside a request handler, see [Cloudflare Workers](#cloudflare-workers).

## Where to get tiles: Mapterhorn

[Mapterhorn](https://mapterhorn.com/) publishes open terrain data as Terrarium encoded 512x512 lossless WebP tiles:

- Global coverage from zoom 0 to 12 (~19 m per pixel at the equator at z12), up to zoom 17 in some areas (see the
  [coverage map](https://mapterhorn.com/coverage)).
- Single tiles: `https://tiles.mapterhorn.com/{z}/{x}/{y}.webp`
  ([TileJSON](https://tiles.mapterhorn.com/tilejson.json)).
- [PMTiles archives](https://mapterhorn.com/data-access/) for bulk downloads, offline use or self-hosting (use
  `pmtiles extract` to download an area).
- Commercial and non-commercial use is allowed in accordance with the source data licenses. Many sources require an
  attribution: link to [mapterhorn.com/attribution](https://mapterhorn.com/attribution). Attributing Mapterhorn itself
  is not required but appreciated. See the [FAQ](https://mapterhorn.com/faq/).

Be nice to the tile server: cache the decoded tiles instead of downloading them again.

Any other source of Terrarium encoded lossless WebP tiles works. Lossy WebP and PNG tiles (e.g. AWS Terrain Tiles)
are not supported.

## Recipes

### Elevation at a location

Project the location to a Web Mercator tile and a pixel in this tile:

```ts
import { createDecoder } from '@flyxc/terrarium-webp';

const TILE_SIZE = 512;

function lonLatToTilePixel(lon: number, lat: number, zoom: number) {
  const worldSize = TILE_SIZE * 2 ** zoom;
  const sin = Math.min(Math.max(Math.sin((lat * Math.PI) / 180), -0.9999), 0.9999);
  const x = Math.min(Math.max(((lon + 180) / 360) * worldSize, 0), worldSize - 1);
  const y = Math.min(Math.max((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * worldSize, 0), worldSize - 1);
  return {
    x: Math.floor(x / TILE_SIZE),
    y: Math.floor(y / TILE_SIZE),
    px: Math.floor(x % TILE_SIZE),
    py: Math.floor(y % TILE_SIZE),
  };
}

const decoder = await createDecoder();

async function getElevation(lon: number, lat: number, zoom = 12): Promise<number | undefined> {
  const { x, y, px, py } = lonLatToTilePixel(lon, lat, zoom);
  const response = await fetch(`https://tiles.mapterhorn.com/${zoom}/${x}/${y}.webp`);
  if (!response.ok) {
    return undefined;
  }
  const tile = decoder.decodeTerrarium(await response.arrayBuffer(), { width: TILE_SIZE, height: TILE_SIZE });
  return tile?.elevations[py * tile.width + px];
}

console.log(await getElevation(6.8652, 45.8326)); // Mont Blanc, ~4800 m
```

See [examples/elevation.ts](./examples/elevation.ts).

### Tiles from a PMTiles archive

```ts
import { PMTiles } from 'pmtiles';

const archive = new PMTiles('https://download.mapterhorn.com/planet.pmtiles');
const result = await archive.getZxy(z, x, y);
const tile = result && decoder.decodeTerrarium(result.data);
```

### Caching tiles without allocating

`decodeTerrarium()` returns a new `Int16Array` (512 KiB for a 512x512 tile). When tiles are cached and evicted
continuously, decode into the arrays of the evicted tiles with `decodeTerrariumInto()`: no new elevation array, no major GC.

```ts
const target = pool.pop() ?? new Int16Array(512 * 512);
if (decoder.decodeTerrariumInto(webp, target, { width: 512, height: 512 })) {
  cache.set(key, target); // push the evicted arrays back to `pool`
}
```

See [examples/tile-cache.ts](./examples/tile-cache.ts) for a complete LRU cache.

### Synchronous initialization (Node.js)

```ts
import { createDecoderSync } from '@flyxc/terrarium-webp/node';

const decoder = createDecoderSync();
```

`createDecoderSync()` is also exported from the main entry point in Node.js and Cloudflare Workers. In Workers, import
it from `@flyxc/terrarium-webp`: the `/node` entry point would bypass the `workerd` one and require `nodejs_compat`. It
is not available in browsers, where the wasm is fetched asynchronously.

### Cloudflare Workers

Nothing to configure: Wrangler resolves the `workerd` entry point, which imports the `.wasm` file as a module (Workers
can not compile wasm from bytes).

```ts
import { createDecoder } from '@flyxc/terrarium-webp';

let decoder: Awaited<ReturnType<typeof createDecoder>> | undefined;

export default {
  async fetch(request: Request): Promise<Response> {
    decoder ??= await createDecoder();
    const response = await fetch('https://tiles.mapterhorn.com/9/265/182.webp');
    const tile = decoder.decodeTerrarium(await response.arrayBuffer());
    return Response.json({ elevation: tile?.elevations[0] });
  },
};
```

### Custom loading

Use `TerrariumDecoder` to control how the wasm module is loaded, e.g. from a CDN or with a pre-compiled module. The
`.wasm` file is exported as `@flyxc/terrarium-webp/webp.wasm`.

```ts
import { TerrariumDecoder } from '@flyxc/terrarium-webp';
// Vite: get the URL of the asset.
import wasmUrl from '@flyxc/terrarium-webp/webp.wasm?url';

const decoder = await TerrariumDecoder.create(fetch(wasmUrl));
// Or from bytes / a compiled module:
// await TerrariumDecoder.create(bytes);
// TerrariumDecoder.fromModule(module);
```

## How the wasm module is loaded

The package uses [conditional exports](https://nodejs.org/api/packages.html#conditional-exports) to pick the best
strategy for each environment:

| condition | environments                                                        | wasm loading                                                                                            |
| --------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `workerd` | Cloudflare Workers (Wrangler)                                       | `import module from '../wasm/webp.wasm'`, compiled by Wrangler                                          |
| `node`    | Node.js, Bun, Deno, bundlers targeting Node.js (Vite SSR, esbuild)  | inlined in the JavaScript (base64), no file system access: works bundled or not                         |
| `default` | browsers and web workers with a bundler (Vite, webpack, Parcel ...) | separate asset, `fetch(new URL('../wasm/webp.wasm', import.meta.url))` + `WebAssembly.compileStreaming` |

Vite, webpack and Parcel detect the `new URL('...', import.meta.url)` pattern and emit the `.wasm` file as an asset.
esbuild and Rollup do not: import the asset URL (esbuild `--loader:.wasm=file`, Rollup `@rollup/plugin-url`) and
use [custom loading](#custom-loading), e.g. with esbuild:

```ts
import { TerrariumDecoder } from '@flyxc/terrarium-webp';
// TypeScript: `declare module '*.wasm' { const url: string; export default url; }`
import wasmUrl from '@flyxc/terrarium-webp/webp.wasm';

const decoder = await TerrariumDecoder.create(fetch(wasmUrl));
```

## API

### `createDecoder(): Promise<TerrariumDecoder>`

Creates a decoder, loading the wasm module as described above.

### `createDecoderSync(): TerrariumDecoder`

Synchronously creates a decoder. Node.js (`@flyxc/terrarium-webp/node`) and Cloudflare Workers (main entry point)
only.

### `class TerrariumDecoder`

| member                                        | description                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `static create(source)`                       | Creates a decoder from a `Response` (or a promise of), the wasm bytes or a compiled module |
| `static fromModule(module)`                   | Synchronously creates a decoder from a compiled `WebAssembly.Module`                       |
| `decodeTerrarium(data, options?)`             | Returns `{ width, height, elevations }`, `elevations` is a new `Int16Array`                |
| `decodeTerrariumInto(data, target, options?)` | Writes the elevations into `target`, returns `{ width, height }`                           |
| `decodeTerrariumView(data, options?)`         | Returns `{ width, height, elevations }`, `elevations` is a view over the wasm memory       |
| `libwebpVersion`                              | `"1.6.0"`                                                                                  |
| `dispose()`                                   | Releases the wasm instance and its memory                                                  |

- `data` is the WebP file content (`ArrayBuffer` or any `ArrayBufferView`, e.g. a `Uint8Array` or a Node.js `Buffer`).
- `options` is `{ width?: number; height?: number }`: images with a different size are rejected before being decoded.
- `target` must hold at least `width * height` elements.
- The decode methods return `null` when the image can not be decoded: invalid data, lossy WebP, unexpected size or
  `target` too small (`target` is not modified then).
- The view returned by `decodeTerrariumView()` is only valid until the next call on the decoder. Copy what you need
  before decoding another tile.

Elevations are computed as `R * 256 + G + B / 256 - 32768`, rounded to the nearest integer and clamped to
`[-32768, 32767]`.

### Types

`TerrariumTile` (`{ width, height, elevations }`), `TileSize` (`{ width, height }`), `DecodeOptions` and
`WasmSource` (accepted by `TerrariumDecoder.create()`).

## Lifetime and memory

Each decoder owns a wasm instance with its own memory (2.75 MiB, enough for 512x512 tiles, it grows for bigger
images). Decoding is synchronous, create **one decoder** for the app and reuse it for every tile.

Call `dispose()` when the decoder is no longer needed. The decoder throws if it is used afterwards. Dropping all the
references to the decoder has the same effect once it is garbage collected. Note that a view returned by
`decodeTerrariumView()` keeps the whole wasm memory alive.

## Requirements

- WebAssembly SIMD: Chrome 91+, Firefox 89+, Safari 16.4+, Node.js 16.4+ (the package requires Node.js 22+). The
  module fails to compile on engines without SIMD support.
- Lossless WebP only.

## Benchmarks

512x512 Mapterhorn tiles, Node.js 26, Apple M3 Pro:

|                                         |      wasm | wasm brotli | JS brotli | total brotli |
| --------------------------------------- | --------: | ----------: | --------: | -----------: |
| `@jsquash/webp` 1.5.0 (libwebp 1.0.2)   | 134.7 KiB |    39.1 KiB |   9.2 KiB |     48.2 KiB |
| `@flyxc/terrarium-webp` (libwebp 1.6.0) |  35.3 KiB |    12.5 KiB |   2.6 KiB |     15.1 KiB |

| case                                    | ms/tile | tiles/s | ArrayBuffers / decode | major GCs / 1000 decodes |
| --------------------------------------- | ------: | ------: | --------------------: | -----------------------: |
| `@jsquash/webp` + JavaScript conversion |    3.94 |     274 |               1.5 MiB |                       15 |
| `decodeTerrarium()`                     |    3.19 |     335 |             512.0 KiB |                        5 |
| `decodeTerrariumInto()` (reused array)  |    3.21 |     338 |                   0 B |                        0 |

Most of the remaining time is spent in the (scalar) entropy decoding of the WebP bitstream. See
[CONTRIBUTING.md](./CONTRIBUTING.md) to run the benchmarks.

## License

MIT. The wasm module is compiled from [libwebp](https://chromium.googlesource.com/webm/libwebp), BSD-3-Clause, see
[LICENSE-libwebp](./LICENSE-libwebp).

The tiles used by the tests and the benchmarks come from [Mapterhorn](https://mapterhorn.com/attribution).
