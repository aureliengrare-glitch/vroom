import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { clientIp, isPrivateIp, isTrustedPeer } from '../../src/server/http/client-ip.ts';
import { requireJsonPostFromOrigin } from '../../src/server/http/csrf.ts';
import type { AppEnv } from '../../src/server/http/env.ts';
import { RateLimitBuckets, rateLimit } from '../../src/server/http/rate-limit.ts';
import { MAX_USER_AGENT_LABEL_LENGTH, sanitizeUserAgentLabel } from '../../src/server/http/user-agent.ts';
import { fakeClock } from '../helpers/app.ts';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)';

describe('sanitizeUserAgentLabel', () => {
  it('keeps a normal User-Agent as a single trimmed line', () => {
    expect(sanitizeUserAgentLabel(IPHONE_UA)).toBe(IPHONE_UA);
    expect(sanitizeUserAgentLabel('  Mozilla/5.0 (Macintosh)  ')).toBe('Mozilla/5.0 (Macintosh)');
  });

  it('strips control characters, escape sequences and line breaks (no CLI output injection)', () => {
    const evil = 'Mozilla/5.0 (iPhone)\r\n\x1b[2J\x1b]0;pwned\x07\tX-Forwarded-For: 1.2.3.4\u202e';
    const label = sanitizeUserAgentLabel(evil) as string;
    expect(label).toBe('Mozilla/5.0 (iPhone) [2J ]0;pwned X-Forwarded-For: 1.2.3.4');
    expect(label).toBe(label.replace(/\p{C}/gu, ''));
    expect(label.split('\n')).toHaveLength(1);
  });

  it('truncates to 60 characters and returns null for empty or invisible-only input', () => {
    expect(MAX_USER_AGENT_LABEL_LENGTH).toBe(60);
    const long = sanitizeUserAgentLabel(`Mozilla/5.0 ${'A'.repeat(200)}`) as string;
    expect(long).toHaveLength(60);
    expect(long.startsWith('Mozilla/5.0 AAAA')).toBe(true);
    expect(sanitizeUserAgentLabel(undefined)).toBeNull();
    expect(sanitizeUserAgentLabel('')).toBeNull();
    expect(sanitizeUserAgentLabel(' \r\n\t\x1b ')).toBeNull();
  });
});

describe('isTrustedPeer', () => {
  it('matches exact IPv4, IPv6, CIDR, and IPv4-mapped IPv6 addresses', () => {
    const trusted = ['127.0.0.1', '::1', '172.16.0.0/12', 'fd00::/8'];
    expect(isTrustedPeer('127.0.0.1', trusted)).toBe(true);
    expect(isTrustedPeer('::ffff:127.0.0.1', trusted)).toBe(true);
    expect(isTrustedPeer('::1', trusted)).toBe(true);
    expect(isTrustedPeer('172.18.0.5', trusted)).toBe(true);
    expect(isTrustedPeer('::ffff:172.17.0.1', trusted)).toBe(true);
    expect(isTrustedPeer('fd12::1', trusted)).toBe(true);
    expect(isTrustedPeer('192.168.1.10', trusted)).toBe(false);
    expect(isTrustedPeer('8.8.8.8', trusted)).toBe(false);
    expect(isTrustedPeer('not-an-ip', trusted)).toBe(false);
  });

  it('falls back to unknown in clientIp middleware when no socket info exists', async () => {
    const app = new Hono<AppEnv>();
    app.use('*', clientIp(['127.0.0.1']));
    app.get('/ip', (c) => c.json({ ip: c.get('clientIp') }));

    const res = await app.request('/ip', { headers: { 'X-Forwarded-For': '203.0.113.5' } });
    expect(await res.json()).toEqual({ ip: 'unknown' });
  });
});

describe('isPrivateIp', () => {
  it.each([
    '127.0.0.1',
    '127.1.2.3',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.1.1',
    '100.64.0.1',
    '100.127.255.254',
    '::1',
    'fc00::1',
    'fd12::1',
    'fe80::1',
    '::ffff:192.168.1.1',
  ])('accepts %s', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '172.15.0.1',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '169.253.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '2001:db8::1',
    '::ffff:8.8.8.8',
    'localhost',
    'not-an-ip',
    '',
  ])('rejects %s', (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});

describe('rateLimit', () => {
  it('allows up to max requests per window, then returns 429 with Retry-After and resets', async () => {
    const clock = fakeClock();
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('clientIp', c.req.header('x-test-ip') ?? '1.2.3.4');
      await next();
    });
    app.use('*', rateLimit({ name: 'auth', windowMs: 60_000, max: 2, now: clock.now }));
    app.get('/ping', (c) => c.json({ ok: true }));

    expect((await app.request('/ping')).status).toBe(200);
    expect((await app.request('/ping')).status).toBe(200);

    const blocked = await app.request('/ping');
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: 'rate_limited' });
    expect(Number(blocked.headers.get('retry-after'))).toBe(60);

    // Different IP is unaffected
    expect((await app.request('/ping', { headers: { 'x-test-ip': '5.6.7.8' } })).status).toBe(200);

    // Advance past window -> allowed again
    clock.advance(60_001);
    expect((await app.request('/ping')).status).toBe(200);
  });

  it('sweeps expired buckets on a time basis, however few there are', () => {
    const clock = fakeClock();
    const buckets = new RateLimitBuckets({ windowMs: 60_000, max: 2, now: clock.now });
    for (const ip of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) buckets.hit(ip);
    expect(buckets.size).toBe(3);

    // Half a window later nothing has expired, so nothing is swept.
    clock.advance(30_000);
    expect(buckets.hit('10.0.0.1').allowed).toBe(true);
    expect(buckets.size).toBe(3);

    // A full window after the last sweep, the next hit removes the expired buckets although
    // there are only a handful of them (the previous code waited for more than 100 buckets).
    clock.advance(30_000);
    buckets.hit('10.0.0.4');
    expect(buckets.size).toBe(1);
    expect(buckets.hit('10.0.0.1').allowed).toBe(true);
  });
});

describe('requireJsonPostFromOrigin', () => {
  const origin = 'https://example.duckdns.org';

  function buildApp() {
    const app = new Hono<AppEnv>();
    app.all('/act', requireJsonPostFromOrigin(origin), (c) => c.json({ ok: true }));
    return app;
  }

  it('rejects non-POST with 405', async () => {
    const res = await buildApp().request('/act', { method: 'GET' });
    expect(res.status).toBe(405);
  });

  it('rejects non-JSON Content-Type with 415', async () => {
    const res = await buildApp().request('/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: origin },
      body: 'a=1',
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
  });

  it('rejects missing or foreign Origin with 403 bad_origin', async () => {
    const noOrigin = await buildApp().request('/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(noOrigin.status).toBe(403);
    expect(await noOrigin.json()).toEqual({ error: 'bad_origin' });

    const foreignOrigin = await buildApp().request('/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    });
    expect(foreignOrigin.status).toBe(403);
    expect(await foreignOrigin.json()).toEqual({ error: 'bad_origin' });
  });

  it('rejects cross-site Sec-Fetch-Site with 403 bad_origin', async () => {
    const res = await buildApp().request('/act', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        'Sec-Fetch-Site': 'cross-site',
      },
      body: '{}',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'bad_origin' });
  });

  it('rejects Sec-Fetch-Site: none (user-initiated navigation, not a same-origin script) with 403', async () => {
    const res = await buildApp().request('/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'Sec-Fetch-Site': 'none' },
      body: '{}',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'bad_origin' });
  });

  it('rejects Content-Length over 64 KB with 413 before the handler runs', async () => {
    let reached = false;
    const app = new Hono<AppEnv>();
    app.all('/act', requireJsonPostFromOrigin(origin), (c) => {
      reached = true;
      return c.json({ ok: true });
    });

    const res = await app.request('/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'Content-Length': String(64 * 1024 + 1) },
      body: '{}',
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(res.headers.get('connection')).toBe('close');
    expect(reached).toBe(false);
  });

  it('accepts valid JSON POST from exact origin with same-origin Sec-Fetch-Site', async () => {
    const res = await buildApp().request('/act', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Origin: origin,
        'Sec-Fetch-Site': 'same-origin',
      },
      body: '{}',
    });
    expect(res.status).toBe(200);
  });
});
