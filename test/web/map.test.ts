import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, TILE_HOSTS } from '../../src/server/http/security-headers.ts';
import { DARK_STYLE_URL, DEFAULT_CENTER, DEFAULT_ZOOM } from '../../src/web/lib/map.ts';

/** Value of one directive of the CSP string, e.g. "img-src" -> "'self' data: https://..." */
function directive(csp: string, name: string): string {
  const match = csp.split('; ').find((d) => d.startsWith(`${name} `));
  expect(match, `CSP has a ${name} directive`).toBeDefined();
  return match?.slice(name.length + 1) ?? '';
}

describe('map contract', () => {
  it('uses the OpenFreeMap dark style: free, no account, no API key, single host for every resource', () => {
    expect(DARK_STYLE_URL).toBe('https://tiles.openfreemap.org/styles/dark');
    expect(new URL(DARK_STYLE_URL).protocol).toBe('https:');
  });

  it('derives the CSP hosts from the style URL, in img-src and connect-src, and nothing else', () => {
    const host = new URL(DARK_STYLE_URL).origin;
    expect(TILE_HOSTS).toEqual([host]);
    const csp = contentSecurityPolicy();
    expect(directive(csp, 'img-src')).toBe(`'self' data: ${host}`);
    expect(directive(csp, 'connect-src')).toBe(`'self' ${host}`);
    for (const forbidden of ['cartocdn', 'openstreetmap', 'blob:', 'unsafe-inline', 'unsafe-eval']) {
      expect(csp, forbidden).not.toContain(forbidden);
    }
    expect(directive(csp, 'script-src')).toBe("'self'");
    expect(directive(csp, 'style-src')).toBe("'self'");
    expect(directive(csp, 'worker-src')).toBe("'self'");
  });

  it('defaults to Valencia in MapLibre [lng, lat] order (Leaflet was [lat, lng])', () => {
    expect(DEFAULT_CENTER[0]).toBeCloseTo(-0.3763, 4);
    expect(DEFAULT_CENTER[1]).toBeCloseTo(39.4699, 4);
    expect(DEFAULT_ZOOM).toBe(12);
  });
});
