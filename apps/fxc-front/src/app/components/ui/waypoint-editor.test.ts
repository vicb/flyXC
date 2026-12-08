import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

import type { WaypointNameLookups } from '../../logic/waypoint-names';
import { waypointLocationKey } from '../../logic/waypoint-names';
import { editWaypoint } from './waypoint-editor';

const mock = vi.hoisted(() => ({
  lookups: {} as WaypointNameLookups,
  notify: (): void => undefined,
  dispatch: vi.fn(),
}));

vi.mock('../../redux/store', () => ({
  store: {
    getState: () => ({ planner: { waypointNameLookups: mock.lookups } }),
    dispatch: mock.dispatch,
    subscribe: (notify: () => void) => {
      mock.notify = notify;
      return () => undefined;
    },
  },
}));

const point = { lat: 45, lon: 6 };

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: {
        value(this: HTMLDialogElement) {
          this.open = true;
        },
      },
      close: {
        value(this: HTMLDialogElement, result: string) {
          this.returnValue = result;
          this.open = false;
          this.dispatchEvent(new Event('close'));
        },
      },
    });
  }
});

beforeEach(() => {
  mock.lookups = {};
});

it('updates the displayed automatic name and offers five other names', async () => {
  const result = editWaypoint([point], 0, [], vi.fn());
  const dialog = document.querySelector<HTMLDialogElement>('.waypoint-editor')!;
  const nameInput = dialog.querySelector<HTMLInputElement>('#waypoint-editor-name')!;
  const suggestions = dialog.querySelector<HTMLSelectElement>('#waypoint-editor-suggestions')!;
  expect(nameInput.value).toBe('Start');
  expect(suggestions.options[0].text).toBe('Finding nearby names…');
  expect(mock.dispatch).toHaveBeenCalledWith({ type: 'planner/requestWaypointNames', payload: point });

  mock.lookups = { [waypointLocationKey(point)]: { unavailable: true, matches: [] } };
  mock.notify();
  expect(suggestions.options[0].text).toBe('Nearby name lookup unavailable');

  mock.lookups = {
    [waypointLocationKey(point)]: {
      preferred: 'Launch',
      matches: ['Launch', 'Ridge', 'Saddle', 'Hill', 'Peak', 'Pass', 'Another ridge'].map((name) => ({
        name,
        source: 'osm',
      })),
    },
  };
  mock.notify();
  expect(nameInput.value).toBe('Launch');
  expect(Array.from(suggestions.options, ({ value }) => value)).toEqual([
    '',
    'Ridge',
    'Saddle',
    'Hill',
    'Peak',
    'Pass',
  ]);
  suggestions.value = 'Ridge';
  suggestions.dispatchEvent(new Event('change'));
  expect(nameInput.value).toBe('Ridge');
  dialog.close('save');
  await expect(result).resolves.toEqual({ name: 'Ridge' });
});

it('keeps a generated name automatic when saving a radius change', async () => {
  const preview = vi.fn();
  const result = editWaypoint([point], 0, [], preview);
  const dialog = document.querySelector<HTMLDialogElement>('.waypoint-editor')!;
  const radius = dialog.querySelector<HTMLInputElement>('#waypoint-editor-radius')!;
  radius.value = '700';
  radius.dispatchEvent(new Event('input'));
  dialog.close('save');
  expect(preview).toHaveBeenLastCalledWith(700);
  await expect(result).resolves.toEqual({ radiusM: 700 });
});
