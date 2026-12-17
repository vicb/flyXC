import { describe, expect, it } from 'vitest';

import { decodePolyline, encodePolyline } from './encode';

describe('polyline codec', () => {
  const samplePoints = [
    { lat: 38.5, lng: -120.2 },
    { lat: 40.7, lng: -120.95 },
    { lat: 43.252, lng: -126.453 },
  ];
  const expectedEncoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

  it('encodes coordinates matching Google Encoded Polyline format', () => {
    expect(encodePolyline(samplePoints)).toBe(expectedEncoded);
    expect(encodePolyline(samplePoints.map(({ lat, lng }) => ({ lat, lon: lng })))).toBe(expectedEncoded);
  });

  it('decodes Google Encoded Polyline format to { lat, lng } points', () => {
    const decoded = decodePolyline(expectedEncoded);
    expect(decoded).toHaveLength(3);
    expect(decoded[0]).toEqual({ lat: 38.5, lng: -120.2 });
    expect(decoded[1]).toEqual({ lat: 40.7, lng: -120.95 });
    expect(decoded[2]).toEqual({ lat: 43.252, lng: -126.453 });
  });

  it('handles empty input', () => {
    expect(encodePolyline([])).toBe('');
    expect(decodePolyline('')).toEqual([]);
  });

  it('quantizes coordinates before delta calculation', () => {
    const encoded = encodePolyline([
      { lat: 0.000004, lng: 0 },
      { lat: 0.000008, lng: 0 },
    ]);
    expect(decodePolyline(encoded)).toEqual([
      { lat: 0, lng: 0 },
      { lat: 0.00001, lng: 0 },
    ]);
  });

  it('discards an unmatched trailing scalar when decoding', () => {
    expect(decodePolyline('???')).toEqual([{ lat: 0, lng: 0 }]);
  });
});
