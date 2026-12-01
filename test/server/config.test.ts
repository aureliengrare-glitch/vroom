import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/server/config.ts';

describe('loadConfig', () => {
  it('has safe local defaults', () => {
    const c = loadConfig({});
    expect(c.host).toBe('127.0.0.1');
    expect(c.allowPublicBind).toBe(false);
    expect(c.port).toBe(8790);
    expect(c.upstreamUrl).toBe('http://127.0.0.1:8787');
    expect(c.rpId).toBe('localhost');
    expect(c.cookieSecure).toBe(false);
    expect(c.trustedProxies).toEqual(['127.0.0.1', '::1']);
    expect(c.appName).toBe('Vroom');
    expect(c.appShortName).toBe('Vroom');
    expect(c.rpName).toBe('Vroom');
    expect(c.ownerDisplayName).toBe('Owner');
    expect(c.locale).toBe('en-US');
    expect(c.timeZone).toBe('UTC');
    expect(c.geonamesPath).toBe('/app/gazetteer/cities500.sqlite');
  });

  it('allows overriding GEONAMES_PATH', () => {
    const c = loadConfig({ GEONAMES_PATH: './data/geonames/cities500.sqlite.gz' });
    expect(c.geonamesPath).toBe('./data/geonames/cities500.sqlite.gz');
  });

  it('enables secure cookies for an https origin', () => {
    const c = loadConfig({ ORIGIN: 'https://example.duckdns.org', RP_ID: 'example.duckdns.org' });
    expect(c.cookieSecure).toBe(true);
  });

  it.each<[Record<string, string>, string]>([
    [{ HOST: '0.0.0.0' }, 'wildcard bind'],
    [{ HOST: '::' }, 'wildcard bind v6'],
    [{ HOST: '8.8.8.8' }, 'public bind'],
    [{ HOST: '172.32.0.1' }, 'just outside RFC1918'],
    [{ HOST: '172.15.0.1' }, 'just below RFC1918'],
    [{ HOST: '100.128.0.1' }, 'just outside 100.64/10'],
    [{ HOST: '203.0.113.10' }, 'documentation range is still public'],
    [{ HOST: '2001:db8::1' }, 'public v6'],
    [{ HOST: '::ffff:8.8.8.8' }, 'v4-mapped public'],
    [{ HOST: 'dashboard.example.com' }, 'hostname that cannot be verified as private'],
    [{ UPSTREAM_URL: 'ftp://127.0.0.1:8787' }, 'upstream scheme'],
    [{ UPSTREAM_URL: 'http://8.8.8.8:8787' }, 'public upstream'],
    [{ UPSTREAM_URL: 'http://telemetry.example.com' }, 'upstream hostname'],
    [{ UPSTREAM_URL: 'http://172.32.0.1:8787' }, 'upstream just outside RFC1918'],
    [{ UPSTREAM_URL: 'http://[2001:db8::1]:8787' }, 'public v6 upstream'],
    [{ UPSTREAM_URL: '127.0.0.1:8787' }, 'upstream without scheme'],
    [{ ORIGIN: 'http://example.duckdns.org' }, 'plain http non-local origin'],
    [{ ORIGIN: 'https://example.duckdns.org', RP_ID: 'evil.example' }, 'rp id mismatch'],
    [{ ORIGIN: 'https://example.duckdns.org', COOKIE_SECURE: 'false' }, 'insecure cookie in prod'],
    [{ PORT: '99999' }, 'port out of range'],
  ])('rejects %o (%s)', (env, _why) => {
    expect(() => loadConfig(env)).toThrow(ConfigError);
  });

  it.each([
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.1.1',
    '100.100.100.100',
    '127.0.0.1',
    '::1',
    'fd00::1',
    'fe80::1',
    'localhost',
    'LOCALHOST',
  ])('accepts the private/loopback HOST %s', (host) => {
    expect(loadConfig({ HOST: host }).host).toBe(host);
  });

  it('ALLOW_PUBLIC_BIND=1 permits a public HOST and is reported in the config', () => {
    const c = loadConfig({ HOST: '203.0.113.10', ALLOW_PUBLIC_BIND: '1' });
    expect(c.host).toBe('203.0.113.10');
    expect(c.allowPublicBind).toBe(true);
    expect(loadConfig({ ALLOW_PUBLIC_BIND: 'true' }).allowPublicBind).toBe(true);
    expect(loadConfig({ ALLOW_PUBLIC_BIND: '0' }).allowPublicBind).toBe(false);
    expect(() => loadConfig({ ALLOW_PUBLIC_BIND: 'maybe' })).toThrow(ConfigError);
  });

  it.each([
    'http://127.0.0.1:8787',
    'http://127.0.0.1:8787/',
    'https://192.168.1.20:8787',
    'http://100.100.100.100:8787',
    'http://[::1]:8787',
    'http://localhost:8787',
  ])('accepts the local UPSTREAM_URL %s', (url) => {
    expect(loadConfig({ UPSTREAM_URL: url }).upstreamUrl).toBe(url.replace(/\/+$/, ''));
  });
});
