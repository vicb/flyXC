import { describe, expect, it } from 'vitest';

import { selectLookAtLatLonAlt, selectTrackLatLonAlt } from './position';
import { createBaseState, createMockTrack } from './test-helpers';

describe('position selectors', () => {
  const { baseState } = createBaseState();

  const stateEmpty = {
    ...baseState,
    track: {
      tracks: { ids: [], entities: {} },
      currentTrackId: undefined,
      fetching: false,
    },
    liveTrack: {
      ...baseState.liveTrack,
      currentLiveId: undefined,
    },
  };

  it('samples lat/lon/alt from active live track or recorded track', () => {
    const stateWithLive = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };
    expect(selectTrackLatLonAlt(stateWithLive)(2100)).toEqual({
      lat: 45.5,
      lon: 6.5,
      alt: 2500,
    });
    expect(selectTrackLatLonAlt(baseState)(1100)).toEqual({
      lat: 45.0,
      lon: 6.0,
      alt: 1800,
    });
    expect(selectTrackLatLonAlt(stateEmpty)(1000)).toBeUndefined();
  });

  it('samples lookAt coordinates when present on recorded track and falls back to track position otherwise', () => {
    // The camera (lookAt) position differs from the track position.
    const trackWithLookAt = {
      ...createMockTrack('look', [1000, 1200], [1500, 1700]),
      lookAtLat: [46.0, 46.0],
      lookAtLon: [7.0, 7.0],
    };
    const stateWithLookAt = {
      ...baseState,
      track: {
        tracks: { ids: ['look'], entities: { look: trackWithLookAt } },
        currentTrackId: 'look',
        fetching: false,
      },
    };
    expect(selectLookAtLatLonAlt(stateWithLookAt)(1100)).toEqual({
      lat: 46.0,
      lon: 7.0,
      alt: 1600,
    });
    expect(selectLookAtLatLonAlt(stateEmpty)(1100)).toBeUndefined();

    const stateWithLive = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };
    expect(selectLookAtLatLonAlt(stateWithLive)(2100)).toEqual({
      lat: 45.5,
      lon: 6.5,
      alt: 2500,
    });

    const trackNoLookAt = createMockTrack('no-look', [1000, 1200], [1500, 1700]);
    delete trackNoLookAt.lookAtLat;
    delete trackNoLookAt.lookAtLon;
    const stateNoLookAt = {
      ...baseState,
      track: {
        tracks: { ids: ['no-look'], entities: { 'no-look': trackNoLookAt } },
        currentTrackId: 'no-look',
        fetching: false,
      },
    };
    expect(selectLookAtLatLonAlt(stateNoLookAt)(1100)).toEqual({
      lat: 45.0,
      lon: 6.0,
      alt: 1600,
    });
  });
});
