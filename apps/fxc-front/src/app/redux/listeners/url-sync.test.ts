// @vitest-environment jsdom
import { combineReducers, configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it } from 'vitest';

import { getUrlParamValues, ParamNames } from '../../logic/history';
import { reducer as plannerReducer, setLeague, setRoute, setSpeedKmh } from '../planner-slice';
import { reducer as trackReducer, removeTracksByGroupIds } from '../track-slice';
import { setupUrlSyncListener, withUrlSyncPaused } from './url-sync';

function createTestStore() {
  const listenerMiddleware = createListenerMiddleware();
  setupUrlSyncListener(listenerMiddleware.startListening as any);

  return configureStore({
    reducer: combineReducers({
      planner: plannerReducer,
      track: trackReducer,
    }) as any,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({ serializableCheck: false, immutableCheck: false }).prepend(listenerMiddleware.middleware),
  });
}

describe('url-sync listener', () => {
  beforeEach(() => {
    window.history.replaceState(1, '', '/?id=10&id=20');
  });

  it('updates URL params on normal planner and track dispatches', () => {
    const store = createTestStore();

    store.dispatch(setSpeedKmh(25));
    expect(getUrlParamValues(ParamNames.speed)).toEqual(['25.0']);

    store.dispatch(setRoute('abcd'));
    expect(getUrlParamValues(ParamNames.route)).toEqual(['abcd']);

    store.dispatch(setRoute(''));
    expect(getUrlParamValues(ParamNames.route)).toEqual([]);

    store.dispatch(setLeague('xc'));
    expect(getUrlParamValues(ParamNames.league)).toEqual(['xc']);

    store.dispatch(removeTracksByGroupIds([10]));
    expect(getUrlParamValues(ParamNames.groupId)).toEqual(['20']);
    expect(window.history.state).toBe(1);
  });

  it('does not update URL params when paused via withUrlSyncPaused, then resumes afterward', () => {
    const store = createTestStore();

    withUrlSyncPaused(() => {
      store.dispatch(setSpeedKmh(30));
      store.dispatch(setRoute('efgh'));
      store.dispatch(setLeague('fr'));
      store.dispatch(removeTracksByGroupIds([10]));
    });

    expect(store.getState().planner.speedKmh).toBe(30);
    expect(store.getState().planner.route).toBe('efgh');
    expect(store.getState().planner.league).toBe('fr');

    // URL must remain untouched.
    expect(window.location.search).toBe('?id=10&id=20');

    // URL sync resumes normally after withUrlSyncPaused returns.
    store.dispatch(setSpeedKmh(22));
    expect(getUrlParamValues(ParamNames.speed)).toEqual(['22.0']);
  });
});
