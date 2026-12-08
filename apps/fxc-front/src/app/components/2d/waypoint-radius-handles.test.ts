import type { WaypointOptions } from '@flyxc/common';
import { expect, it, vi } from 'vitest';

import { getWaypointRadiusBearing, updateWaypointRadius, WaypointRadiusHandles } from './waypoint-radius-handles';

it('places the grip opposite the smaller turn angle, regardless of route direction', () => {
  const waypoint = { lat: 0, lon: 0 };
  const north = { lat: 1, lon: 0 };
  const west = { lat: 0, lon: -1 };

  expect(getWaypointRadiusBearing(waypoint, north, west)).toBeCloseTo(135);
  expect(getWaypointRadiusBearing(waypoint, west, north)).toBeCloseTo(135);
});

it('uses a perpendicular bearing for a straight route and leaves endpoints to the map', () => {
  const waypoint = { lat: 0, lon: 0 };
  const west = { lat: 0, lon: -1 };
  const east = { lat: 0, lon: 1 };

  expect(getWaypointRadiusBearing(waypoint, west, east)).toBeCloseTo(0);
  expect(getWaypointRadiusBearing(waypoint, undefined, east)).toBeUndefined();
  expect(getWaypointRadiusBearing(waypoint, waypoint, east)).toBeUndefined();
});

it('previews a default circle resize during a drag and saves it on release', () => {
  let options: (WaypointOptions | null)[] = [{ name: 'South Ridge' }];
  const project = (_: number, radiusM: number) => ({
    center: { x: 0, y: 0 },
    edge: { x: radiusM / 10, y: 0 },
    outline: [],
    radiusAt: ({ x, y }: { x: number; y: number }) => Math.hypot(x, y) * 10,
  });
  const save = vi.fn((index: number, radiusM: number) => {
    options = updateWaypointRadius(options, index, radiusM) ?? options;
  });
  const handles = new WaypointRadiusHandles(() => handles.update(1, options, project), save);
  handles.update(1, options, project);

  const button = handles.element.querySelector('button')!;
  button.setPointerCapture = vi.fn();
  expect(button.getAttribute('aria-valuenow')).toBe('400');
  button.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 40 }));
  button.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 70 }));
  expect(button.getAttribute('aria-valuenow')).toBe('700');
  expect(save).not.toHaveBeenCalled();

  button.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 70 }));
  expect(save).toHaveBeenCalledWith(0, 700);
  expect(options).toEqual([{ name: 'South Ridge', radiusM: 700 }]);
  expect(updateWaypointRadius(options, 0, 400)).toEqual([{ name: 'South Ridge' }]);
});

it('resizes from the grabbed edge even when the grip is offscreen', () => {
  const project = (_: number, radiusM: number) => ({
    center: { x: 100, y: 100 },
    edge: null,
    outline: [
      { x: 90, y: 100 - radiusM / 10 },
      { x: 110, y: 100 - radiusM / 10 },
    ],
    radiusAt: ({ x, y }: { x: number; y: number }) => Math.hypot(x - 100, y - 100) * 10,
  });
  const save = vi.fn();
  const handles = new WaypointRadiusHandles(() => handles.update(1, [], project), save);
  handles.update(1, [], project);

  const outline = handles.element.querySelector('path')!;
  outline.setPointerCapture = vi.fn();
  vi.spyOn(outline.ownerSVGElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 20, 1, 1));
  expect(handles.element.querySelector('button')!.hidden).toBe(true);
  expect(outline.getAttribute('d')).toBe('M90,60 L110,60');

  outline.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 130, clientY: 82 }));
  outline.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 130, clientY: 62 }));
  expect(handles.getRadius(0, null)).toBe(600);
  expect(outline.getAttribute('d')).toBe('M90,40 L110,40');
  expect(save).not.toHaveBeenCalled();

  outline.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 130, clientY: 62 }));
  expect(save).toHaveBeenCalledWith(0, 600);
});

it('shows an edit preview for one waypoint and restores its saved radius when cleared', () => {
  const redraw = vi.fn();
  const save = vi.fn();
  const handles = new WaypointRadiusHandles(redraw, save);
  const saved = { radiusM: 700 };

  handles.setPreview(1, 2000);
  expect(handles.getRadius(0, null)).toBe(400);
  expect(handles.getRadius(1, saved)).toBe(2000);
  expect(redraw).toHaveBeenCalledTimes(1);

  handles.setPreview(1);
  expect(handles.getRadius(1, saved)).toBe(700);
  expect(redraw).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
});
