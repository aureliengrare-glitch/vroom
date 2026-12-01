import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMockUpstream } from '../../src/mock/upstream.ts';
import { loadConfig } from '../../src/server/config.ts';
import { validateQuery } from '../../src/server/proxy/routes.ts';
import { FetchUpstreamClient, UpstreamError } from '../../src/server/proxy/upstream.ts';
import { APP_VERSION } from '../../src/server/version.ts';
import { UPSTREAM_ENDPOINTS } from '../../src/shared/upstream-types.ts';
import { DARK_STYLE_URL } from '../../src/web/lib/map.ts';
import { buildTestApp, fakeUpstream } from '../helpers/app.ts';

function createAuthenticatedSession(deps: ReturnType<typeof buildTestApp>['deps']): string {
  deps.store.addPasskey({
    id: 'cred-test',
    publicKey: new Uint8Array([1, 2, 3]),
    counter: 0,
    transports: ['internal'],
    deviceType: 'multiDevice',
    backedUp: true,
    label: 'iPhone',
    createdAt: 1000,
    lastUsedAt: null,
  });
  return deps.sessions.create('cred-test', 'iPhone').cookieValue;
}

describe('app', () => {
  it('GET /healthz is public', async () => {
    const { app } = buildTestApp();
    const res = await app.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: APP_VERSION });
  });

  it.each(UPSTREAM_ENDPOINTS)('GET /api/%s without session -> 401 and upstream untouched', async (endpoint) => {
    const upstream = fakeUpstream();
    const { app } = buildTestApp({ upstream });
    const res = await app.request(`/api/${endpoint}`);
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(upstream.calls).toHaveLength(0);
  });

  it('sets security headers; img-src and connect-src allow only the OpenFreeMap host the map uses', async () => {
    const { app } = buildTestApp();
    const res = await app.request('/healthz');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("worker-src 'self'");
    expect(csp).not.toContain('blob:');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toBeTruthy();

    const host = new URL(DARK_STYLE_URL).origin;
    expect(csp).toContain(`img-src 'self' data: ${host};`);
    expect(csp).toContain(`connect-src 'self' ${host};`);
    expect(csp).not.toContain('cartocdn');
    expect(csp).not.toContain('openstreetmap.org');
  });

  it('GET /api/latest with a valid session proxies to upstream and returns no-store JSON', async () => {
    const upstream = fakeUpstream({ vin: '5YJ3E1EA7KF000001', latest: [] });
    const { app, deps } = buildTestApp({ upstream });
    const tsid = createAuthenticatedSession(deps);

    const res = await app.request('/api/latest', { headers: { Cookie: `tsid=${tsid}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ vin: '5YJ3E1EA7KF000001', latest: [] });
    expect(upstream.calls).toEqual([['latest', {}]]);
  });

  it('GET /api/<unknown> with a session -> 404, upstream untouched', async () => {
    const upstream = fakeUpstream();
    const { app, deps } = buildTestApp({ upstream });
    const tsid = createAuthenticatedSession(deps);

    const res = await app.request('/api/secret', { headers: { Cookie: `tsid=${tsid}` } });
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(upstream.calls).toHaveLength(0);
  });

  it('every /api 4xx carries Cache-Control: no-store (400, 404, 405, bare /api)', async () => {
    const upstream = fakeUpstream();
    const { app, deps } = buildTestApp({ upstream });
    const tsid = createAuthenticatedSession(deps);
    const headers = { Cookie: `tsid=${tsid}` };

    const cases: [string, RequestInit | undefined, number][] = [
      ['/api/latest?foo=bar', { headers }, 400],
      ['/api/secret', { headers }, 404],
      ['/api', { headers }, 404],
      ['/api/latest', { method: 'POST', headers, body: '{}' }, 405],
      ['/api/secret', { method: 'POST', headers, body: '{}' }, 404],
    ];
    for (const [path, init, status] of cases) {
      const res = await app.request(path, init);
      expect(res.status, path).toBe(status);
      expect(res.headers.get('cache-control'), path).toBe('no-store');
    }
    expect(upstream.calls).toHaveLength(0);
  });

  it('301st /api request in a minute -> 429 with Retry-After and no-store', async () => {
    const { app, deps } = buildTestApp();
    const tsid = createAuthenticatedSession(deps);
    const headers = { Cookie: `tsid=${tsid}` };
    for (let i = 0; i < 300; i++) {
      expect((await app.request('/api/stats', { headers })).status).toBe(200);
    }
    const blocked = await app.request('/api/stats', { headers });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: 'rate_limited' });
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(blocked.headers.get('cache-control')).toBe('no-store');
  });

  it('GET /api/events?signal=../x -> 400; unknown query param -> 400; limit 0/1001/abc -> 400', async () => {
    const upstream = fakeUpstream();
    const { app, deps } = buildTestApp({ upstream });
    const tsid = createAuthenticatedSession(deps);
    const headers = { Cookie: `tsid=${tsid}` };

    expect((await app.request('/api/events?signal=../x', { headers })).status).toBe(400);
    expect((await app.request('/api/latest?foo=bar', { headers })).status).toBe(400);
    expect((await app.request('/api/trips?limit=0', { headers })).status).toBe(400);
    expect((await app.request('/api/trips?limit=1001', { headers })).status).toBe(400);
    expect((await app.request('/api/trips?limit=abc', { headers })).status).toBe(400);
    expect((await app.request('/api/trips?limit=1.5', { headers })).status).toBe(400);
    expect((await app.request('/api/health?vin=5YJ3E1EA7KF000001', { headers })).status).toBe(400);
    expect(upstream.calls).toHaveLength(0);
  });

  it('upstream error/timeout -> 502 upstream_unavailable', async () => {
    const { app, deps } = buildTestApp({
      upstream: {
        async get() {
          throw new UpstreamError('connection refused');
        },
        async getTripRoute() {
          throw new UpstreamError('connection refused');
        },
      },
    });
    const tsid = createAuthenticatedSession(deps);

    const res = await app.request('/api/latest', { headers: { Cookie: `tsid=${tsid}` } });
    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'upstream_unavailable' });
  });

  it('GET /api/trips/:id/route enforces session, id validation, no query params, and error mapping', async () => {
    const routeBody = {
      trip_id: 42,
      points: [
        [-3.71, 40.415, 1736874300],
        [-3.69, 40.425, 1736874360],
      ],
    };
    const upstream = fakeUpstream(routeBody);
    const { app, deps } = buildTestApp({ upstream });

    // Unauthenticated -> 401
    const unauth = await app.request('/api/trips/42/route');
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('cache-control')).toBe('no-store');
    expect(upstream.calls).toHaveLength(0);

    const tsid = createAuthenticatedSession(deps);
    const headers = { Cookie: `tsid=${tsid}` };

    // Bad ids and extra params -> 400, upstream untouched
    for (const badPath of [
      '/api/trips/0/route',
      '/api/trips/-1/route',
      '/api/trips/abc/route',
      '/api/trips/1.5/route',
      '/api/trips/01/route',
      '/api/trips/9007199254740992/route',
      '/api/trips/42/route?vin=5YJ3E1EA7KF000001',
      '/api/trips/42/route?foo=bar',
    ]) {
      const bad = await app.request(badPath, { headers });
      expect(bad.status, badPath).toBe(400);
      expect(bad.headers.get('cache-control'), badPath).toBe('no-store');
    }
    expect(upstream.calls).toHaveLength(0);

    // Non-GET -> 405
    const post = await app.request('/api/trips/42/route', { method: 'POST', headers, body: '{}' });
    expect(post.status).toBe(405);
    expect(upstream.calls).toHaveLength(0);

    // Valid GET -> 200 passthrough, no VIN forwarded or returned
    const ok = await app.request('/api/trips/42/route', { headers });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const json = (await ok.json()) as Record<string, unknown>;
    expect(json).toEqual(routeBody);
    expect('vin' in json).toBe(false);
    expect(upstream.calls).toEqual([['tripRoute', 42]]);

    // Upstream 404 passthrough
    const missing = fakeUpstream({ error: 'not_found' }, 404);
    const app404 = buildTestApp({ upstream: missing });
    const tsid404 = createAuthenticatedSession(app404.deps);
    const res404 = await app404.app.request('/api/trips/999/route', { headers: { Cookie: `tsid=${tsid404}` } });
    expect(res404.status).toBe(404);
    expect(await res404.json()).toEqual({ error: 'not_found' });

    // Upstream failure -> 502
    const app502 = buildTestApp({
      upstream: {
        async get() {
          throw new UpstreamError('down');
        },
        async getTripRoute() {
          throw new UpstreamError('down');
        },
      },
    });
    const tsid502 = createAuthenticatedSession(app502.deps);
    const res502 = await app502.app.request('/api/trips/42/route', { headers: { Cookie: `tsid=${tsid502}` } });
    expect(res502.status).toBe(502);
    expect(await res502.json()).toEqual({ error: 'upstream_unavailable' });
  });

  it('GET /api/usage rejects query params, forwards cleanly without VIN, and maps errors', async () => {
    const usageBody = {
      month: '2026-12',
      streaming_signals: 80000,
      commands: 12,
      data_requests: 8,
      wakes: 2,
      as_of: '2026-12-01T12:00:00.000Z',
    };
    const upstream = fakeUpstream(usageBody);
    const { app, deps } = buildTestApp({ upstream });
    const tsid = createAuthenticatedSession(deps);
    const headers = { Cookie: `tsid=${tsid}` };

    expect((await app.request('/api/usage?vin=5YJ3E1EA7KF000001', { headers })).status).toBe(400);
    expect((await app.request('/api/usage?foo=bar', { headers })).status).toBe(400);
    expect(upstream.calls).toHaveLength(0);

    const ok = await app.request('/api/usage', { headers });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const json = (await ok.json()) as Record<string, unknown>;
    expect(json).toEqual(usageBody);
    expect('vin' in json).toBe(false);
    expect(upstream.calls).toEqual([['usage', {}]]);

    const app502 = buildTestApp({
      upstream: {
        async get() {
          throw new UpstreamError('timeout');
        },
        async getTripRoute() {
          throw new UpstreamError('timeout');
        },
      },
    });
    const tsid502 = createAuthenticatedSession(app502.deps);
    const res502 = await app502.app.request('/api/usage', { headers: { Cookie: `tsid=${tsid502}` } });
    expect(res502.status).toBe(502);
    expect(await res502.json()).toEqual({ error: 'upstream_unavailable' });
  });
});

describe('validateQuery', () => {
  it('validates allowed query parameters per endpoint', () => {
    expect(validateQuery('events', new URLSearchParams('vin=5YJ3E1EA7KF000001&limit=500&signal=Soc'))).toEqual({
      ok: true,
      query: { vin: '5YJ3E1EA7KF000001', limit: 500, signal: 'Soc' },
    });
    expect(validateQuery('latest', new URLSearchParams('vin=BAD'))).toMatchObject({ ok: false });
    expect(validateQuery('events', new URLSearchParams('signal=a/b'))).toMatchObject({ ok: false });
    expect(validateQuery('events', new URLSearchParams('signal=a b'))).toMatchObject({ ok: false });
  });
});

describe('FetchUpstreamClient integration', () => {
  it('fetches from mock upstream on ephemeral port', async () => {
    const server = createMockUpstream();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const client = new FetchUpstreamClient(`http://127.0.0.1:${port}`, 2000);
      const latest = await client.get('latest', {});
      expect(latest.status).toBe(200);
      const latestBody = JSON.parse(latest.body) as {
        vin: string;
        latest: { signal_name: string; value_text: string | null }[];
      };
      expect(latestBody.vin).toBe('5YJ0000000M0CK000');
      const bySignal = new Map(latestBody.latest.map((s) => [s.signal_name, s.value_text]));
      // Default parked scenario has no active route and an upcoming software-update timestamp.
      expect(bySignal.get('DestinationName')).toBe('');
      const scheduledMs = Date.parse(bySignal.get('SoftwareUpdateScheduledStartTime') ?? '');
      expect(scheduledMs).toBeGreaterThan(Date.now());

      const events = await client.get('events', { signal: 'Soc', limit: 5 });
      expect(events.status).toBe(200);
      expect(JSON.parse(events.body).events).toHaveLength(5);

      const alerts = await client.get('alerts', { limit: 10 });
      expect(alerts.status).toBe(200);
      const alertList = JSON.parse(alerts.body).alerts as { started_at: string; status: string }[];
      expect(alertList.length).toBeGreaterThan(0);
      // Active alert timestamp is generated relative to now (not a stale 2025 fixture date).
      expect(Math.abs(Date.now() - Date.parse(alertList[0]?.started_at ?? ''))).toBeLessThan(2 * 3_600_000);

      const battery = await client.get('battery', { limit: 30 });
      expect(battery.status).toBe(200);
      expect(JSON.parse(battery.body).days).toHaveLength(30);

      const route = await client.getTripRoute(3);
      expect(route.status).toBe(200);
      const routeJson = JSON.parse(route.body) as { trip_id: number; points: [number, number, number][] };
      expect(routeJson.trip_id).toBe(3);
      expect('vin' in routeJson).toBe(false);
      expect(routeJson.points.length).toBeGreaterThanOrEqual(40);
      expect(routeJson.points.length).toBeLessThanOrEqual(120);
      expect(routeJson.points[0]?.slice(0, 2)).toEqual([-3.71, 40.415]);
      expect(routeJson.points.at(-1)?.slice(0, 2)).toEqual([-3.677, 40.4388]);

      const missingRoute = await client.getTripRoute(999999);
      expect(missingRoute.status).toBe(404);

      const usage = await client.get('usage', {});
      expect(usage.status).toBe(200);
      const usageJson = JSON.parse(usage.body) as Record<string, unknown>;
      expect('vin' in usageJson).toBe(false);
      expect(usageJson.streaming_signals).toBe(81000);
      expect(usageJson.wakes).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('supports MOCK_SCENARIO=driving with speed and active navigation', async () => {
    const server = createMockUpstream({ scenario: 'driving' });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const client = new FetchUpstreamClient(`http://127.0.0.1:${port}`, 2000);
      const latest = await client.get('latest', {});
      expect(latest.status).toBe(200);
      const rows = (
        JSON.parse(latest.body) as {
          latest: { signal_name: string; value_text: string | null; value_num: number | null }[];
        }
      ).latest;
      const map = new Map(rows.map((r) => [r.signal_name, r]));
      expect(map.get('Gear')?.value_text).toBe('ShiftStateD');
      expect(map.get('VehicleSpeed')?.value_num).toBeGreaterThan(0);
      expect(map.get('DestinationName')?.value_text).toBe('Plaza Mayor');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('static serving', () => {
  it('serves SPA routes, hashed assets with immutable cache, and blocks traversal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tesla-static-'));
    try {
      mkdirSync(join(dir, 'assets'), { recursive: true });
      writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body>Vroom</body></html>');
      writeFileSync(join(dir, 'sw.js'), '/* sw */');
      writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1);');

      const config = loadConfig({
        ORIGIN: 'http://localhost:5173',
        RP_ID: 'localhost',
        DATA_DIR: ':memory:',
        STATIC_DIR: dir,
        SERVE_STATIC: 'true',
      });
      const { app } = buildTestApp({ config, serveStatic: true });

      const spa = await app.request('/map');
      expect(spa.status).toBe(200);
      expect(spa.headers.get('cache-control')).toBe('no-cache');
      expect(await spa.text()).toContain('Vroom');

      const asset = await app.request('/assets/app-abc123.js');
      expect(asset.status).toBe(200);
      expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

      const sw = await app.request('/sw.js');
      expect(sw.status).toBe(200);
      expect(sw.headers.get('cache-control')).toBe('no-cache');

      const traversal = await app.request('/assets/..%2f..%2fpackage.json');
      expect(traversal.status).toBe(404);

      const unknown = await app.request('/does-not-exist');
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: 'not_found' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
