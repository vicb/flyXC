import { describe, expect, it, vi } from 'vitest';

import { setTimeSec } from '../redux/app-slice';
import { setCurrentLiveId } from '../redux/live-track-slice';
import { createBaseState, createMockLiveTrack } from '../redux/selectors/test-helpers';
import { setCurrentTrackId } from '../redux/track-slice';
import { handleMapClick, scrubToClosestTrackFix, selectLiveTrackAt } from './track-click';

describe('track-click', () => {
  const { track, liveTrack, baseState } = createBaseState();

  it('scrubs recorded tracks by dispatching setTimeSec before setCurrentTrackId', () => {
    const dispatch = vi.fn();
    const handled = scrubToClosestTrackFix(dispatch, [track], 45.0, 6.0);

    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls[0][0]).toEqual(setTimeSec(1000));
    expect(dispatch.mock.calls[1][0]).toEqual(setCurrentTrackId('1-0'));
  });

  it('scrubs live tracks by dispatching setTimeSec before setCurrentLiveId', () => {
    const dispatch = vi.fn();
    const handled = scrubToClosestTrackFix(dispatch, [liveTrack], 45.5, 6.5);

    expect(handled).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls[0][0]).toEqual(setTimeSec(2000));
    expect(dispatch.mock.calls[1][0]).toEqual(setCurrentLiveId('42'));
  });

  it('returns false and dispatches nothing when no fix is within 10 km', () => {
    const dispatch = vi.fn();
    const handled = scrubToClosestTrackFix(dispatch, [track, liveTrack], 10.0, 10.0);

    expect(handled).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('handleMapClick scrubs active live track without deselecting it, and switches to closer recorded track', () => {
    const stateWithLive = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };

    // Click near the active live track (45.5, 6.5) -> scrubs live track
    const dispatchLive = vi.fn();
    handleMapClick(dispatchLive, stateWithLive, 45.5, 6.5);
    expect(dispatchLive.mock.calls.map((c) => c[0])).toEqual([setTimeSec(2000), setCurrentLiveId('42')]);

    // Click near recorded track (45.0, 6.0) -> switches to recorded track
    const dispatchRecorded = vi.fn();
    handleMapClick(dispatchRecorded, stateWithLive, 45.0, 6.0);
    expect(dispatchRecorded.mock.calls.map((c) => c[0])).toEqual([setTimeSec(1000), setCurrentTrackId('1-0')]);
  });

  it('handleMapClick deselects active live track on empty map click and is a no-op when none is selected', () => {
    const stateWithLive = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        currentLiveId: '42',
      },
    };

    const dispatchDeselect = vi.fn();
    handleMapClick(dispatchDeselect, stateWithLive, 10.0, 10.0);
    expect(dispatchDeselect).toHaveBeenCalledTimes(1);
    expect(dispatchDeselect).toHaveBeenCalledWith(setCurrentLiveId(undefined));

    const dispatchNoop = vi.fn();
    handleMapClick(dispatchNoop, baseState, 10.0, 10.0);
    expect(dispatchNoop).not.toHaveBeenCalled();
  });

  it('selectLiveTrackAt scrubs active segment of a clicked live track and falls back when out of range or without coords', () => {
    const multiSegLive = createMockLiveTrack(99, [1000, 1100, 10000, 10100], [500, 600, 1500, 1600]);
    multiSegLive.lat = [45.0, 45.0, 46.0, 46.0];
    multiSegLive.lon = [6.0, 6.0, 7.0, 7.0];
    const state = {
      ...baseState,
      liveTrack: {
        ...baseState.liveTrack,
        tracks: { ids: ['99'], entities: { '99': multiSegLive } },
        currentLiveId: undefined,
      },
    };

    // Click on the active segment (46.0, 7.0) -> scrubs to 10000 and selects '99'
    const dispatchActive = vi.fn();
    selectLiveTrackAt(dispatchActive, state, '99', 46.0, 7.0);
    expect(dispatchActive.mock.calls.map((c) => c[0])).toEqual([setTimeSec(10000), setCurrentLiveId('99')]);

    // Click on the active segment when already selected -> reuses active segment and scrubs
    const stateAlreadySelected = {
      ...state,
      liveTrack: {
        ...state.liveTrack,
        currentLiveId: '99',
      },
    };
    const dispatchSelected = vi.fn();
    selectLiveTrackAt(dispatchSelected, stateAlreadySelected, '99', 46.0, 7.0);
    expect(dispatchSelected.mock.calls.map((c) => c[0])).toEqual([setTimeSec(10000), setCurrentLiveId('99')]);

    // Click on the old dashed segment (45.0, 6.0) -> > 10km from active segment, falls back to plain select
    const dispatchOld = vi.fn();
    selectLiveTrackAt(dispatchOld, state, '99', 45.0, 6.0);
    expect(dispatchOld).toHaveBeenCalledTimes(1);
    expect(dispatchOld).toHaveBeenCalledWith(setCurrentLiveId('99'));

    // Without coordinates -> falls back to plain select
    const dispatchNoCoords = vi.fn();
    selectLiveTrackAt(dispatchNoCoords, state, '99');
    expect(dispatchNoCoords).toHaveBeenCalledTimes(1);
    expect(dispatchNoCoords).toHaveBeenCalledWith(setCurrentLiveId('99'));
  });
});
