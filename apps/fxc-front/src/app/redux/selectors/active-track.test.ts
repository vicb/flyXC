import { describe, expect, it } from 'vitest';

import { selectActiveLiveTrack, selectIsLiveTrackSelected } from '../live-track-slice';
import {
  selectActiveTrack,
  selectActiveTrackId,
  selectActiveTracks,
  selectAirspaceDate,
  selectTrackColor,
} from './active-track';
import { createBaseState, createMockLiveTrack, createMockTrack } from './test-helpers';

describe('active track selectors', () => {
  const { track, liveTrack, baseState } = createBaseState();

  it('selects the recorded track when no live track is selected', () => {
    expect(selectIsLiveTrackSelected(baseState)).toBe(false);
    expect(selectActiveTrack(baseState)).toBe(track);
    expect(selectActiveTracks(baseState)).toEqual([track]);
    expect(selectActiveTrackId(baseState)).toBe('1-0');
    expect(selectTrackColor(baseState)(track)).toBe('#FF0000');
  });

  it('selects the live track and its contrast color when currentLiveId is set', () => {
    const stateWithLive = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };

    expect(selectIsLiveTrackSelected(stateWithLive)).toBe(true);
    expect(selectActiveTrack(stateWithLive)?.id).toBe('42');
    expect(selectActiveTracks(stateWithLive)).toHaveLength(1);
    expect(selectActiveTrackId(stateWithLive)).toBe('42');
    expect(selectTrackColor(stateWithLive)(liveTrack)).toBeDefined();
    expect(selectTrackColor(stateWithLive)(liveTrack)).not.toBe('#FF0000');
  });

  it('slices only the active segment after a gap in selectActiveLiveTrack', () => {
    const liveTrackWithGap = createMockLiveTrack(
      99,
      [1000, 1100, 10000, 10100],
      [500, 600, 1500, 1600],
      [400, 500, 1200, 1300],
    );
    const state = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '99',
        tracks: {
          ids: ['99'],
          entities: { '99': liveTrackWithGap },
        },
      },
    };

    const active = selectActiveLiveTrack(state);
    expect(active).toBeDefined();
    expect(active?.timeSec).toEqual([10000, 10100]);
    expect(active?.alt).toEqual([1500, 1600]);
    expect(active?.gndAlt).toEqual([1200, 1300]);
    expect(active?.minTimeSec).toBe(10000);
    expect(active?.maxTimeSec).toBe(10100);
  });

  it('lazily populates vx and vz for active live and recorded tracks and caches by reference', () => {
    const recordedWithoutTelemetry = { ...track };
    delete recordedWithoutTelemetry.vx;
    delete recordedWithoutTelemetry.vz;
    delete recordedWithoutTelemetry.minVx;
    delete recordedWithoutTelemetry.maxVx;
    delete recordedWithoutTelemetry.minVz;
    delete recordedWithoutTelemetry.maxVz;

    const stateRecorded = {
      ...baseState,
      track: {
        ...baseState.track,
        tracks: { ids: [track.id], entities: { [track.id]: recordedWithoutTelemetry } },
      },
    };
    const activeRecorded1 = selectActiveTrack(stateRecorded);
    const activeRecorded2 = selectActiveTrack(stateRecorded);
    expect(activeRecorded1?.vx).toHaveLength(3);
    expect(activeRecorded1?.vz).toHaveLength(3);
    expect(activeRecorded1).toBe(activeRecorded2);
    expect(selectActiveTracks(stateRecorded)[0]).toBe(activeRecorded1);

    const stateWithLive = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };
    const activeLive1 = selectActiveTrack(stateWithLive);
    const activeLive2 = selectActiveTrack(stateWithLive);
    expect(activeLive1?.vx).toEqual([0, 0, 0]);
    expect(activeLive1?.vz).toEqual([3, -2, -2]);
    expect(activeLive1).toBe(activeLive2);
  });

  it('uses uploaded track start time for selectAirspaceDate and keeps the same Date reference when overrides are unchanged', () => {
    const referenceTimeMs = new Date('2025-07-15T12:00:00Z').getTime();
    const withRef = { ...baseState, airspace: { ...baseState.airspace, referenceTimeMs } };
    expect(selectAirspaceDate(withRef).getTime()).toBe(1000 * 1000);

    const stateWithLive = {
      ...withRef,
      liveTrack: {
        ...withRef.liveTrack,
        currentLiveId: '42',
      },
    };
    const liveDate1 = selectAirspaceDate(stateWithLive);
    expect(liveDate1.getTime()).toBe(referenceTimeMs);

    // Same summer overrides 30 min later -> returns the exact same Date reference.
    const liveDate2 = selectAirspaceDate({
      ...stateWithLive,
      airspace: { ...stateWithLive.airspace, referenceTimeMs: referenceTimeMs + 1800_000 },
    });
    expect(liveDate2).toBe(liveDate1);

    // Crossing into winter overrides -> returns a new Date instance.
    const winterMs = new Date('2025-01-15T12:00:00Z').getTime();
    const winterDate = selectAirspaceDate({
      ...stateWithLive,
      airspace: { ...stateWithLive.airspace, referenceTimeMs: winterMs },
    });
    expect(winterDate).not.toBe(liveDate1);
    expect(winterDate.getTime()).toBe(winterMs);

    const emptyTrack = createMockTrack('empty', [], []);
    const stateWithEmptyTrack = {
      ...withRef,
      track: {
        ...withRef.track,
        currentTrackId: 'empty',
        tracks: { ids: ['empty'], entities: { empty: emptyTrack } },
      },
    };
    expect(selectAirspaceDate(stateWithEmptyTrack).getTime()).toBe(referenceTimeMs);
  });
});
