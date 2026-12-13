import {
  arrayMax,
  arrayMin,
  clamp,
  Comparison,
  computeMedian,
  DEG_TO_RAD,
  diffDecodeArray,
  diffEncodeArray32bit,
  findFirstIndex,
  findIndexes,
  lerp,
  lerpAngleDegree,
  lerpLonDegree,
  wrapDelta180,
} from './math';

describe('findIndexes', () => {
  test('throws when the lis is empty', () => {
    expect(() => findIndexes([], 0)).toThrow();
  });

  test('list with a single element', () => {
    expect(findIndexes([10], 5)).toEqual({ beforeAll: true, beforeIndex: 0, afterAll: false, afterIndex: 0 });
    expect(findIndexes([10], 15)).toEqual({ beforeAll: false, beforeIndex: 0, afterAll: true, afterIndex: 0 });
    expect(findIndexes([10], 10)).toEqual({ beforeAll: false, beforeIndex: 0, afterAll: false, afterIndex: 0 });
  });

  test('value not found', () => {
    expect(findIndexes([5, 10, 15], 9)).toEqual({
      beforeAll: false,
      beforeIndex: 0,
      afterAll: false,
      afterIndex: 1,
    });
  });

  test('value found', () => {
    expect(findIndexes([5, 10, 15], 5)).toEqual({ beforeAll: false, beforeIndex: 0, afterAll: false, afterIndex: 0 });
    expect(findIndexes([5, 10, 15], 10)).toEqual({ beforeAll: false, beforeIndex: 1, afterAll: false, afterIndex: 1 });
    expect(findIndexes([5, 10, 15], 15)).toEqual({ beforeAll: false, beforeIndex: 2, afterAll: false, afterIndex: 2 });
  });

  test('before all', () => {
    expect(findIndexes([5, 10, 15], 3)).toEqual({ beforeAll: true, beforeIndex: 0, afterAll: false, afterIndex: 0 });
  });

  test('after all', () => {
    expect(findIndexes([5, 10, 15], 20)).toEqual({ beforeAll: false, beforeIndex: 2, afterAll: true, afterIndex: 2 });
  });

  test('repeated values', () => {
    expect(findIndexes([5, 5, 10, 10, 15, 15], 9)).toEqual({
      beforeAll: false,
      beforeIndex: 1,
      afterAll: false,
      afterIndex: 2,
    });
    expect(findIndexes([5, 5, 10, 10, 15, 15], 10)).toEqual({
      beforeAll: false,
      beforeIndex: 3,
      afterAll: false,
      afterIndex: 3,
    });
  });
});

describe('diffEncodeArray32bit', () => {
  it('should handle empty arrays', () => {
    expect(diffEncodeArray32bit([])).toEqual([]);
    expect(diffEncodeArray32bit([], 1e5, true)).toEqual([]);
    expect(diffEncodeArray32bit([], 1, false)).toEqual([]);
  });

  it('should handle single element arrays', () => {
    expect(diffEncodeArray32bit([100])).toEqual([100]);
    expect(diffEncodeArray32bit([45.123456], 1e5)).toEqual([4512346]);
    expect(diffEncodeArray32bit([100], 1, false)).toEqual([100]);
  });

  it('should encode signed deltas with multiplier = 1', () => {
    // Altitude-like values
    const alts = [1000, 1050, 1040, 1100];
    const encoded = diffEncodeArray32bit(alts, 1, true);
    // [1000, 1050-1000=50, 1040-1050=-10, 1100-1040=60]
    expect(encoded).toEqual([1000, 50, -10, 60]);
  });

  it('should encode signed deltas with multiplier != 1 (coordinates)', () => {
    const lats = [45.12345, 45.12355, 45.1235];
    const encoded = diffEncodeArray32bit(lats, 1e5, true);
    // 45.12345 * 1e5 = 4512345
    // 45.12355 * 1e5 = 4512355 -> delta = +10
    // 45.12350 * 1e5 = 4512350 -> delta = -5
    expect(encoded).toEqual([4512345, 10, -5]);
  });

  it('should clamp signed values to 32-bit signed integer limits', () => {
    const extreme = [2147483650, 0, -2147483650];
    const encoded = diffEncodeArray32bit(extreme, 1, true);
    expect(encoded[0]).toBe(2147483647);
    expect(encoded[1]).toBe(-2147483648);
  });

  it('should clamp unsigned values to 0 and 32-bit unsigned limit (timeSec)', () => {
    // Decreasing timestamps should clamp deltas to 0
    const times = [100, 90, 120];
    const encoded = diffEncodeArray32bit(times, 1, false);
    // [100, clamp(90-100 = -10 to 0), 120-90 = 30]
    expect(encoded).toEqual([100, 0, 30]);
  });

  it('should round floating-point values when multiplier is 1', () => {
    const floats = [10.2, 20.7, 30.1];
    // 10, 21 - 10 = 11, 30 - 21 = 9
    expect(diffEncodeArray32bit(floats, 1, true)).toEqual([10, 11, 9]);
  });
});

describe('diffDecodeArray', () => {
  it('should handle empty arrays', () => {
    expect(diffDecodeArray([])).toEqual([]);
    expect(diffDecodeArray([], 1e5)).toEqual([]);
  });

  it('should decode deltas with multiplier = 1', () => {
    const encoded = [1000, 50, -10, 60];
    expect(diffDecodeArray(encoded, 1)).toEqual([1000, 1050, 1040, 1100]);
  });

  it('should decode deltas with multiplier != 1', () => {
    const encoded = [4512345, 10, -5];
    const decoded = diffDecodeArray(encoded, 1e5);
    expect(decoded[0]).toBeCloseTo(45.12345, 5);
    expect(decoded[1]).toBeCloseTo(45.12355, 5);
    expect(decoded[2]).toBeCloseTo(45.1235, 5);
  });

  it('should roundtrip encode and decode correctly', () => {
    const original = [45.12345, 45.1236, 45.1237, 45.12365];
    const encoded = diffEncodeArray32bit(original, 1e5, true);
    const decoded = diffDecodeArray(encoded, 1e5);

    expect(decoded).toHaveLength(original.length);
    for (let i = 0; i < original.length; i++) {
      expect(decoded[i]).toBeCloseTo(original[i], 5);
    }
  });
});

describe('findFirstIndex', () => {
  describe('Comparison.GREATER_EQUAL', () => {
    const cmp = Comparison.GREATER_EQUAL;

    it('should return 0 for empty arrays', () => {
      expect(findFirstIndex([], 100, cmp)).toBe(0);
    });

    it('should handle single element arrays', () => {
      expect(findFirstIndex([10], 5, cmp)).toBe(0);
      expect(findFirstIndex([10], 10, cmp)).toBe(0);
      expect(findFirstIndex([10], 15, cmp)).toBe(1);
    });

    it('should find lower bound in multi-element arrays', () => {
      const arr = [100, 200, 300];
      expect(findFirstIndex(arr, 50, cmp)).toBe(0);
      expect(findFirstIndex(arr, 100, cmp)).toBe(0);
      expect(findFirstIndex(arr, 150, cmp)).toBe(1);
      expect(findFirstIndex(arr, 200, cmp)).toBe(1);
      expect(findFirstIndex(arr, 250, cmp)).toBe(2);
      expect(findFirstIndex(arr, 300, cmp)).toBe(2);
      expect(findFirstIndex(arr, 350, cmp)).toBe(3);
    });

    it('should return first index when duplicate values exist', () => {
      const arr = [10, 20, 20, 20, 30];
      expect(findFirstIndex(arr, 20, cmp)).toBe(1);
    });
  });

  describe('Comparison.GREATER', () => {
    const cmp = Comparison.GREATER;

    it('should return 0 for empty arrays', () => {
      expect(findFirstIndex([], 100, cmp)).toBe(0);
    });

    it('should handle single element arrays', () => {
      expect(findFirstIndex([10], 5, cmp)).toBe(0);
      expect(findFirstIndex([10], 10, cmp)).toBe(1);
      expect(findFirstIndex([10], 15, cmp)).toBe(1);
    });

    it('should find upper bound in multi-element arrays', () => {
      const list = [10, 20, 30, 40, 50];
      expect(findFirstIndex(list, 5, cmp)).toBe(0);
      expect(findFirstIndex(list, 10, cmp)).toBe(1);
      expect(findFirstIndex(list, 15, cmp)).toBe(1);
      expect(findFirstIndex(list, 20, cmp)).toBe(2);
      expect(findFirstIndex(list, 25, cmp)).toBe(2);
      expect(findFirstIndex(list, 30, cmp)).toBe(3);
      expect(findFirstIndex(list, 40, cmp)).toBe(4);
      expect(findFirstIndex(list, 50, cmp)).toBe(5);
      expect(findFirstIndex(list, 55, cmp)).toBe(5);
    });

    it('should return index after duplicates when duplicate values exist', () => {
      const list = [10, 20, 20, 20, 30];
      expect(findFirstIndex(list, 20, cmp)).toBe(4);
      expect(findFirstIndex(list, 25, cmp)).toBe(4);
    });
  });

  describe('arrayMin', () => {
    it('returns defaultValue (0 by default) for empty arrays', () => {
      expect(arrayMin([])).toBe(0);
      expect(arrayMin([], 999)).toBe(999);
    });

    it('returns the single element for 1-element arrays', () => {
      expect(arrayMin([42])).toBe(42);
      expect(arrayMin([-10])).toBe(-10);
    });

    it('finds the minimum among positive and negative values', () => {
      expect(arrayMin([10, 5, 20, 2])).toBe(2);
      expect(arrayMin([-5, -20, -3, 0])).toBe(-20);
      expect(arrayMin([100, -50, 200, -100])).toBe(-100);
    });

    it('handles large arrays without call stack overflow', () => {
      const large = new Array(100_000).fill(500);
      large[50_000] = -42;
      expect(arrayMin(large)).toBe(-42);
    });
  });

  describe('arrayMax', () => {
    it('returns defaultValue (0 by default) for empty arrays', () => {
      expect(arrayMax([])).toBe(0);
      expect(arrayMax([], -999)).toBe(-999);
    });

    it('returns the single element for 1-element arrays', () => {
      expect(arrayMax([42])).toBe(42);
      expect(arrayMax([-10])).toBe(-10);
    });

    it('finds the maximum among positive and negative values', () => {
      expect(arrayMax([10, 5, 20, 2])).toBe(20);
      expect(arrayMax([-5, -20, -3, -1])).toBe(-1);
      expect(arrayMax([100, -50, 200, -100])).toBe(200);
    });

    it('handles large arrays without call stack overflow', () => {
      const large = new Array(100_000).fill(500);
      large[50_000] = 99_999;
      expect(arrayMax(large)).toBe(99_999);
    });
  });

  describe('clamp', () => {
    it('clamps values below minimum to minimum', () => {
      expect(clamp(-5, 0, 10)).toBe(0);
    });

    it('clamps values above maximum to maximum', () => {
      expect(clamp(15, 0, 10)).toBe(10);
    });

    it('returns value unchanged when within [min, max]', () => {
      expect(clamp(5, 0, 10)).toBe(5);
      expect(clamp(0, 0, 10)).toBe(0);
      expect(clamp(10, 0, 10)).toBe(10);
    });
  });

  describe('lerp', () => {
    it('linearly interpolates between two values', () => {
      expect(lerp(0, 10, 0.5)).toBe(5);
      expect(lerp(0, 10, 0)).toBe(0);
      expect(lerp(0, 10, 1)).toBe(10);
      expect(lerp(10, 20, 0.25)).toBe(12.5);
    });
  });

  describe('lerpAngleDegree', () => {
    it('interpolates along the shortest arc without wrapping', () => {
      expect(lerpAngleDegree(10, 30, 0.5)).toBe(20);
    });

    it('interpolates across 0/360 boundary via shortest arc', () => {
      // Shortest arc between 350 and 10 is 20 deg clockwise (crossing 0/360)
      expect(lerpAngleDegree(350, 10, 0.5)).toBe(0);
      expect(lerpAngleDegree(10, 350, 0.5)).toBe(0);
    });

    it('normalizes result to [0, 360)', () => {
      expect(lerpAngleDegree(350, 20, 0.5)).toBe(5);
    });
  });

  describe('wrapDelta180 and lerpLonDegree', () => {
    it('wraps angular deltas into [-180, 180)', () => {
      expect(wrapDelta180(190)).toBe(-170);
      expect(wrapDelta180(-190)).toBe(170);
      expect(wrapDelta180(360)).toBe(0);
      expect(wrapDelta180(-180)).toBe(-180);
      expect(wrapDelta180(180)).toBe(-180);
    });

    it('interpolates longitudes along the shortest arc across +/-180', () => {
      expect(lerpLonDegree(179.9, -179.9, 0.5)).toBeCloseTo(-180, 6);
      expect(lerpLonDegree(179.9, -179.9, 0.75)).toBeCloseTo(-179.95, 6);
      expect(lerpLonDegree(6.0, 6.2, 0.5)).toBe(6.1);
    });
  });

  describe('degrees / radians conversion', () => {
    it('exports expected constants', () => {
      expect(DEG_TO_RAD).toBe(Math.PI / 180);
    });
  });

  describe('computeMedian', () => {
    it('computes median of odd-length array', () => {
      expect(computeMedian([5, 1, 3])).toBe(3);
      expect(computeMedian([10, 50, 20, 40, 30])).toBe(30);
    });

    it('computes median of even-length array rounding to nearest integer', () => {
      expect(computeMedian([1, 4, 2, 3])).toBe(3); // (2+3)/2 = 2.5 -> 3
      expect(computeMedian([10, 20])).toBe(15);
    });

    it('handles single-element array', () => {
      expect(computeMedian([42])).toBe(42);
    });

    it('handles empty array', () => {
      expect(computeMedian([])).toBe(0);
    });
  });
});
