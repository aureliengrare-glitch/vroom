import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import {
  UPSTREAM_ENDPOINTS,
  UPSTREAM_MAX_LIMIT,
  type UpstreamEndpoint,
  type UpstreamQuery,
} from '../../shared/upstream-types.ts';
import { enrichProxyBody } from '../geonames/enrich.ts';
import { createEmptyGazetteer, type Gazetteer } from '../geonames/gazetteer.ts';
import type { AppEnv } from '../http/env.ts';
import { type UpstreamClient, UpstreamError } from './upstream.ts';

/** Allowed query parameters per endpoint. Anything else -> 400 bad_request. */
export const ALLOWED_QUERY: Record<UpstreamEndpoint, readonly (keyof UpstreamQuery)[]> = {
  latest: ['vin'],
  trips: ['vin', 'limit'],
  charges: ['vin', 'limit'],
  events: ['vin', 'limit', 'signal'],
  stats: ['vin'],
  health: [],
  alerts: ['vin', 'limit'],
  battery: ['vin', 'limit'],
  parking: ['vin', 'limit'],
  sentry: ['vin', 'limit'],
  usage: [],
};

export const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/;
export const SIGNAL_PATTERN = /^[A-Za-z0-9_:.-]{1,64}$/;
const INTEGER_PATTERN = /^\d+$/;
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;

export function parsePositiveSafeInt(raw: string): number | null {
  if (!POSITIVE_INT_PATTERN.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export type QueryValidation = { ok: true; query: UpstreamQuery } | { ok: false; reason: string };

const ENDPOINT_SET = new Set<string>(UPSTREAM_ENDPOINTS);

function isUpstreamEndpoint(name: string): name is UpstreamEndpoint {
  return ENDPOINT_SET.has(name);
}

/** Whitelist + validate query params: vin (VIN_PATTERN), limit (int 1..1000), signal (SIGNAL_PATTERN). */
export function validateQuery(endpoint: UpstreamEndpoint, params: URLSearchParams): QueryValidation {
  const allowed = new Set<string>(ALLOWED_QUERY[endpoint]);
  const query: UpstreamQuery = {};

  for (const [key, value] of params.entries()) {
    if (!allowed.has(key)) {
      return { ok: false, reason: `unknown query parameter: ${key}` };
    }
    if (key === 'vin') {
      if (!VIN_PATTERN.test(value)) {
        return { ok: false, reason: 'invalid vin' };
      }
      query.vin = value;
    } else if (key === 'limit') {
      if (!INTEGER_PATTERN.test(value)) {
        return { ok: false, reason: 'invalid limit' };
      }
      const num = Number(value);
      if (!Number.isSafeInteger(num) || num < 1 || num > UPSTREAM_MAX_LIMIT) {
        return { ok: false, reason: 'limit out of range' };
      }
      query.limit = num;
    } else if (key === 'signal') {
      if (!SIGNAL_PATTERN.test(value) || value.includes('..')) {
        return { ok: false, reason: 'invalid signal' };
      }
      query.signal = value;
    }
  }

  return { ok: true, query };
}

/**
 * GET /api/<endpoint> for endpoint in UPSTREAM_ENDPOINTS, behind requireSession (mounted in app.ts).
 * Any other /api path or method -> 404/405; the upstream is never reached with a caller-built path.
 * Responses: upstream status + body, Content-Type application/json (Cache-Control: no-store is
 * applied to every /api/* response by the app-level wrapper in app.ts).
 * Upstream failure -> 502 {error:"upstream_unavailable"}.
 */
export function proxyRoutes(upstream: UpstreamClient, gazetteer: Gazetteer = createEmptyGazetteer()): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const lookupLocality = (lat: number | null | undefined, lon: number | null | undefined) =>
    gazetteer.lookupLocality(lat, lon);

  app.get('/trips/:id/route', async (c) => {
    const tripId = parsePositiveSafeInt(c.req.param('id'));
    if (tripId === null) {
      return c.json({ error: 'bad_request' }, 400);
    }

    const url = new URL(c.req.url);
    if (url.searchParams.size > 0) {
      return c.json({ error: 'bad_request' }, 400);
    }

    try {
      const result = await upstream.getTripRoute(tripId);
      c.header('Content-Type', 'application/json; charset=utf-8');
      return c.body(result.body, result.status as ContentfulStatusCode);
    } catch (err) {
      if (err instanceof UpstreamError) {
        return c.json({ error: 'upstream_unavailable' }, 502);
      }
      throw err;
    }
  });

  app.all('/trips/:id/route', (c) => c.json({ error: 'bad_request' }, 405));

  app.get('/:endpoint', async (c) => {
    const endpoint = c.req.param('endpoint');
    if (!isUpstreamEndpoint(endpoint)) {
      return c.json({ error: 'not_found' }, 404);
    }

    const url = new URL(c.req.url);
    const validated = validateQuery(endpoint, url.searchParams);
    if (!validated.ok) {
      return c.json({ error: 'bad_request' }, 400);
    }

    try {
      const result = await upstream.get(endpoint, validated.query);
      const body =
        result.status >= 200 && result.status < 300
          ? enrichProxyBody(endpoint, result.body, lookupLocality)
          : result.body;
      c.header('Content-Type', 'application/json; charset=utf-8');
      return c.body(body, result.status as ContentfulStatusCode);
    } catch (err) {
      if (err instanceof UpstreamError) {
        return c.json({ error: 'upstream_unavailable' }, 502);
      }
      throw err;
    }
  });

  app.all('/:endpoint', (c) => {
    const endpoint = c.req.param('endpoint');
    if (!isUpstreamEndpoint(endpoint)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json({ error: 'bad_request' }, 405);
  });

  return app;
}
