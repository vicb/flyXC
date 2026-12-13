import { liveProtoToTrack, LiveTrackFlag, NO_GROUND_ALTITUDE, protos, trackerIdByName } from '@flyxc/common';
import { describe, expect, it } from 'vitest';

import { FixType, trackToFeatures } from './live-track-geojson';

describe('Create GeoJSON features', () => {
  it('should support an empty track', () => {
    expect(trackToFeatures(liveProtoToTrack(protos.LiveTrack.create()), 10)).toEqual([]);
  });

  describe('Single segment', () => {
    it('should work with a single point', () => {
      const track = liveProtoToTrack({
        id: 123,
        timeSec: [10],
        lon: [11],
        lat: [21],
        alt: [31],
        gndAlt: [NO_GROUND_ALTITUDE],
        flags: [trackerIdByName.flyme],
        extra: {},
      });

      expect(trackToFeatures(track, 10)).toMatchInlineSnapshot(`
        [
          {
            "geometry": {
              "coordinates": [
                11,
                21,
                31,
              ],
              "type": "Point",
            },
            "properties": {
              "alt": 31,
              "fixType": 1,
              "gndAlt": undefined,
              "heading": 0,
              "index": 0,
              "isUfo": false,
              "name": undefined,
              "pilotId": "123",
              "timeSec": 10,
            },
            "type": "Feature",
          },
        ]
      `);
    });

    it('should add a point for end', () => {
      const track = liveProtoToTrack({
        id: 123,
        timeSec: [1, 10, 20, 30, 40, 50, 60],
        lon: [11, 110, 120, 130, 140, 150, 160],
        lat: [21, 210, 220, 230, 240, 250, 260],
        alt: [31, 310, 320, 330, 340, 350, 360],
        gndAlt: Array(7).fill(NO_GROUND_ALTITUDE),
        flags: [
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
        ],
        extra: {},
      });

      expect(trackToFeatures(track, 10)).toMatchInlineSnapshot(`
        [
          {
            "geometry": {
              "coordinates": [
                160,
                260,
                360,
              ],
              "type": "Point",
            },
            "properties": {
              "alt": 360,
              "fixType": 1,
              "gndAlt": undefined,
              "heading": 166,
              "index": 6,
              "isUfo": false,
              "name": undefined,
              "pilotId": "123",
              "timeSec": 60,
            },
            "type": "Feature",
          },
          {
            "geometry": {
              "coordinates": [
                [
                  11,
                  21,
                  31,
                ],
                [
                  110,
                  210,
                  310,
                ],
                [
                  120,
                  220,
                  320,
                ],
                [
                  130,
                  230,
                  330,
                ],
                [
                  140,
                  240,
                  340,
                ],
                [
                  150,
                  250,
                  350,
                ],
                [
                  160,
                  260,
                  360,
                ],
              ],
              "type": "LineString",
            },
            "properties": {
              "id": "123",
              "isEmergency": false,
              "isUfo": false,
              "last": true,
              "lastTimeSec": 60,
            },
            "type": "Feature",
          },
        ]
      `);
    });

    it('should use gndAlt from LiveTrack when available', () => {
      const track = liveProtoToTrack({
        id: 123,
        timeSec: [1, 10, 20],
        lon: [11, 12, 13],
        lat: [21, 22, 23],
        alt: [31, 32, 33],
        gndAlt: [99, 200, 300],
        flags: [trackerIdByName.flyme, trackerIdByName.flyme, trackerIdByName.flyme],
        extra: {
          1: { message: 'p1' },
        },
      });

      const features = trackToFeatures(track, 10).filter((f) => f.geometry.type === 'Point');
      expect(features).toHaveLength(2);
      expect(features[0].properties.gndAlt).toBe(200);
      expect(features[1].properties.gndAlt).toBe(300);
    });

    it('should add points for messages', () => {
      const track = liveProtoToTrack({
        id: 123,
        timeSec: [1, 10, 20, 30, 40, 50, 60],
        lon: [11, 110, 120, 130, 140, 150, 160],
        lat: [21, 210, 220, 230, 240, 250, 260],
        alt: [31, 310, 320, 330, 340, 350, 360],
        gndAlt: Array(7).fill(NO_GROUND_ALTITUDE),
        flags: [
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
        ],
        extra: {
          1: { message: 'test' },
          2: { speed: 20 },
        },
      });

      expect(trackToFeatures(track, 10)).toContainEqual({
        geometry: {
          coordinates: [110, 210, 310],
          type: 'Point',
        },
        properties: {
          alt: 310,
          fixType: FixType.message,
          gndAlt: undefined,
          index: 1,
          isUfo: false,
          name: undefined,
          pilotId: '123',
          timeSec: 10,
        },
        type: 'Feature',
      });
    });

    it('should add points for emergency', () => {
      const track = liveProtoToTrack({
        id: 123,
        timeSec: [1, 10, 20, 30, 40, 50, 60],
        lon: [11, 110, 120, 130, 140, 150, 160],
        lat: [21, 210, 220, 230, 240, 250, 260],
        alt: [31, 310, 320, 330, 340, 350, 360],
        gndAlt: Array(7).fill(NO_GROUND_ALTITUDE),
        flags: [
          trackerIdByName.flyme,
          trackerIdByName.flyme | LiveTrackFlag.Emergency,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
        ],
        extra: {},
      });

      expect(trackToFeatures(track, 10)).toContainEqual({
        geometry: {
          coordinates: [110, 210, 310],
          type: 'Point',
        },
        properties: {
          alt: 310,
          fixType: FixType.emergency,
          gndAlt: undefined,
          index: 1,
          isUfo: false,
          name: undefined,
          pilotId: '123',
          timeSec: 10,
        },
        type: 'Feature',
      });
    });
  });

  describe('Multiple segments', () => {
    it('should split segments', () => {
      const track = liveProtoToTrack({
        id: 123,
        timeSec: [1, 10, 20, 100, 140, 150, 160],
        lon: [11, 110, 120, 130, 140, 150, 160],
        lat: [21, 210, 220, 230, 240, 250, 260],
        alt: [31, 310, 320, 330, 340, 350, 360],
        gndAlt: Array(7).fill(NO_GROUND_ALTITUDE),
        flags: [
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
          trackerIdByName.flyme,
        ],
        extra: {},
      });

      expect(trackToFeatures(track, 1)).toMatchInlineSnapshot(`
        [
          {
            "geometry": {
              "coordinates": [
                [
                  11,
                  21,
                  31,
                ],
                [
                  110,
                  210,
                  310,
                ],
                [
                  120,
                  220,
                  320,
                ],
              ],
              "type": "LineString",
            },
            "properties": {
              "id": "123",
              "isEmergency": false,
              "isUfo": false,
              "last": false,
              "lastTimeSec": 20,
            },
            "type": "Feature",
          },
          {
            "geometry": {
              "coordinates": [
                160,
                260,
                360,
              ],
              "type": "Point",
            },
            "properties": {
              "alt": 360,
              "fixType": 1,
              "gndAlt": undefined,
              "heading": 166,
              "index": 6,
              "isUfo": false,
              "name": undefined,
              "pilotId": "123",
              "timeSec": 160,
            },
            "type": "Feature",
          },
          {
            "geometry": {
              "coordinates": [
                [
                  130,
                  230,
                  330,
                ],
                [
                  140,
                  240,
                  340,
                ],
                [
                  150,
                  250,
                  350,
                ],
                [
                  160,
                  260,
                  360,
                ],
              ],
              "type": "LineString",
            },
            "properties": {
              "id": "123",
              "isEmergency": false,
              "isUfo": false,
              "last": true,
              "lastTimeSec": 160,
            },
            "type": "Feature",
          },
        ]
      `);
    });
  });
});
