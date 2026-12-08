import { expect, it, vi } from 'vitest';

import { WaypointLabels } from './waypoint-labels';

it('shows clickable names for the corresponding waypoint and updates them after an edit', () => {
  const editName = vi.fn();
  const labels = new WaypointLabels(editName);

  labels.update([{ radiusM: 600 }, { name: 'South Ridge' }], () => ({ x: 120, y: 80 }));

  expect(labels.element.querySelectorAll('button')).toHaveLength(1);
  const button = labels.element.querySelector('button')!;
  expect(button.textContent).toBe('South Ridge');
  expect(button.style.left).toBe('120px');
  expect(button.style.top).toBe('80px');
  button.click();
  expect(editName).toHaveBeenCalledWith(1);

  labels.update([null, { name: 'North Ridge' }], () => ({ x: 140, y: 70 }));
  expect(button.textContent).toBe('North Ridge');
  expect(button.style.left).toBe('140px');
  expect(button.getAttribute('aria-label')).toBe('Edit waypoint: North Ridge');

  labels.update([null, null], () => ({ x: 140, y: 70 }));
  expect(labels.element.querySelector('button')).toBeNull();
});
