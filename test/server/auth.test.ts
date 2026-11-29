import { mkdtempSync, rmSync, statSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { describe, expect, it } from 'vitest';
import { CHALLENGE_TTL_MS, MemoryChallengeStore } from '../../src/server/auth/challenges.ts';
import { hashesEqual, hashSecret, randomSecret } from '../../src/server/auth/crypto.ts';
import { SessionManager, sessionCookieAttributes, sessionCookieName } from '../../src/server/auth/sessions.ts';
import {
  generateSetupCode,
  MAX_ACTIVE_SETUP_REQUESTS,
  MAX_ACTIVE_SETUP_REQUESTS_PER_IP,
  normalizeSetupCode,
  SETUP_APPROVAL_TTL_MS,
  SETUP_CODE_ALPHABET,
  SETUP_CODE_LENGTH,
  SETUP_COOKIE_MAX_AGE_SEC,
  SETUP_REQUEST_TTL_MS,
  SetupPairingService,
  setupCookieName,
} from '../../src/server/auth/setup-pairing.ts';
import { openAuthDatabase, SqliteAuthStore } from '../../src/server/auth/store.ts';
import type { PasskeyRecord } from '../../src/server/auth/types.ts';
import type { WebAuthnService } from '../../src/server/auth/webauthn.ts';
import { runCli } from '../../src/server/cli.ts';
import { loadConfig } from '../../src/server/config.ts';
import { MAX_JSON_BODY_BYTES } from '../../src/server/http/body.ts';
import { sanitizeUserAgentLabel } from '../../src/server/http/user-agent.ts';
import { buildTestApp, fakeClock, memoryStore, TEST_ORIGIN } from '../helpers/app.ts';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';

/** Service-level request from a given client IP (TEST-NET-3 addresses, never real). */
function requestFrom(svc: SetupPairingService, clientIp = '203.0.113.1', existingSecret?: string) {
  return svc.request({ clientIp, userAgent: IPHONE_UA, existingSecret });
}

/**
 * Real loopback server so clientIp() sees a socket peer. TRUSTED_PROXIES=127.0.0.1 lets each
 * request pick its client IP through X-Forwarded-For, which is exactly what Caddy does in prod.
 */
async function startTestServer() {
  const config = loadConfig({
    ORIGIN: TEST_ORIGIN,
    RP_ID: 'localhost',
    DATA_DIR: ':memory:',
    TRUSTED_PROXIES: '127.0.0.1',
  });
  const built = buildTestApp({ config, webauthn: fakeWebAuthn() });
  const server = serve({ fetch: built.app.fetch, hostname: '127.0.0.1', port: 0 }) as HttpServer;
  if (!server.listening) await new Promise<void>((resolve) => server.on('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const post = (clientIp: string, path: string, cookie?: string) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: TEST_ORIGIN,
        'X-Forwarded-For': clientIp,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: '{}',
    });
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { ...built, post, close };
}

function samplePasskey(id = 'cred-1', now = 1000): PasskeyRecord {
  return {
    id,
    publicKey: new Uint8Array([1, 2, 3, 4]),
    counter: 0,
    transports: ['internal'],
    deviceType: 'multiDevice',
    backedUp: true,
    label: 'iPhone',
    createdAt: now,
    lastUsedAt: null,
  };
}

function fakeWebAuthn(
  opts: { nextCredId?: string; verifyRegOk?: boolean; verifyAuthOk?: boolean; newCounter?: number } = {},
): WebAuthnService {
  let seq = 0;
  return {
    async registrationOptions(owner) {
      seq += 1;
      return {
        rp: { name: 'Vroom', id: 'localhost' },
        user: { id: owner.userId, name: 'owner', displayName: owner.userName },
        challenge: `reg-challenge-${seq}`,
        pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
      } as PublicKeyCredentialCreationOptionsJSON;
    },
    async verifyRegistration(_response, _expectedChallenge) {
      if (opts.verifyRegOk === false) return null;
      return {
        passkey: {
          id: opts.nextCredId ?? `cred-${seq}`,
          publicKey: new Uint8Array([9, 8, 7]),
          counter: 0,
          transports: ['internal'],
          deviceType: 'multiDevice',
          backedUp: true,
        },
      };
    },
    async authenticationOptions() {
      seq += 1;
      return {
        challenge: `auth-challenge-${seq}`,
        rpId: 'localhost',
      } as PublicKeyCredentialRequestOptionsJSON;
    },
    async verifyAuthentication(response, _expectedChallenge, _passkey) {
      if (opts.verifyAuthOk === false) return null;
      return {
        credentialId: response.id,
        newCounter: opts.newCounter ?? 1,
      };
    },
  };
}

function extractCookies(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  const headers = res.headers.getSetCookie();
  for (const line of headers) {
    const pair = line.split(';', 1)[0];
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq > 0) {
      out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return out;
}

function postJson(path: string, body: unknown, extraHeaders: Record<string, string> = {}, origin = TEST_ORIGIN) {
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      'Sec-Fetch-Site': 'same-origin',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

describe('auth primitives', () => {
  it('random secrets are 256-bit base64url and unique', () => {
    const a = randomSecret();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomSecret()).not.toBe(a);
  });

  it('hashSecret is sha256 hex', () => {
    expect(hashSecret('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('hashesEqual compares digests in constant time and rejects mismatches or odd lengths', () => {
    const a = hashSecret('setup-secret-a');
    expect(hashesEqual(a, hashSecret('setup-secret-a'))).toBe(true);
    expect(hashesEqual(a, hashSecret('setup-secret-b'))).toBe(false);
    expect(hashesEqual(a, a.slice(0, 62))).toBe(false);
    expect(hashesEqual(a, '')).toBe(false);
    expect(hashesEqual('zz', 'zz')).toBe(false);
  });

  it('cookie name and flags', () => {
    expect(sessionCookieName(true)).toBe('__Host-tsid');
    expect(sessionCookieName(false)).toBe('tsid');
    expect(sessionCookieAttributes(true, 365)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 365 * 86400,
    });
  });

  it('challenges live CHALLENGE_TTL_MS (120 s, above the 60 s browser ceremony timeout) and are single use', () => {
    const clock = fakeClock();
    const store = new MemoryChallengeStore(clock.now);
    expect(CHALLENGE_TTL_MS).toBe(120_000);

    const flowId = store.put({ kind: 'registration', challenge: 'c1', setupSecretHash: null });
    clock.advance(119_000);
    expect(store.take(flowId, 'registration')?.challenge).toBe('c1');
    expect(store.take(flowId, 'registration')).toBeNull();

    const second = store.put({ kind: 'authentication', challenge: 'c2', setupSecretHash: null });
    clock.advance(120_000);
    expect(store.take(second, 'authentication')).toBeNull();
  });

  it('store migrates an empty database and supports passkey round-trip + cascade delete', () => {
    const store = memoryStore();
    expect(store.countPasskeys()).toBe(0);

    const owner1 = store.ensureOwner('Owner', 100);
    const owner2 = store.ensureOwner('Owner', 200);
    expect(owner2.userId).toBe(owner1.userId);

    const pk = samplePasskey('cred-roundtrip', 1000);
    store.addPasskey(pk);
    const loaded = store.getPasskey('cred-roundtrip');
    expect(loaded).toEqual(pk);

    store.createSession({
      idHash: hashSecret('sess-1'),
      credentialId: pk.id,
      createdAt: 1000,
      renewedAt: 1000,
      expiresAt: 5000,
      userAgent: 'iPhone',
    });
    expect(store.getSession(hashSecret('sess-1'))).not.toBeNull();

    store.deleteAllPasskeys();
    expect(store.countPasskeys()).toBe(0);
    expect(store.getSession(hashSecret('sess-1'))).toBeNull();
  });

  it('openAuthDatabase sets restrictive permissions on dataDir and db file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tesla-auth-perm-'));
    try {
      const db = openAuthDatabase(dir);
      const store = new SqliteAuthStore(db);
      expect(store.countPasskeys()).toBe(0);
      store.close();
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, 'auth.sqlite')).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reverse pairing', () => {
  it('generates 8-char codes from unambiguous alphabet formatted as XXXX-XXXX', () => {
    expect(SETUP_CODE_ALPHABET).not.toMatch(/[0O1IL]/);
    for (let i = 0; i < 50; i++) {
      const { normalized, formatted } = generateSetupCode();
      expect(normalized).toHaveLength(SETUP_CODE_LENGTH);
      expect(formatted).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
      expect(formatted.replace('-', '')).toBe(normalized);
      for (const ch of normalized) {
        expect(SETUP_CODE_ALPHABET).toContain(ch);
      }
    }
  });

  it('normalizes case, dashes, and spaces; rejects invalid length or ambiguous chars', () => {
    expect(normalizeSetupCode('ab23-cd45')).toBe('AB23CD45');
    expect(normalizeSetupCode('  ab23 cd45  ')).toBe('AB23CD45');
    expect(normalizeSetupCode('AB-23-CD-45')).toBe('AB23CD45');
    expect(normalizeSetupCode('AB23CD4')).toBeNull(); // too short
    expect(normalizeSetupCode('AB23CD459')).toBeNull(); // too long
    expect(normalizeSetupCode('0B23CD45')).toBeNull(); // 0 forbidden
    expect(normalizeSetupCode('OB23CD45')).toBeNull(); // O forbidden
    expect(normalizeSetupCode('1B23CD45')).toBeNull(); // 1 forbidden
    expect(normalizeSetupCode('IB23CD45')).toBeNull(); // I forbidden
    expect(normalizeSetupCode('LB23CD45')).toBeNull(); // L forbidden
    // Non-ASCII is rejected outright: Unicode case folding changes the length ('ß' -> 'SS', 'ſ' -> 'S')
    expect(normalizeSetupCode('ß23-cd45')).toBeNull();
    expect(normalizeSetupCode('ab23cd4ſ')).toBeNull();
    expect(normalizeSetupCode('ab23cd45\u00a0')).toBeNull(); // NBSP matches \s but is not ASCII
    expect(normalizeSetupCode('ＡＢ23cd45')).toBeNull(); // fullwidth letters
    expect(normalizeSetupCode('ab23 cd45\t')).toBe('AB23CD45'); // ASCII whitespace is still stripped
  });

  it('stores only SHA-256 hashes of code and secret (and of the client IP), expires after 10 minutes', () => {
    const store = memoryStore();
    const clock = fakeClock();
    const svc = new SetupPairingService({ store, now: clock.now });

    const req = requestFrom(svc, '203.0.113.7');
    expect(req.status).toBe('ok');
    if (req.status !== 'ok') return;

    expect(req.expiresAt).toBe(clock.now() + SETUP_REQUEST_TTL_MS);
    expect(SETUP_REQUEST_TTL_MS).toBe(10 * 60_000);

    // Raw secret is not the storage key; only sha256(secret) finds the row
    expect(store.getSetupRequestBySecretHash(req.secret)).toBeNull();
    const row = store.getSetupRequestBySecretHash(hashSecret(req.secret));
    expect(row).not.toBeNull();
    expect(row?.codeHash).toBe(hashSecret(req.code.replace('-', '')));
    expect(row?.codeHash).not.toContain(req.code.replace('-', ''));
    expect(row?.secretHash).toBe(hashSecret(req.secret));
    expect(row?.approvedAt).toBeNull();
    // The raw client IP never reaches the row: only its digest, used to group the per-IP cap.
    expect(row?.ipHash).toBe(hashSecret('203.0.113.7'));
    expect(JSON.stringify(row)).not.toContain('203.0.113.7');

    expect(svc.status(req.secret)).toEqual({ state: 'pending', expiresAt: req.expiresAt });

    // Expires after 10 min
    clock.advance(SETUP_REQUEST_TTL_MS);
    expect(svc.status(req.secret)).toEqual({ state: 'expired' });
    expect(svc.approve(req.code)).toEqual({ status: 'not_found' });
  });

  it('stores a sanitized User-Agent hint for the operator (null when the header is absent)', () => {
    const store = memoryStore();
    const clock = fakeClock();
    const svc = new SetupPairingService({ store, now: clock.now });

    const withUa = svc.request({ clientIp: '203.0.113.1', userAgent: `${IPHONE_UA}\r\n\x1b[31m injected` });
    const noUa = svc.request({ clientIp: '203.0.113.2', userAgent: undefined });
    expect(withUa.status).toBe('ok');
    expect(noUa.status).toBe('ok');

    const rows = store.listSetupRequests(clock.now());
    expect(rows).toHaveLength(2);
    const hinted = rows.find((r) => r.userAgent !== null)?.userAgent;
    expect(hinted).toMatch(/^Mozilla\/5\.0 \(iPhone; CPU iPhone OS 18_0 like Mac OS X\)/);
    expect(hinted).not.toContain('\r');
    expect(hinted).not.toContain('\x1b');
    expect(hinted).toHaveLength(60);
    expect(rows.filter((r) => r.userAgent === null)).toHaveLength(1);
  });

  it('re-requesting from the same browser replaces the previous request', () => {
    const store = memoryStore();
    const clock = fakeClock();
    const svc = new SetupPairingService({ store, now: clock.now });

    const first = requestFrom(svc);
    expect(first.status).toBe('ok');
    if (first.status !== 'ok') return;

    const second = requestFrom(svc, '203.0.113.1', first.secret);
    expect(second.status).toBe('ok');
    if (second.status !== 'ok') return;

    expect(svc.status(first.secret)).toEqual({ state: 'expired' });
    expect(svc.status(second.secret)).toEqual({ state: 'pending', expiresAt: second.expiresAt });
    expect(store.listSetupRequests(clock.now())).toHaveLength(1);
  });

  it('caps active setup requests at 2 per client IP (429 capacity_reached); other IPs and same-browser replacement still work', async () => {
    const srv = await startTestServer();
    try {
      const ipA = '203.0.113.10';
      const first = await srv.post(ipA, '/auth/setup/request');
      expect(first.status).toBe(200);
      const cookieA = `tsetup=${extractCookies(first).tsetup}`;
      expect((await srv.post(ipA, '/auth/setup/request')).status).toBe(200);

      // Third request from the same IP -> 429 with a code distinct from the rate limiter's
      const third = await srv.post(ipA, '/auth/setup/request');
      expect(third.status).toBe(429);
      expect(await third.json()).toEqual({ error: 'capacity_reached' });

      // Another IP can still get a code while the first one is maxed out
      const other = await srv.post('203.0.113.11', '/auth/setup/request');
      expect(other.status).toBe(200);
      expect(((await other.json()) as { code: string }).code).toMatch(/^[23456789A-Z]{4}-[23456789A-Z]{4}$/);

      // Same browser replacing its own request: its row is deleted before counting
      const replaced = await srv.post(ipA, '/auth/setup/request', cookieA);
      expect(replaced.status).toBe(200);
      // ... which leaves A at 2 again (the replaced row + the second one): a fresh browser on A is refused
      expect((await srv.post(ipA, '/auth/setup/request')).status).toBe(429);

      // Only hashes of the IPs are stored, grouped into one bucket per IP
      const rows = srv.deps.store.listSetupRequests(srv.clock.now());
      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((r) => r.ipHash)).size).toBe(2);
      for (const r of rows) expect(r.ipHash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await srv.close();
    }
  });

  it('keeps the global cap of 5 active requests as a backstop (429 capacity_reached beyond); expiry frees slots', async () => {
    const srv = await startTestServer();
    try {
      const cookies: string[] = [];
      for (let i = 0; i < MAX_ACTIVE_SETUP_REQUESTS; i++) {
        const res = await srv.post(`203.0.113.${20 + i}`, '/auth/setup/request');
        expect(res.status).toBe(200);
        cookies.push(`tsetup=${extractCookies(res).tsetup}`);
      }
      expect(MAX_ACTIVE_SETUP_REQUESTS_PER_IP).toBeLessThan(MAX_ACTIVE_SETUP_REQUESTS);

      // 6th distinct IP -> 429
      const overflow = await srv.post('203.0.113.30', '/auth/setup/request');
      expect(overflow.status).toBe(429);
      expect(await overflow.json()).toEqual({ error: 'capacity_reached' });

      // Existing browser replacing its own request still succeeds
      const replaced = await srv.post('203.0.113.20', '/auth/setup/request', cookies[0]);
      expect(replaced.status).toBe(200);

      // After 10 min expiry, expired rows are purged and new requests succeed
      srv.clock.advance(SETUP_REQUEST_TTL_MS + 1);
      const afterExpiry = await srv.post('203.0.113.31', '/auth/setup/request');
      expect(afterExpiry.status).toBe(200);
    } finally {
      await srv.close();
    }
  });

  it('status requires matching cookie; missing or wrong cookie cannot read or claim another approval', async () => {
    const { app, deps } = buildTestApp({ webauthn: fakeWebAuthn() });

    const reqA = await app.request(postJson('/auth/setup/request', {}));
    const bodyA = (await reqA.json()) as { code: string; expiresAt: number };
    const cookieA = extractCookies(reqA).tsetup;

    const reqB = await app.request(postJson('/auth/setup/request', {}));
    const cookieB = extractCookies(reqB).tsetup;

    // Approve browser A's code
    const approved = deps.setupPairing.approve(bodyA.code);
    expect(approved.status).toBe('ok');

    // Browser A sees approved
    const statusA = await app.request(postJson('/auth/setup/status', {}, { Cookie: `tsetup=${cookieA}` }));
    expect(statusA.status).toBe(200);
    expect((await statusA.json()) as { state: string }).toMatchObject({ state: 'approved' });

    // Browser B still sees pending (cannot see A's approval)
    const statusB = await app.request(postJson('/auth/setup/status', {}, { Cookie: `tsetup=${cookieB}` }));
    expect(statusB.status).toBe(200);
    expect((await statusB.json()) as { state: string }).toMatchObject({ state: 'pending' });

    // Missing or wrong cookie sees expired
    const noCookie = await app.request(postJson('/auth/setup/status', {}));
    expect(noCookie.status).toBe(200);
    expect(await noCookie.json()).toEqual({ state: 'expired' });

    const wrongCookie = await app.request(postJson('/auth/setup/status', {}, { Cookie: `tsetup=${randomSecret()}` }));
    expect(wrongCookie.status).toBe(200);
    expect(await wrongCookie.json()).toEqual({ state: 'expired' });

    // Browser B cannot claim A's approval for registration
    const regB = await app.request(postJson('/auth/register/options', {}, { Cookie: `tsetup=${cookieB}` }));
    expect(regB.status).toBe(403);
    expect(await regB.json()).toEqual({ error: 'setup_not_approved' });
  });

  it('sets __Host-tsetup; HttpOnly; Secure; SameSite=Strict in prod config', async () => {
    expect(setupCookieName(true)).toBe('__Host-tsetup');
    expect(setupCookieName(false)).toBe('tsetup');

    const prodOrigin = 'https://example.duckdns.org';
    const config = loadConfig({ ORIGIN: prodOrigin, RP_ID: 'example.duckdns.org', DATA_DIR: ':memory:' });
    const { app } = buildTestApp({ config, webauthn: fakeWebAuthn() });

    const res = await app.request(postJson('/auth/setup/request', {}, {}, prodOrigin));
    expect(res.status).toBe(200);
    const header = res.headers.getSetCookie().find((h) => h.startsWith('__Host-tsetup='));
    expect(header).toBeTruthy();
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Path=/');
    // Request TTL + approval window: an approval at minute 9 must still be reachable by the cookie
    expect(SETUP_COOKIE_MAX_AGE_SEC).toBe((SETUP_REQUEST_TTL_MS + SETUP_APPROVAL_TTL_MS) / 1000);
    expect(header).toContain('Max-Age=900');
  });

  it('approve extends expiry by 5 minutes; registration refused after approval expires', async () => {
    const { app, deps, clock } = buildTestApp({ webauthn: fakeWebAuthn() });
    const reqRes = await app.request(postJson('/auth/setup/request', {}));
    const { code } = (await reqRes.json()) as { code: string };
    const tsetup = extractCookies(reqRes).tsetup;

    clock.advance(8 * 60_000); // 8 min in, still pending
    const approval = deps.setupPairing.approve(code.toLowerCase().replace('-', ' '));
    expect(approval.status).toBe('ok');
    if (approval.status === 'ok') {
      expect(approval.expiresAt).toBe(clock.now() + SETUP_APPROVAL_TTL_MS);
    }

    // 4 min after approval: still valid
    clock.advance(4 * 60_000);
    const okOpt = await app.request(postJson('/auth/register/options', {}, { Cookie: `tsetup=${tsetup}` }));
    expect(okOpt.status).toBe(200);

    // 1 min + 1 ms later: expired
    clock.advance(60_001);
    const expiredOpt = await app.request(postJson('/auth/register/options', {}, { Cookie: `tsetup=${tsetup}` }));
    expect(expiredOpt.status).toBe(403);
    expect(await expiredOpt.json()).toEqual({ error: 'setup_not_approved' });
  });

  it('rate limits /auth/setup/request and /auth/setup/status independently of /auth/*', async () => {
    const { app, deps } = buildTestApp({ webauthn: fakeWebAuthn() });
    const reqRes = await app.request(postJson('/auth/setup/request', {}));
    const tsetup = extractCookies(reqRes).tsetup;
    const { code } = (await reqRes.json()) as { code: string };

    // Poll 25 times (above the 20/5min /auth/* cap) -> still 200 because setup-status has 60/min
    for (let i = 0; i < 25; i++) {
      const res = await app.request(postJson('/auth/setup/status', {}, { Cookie: `tsetup=${tsetup}` }));
      expect(res.status).toBe(200);
    }

    // Approve and register: /auth/* bucket was not exhausted by setup-status polling
    deps.setupPairing.approve(code);
    const optRes = await app.request(postJson('/auth/register/options', {}, { Cookie: `tsetup=${tsetup}` }));
    expect(optRes.status).toBe(200);
  });
});

describe('registration lock and WebAuthn flows', () => {
  it('no passkey + no/unapproved setup cookie -> 403 setup_not_approved', async () => {
    const { app } = buildTestApp({ webauthn: fakeWebAuthn() });
    const res1 = await app.request(postJson('/auth/register/options', {}));
    expect(res1.status).toBe(403);
    expect(await res1.json()).toEqual({ error: 'setup_not_approved' });

    const reqRes = await app.request(postJson('/auth/setup/request', {}));
    const tsetup = extractCookies(reqRes).tsetup;
    const res2 = await app.request(postJson('/auth/register/options', {}, { Cookie: `tsetup=${tsetup}` }));
    expect(res2.status).toBe(403);
    expect(await res2.json()).toEqual({ error: 'setup_not_approved' });
  });

  it('passkey exists + no session -> 403 registration_closed on setup and register endpoints', async () => {
    const { app, deps } = buildTestApp({ webauthn: fakeWebAuthn() });
    deps.store.addPasskey(samplePasskey());

    for (const path of ['/auth/setup/request', '/auth/setup/status', '/auth/register/options']) {
      const res = await app.request(postJson(path, {}));
      expect(res.status, path).toBe(403);
      expect(await res.json(), path).toEqual({ error: 'registration_closed' });
    }
  });

  it('passkey exists + session + ALLOW_ADDITIONAL_PASSKEYS=true -> options returned and backup passkey added', async () => {
    const { app, deps } = buildTestApp({ webauthn: fakeWebAuthn({ nextCredId: 'cred-backup' }) });
    deps.store.addPasskey(samplePasskey('cred-1'));
    const session = deps.sessions.create('cred-1', 'iPhone');

    const optRes = await app.request(postJson('/auth/register/options', {}, { Cookie: `tsid=${session.cookieValue}` }));
    expect(optRes.status).toBe(200);
    const flow = extractCookies(optRes).tflow;
    expect(flow).toBeTruthy();

    const verRes = await app.request(
      postJson(
        '/auth/register/verify',
        { response: { id: 'cred-backup' } as RegistrationResponseJSON },
        { Cookie: `tsid=${session.cookieValue}; tflow=${flow}`, 'User-Agent': 'Macintosh' },
      ),
    );
    expect(verRes.status).toBe(200);
    expect(deps.store.countPasskeys()).toBe(2);
    expect(deps.store.getPasskey('cred-backup')?.label).toBe('Mac');
  });

  it('passkey exists + session + ALLOW_ADDITIONAL_PASSKEYS=false -> 403 registration_closed', async () => {
    const config = loadConfig({
      ORIGIN: TEST_ORIGIN,
      RP_ID: 'localhost',
      DATA_DIR: ':memory:',
      ALLOW_ADDITIONAL_PASSKEYS: 'false',
    });
    const { app, deps } = buildTestApp({ config, webauthn: fakeWebAuthn() });
    deps.store.addPasskey(samplePasskey('cred-1'));
    const session = deps.sessions.create('cred-1', 'iPhone');

    const res = await app.request(postJson('/auth/register/options', {}, { Cookie: `tsid=${session.cookieValue}` }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'registration_closed' });
  });

  it('concurrent first registrations: only one registerFirstPasskey succeeds', () => {
    const store = memoryStore();
    const clock = fakeClock();
    const svc = new SetupPairingService({ store, now: clock.now });
    const req1 = requestFrom(svc, '203.0.113.1');
    const req2 = requestFrom(svc, '203.0.113.2');
    expect(req1.status).toBe('ok');
    expect(req2.status).toBe('ok');
    if (req1.status !== 'ok' || req2.status !== 'ok') return;

    svc.approve(req1.code);
    svc.approve(req2.code);

    const r1 = store.registerFirstPasskey(hashSecret(req1.secret), samplePasskey('cred-first'), clock.now());
    const r2 = store.registerFirstPasskey(hashSecret(req2.secret), samplePasskey('cred-second'), clock.now());
    expect(r1).toBe('ok');
    expect(r2).toBe('already_registered');
    expect(store.countPasskeys()).toBe(1);
    expect(store.listSetupRequests(clock.now())).toHaveLength(0);
  });

  it('full first registration logs in, wipes all pending setup requests, clears tsetup cookie, and rejects challenge reuse', async () => {
    const { app, deps, clock } = buildTestApp({ webauthn: fakeWebAuthn({ nextCredId: 'cred-first' }) });

    // Create two pending requests (owner + an unapproved bystander)
    const reqOwner = await app.request(postJson('/auth/setup/request', {}));
    const { code } = (await reqOwner.json()) as { code: string };
    const tsetup = extractCookies(reqOwner).tsetup;
    await app.request(postJson('/auth/setup/request', {}));
    expect(deps.store.listSetupRequests(clock.now())).toHaveLength(2);

    // Operator approves owner's code
    expect(deps.setupPairing.approve(code).status).toBe('ok');

    const optRes = await app.request(postJson('/auth/register/options', {}, { Cookie: `tsetup=${tsetup}` }));
    expect(optRes.status).toBe(200);
    const flowCookie = optRes.headers.getSetCookie().find((h) => h.startsWith('tflow='));
    expect(flowCookie).toContain('Max-Age=120');
    const flow = extractCookies(optRes).tflow;
    expect(flow).toBeTruthy();

    const verRes = await app.request(
      postJson(
        '/auth/register/verify',
        { response: { id: 'cred-first' } as RegistrationResponseJSON },
        { Cookie: `tflow=${flow}; tsetup=${tsetup}`, 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' },
      ),
    );
    expect(verRes.status).toBe(200);
    const tsid = extractCookies(verRes).tsid;
    expect(tsid).toBeTruthy();
    const clearedSetup = verRes.headers.getSetCookie().find((h) => h.startsWith('tsetup='));
    expect(clearedSetup).toContain('Max-Age=0');
    expect(deps.store.listSetupRequests(clock.now())).toHaveLength(0);
    expect(deps.store.getPasskey('cred-first')?.label).toBe('iPhone');

    // Reusing the same flow cookie -> challenge_expired
    const replayRes = await app.request(
      postJson(
        '/auth/register/verify',
        { response: { id: 'cred-first' } as RegistrationResponseJSON },
        { Cookie: `tflow=${flow}; tsetup=${tsetup}` },
      ),
    );
    expect(replayRes.status).toBe(400);
    expect(await replayRes.json()).toEqual({ error: 'challenge_expired' });
  });

  it('login with unknown credential -> 400; login success updates counter and last_used_at', async () => {
    const { app, deps, clock } = buildTestApp({
      webauthn: fakeWebAuthn({ verifyAuthOk: true, newCounter: 7 }),
    });
    deps.store.addPasskey(samplePasskey('cred-known', clock.now()));

    const opt1 = await app.request(postJson('/auth/login/options', {}));
    expect(opt1.status).toBe(200);
    const flow1 = extractCookies(opt1).tflow;

    const badRes = await app.request(
      postJson(
        '/auth/login/verify',
        { response: { id: 'cred-unknown' } as AuthenticationResponseJSON },
        { Cookie: `tflow=${flow1}` },
      ),
    );
    expect(badRes.status).toBe(400);
    expect(await badRes.json()).toEqual({ error: 'unknown_credential' });

    clock.advance(10_000);
    const opt2 = await app.request(postJson('/auth/login/options', {}));
    const flow2 = extractCookies(opt2).tflow;
    const okRes = await app.request(
      postJson(
        '/auth/login/verify',
        { response: { id: 'cred-known' } as AuthenticationResponseJSON },
        { Cookie: `tflow=${flow2}` },
      ),
    );
    expect(okRes.status).toBe(200);
    expect(extractCookies(okRes).tsid).toBeTruthy();
    const updated = deps.store.getPasskey('cred-known');
    expect(updated?.counter).toBe(7);
    expect(updated?.lastUsedAt).toBe(clock.now());
  });
});

describe('sessions', () => {
  it('create() stores sha256(id) only; resolve(raw id) finds it', () => {
    const store = memoryStore();
    store.addPasskey(samplePasskey('cred-1'));
    const clock = fakeClock();
    const mgr = new SessionManager({ store, ttlDays: 365, renewAfterHours: 24, now: clock.now });

    const created = mgr.create('cred-1', 'iPhone');
    expect(store.getSession(created.cookieValue)).toBeNull();
    expect(store.getSession(hashSecret(created.cookieValue))).not.toBeNull();

    const resolved = mgr.resolve(created.cookieValue);
    expect(resolved?.renewed).toBe(false);
    expect(resolved?.record.credentialId).toBe('cred-1');
  });

  it('expired session -> null and row deleted', () => {
    const store = memoryStore();
    store.addPasskey(samplePasskey('cred-1'));
    const clock = fakeClock();
    const mgr = new SessionManager({ store, ttlDays: 1, renewAfterHours: 12, now: clock.now });

    const created = mgr.create('cred-1', null);
    clock.advance(86_400_000 + 1);
    expect(mgr.resolve(created.cookieValue)).toBeNull();
    expect(store.getSession(created.record.idHash)).toBeNull();
  });

  it('sliding renewal: renewed=false before renewAfterHours, true after; expiresAt extended', () => {
    const store = memoryStore();
    store.addPasskey(samplePasskey('cred-1'));
    const clock = fakeClock();
    const mgr = new SessionManager({ store, ttlDays: 365, renewAfterHours: 24, now: clock.now });

    const created = mgr.create('cred-1', null);
    clock.advance(23 * 3_600_000);
    const before = mgr.resolve(created.cookieValue);
    expect(before?.renewed).toBe(false);

    clock.advance(2 * 3_600_000); // 25h total
    const after = mgr.resolve(created.cookieValue);
    expect(after?.renewed).toBe(true);
    expect(after?.record.expiresAt).toBe(clock.now() + 365 * 86_400_000);
  });

  it('renewal re-sends Set-Cookie with Max-Age and all flags', async () => {
    const { app, deps, clock } = buildTestApp();
    deps.store.addPasskey(samplePasskey('cred-1'));
    const created = deps.sessions.create('cred-1', 'iPhone');

    clock.advance(25 * 3_600_000);
    const res = await app.request('/api/stats', {
      headers: { Cookie: `tsid=${created.cookieValue}` },
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`tsid=${created.cookieValue}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain(`Max-Age=${365 * 86400}`);
  });

  it('Set-Cookie on login: __Host-tsid; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=31536000 (prod config)', async () => {
    const prodOrigin = 'https://example.duckdns.org';
    const config = loadConfig({
      ORIGIN: prodOrigin,
      RP_ID: 'example.duckdns.org',
      DATA_DIR: ':memory:',
    });
    const { app, deps } = buildTestApp({ config, webauthn: fakeWebAuthn() });
    deps.store.addPasskey(samplePasskey('cred-prod'));

    const optRes = await app.request(postJson('/auth/login/options', {}, {}, prodOrigin));
    const flow = extractCookies(optRes)['__Host-tflow'];
    expect(flow).toBeTruthy();

    const verRes = await app.request(
      postJson(
        '/auth/login/verify',
        { response: { id: 'cred-prod' } as AuthenticationResponseJSON },
        { Cookie: `__Host-tflow=${flow}` },
        prodOrigin,
      ),
    );
    expect(verRes.status).toBe(200);
    const setCookies = verRes.headers.getSetCookie();
    const sessionHeader = setCookies.find((h) => h.startsWith('__Host-tsid='));
    expect(sessionHeader).toBeTruthy();
    expect(sessionHeader).toContain('HttpOnly');
    expect(sessionHeader).toContain('Secure');
    expect(sessionHeader).toContain('SameSite=Lax');
    expect(sessionHeader).toContain('Path=/');
    expect(sessionHeader).toContain('Max-Age=31536000');
  });

  it('logout deletes the session and clears the cookie', async () => {
    const { app, deps } = buildTestApp();
    deps.store.addPasskey(samplePasskey('cred-1'));
    const created = deps.sessions.create('cred-1', 'iPhone');

    const res = await app.request(postJson('/auth/logout', {}, { Cookie: `tsid=${created.cookieValue}` }));
    expect(res.status).toBe(200);
    expect(deps.sessions.resolve(created.cookieValue)).toBeNull();
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('Max-Age=0');
  });
});

describe('csrf + rate limit', () => {
  it('POST /auth/* without Origin or with foreign Origin -> 403 bad_origin', async () => {
    const { app } = buildTestApp();
    const noOrigin = await app.request('/auth/login/options', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(noOrigin.status).toBe(403);
    expect(await noOrigin.json()).toEqual({ error: 'bad_origin' });
    expect(noOrigin.headers.get('cache-control')).toBe('no-store');

    const foreign = await app.request(postJson('/auth/login/options', {}, {}, 'https://evil.example'));
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: 'bad_origin' });
    expect(foreign.headers.get('cache-control')).toBe('no-store');
  });

  it('POST /auth/* with text/plain or form content type -> 415', async () => {
    const { app } = buildTestApp();
    const res = await app.request('/auth/login/options', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Origin: TEST_ORIGIN },
      body: '{}',
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('GET on a POST-only /auth route -> 404 with no-store', async () => {
    const { app } = buildTestApp();
    const res = await app.request('/auth/login/options');
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('21st auth request in 5 min from one IP -> 429 with Retry-After', async () => {
    const { app } = buildTestApp();
    for (let i = 0; i < 20; i++) {
      const res = await app.request('/auth/status');
      expect(res.status).toBe(200);
    }
    const blocked = await app.request('/auth/status');
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: 'rate_limited' });
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(blocked.headers.get('cache-control')).toBe('no-store');
  });

  it('X-Forwarded-For honoured only from TRUSTED_PROXIES (tested in http.test.ts and verified via unknown peer)', async () => {
    const { app } = buildTestApp();
    // Without a trusted socket peer, spoofing X-Forwarded-For does not bypass rate limit
    for (let i = 0; i < 20; i++) {
      const res = await app.request('/auth/status', {
        headers: { 'X-Forwarded-For': `203.0.113.${i + 1}` },
      });
      expect(res.status).toBe(200);
    }
    const blocked = await app.request('/auth/status', {
      headers: { 'X-Forwarded-For': '203.0.113.99' },
    });
    expect(blocked.status).toBe(429);
  });
});

describe('request body cap (64 KB)', () => {
  /** JSON object of exactly `totalBytes` ASCII bytes. */
  function paddedBody(totalBytes: number): string {
    const skeleton = JSON.stringify({ pad: '' });
    return JSON.stringify({ pad: 'x'.repeat(totalBytes - skeleton.length) });
  }

  const AUTH_HEADERS = {
    'Content-Type': 'application/json',
    Origin: TEST_ORIGIN,
    'Sec-Fetch-Site': 'same-origin',
  };

  /** POST with a raw string body and an explicit Content-Length. */
  function declaredRequest(body: string, extraHeaders: Record<string, string> = {}): Request {
    return new Request('http://localhost/auth/register/options', {
      method: 'POST',
      headers: { ...AUTH_HEADERS, ...extraHeaders, 'Content-Length': String(Buffer.byteLength(body)) },
      body,
    });
  }

  /** POST with a stream body and no Content-Length: what chunked transfer encoding looks like to the app. */
  function chunkedRequest(body: ReadableStream<Uint8Array>, extraHeaders: Record<string, string> = {}): Request {
    return new Request('http://localhost/auth/register/options', {
      method: 'POST',
      headers: { ...AUTH_HEADERS, ...extraHeaders },
      body,
      duplex: 'half',
    });
  }

  function bodyStream(body: string): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
  }

  it('rejects a declared Content-Length over the cap with 413 before the body is read', async () => {
    const { app, deps } = buildTestApp({ webauthn: fakeWebAuthn() });
    const res = await app.request(declaredRequest(paddedBody(MAX_JSON_BODY_BYTES + 1)));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('connection')).toBe('close');
    expect(extractCookies(res).tflow).toBeUndefined();
    expect(deps.store.countPasskeys()).toBe(0);
  });

  it('rejects an oversized chunked body (no Content-Length) with 413 after reading only up to the cap', async () => {
    const { app } = buildTestApp({ webauthn: fakeWebAuthn() });
    let sent = 0;
    let pulls = 0;
    const res = await app.request(
      chunkedRequest(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (sent >= 1024 * 1024) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(8 * 1024).fill(0x20));
            sent += 8 * 1024;
          },
        }),
      ),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    // 8 KB chunks: the 9th one crosses 64 KB. Reading all 128 would mean the body was buffered.
    expect(pulls).toBeLessThan(16);
    expect(extractCookies(res).tflow).toBeUndefined();
  });

  it('accepts a body of exactly 64 KB, declared or chunked', async () => {
    const { app, deps } = buildTestApp({ webauthn: fakeWebAuthn() });
    const req = requestFrom(deps.setupPairing);
    expect(req.status).toBe('ok');
    if (req.status !== 'ok') return;
    deps.setupPairing.approve(req.code);

    const body = paddedBody(MAX_JSON_BODY_BYTES);
    expect(Buffer.byteLength(body)).toBe(MAX_JSON_BODY_BYTES);
    const cookieHeader = { Cookie: `tsetup=${req.secret}` };

    const declared = await app.request(declaredRequest(body, cookieHeader));
    expect(declared.status).toBe(200);
    expect(extractCookies(declared).tflow).toBeTruthy();

    const chunked = await app.request(chunkedRequest(bodyStream(body), cookieHeader));
    expect(chunked.status).toBe(200);
    expect(extractCookies(chunked).tflow).toBeTruthy();
  });

  it('still answers 400 to empty, non-object and malformed JSON bodies', async () => {
    const { app } = buildTestApp({ webauthn: fakeWebAuthn() });
    for (const raw of ['', '[]', 'not json']) {
      const res = await app.request(
        new Request('http://localhost/auth/register/options', { method: 'POST', headers: AUTH_HEADERS, body: raw }),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad_request' });
    }
  });
});

describe('CLI', () => {
  it('approve-setup, list-setup-requests, list-passkeys, and reset-passkeys --confirm work against a temp DATA_DIR', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tesla-cli-'));
    try {
      const env = { ORIGIN: TEST_ORIGIN, RP_ID: 'localhost', DATA_DIR: dir, TIME_ZONE: 'Europe/Madrid' };
      const clock = fakeClock();
      const capture = (stdin?: () => string) => {
        let out = '';
        let err = '';
        const io = {
          stdout: (s: string) => {
            out += s;
          },
          stderr: (s: string) => {
            err += s;
          },
          ...(stdin ? { stdin } : {}),
        };
        return {
          io,
          get out() {
            return out;
          },
          get err() {
            return err;
          },
        };
      };

      // Create a pending request in the DB, with a User-Agent carrying line breaks and an escape sequence
      const craftedUa = `${IPHONE_UA}\r\n\x1b[2J  AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1`;
      const db1 = openAuthDatabase(dir);
      const store1 = new SqliteAuthStore(db1);
      const pairing = new SetupPairingService({ store: store1, now: clock.now });
      const created = pairing.request({ clientIp: '203.0.113.1', userAgent: craftedUa });
      expect(created.status).toBe('ok');
      if (created.status !== 'ok') return;
      const storedRow = store1.getSetupRequestBySecretHash(hashSecret(created.secret));
      store1.close();
      expect(storedRow).not.toBeNull();

      // list-setup-requests shows id prefix, state, created, expires and a sanitized requester hint
      // — never codeHash, secretHash, the raw IP, or raw control characters from the User-Agent
      const list1 = capture();
      expect(runCli(['list-setup-requests'], env, list1.io, clock.now)).toBe(0);
      expect(list1.out).toContain(storedRow?.id.slice(0, 8));
      expect(list1.out).toContain('state=pending');
      expect(list1.out).toContain('created=');
      expect(list1.out).toContain(`requester=${sanitizeUserAgentLabel(craftedUa)}`);
      expect(list1.out).not.toContain('\r');
      expect(list1.out).not.toContain('\x1b');
      expect(list1.out).not.toContain('203.0.113.1');
      expect(list1.out).not.toContain(storedRow?.codeHash);
      expect(list1.out).not.toContain(storedRow?.secretHash);
      expect(list1.out).not.toContain(created.code);
      expect(list1.out).toContain("Never approve a code you did not see on the owner's own screen");

      // Unknown code fails non-zero and logs a short failure line
      const bad = capture();
      expect(runCli(['approve-setup', '2222-3333'], env, bad.io, clock.now)).toBe(1);
      expect(bad.err).toContain('approve-setup failed');

      // '-' reads the code from stdin; blank input is refused like a missing argument
      const blank = capture(() => '  \n');
      expect(runCli(['approve-setup', '-'], env, blank.io, clock.now)).toBe(1);
      expect(blank.err).toContain('Missing code');

      // Approve with lowercase and space instead of dash -> succeeds, prints confirmation without secrets
      const ok = capture();
      expect(runCli(['approve-setup', created.code.toLowerCase().replace('-', ' ')], env, ok.io, clock.now)).toBe(0);
      expect(ok.out).toContain(storedRow?.id.slice(0, 8));
      expect(ok.out).toContain('Europe/Madrid');
      expect(ok.out).toContain("Never approve a code you did not see on the owner's own screen");
      expect(ok.out).not.toContain(created.secret);
      expect(ok.out).not.toContain(storedRow?.codeHash);
      expect(ok.out).not.toContain(storedRow?.secretHash);

      // list-setup-requests now shows state=approved
      const list2 = capture();
      expect(runCli(['list-setup-requests'], env, list2.io, clock.now)).toBe(0);
      expect(list2.out).toContain('state=approved');

      // Re-approving the already-approved code fails (no longer pending)
      const again = capture();
      expect(runCli(['approve-setup', created.code], env, again.io, clock.now)).toBe(1);

      // Expired code fails
      const db2 = openAuthDatabase(dir);
      const store2 = new SqliteAuthStore(db2);
      const pairing2 = new SetupPairingService({ store: store2, now: clock.now });
      const expReq = requestFrom(pairing2, '203.0.113.1');
      store2.close();
      expect(expReq.status).toBe('ok');
      if (expReq.status !== 'ok') return;
      clock.advance(SETUP_REQUEST_TTL_MS + 1);
      const expRes = capture();
      expect(runCli(['approve-setup', expReq.code], env, expRes.io, clock.now)).toBe(1);

      // Add a passkey directly to DB, then approve-setup should exit 2
      const db3 = openAuthDatabase(dir);
      const store3 = new SqliteAuthStore(db3);
      store3.addPasskey(samplePasskey('cred12345678', clock.now()));
      store3.close();

      const closed = capture();
      expect(runCli(['approve-setup', '2222-3333'], env, closed.io, clock.now)).toBe(2);
      expect(closed.err).toContain('reset-passkeys --confirm');

      const keys = capture();
      expect(runCli(['list-passkeys'], env, keys.io, clock.now)).toBe(0);
      expect(keys.out).toContain('cred1234');
      expect(keys.out).toContain('iPhone');

      // reset without --confirm fails with exit 2
      const noConfirm = capture();
      expect(runCli(['reset-passkeys'], env, noConfirm.io, clock.now)).toBe(2);

      // reset with --confirm deletes passkeys and pending setup requests, reopens reverse pairing
      const reset = capture();
      expect(runCli(['reset-passkeys', '--confirm'], env, reset.io, clock.now)).toBe(0);
      expect(reset.out).toContain('Deleted 1 passkey(s)');

      // After reset, a new reverse-pairing request can be created and approved via CLI
      const db4 = openAuthDatabase(dir);
      const store4 = new SqliteAuthStore(db4);
      const pairing4 = new SetupPairingService({ store: store4, now: clock.now });
      const afterReset = requestFrom(pairing4, '203.0.113.1');
      const afterResetRow = store4.getSetupRequestBySecretHash(
        hashSecret(afterReset.status === 'ok' ? afterReset.secret : ''),
      );
      store4.close();
      expect(afterReset.status).toBe('ok');
      if (afterReset.status !== 'ok') return;
      // '-' form: the code comes from stdin (trimmed), never from argv
      const okAfterReset = capture(() => `  ${afterReset.code.toLowerCase()}\n`);
      expect(runCli(['approve-setup', '-'], env, okAfterReset.io, clock.now)).toBe(0);
      expect(okAfterReset.out).toContain(afterResetRow?.id.slice(0, 8));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
