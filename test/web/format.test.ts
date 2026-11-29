import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE, DEFAULT_TIME_ZONE } from '../../src/shared/brand.ts';
import {
  configureFormat,
  formatCurrency,
  formatDateTime,
  formatDuration,
  formatMonthKey,
  formatNumber,
  formatRelative,
  formatTeslaTimestamp,
  MISSING,
} from '../../src/web/lib/format.ts';

afterEach(() => {
  configureFormat({ locale: DEFAULT_LOCALE, timeZone: DEFAULT_TIME_ZONE });
});

describe('format (en-US, UTC by default)', () => {
  it('formats numbers with a decimal point and units', () => {
    expect(formatNumber(17.5, '°C', 1)).toBe('17.5 °C');
    expect(formatNumber(7.2, 'kW', 1)).toBe('7.2 kW');
    expect(formatNumber(388.4, 'km', 0)).toBe('388 km');
    expect(formatNumber(null, 'km')).toBe(MISSING);
    expect(formatNumber(Number.NaN, 'km')).toBe(MISSING);
  });

  it('formats dates in UTC by default', () => {
    expect(formatDateTime('2025-01-15T08:03:00Z')).toContain('08:03');
    expect(formatDateTime(null)).toBe(MISSING);
  });

  it('formats relative time with a fixed now', () => {
    const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/\./g, '');
    const now = Date.parse('2025-01-15T08:10:00Z');
    expect(norm(formatRelative('2025-01-15T08:09:40Z', now))).toBe('just now');
    expect(norm(formatRelative('2025-01-15T08:08:00Z', now))).toMatch(/2 min/);
    expect(norm(formatRelative('2025-01-15T05:10:00Z', now))).toMatch(/3 hr/);
    expect(norm(formatRelative('2025-01-13T08:10:00Z', now))).toMatch(/2 (day|dy)/);
    expect(formatRelative(null, now)).toBe(MISSING);
  });

  it('formats durations cleanly', () => {
    expect(formatDuration(15_000)).toBe('< 1 min');
    expect(formatDuration(45 * 60_000)).toBe('45 min');
    expect(formatDuration(72 * 60_000)).toBe('1 h 12 min');
    expect(formatDuration(120 * 60_000)).toBe('2 h');
    expect(formatDuration(null)).toBe(MISSING);
  });

  it('can switch to another locale and time zone', () => {
    configureFormat({ locale: 'fr-FR', timeZone: 'Europe/Madrid' });
    expect(formatNumber(17.5, '°C', 1)).toBe('17,5 °C');
    // Winter (CET = UTC+1): 2025-01-15T08:03:00Z -> 09:03
    expect(formatDateTime('2025-01-15T08:03:00Z')).toContain('09:03');
  });

  it('formats currency, month keys, and Tesla update timestamps', () => {
    expect(formatCurrency(12.5, 'EUR')).toContain('12.50');
    expect(formatCurrency(null, 'EUR')).toBe(MISSING);
    expect(formatMonthKey(2025, 1)).toContain('2025');
    expect(formatTeslaTimestamp('2025-01-16T02:00:00Z')).toContain('02:00');
    expect(formatTeslaTimestamp('not-a-date')).toBe('not-a-date');
    expect(formatTeslaTimestamp(null)).toBe(MISSING);
  });
});
