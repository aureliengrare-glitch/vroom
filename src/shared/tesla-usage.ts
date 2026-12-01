/**
 * Local estimate of monthly Tesla Fleet API credit usage.
 *
 * Official pricing (developer.tesla.com, 1 Dec 2026):
 * - Streaming signals: 150,000 per $1 USD
 * - Commands: 1,000 per $1 USD
 * - Data requests: 500 per $1 USD
 * - Wakes: 50 per $1 USD
 * - Monthly free credit (discount): $10.00 USD per calendar month (UTC)
 *
 * Mirrored in telemetry/ingestor/ingestor.py (TESLA_USAGE_PRICING).
 * This is a local estimate; Tesla's invoice is authoritative.
 */

import type { TeslaUsage } from './upstream-types.ts';

export const TESLA_USAGE_PRICING = {
  streamingSignalsPerUsd: 150_000,
  commandsPerUsd: 1_000,
  dataRequestsPerUsd: 500,
  wakesPerUsd: 50,
  monthlyCreditUsd: 10,
} as const;

export type UsagePartKind = 'streaming' | 'command' | 'data' | 'wake';

export interface UsagePartEstimate {
  kind: UsagePartKind;
  count: number;
  costUsd: number;
}

export interface UsageEstimate {
  costUsd: number;
  /** Unrounded percentage of the monthly $10 credit (0 to 100+). */
  pct: number;
  parts: UsagePartEstimate[];
}

function clampCount(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return value;
}

export type UsageCountsInput = Pick<TeslaUsage, 'streaming_signals' | 'commands' | 'data_requests' | 'wakes'>;

export function estimateUsage(usage: UsageCountsInput): UsageEstimate {
  const streaming = clampCount(usage.streaming_signals);
  const commands = clampCount(usage.commands);
  const data = clampCount(usage.data_requests);
  const wakes = clampCount(usage.wakes);

  const parts: UsagePartEstimate[] = [
    { kind: 'streaming', count: streaming, costUsd: streaming / TESLA_USAGE_PRICING.streamingSignalsPerUsd },
    { kind: 'command', count: commands, costUsd: commands / TESLA_USAGE_PRICING.commandsPerUsd },
    { kind: 'data', count: data, costUsd: data / TESLA_USAGE_PRICING.dataRequestsPerUsd },
    { kind: 'wake', count: wakes, costUsd: wakes / TESLA_USAGE_PRICING.wakesPerUsd },
  ];

  const costUsd = parts.reduce((sum, part) => sum + part.costUsd, 0);
  const pct = (costUsd / TESLA_USAGE_PRICING.monthlyCreditUsd) * 100;

  return { costUsd, pct, parts };
}
