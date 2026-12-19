import { loadGlideRatio } from '../../logic/glide-ratio';
import { ChartYAxis, markGlideRatioReady, selectGlideRatioReady, setChartYAxis } from '../app-slice';
import type { AppStartListening } from '../store';

/**
 * Loads the glide ratio wasm the first time the glide ratio chart is selected.
 *
 * Only the wasm is loaded lazily: the module itself is imported statically by the selectors.
 * A failed load is logged and retried on the next selection.
 *
 * @param startListening - The listener middleware `startListening` function.
 */
export function setupGlideRatioLoaderListener(startListening: AppStartListening): void {
  startListening({
    actionCreator: setChartYAxis,
    effect: async (action, api) => {
      if (action.payload !== ChartYAxis.GlideRatio || selectGlideRatioReady(api.getState())) {
        return;
      }
      try {
        await loadGlideRatio();
        api.dispatch(markGlideRatioReady());
      } catch (e) {
        console.error('Failed to load the glide ratio module', e);
      }
    },
  });
}
