import { describe, expect, it } from 'vitest';
import {
  classifyUsagePercent,
  formatUsageCount,
  formatUsd,
  usageBarWidthPct,
  usageTone,
} from '../../src/web/lib/tesla-usage-format.ts';

describe('usageTone', () => {
  it('maps percentage tiers to teal, amber, and red', () => {
    expect(usageTone(0)).toBe('accent');
    expect(usageTone(6)).toBe('accent');
    expect(usageTone(79.9)).toBe('accent');
    expect(usageTone(80)).toBe('warn');
    expect(usageTone(99.9)).toBe('warn');
    expect(usageTone(100)).toBe('danger');
    expect(usageTone(150)).toBe('danger');
    expect(usageTone(Number.NaN)).toBe('accent');
    expect(usageTone(-5)).toBe('accent');
  });
});

describe('usageBarWidthPct', () => {
  it('clamps visual bar width to [0, 100]', () => {
    expect(usageBarWidthPct(-10)).toBe(0);
    expect(usageBarWidthPct(Number.NaN)).toBe(0);
    expect(usageBarWidthPct(0)).toBe(0);
    expect(usageBarWidthPct(6)).toBe(6);
    expect(usageBarWidthPct(99.5)).toBe(99.5);
    expect(usageBarWidthPct(100)).toBe(100);
    expect(usageBarWidthPct(240)).toBe(100);
  });
});

describe('classifyUsagePercent', () => {
  it('distinguishes truly zero, under 1%, and rounded percentages', () => {
    expect(classifyUsagePercent(0)).toEqual({ kind: 'zero', value: 0 });
    expect(classifyUsagePercent(-2)).toEqual({ kind: 'zero', value: 0 });
    expect(classifyUsagePercent(Number.NaN)).toEqual({ kind: 'zero', value: 0 });

    expect(classifyUsagePercent(0.001)).toEqual({ kind: 'underOne', value: null });
    expect(classifyUsagePercent(0.5)).toEqual({ kind: 'underOne', value: null });
    expect(classifyUsagePercent(0.99)).toEqual({ kind: 'underOne', value: null });

    expect(classifyUsagePercent(1)).toEqual({ kind: 'rounded', value: 1 });
    expect(classifyUsagePercent(5.99)).toEqual({ kind: 'rounded', value: 6 });
    expect(classifyUsagePercent(6.0)).toEqual({ kind: 'rounded', value: 6 });
    expect(classifyUsagePercent(84.4)).toEqual({ kind: 'rounded', value: 84 });
    expect(classifyUsagePercent(112.6)).toEqual({ kind: 'rounded', value: 113 });
  });
});

describe('formatUsd and formatUsageCount', () => {
  it('formats USD currency according to locale conventions', () => {
    expect(formatUsd(0.6, 'en-US')).toContain('0.60');
    expect(formatUsd(10, 'en-US')).toBe('$10.00');
    expect(formatUsd(0.6, 'fr-FR')).toContain('0,60');
    expect(formatUsd(0.6, 'de-DE')).toContain('0,60');
    expect(formatUsd(-3, 'en-US')).toBe('$0.00');
    expect(formatUsd(Number.NaN, 'en-US')).toBe('$0.00');
  });

  it('formats usage counts with locale separators and clamps invalid inputs', () => {
    expect(formatUsageCount(81000, 'en-US')).toBe('81,000');
    expect(formatUsageCount(0, 'en-US')).toBe('0');
    expect(formatUsageCount(-5, 'en-US')).toBe('0');
    expect(formatUsageCount(Number.NaN, 'en-US')).toBe('0');
  });
});
