import { describe, expect, it } from 'vitest';
import { firmwareAtLeast, hoursToMinutes, KM_PER_MILE, milesToKm, mphToKmh, toNumber } from '../../src/shared/units.ts';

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

  it('compares firmware versions on their numeric components', () => {
    expect(firmwareAtLeast('2024.44.25.3 a1b2c3d4e5f6', '2024.44.32')).toBe(false);
    expect(firmwareAtLeast('2024.44.32', '2024.44.32')).toBe(true);
    expect(firmwareAtLeast('2024.45.25.2', '2024.44.32')).toBe(true);
    expect(firmwareAtLeast('2026.32', '2024.44.32')).toBe(true);
    expect(firmwareAtLeast('2024.44.100', '2024.44.32')).toBe(true);
    expect(firmwareAtLeast('2024.9', '2024.44.32')).toBe(false);
    expect(firmwareAtLeast('2024.44', '2024.44.32')).toBe(false);
    expect(firmwareAtLeast('not a version', '2024.44.32')).toBeNull();
    expect(firmwareAtLeast(null, '2024.44.32')).toBeNull();
  });
});
