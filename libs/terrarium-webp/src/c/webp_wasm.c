// Minimal libwebp API exported to JavaScript to decode lossless Terrarium tiles.
//
// All buffers live in the WebAssembly linear memory. JavaScript allocates them with `webp_malloc`,
// writes/reads them through typed array views over `WebAssembly.Memory` and frees them with `webp_free`.
//
// Images are decoded by calling the lossless (VP8L) decoder directly rather than through `WebPDecode*()` so that
// the linker drops the whole lossy (VP8) decoder. Lossy images are rejected.

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <wasm_simd128.h>

#include "src/dec/vp8_dec.h"
#include "src/dec/vp8li_dec.h"
#include "src/dec/webpi_dec.h"
#include "src/webp/decode.h"

#define EXPORT __attribute__((used, visibility("default")))

// Allocates `size` bytes in the linear memory.
EXPORT void* webp_malloc(size_t size) { return malloc(size); }

// Frees memory allocated with `webp_malloc`.
EXPORT void webp_free(void* ptr) { free(ptr); }

// Returns the libwebp decoder version as 0xMMmmpp.
EXPORT int webp_version(void) { return WebPGetDecoderVersion(); }

// Returns `(width << 16) | height`, or 0 when the header is invalid or the image is not a lossless still image (so
// that no output buffer is allocated for images that can not be decoded).
EXPORT uint32_t webp_get_info(const uint8_t* data, size_t size) {
  WebPBitstreamFeatures features;
  if (WebPGetFeatures(data, size, &features) != VP8_STATUS_OK || features.format != 2 || features.has_animation) {
    return 0;
  }
  return ((uint32_t)features.width << 16) | (uint32_t)features.height;
}

// Decodes a lossless still image into a caller provided BGRA buffer (`width * 4` bytes per row).
// Returns `(width << 16) | height` on success, 0 on failure (invalid or lossy image, buffer too small).
static uint32_t decode_lossless_bgra(const uint8_t* data, size_t size, uint8_t* out, size_t out_size) {
  WebPHeaderStructure headers = {0};
  headers.data = data;
  headers.data_size = size;
  headers.have_all_data = 1;
  if (WebPParseHeaders(&headers) != VP8_STATUS_OK || !headers.is_lossless) {
    return 0;
  }

  WebPDecBuffer output;
  if (!WebPInitDecBuffer(&output)) {
    return 0;
  }
  WebPDecParams params;
  WebPResetDecParams(&params);
  params.output = &output;

  VP8Io io;
  if (!VP8InitIo(&io)) {
    return 0;
  }
  io.data = headers.data + headers.offset;
  io.data_size = headers.data_size - headers.offset;
  // The VP8L decoder only uses `opaque` to retrieve the params (it emits the rows itself).
  io.opaque = &params;

  uint32_t result = 0;
  VP8LDecoder* const dec = VP8LNew();
  if (dec == NULL) {
    return 0;
  }
  if (VP8LDecodeHeader(dec, &io)) {
    // BGRA is the native libwebp lossless pixel format, the output conversion is a plain copy.
    output.colorspace = MODE_BGRA;
    output.is_external_memory = 1;
    output.u.RGBA.rgba = out;
    output.u.RGBA.stride = io.width * 4;
    output.u.RGBA.size = out_size;
    // Validates the external buffer size.
    if (WebPAllocateDecBuffer(io.width, io.height, NULL, &output) == VP8_STATUS_OK && VP8LDecodeImage(dec)) {
      result = ((uint32_t)io.width << 16) | (uint32_t)io.height;
    }
  }
  VP8LDelete(dec);
  return result;
}

// Converts `num_pixels` BGRA pixels (little endian uint32 0xAARRGGBB) to Terrarium elevations in place.
//
// elevation = R * 256 + G + B / 256 - 32768, rounded to the nearest integer and clamped to int16.
// The output (2 bytes/px) is written at the start of the buffer; it never overtakes the input (4 bytes/px).
static void bgra_to_terrarium_in_place(uint8_t* buffer, size_t num_pixels) {
  const uint32_t* src = (const uint32_t*)buffer;
  int16_t* dst = (int16_t*)buffer;
  const v128_t mask_rg = wasm_i32x4_splat(0xffff);
  const v128_t mask_round = wasm_i32x4_splat(1);
  const v128_t offset = wasm_i32x4_splat(32768);
  size_t i = 0;
  for (; i + 8 <= num_pixels; i += 8) {
    const v128_t p0 = wasm_v128_load(src + i);
    const v128_t p1 = wasm_v128_load(src + i + 4);
    v128_t e0 = wasm_v128_and(wasm_u32x4_shr(p0, 8), mask_rg);
    v128_t e1 = wasm_v128_and(wasm_u32x4_shr(p1, 8), mask_rg);
    e0 = wasm_i32x4_add(e0, wasm_v128_and(wasm_u32x4_shr(p0, 7), mask_round));
    e1 = wasm_i32x4_add(e1, wasm_v128_and(wasm_u32x4_shr(p1, 7), mask_round));
    e0 = wasm_i32x4_sub(e0, offset);
    e1 = wasm_i32x4_sub(e1, offset);
    // Signed saturation clamps +32768 to 32767.
    wasm_v128_store(dst + i, wasm_i16x8_narrow_i32x4(e0, e1));
  }
  for (; i < num_pixels; ++i) {
    const uint32_t p = src[i];
    const int32_t e = (int32_t)((p >> 8) & 0xffff) + (int32_t)((p >> 7) & 1) - 32768;
    dst[i] = (int16_t)(e > 32767 ? 32767 : e);
  }
}

// Decodes a lossless Terrarium encoded WebP into int16 elevations (meters).
//
// `buffer` must hold at least `width * height * 4` bytes. On success the first `width * height * 2` bytes
// contain the elevations (row major, int16 little endian).
// Returns `(width << 16) | height` on success, 0 on failure (invalid or lossy image, buffer too small).
EXPORT uint32_t webp_decode_terrarium(const uint8_t* data, size_t size, uint8_t* buffer, size_t buffer_size) {
  const uint32_t packed = decode_lossless_bgra(data, size, buffer, buffer_size);
  if (packed != 0) {
    bgra_to_terrarium_in_place(buffer, (size_t)(packed >> 16) * (packed & 0xffff));
  }
  return packed;
}
