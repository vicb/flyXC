import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { selectLocationMode, setLocationMode } from '../redux/location-slice';
import { store } from '../redux/store';
import { LocationCtrlElement } from './location-ctrl-element';

vi.mock('@ionic/core/components', () => ({
  toastController: {
    create: vi.fn().mockResolvedValue({
      present: vi.fn().mockResolvedValue(undefined),
      dismiss: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

describe('LocationCtrlElement', () => {
  const mounted: LocationCtrlElement[] = [];

  beforeEach(() => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: vi.fn(),
        watchPosition: vi.fn(),
        clearWatch: vi.fn(),
      },
    });
    store.dispatch(setLocationMode('off'));
  });

  afterEach(() => {
    for (const el of mounted) {
      el.remove();
    }
    mounted.length = 0;
    store.dispatch(setLocationMode('show'));
    vi.restoreAllMocks();
  });

  it('cycles off -> show -> follow -> off on click', async () => {
    const el = new LocationCtrlElement();
    mounted.push(el);
    document.body.appendChild(el);
    await el.updateComplete;

    const getButton = () => el.shadowRoot!.querySelector('button')!;
    expect(getButton().getAttribute('data-mode')).toBe('off');

    getButton().click();
    await el.updateComplete;
    expect(selectLocationMode(store.getState())).toBe('show');
    expect(getButton().getAttribute('data-mode')).toBe('show');

    getButton().click();
    await el.updateComplete;
    expect(selectLocationMode(store.getState())).toBe('follow');
    expect(getButton().getAttribute('data-mode')).toBe('follow');

    getButton().click();
    await el.updateComplete;
    expect(selectLocationMode(store.getState())).toBe('off');
    expect(getButton().getAttribute('data-mode')).toBe('off');
  });

  it('renders nothing when geolocation is unsupported', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: undefined,
    });

    const el = new LocationCtrlElement();
    mounted.push(el);
    document.body.appendChild(el);
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('button')).toBeNull();
  });
});
