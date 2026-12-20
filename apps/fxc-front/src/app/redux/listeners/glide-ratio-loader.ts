import { isAnyOf } from '@reduxjs/toolkit';

import { loadGlideRatio } from '../../logic/glide-ratio';
import { ChartYAxis, markGlideRatioReady, requestGlideRatio, selectGlideRatioReady, setChartYAxis } from '../app-slice';
import type { AppStartListening } from '../store';

/** Delays before retrying a failed load, one per retry. */
export const LOAD_RETRY_DELAYS_MS = [5_000, 30_000, 120_000];

/**
 * Loads the glide ratio wasm when it is first needed: when the glide ratio chart is selected or when
 * `requestGlideRatio` is dispatched (the dashboard does it when a track is displayed).
 *
 * Only the wasm is loaded lazily: the module itself is imported statically by the selectors.
 * Concurrent requests load it once. A failed load is logged and retried after each of `LOAD_RETRY_DELAYS_MS`, and
 * on the next request.
 *
 * @param startListening - The listener middleware `startListening` function.
 */
export function setupGlideRatioLoaderListener(startListening: AppStartListening): void {
  let loading = false;
  let failures = 0;
  startListening({
    matcher: isAnyOf(setChartYAxis, requestGlideRatio),
    effect: async (action, api) => {
      if (setChartYAxis.match(action) && action.payload !== ChartYAxis.GlideRatio) {
        return;
      }
      if (loading || selectGlideRatioReady(api.getState())) {
        return;
      }
      loading = true;
      try {
        await loadGlideRatio();
        api.dispatch(markGlideRatioReady());
      } catch (e) {
        console.error('Failed to load the glide ratio module', e);
        const retryDelayMs = LOAD_RETRY_DELAYS_MS[failures++];
        if (retryDelayMs != null) {
          setTimeout(() => api.dispatch(requestGlideRatio()), retryDelayMs);
        }
      } finally {
        loading = false;
      }
    },
  });
}
