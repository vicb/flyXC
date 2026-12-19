import { combineReducers, configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadGlideRatio } from '../../logic/glide-ratio';
import {
  ChartYAxis,
  reducer as appReducer,
  requestGlideRatio,
  selectGlideRatioReady,
  setChartYAxis,
} from '../app-slice';
import type { RootState } from '../store';
import { LOAD_RETRY_DELAYS_MS, setupGlideRatioLoaderListener } from './glide-ratio-loader';

vi.mock('../../logic/glide-ratio', () => ({
  loadGlideRatio: vi.fn(),
}));

function createTestStore() {
  const listenerMiddleware = createListenerMiddleware();
  setupGlideRatioLoaderListener(listenerMiddleware.startListening as any);
  return configureStore({
    reducer: combineReducers({ app: appReducer }) as any,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({ serializableCheck: false, immutableCheck: false }).prepend(listenerMiddleware.middleware),
  });
}

const isReady = (store: ReturnType<typeof createTestStore>) => selectGlideRatioReady(store.getState() as RootState);

describe('glide-ratio-loader listener', () => {
  afterEach(() => {
    vi.mocked(loadGlideRatio).mockReset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('starts with the glide ratio not ready', () => {
    expect(isReady(createTestStore())).toBe(false);
  });

  it('loads the wasm when GlideRatio is selected', async () => {
    vi.mocked(loadGlideRatio).mockResolvedValue(undefined);
    const store = createTestStore();

    store.dispatch(setChartYAxis(ChartYAxis.GlideRatio));

    await vi.waitFor(() => expect(isReady(store)).toBe(true));
    expect(loadGlideRatio).toHaveBeenCalledTimes(1);
  });

  it('loads the wasm once when requested several times', async () => {
    vi.mocked(loadGlideRatio).mockResolvedValue(undefined);
    const store = createTestStore();

    store.dispatch(requestGlideRatio());
    store.dispatch(requestGlideRatio());

    await vi.waitFor(() => expect(isReady(store)).toBe(true));
    store.dispatch(requestGlideRatio());
    expect(loadGlideRatio).toHaveBeenCalledTimes(1);
  });

  it('does not load for other axes', async () => {
    const store = createTestStore();

    store.dispatch(setChartYAxis(ChartYAxis.Vario));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(loadGlideRatio).not.toHaveBeenCalled();
    expect(isReady(store)).toBe(false);
  });

  it('retries after a failed load', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadGlideRatio).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(undefined);
    const store = createTestStore();

    store.dispatch(setChartYAxis(ChartYAxis.GlideRatio));
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(isReady(store)).toBe(false);

    store.dispatch(setChartYAxis(ChartYAxis.Altitude));
    store.dispatch(setChartYAxis(ChartYAxis.GlideRatio));

    await vi.waitFor(() => expect(isReady(store)).toBe(true));
    expect(loadGlideRatio).toHaveBeenCalledTimes(2);
  });

  it('retries a failed load by itself after a delay', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadGlideRatio).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(undefined);
    const store = createTestStore();

    store.dispatch(requestGlideRatio());
    await vi.advanceTimersByTimeAsync(LOAD_RETRY_DELAYS_MS[0] - 1);
    expect(loadGlideRatio).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(loadGlideRatio).toHaveBeenCalledTimes(2);
    expect(isReady(store)).toBe(true);
  });

  it('stops retrying after the last retry delay', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(loadGlideRatio).mockRejectedValue(new Error('network'));
    const store = createTestStore();

    store.dispatch(requestGlideRatio());
    await vi.advanceTimersByTimeAsync(LOAD_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) * 2);

    expect(loadGlideRatio).toHaveBeenCalledTimes(1 + LOAD_RETRY_DELAYS_MS.length);
    expect(isReady(store)).toBe(false);
  });
});
