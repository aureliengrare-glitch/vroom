import { describe, expect, it } from 'vitest';
import { hoursToMinutes, KM_PER_MILE, milesToKm, mphToKmh, toNumber } from '../../src/shared/units.ts';

describe('units', () => {
  it('converts miles to km', () => {
    expect(milesToKm(1)).toBe(KM_PER_MILE);
    expect(milesToKm(7421.6)).toBeCloseTo(11943.907, 3);
    expect(milesToKm(0)).toBe(0);
  });

  it('converts mph to km/h', () => {
    expect(mphToKmh(60)).toBeCloseTo(96.56, 2);
  });

  it('propagates missing values as null', () => {
    for (const v of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(milesToKm(v)).toBeNull();
      expect(mphToKmh(v)).toBeNull();
      expect(hoursToMinutes(v)).toBeNull();
    }
  });

  it('converts hours to whole minutes', () => {
    expect(hoursToMinutes(1.25)).toBe(75);
  });

  it('parses numbers from value_num or value_text', () => {
    expect(toNumber(12.5)).toBe(12.5);
    expect(toNumber(null, '12.5')).toBe(12.5);
    expect(toNumber(null, '')).toBeNull();
    expect(toNumber(null, 'abc')).toBeNull();
    expect(toNumber(undefined, null)).toBeNull();
  });
});
