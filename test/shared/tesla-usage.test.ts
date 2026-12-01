import { describe, expect, it } from 'vitest';
import { estimateUsage, TESLA_USAGE_PRICING } from '../../src/shared/tesla-usage.ts';

describe('estimateUsage', () => {
  it('returns zero cost and zero percent when all counts are zero', () => {
    const res = estimateUsage({
      streaming_signals: 0,
      commands: 0,
      data_requests: 0,
      wakes: 0,
    });
    expect(res.costUsd).toBe(0);
    expect(res.pct).toBe(0);
    expect(res.parts).toEqual([
      { kind: 'streaming', count: 0, costUsd: 0 },
      { kind: 'command', count: 0, costUsd: 0 },
      { kind: 'data', count: 0, costUsd: 0 },
      { kind: 'wake', count: 0, costUsd: 0 },
    ]);
  });

  it('computes exact unrounded cost and credit percentage for a mixed example', () => {
    // 75,000 streaming = $0.50; 100 commands = $0.10; 50 data = $0.10; 5 wakes = $0.10 -> $0.80 = 8% of $10
    const res = estimateUsage({
      streaming_signals: 75_000,
      commands: 100,
      data_requests: 50,
      wakes: 5,
    });
    expect(res.costUsd).toBeCloseTo(0.8, 10);
    expect(res.pct).toBeCloseTo(8, 10);
    expect(res.parts[0]?.costUsd).toBeCloseTo(0.5, 10);
    expect(res.parts[1]?.costUsd).toBeCloseTo(0.1, 10);
    expect(res.parts[2]?.costUsd).toBeCloseTo(0.1, 10);
    expect(res.parts[3]?.costUsd).toBeCloseTo(0.1, 10);
  });

  it('preserves unrounded fractional percentage below 1%', () => {
    const res = estimateUsage({
      streaming_signals: 7_500, // $0.05 = 0.5%
      commands: 0,
      data_requests: 0,
      wakes: 0,
    });
    expect(res.costUsd).toBeCloseTo(0.05, 10);
    expect(res.pct).toBeCloseTo(0.5, 10);
  });

  it('allows percentages over 100% without clamping', () => {
    // 600 wakes = $12.00 = 120% of $10 credit
    const res = estimateUsage({
      streaming_signals: 0,
      commands: 0,
      data_requests: 0,
      wakes: 600,
    });
    expect(res.costUsd).toBeCloseTo(12, 10);
    expect(res.pct).toBeCloseTo(120, 10);
  });

  it('handles very large counts accurately', () => {
    const res = estimateUsage({
      streaming_signals: 15_000_000, // $100
      commands: 100_000, // $100
      data_requests: 50_000, // $100
      wakes: 5_000, // $100
    });
    expect(res.costUsd).toBeCloseTo(400, 10);
    expect(res.pct).toBeCloseTo(4000, 10);
  });

  it('clamps negative, NaN, and infinite counts to zero', () => {
    const res = estimateUsage({
      streaming_signals: -500,
      commands: Number.NaN,
      data_requests: Number.POSITIVE_INFINITY,
      wakes: Number.NEGATIVE_INFINITY,
    });
    expect(res.costUsd).toBe(0);
    expect(res.pct).toBe(0);
    expect(res.parts.every((p) => p.count === 0 && p.costUsd === 0)).toBe(true);
  });

  it('exposes the documented official pricing constants', () => {
    expect(TESLA_USAGE_PRICING).toEqual({
      streamingSignalsPerUsd: 150_000,
      commandsPerUsd: 1_000,
      dataRequestsPerUsd: 500,
      wakesPerUsd: 50,
      monthlyCreditUsd: 10,
    });
  });
});
