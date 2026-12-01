/**
 * Server-side enrichment of proxied upstream JSON payloads with offline locality labels.
 *
 * Enriches trips (`start_locality`, `end_locality`) and charges / parking / sentry (`locality`)
 * without modifying `dest_name` or any other upstream field. Non-target endpoints and invalid
 * payloads pass through untouched.
 */

import type { UpstreamEndpoint } from '../../shared/upstream-types.ts';

export type LocalityLookup = (lat: number | null | undefined, lon: number | null | undefined) => string | null;

const ENRICHED_ENDPOINTS = new Set<UpstreamEndpoint>(['trips', 'charges', 'parking', 'sentry']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function coord(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function enrichProxyBody(endpoint: UpstreamEndpoint, body: string, lookup: LocalityLookup): string {
  if (!ENRICHED_ENDPOINTS.has(endpoint)) return body;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  if (!isRecord(parsed)) return body;

  if (endpoint === 'trips') {
    if (!Array.isArray(parsed.trips)) return body;
    for (const item of parsed.trips) {
      if (!isRecord(item)) continue;
      item.start_locality = lookup(coord(item.start_lat), coord(item.start_lon));
      item.end_locality = lookup(coord(item.end_lat), coord(item.end_lon));
    }
    return JSON.stringify(parsed);
  }

  const listKey = endpoint === 'charges' ? 'charges' : endpoint === 'parking' ? 'sessions' : 'events';
  const items = parsed[listKey];
  if (!Array.isArray(items)) return body;

  for (const item of items) {
    if (!isRecord(item)) continue;
    item.locality = lookup(coord(item.lat), coord(item.lon));
  }
  return JSON.stringify(parsed);
}
