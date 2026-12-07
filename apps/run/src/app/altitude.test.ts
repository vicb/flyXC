import { readFileSync } from 'node:fs';
import path from 'node:path';

import { diffDecodeTrack, getAltitudeFromTile, protos, TILE_PIXELS } from '@flyxc/common';
import { nodeTileDecoder } from '@flyxc/common-node';

import { fetchGroundAltitude } from './altitude';

function readTrack(filename: string): protos.Track {
  const pbf = readFileSync(path.join(__dirname, 'fixtures', filename));
  const { metaTrackGroups } = protos.MetaTrackGroupsAndRoute.fromBinary(new Uint8Array(pbf));

  expect(metaTrackGroups).toHaveLength(1);
  expect(metaTrackGroups[0].trackGroupBin).not.toBeNull();
  const trackGroup = protos.TrackGroup.fromBinary(metaTrackGroups[0].trackGroupBin);

  expect(trackGroup.tracks).toHaveLength(1);
  return diffDecodeTrack(trackGroup.tracks[0]);
}

describe('Altitude', () => {
  it('should retrieve a track gnd altitude', async () => {
    const track = readTrack('570kms.pbf');
    expect(await fetchGroundAltitude(track)).toMatchSnapshot();
  });

  describe('WebP decoding and altitude parsing', () => {
    it('should decode a Mapterhorn terrarium tile and parse altitude correctly for Mont Blanc', async () => {
      // Tile 9/265/182 (512x512) contains Mont Blanc in France (45.8326° N, 6.8652° E).
      const webp = readFileSync(path.join(__dirname, 'fixtures', 'x265y182z9.webp'));
      const tile = await nodeTileDecoder(webp.buffer.slice(webp.byteOffset, webp.byteOffset + webp.byteLength));

      expect(tile).toBeInstanceOf(Int16Array);
      expect(tile?.length).toBe(TILE_PIXELS);

      // Verify the altitude at the pixel (391, 252) corresponding to Mont Blanc.
      expect(getAltitudeFromTile(tile!, 391, 252)).toBe(4780);
    });
  });
});
