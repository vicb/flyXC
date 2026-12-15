// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addUrlParamValue,
  addUrlParamValues,
  deleteUrlParam,
  deleteUrlParamValue,
  getCurrentUrl,
  getUrlParamValues,
  ParamNames,
  pushCurrentState,
  setUrlParamValue,
} from './history';

describe('history', () => {
  beforeEach(() => {
    window.history.replaceState(3, '', '/?id=10&id=20');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('getUrlParamValues reads params without calling replaceState or mutating history.state', () => {
    const replaceSpy = vi.spyOn(window.history, 'replaceState');

    expect(getUrlParamValues(ParamNames.groupId)).toEqual(['10', '20']);
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(window.history.state).toBe(3);
  });

  it('addUrlParamValue and addUrlParamValues preserve numeric history.state and avoid duplicates', () => {
    addUrlParamValue(ParamNames.groupId, '20');
    addUrlParamValues(ParamNames.groupId, [30, 40]);

    expect(getCurrentUrl().searchParams.getAll(ParamNames.groupId)).toEqual(['10', '20', '30', '40']);
    expect(window.history.state).toBe(3);
  });

  it('setUrlParamValue, deleteUrlParamValue, and deleteUrlParam preserve numeric history.state', () => {
    setUrlParamValue(ParamNames.speed, '25.0');
    expect(getCurrentUrl().searchParams.get(ParamNames.speed)).toBe('25.0');
    expect(window.history.state).toBe(3);

    expect(deleteUrlParamValue(ParamNames.groupId, '10')).toBe(true);
    expect(deleteUrlParamValue(ParamNames.groupId, '999')).toBe(false);
    expect(getCurrentUrl().searchParams.getAll(ParamNames.groupId)).toEqual(['20']);
    expect(window.history.state).toBe(3);

    deleteUrlParam(ParamNames.speed);
    expect(getCurrentUrl().searchParams.has(ParamNames.speed)).toBe(false);
    expect(window.history.state).toBe(3);
  });

  it('pushCurrentState creates a checkpoint preserving history.state before modifying params', () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');

    pushCurrentState();
    expect(pushSpy).toHaveBeenCalledWith(3, '', `${window.location.origin}/?id=10&id=20`);
    expect(window.history.state).toBe(3);

    addUrlParamValues(ParamNames.groupId, [30]);
    expect(getCurrentUrl().searchParams.getAll(ParamNames.groupId)).toEqual(['10', '20', '30']);
    expect(window.history.state).toBe(3);
  });
});
