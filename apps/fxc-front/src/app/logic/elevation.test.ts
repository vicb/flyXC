import { ElevationService, NO_GROUND_ALTITUDE } from '@flyxc/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { addAltitude } from './elevation';

describe('addAltitude in fxc-front', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns empty array for empty input without fetching', async () => {
    const spy = vi.spyOn(ElevationService.prototype, 'fetchPointsAltitude');
    expect(await addAltitude([])).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('populates ground elevations for valid points', async () => {
    const spy = vi
      .spyOn(ElevationService.prototype, 'fetchPointsAltitude')
      .mockResolvedValueOnce({ altitudes: [4780, 1234.6], hasErrors: false });

    const points = [
      { lat: 45.8326, lon: 6.8652 },
      { lat: 45.9, lon: 6.9 },
    ];
    const result = await addAltitude(points);

    expect(spy).toHaveBeenCalledWith(points);
    expect(result).toEqual([
      { lat: 45.8326, lon: 6.8652, alt: 4780 },
      { lat: 45.9, lon: 6.9, alt: 1235 },
    ]);
  });

  it('falls back to 0 for invalid or errored elevations', async () => {
    vi.spyOn(ElevationService.prototype, 'fetchPointsAltitude').mockResolvedValueOnce({
      altitudes: [NO_GROUND_ALTITUDE, 500],
      hasErrors: true,
    });

    const result = await addAltitude([
      { lat: 45.8326, lon: 6.8652 },
      { lat: 45.9, lon: 6.9 },
    ]);

    expect(result).toEqual([
      { lat: 45.8326, lon: 6.8652, alt: 0 },
      { lat: 45.9, lon: 6.9, alt: 500 },
    ]);
  });

  it('falls back to 0 when fetchPointsAltitude rejects', async () => {
    vi.spyOn(ElevationService.prototype, 'fetchPointsAltitude').mockRejectedValueOnce(new Error('Network error'));

    const result = await addAltitude([{ lat: 45.8326, lon: 6.8652 }]);
    expect(result).toEqual([{ lat: 45.8326, lon: 6.8652, alt: 0 }]);
  });
});
