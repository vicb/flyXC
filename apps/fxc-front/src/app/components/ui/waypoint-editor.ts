import {
  DEFAULT_WAYPOINT_RADIUS_M,
  isValidWaypointRadius,
  type LatLon,
  MAX_WAYPOINT_RADIUS_M,
  type WaypointOptions,
} from '@flyxc/common';
import { html, render } from 'lit';

import { namedWaypoints, routePositionName, waypointLocationKey } from '../../logic/waypoint-names';
import { requestWaypointNames } from '../../redux/planner-slice';
import { store } from '../../redux/store';

const RADIUS_PRESETS_M = [400, 700, 1000, 2000, 5000];

export async function editWaypoint(
  points: readonly LatLon[],
  index: number,
  waypointOptions: readonly (WaypointOptions | null)[],
  previewRadius: (radiusM: number) => void,
): Promise<WaypointOptions | null | undefined> {
  const options = waypointOptions[index];
  const locationKey = waypointLocationKey(points[index]);
  const dialog = document.createElement('dialog');
  dialog.className = 'waypoint-editor';
  dialog.setAttribute('aria-labelledby', 'waypoint-editor-title');
  const radiusInput = () => dialog.querySelector<HTMLInputElement>('#waypoint-editor-radius')!;
  let lastValidRadiusM = options?.radiusM ?? DEFAULT_WAYPOINT_RADIUS_M;
  const updatePreview = (radiusM: number) => {
    lastValidRadiusM = radiusM;
    previewRadius(radiusM);
  };
  const setRadius = (radiusM: number) => {
    const boundedRadiusM = Math.max(1, Math.min(MAX_WAYPOINT_RADIUS_M, radiusM));
    radiusInput().value = String(boundedRadiusM);
    updatePreview(boundedRadiusM);
  };
  render(
    html`
      <form method="dialog">
        <h2 id="waypoint-editor-title">Edit waypoint</h2>
        <label for="waypoint-editor-name">Name</label>
        <input
          id="waypoint-editor-name"
          placeholder=${routePositionName(index, points.length)}
          .value=${options?.name ?? ''}
          autofocus
        />
        <select id="waypoint-editor-suggestions" aria-label="Suggested waypoint names" disabled>
          <option value="">Finding nearby names…</option>
        </select>
        <small id="waypoint-editor-attribution" hidden>
          ©
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener"
            >OpenStreetMap contributors</a
          >
        </small>
        <label for="waypoint-editor-radius">Radius</label>
        <div class="waypoint-editor-radius">
          <input
            id="waypoint-editor-radius"
            type="number"
            min="1"
            max=${MAX_WAYPOINT_RADIUS_M}
            step="1"
            required
            aria-label="Radius in meters"
            .value=${String(lastValidRadiusM)}
            @input=${(event: Event) => {
              const radiusM = (event.currentTarget as HTMLInputElement).valueAsNumber;
              if (isValidWaypointRadius(radiusM)) {
                updatePreview(radiusM);
              }
            }}
          />
          <span aria-hidden="true">m</span>
        </div>
        <div class="waypoint-editor-presets" role="group" aria-label="Radius adjustment">
          <button
            type="button"
            aria-label="Increase radius by 100 meters"
            @click=${() => setRadius(lastValidRadiusM + 100)}
          >
            +100
          </button>
          <button
            type="button"
            aria-label="Decrease radius by 100 meters"
            @click=${() => setRadius(lastValidRadiusM - 100)}
          >
            -100
          </button>
        </div>
        <div class="waypoint-editor-presets" role="group" aria-label="Radius presets">
          ${RADIUS_PRESETS_M.map(
            (radiusM) => html` <button type="button" @click=${() => setRadius(radiusM)}>${radiusM} m</button> `,
          )}
        </div>
        <div class="waypoint-editor-actions">
          <button type="button" @click=${() => dialog.close()}>Cancel</button>
          <button type="submit" value="save">Save</button>
        </div>
      </form>
    `,
    dialog,
  );
  const nameInput = dialog.querySelector<HTMLInputElement>('#waypoint-editor-name')!;
  const suggestionsInput = dialog.querySelector<HTMLSelectElement>('#waypoint-editor-suggestions')!;
  const attribution = dialog.querySelector<HTMLElement>('#waypoint-editor-attribution')!;
  let nameEdited = false;
  let lookups = store.getState().planner.waypointNameLookups;
  const updateSuggestions = () => {
    const lookup = lookups[locationKey];
    const matches = lookup?.matches ?? [];
    const currentName = (nameInput.value.trim() || nameInput.placeholder).toLowerCase();
    const preferred = !options?.name && currentName === nameInput.placeholder.toLowerCase() ? lookup?.preferred : '';
    const alternatives = matches
      .filter(({ name }) => ![currentName, preferred?.toLowerCase()].includes(name.toLowerCase()))
      .slice(0, 5);
    let message = 'Finding nearby names…';
    if (alternatives.length) {
      message = 'Other nearby names';
    } else if (lookup?.unavailable) {
      message = 'Nearby name lookup unavailable';
    } else if (lookup) {
      message = matches.length ? 'No other nearby names' : 'No nearby names';
    }
    const placeholder = new Option(message, '');
    placeholder.disabled = alternatives.length > 0;
    suggestionsInput.replaceChildren(placeholder, ...alternatives.map(({ name }) => new Option(name, name)));
    suggestionsInput.value = '';
    suggestionsInput.disabled = alternatives.length === 0;
    attribution.hidden = !matches.some(({ source }) => source === 'osm');
  };
  const updateAutomaticName = () => {
    if (!options?.name) {
      const name = namedWaypoints(points, waypointOptions, lookups)[index].name;
      nameInput.placeholder = name;
      if (!nameEdited && nameInput.value !== name) {
        nameInput.value = name;
        if (document.activeElement === nameInput) {
          nameInput.select();
        }
      }
    }
    updateSuggestions();
  };
  nameInput.addEventListener('input', () => {
    nameEdited = true;
    updateSuggestions();
  });
  suggestionsInput.addEventListener('change', () => {
    nameInput.value = suggestionsInput.value;
    nameEdited = true;
    updateSuggestions();
  });
  updateAutomaticName();
  const unsubscribe = store.subscribe(() => {
    const updated = store.getState().planner.waypointNameLookups;
    if (updated !== lookups) {
      lookups = updated;
      updateAutomaticName();
    }
  });
  document.body.append(dialog);
  try {
    const closed = new Promise<void>((resolve) => dialog.addEventListener('close', () => resolve(), { once: true }));
    dialog.showModal();
    nameInput.select();
    store.dispatch(requestWaypointNames(points[index]));
    await closed;
    if (dialog.returnValue !== 'save') {
      return undefined;
    }

    const name = nameEdited ? nameInput.value.trim() || undefined : options?.name;
    const radius = radiusInput().valueAsNumber;
    const radiusM = isValidWaypointRadius(radius) && radius !== DEFAULT_WAYPOINT_RADIUS_M ? radius : undefined;
    if (name === options?.name && radiusM === options?.radiusM) {
      return undefined;
    }
    return name || radiusM ? { name, radiusM } : null;
  } finally {
    unsubscribe();
    dialog.remove();
  }
}
