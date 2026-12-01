import { createECDH, createPublicKey, randomBytes, verify } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate } from '../../src/server/auth/store.ts';
import { runCli } from '../../src/server/cli.ts';
import { ConfigError, loadConfig } from '../../src/server/config.ts';
import { GLOBAL_HOURLY_CAP, isInQuietHours, NotificationEngine } from '../../src/server/push/engine.ts';
import { SqlitePushStore } from '../../src/server/push/store.ts';
import { OpenMeteoClient, roundCoordinate2, type WeatherClient } from '../../src/server/push/weather.ts';
import {
  buildVapidAuthHeader,
  decryptWebPushPayload,
  encryptWebPushPayload,
  generateVapidKeyPair,
  NativeWebPushSender,
  type PushSendResult,
  type VapidConfig,
  validatePushEndpoint,
  validateSubscriptionKeys,
  type WebPushSender,
} from '../../src/server/push/webpush.ts';
import { SqliteSettingsStore } from '../../src/server/settings/store.ts';
import { DEFAULT_NOTIFICATION_PREFS, type PushPayload } from '../../src/shared/notifications.ts';
import type { AlertsResponse, LatestResponse, LatestSignal, SentryResponse } from '../../src/shared/upstream-types.ts';
import { buildTestApp, fakeClock, silentLogger, TEST_ORIGIN } from '../helpers/app.ts';

const MOCK_VIN = '5YJ0000000M0CK000';
const SAMPLE_ENDPOINT = 'https://web.push.apple.com/Qtest-subscription-endpoint-12345';

function makeClientSubKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    privateKey: ecdh.getPrivateKey(),
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: auth.toString('base64url'),
    authBuf: auth,
  };
}

function postHeaders(tsid: string, extra: Record<string, string> = {}) {
  return {
    Cookie: `tsid=${tsid}`,
    'Content-Type': 'application/json',
    Origin: TEST_ORIGIN,
    'Sec-Fetch-Site': 'same-origin',
    ...extra,
  };
}

function makeAuthedPushApp(opts: { configured?: boolean; sender?: WebPushSender | null } = {}) {
  const keys = generateVapidKeyPair();
  const vapid: VapidConfig | null = opts.configured === false ? null : { ...keys, subject: 'mailto:owner@example.com' };
  const sent: { endpoint: string; payload: PushPayload }[] = [];
  const defaultSender: WebPushSender = {
    async send(sub, payload): Promise<PushSendResult> {
      sent.push({ endpoint: sub.endpoint, payload });
      return { ok: true, status: 201, gone: false };
    },
  };
  const config = loadConfig({
    ORIGIN: TEST_ORIGIN,
    RP_ID: 'localhost',
    DATA_DIR: ':memory:',
    ...(vapid
      ? {
          VAPID_PUBLIC_KEY: vapid.publicKey,
          VAPID_PRIVATE_KEY: vapid.privateKey,
          VAPID_SUBJECT: vapid.subject,
        }
      : {}),
  });
  const sender = opts.sender !== undefined ? opts.sender : vapid ? defaultSender : null;
  const { app, deps, clock } = buildTestApp({ config, pushSender: sender });
  deps.store.addPasskey({
    id: 'cred-push',
    publicKey: new Uint8Array([1, 2]),
    counter: 0,
    transports: ['internal'],
    deviceType: 'multiDevice',
    backedUp: true,
    label: 'iPhone',
    createdAt: 1000,
    lastUsedAt: null,
  });
  const tsid = deps.sessions.create('cred-push', 'iPhone').cookieValue;
  return { app, deps, clock, tsid, vapid, sent };
}

describe('Web Push crypto (RFC 8291 & RFC 8292)', () => {
  it('generates valid P-256 VAPID keys and signs an ES256 JWT verifiable with the public key', () => {
    const { publicKey, privateKey } = generateVapidKeyPair();
    const authHeader = buildVapidAuthHeader(
      'https://web.push.apple.com',
      { publicKey, privateKey, subject: 'mailto:owner@example.com' },
      1_700_000_000,
    );
    expect(authHeader.startsWith('vapid t=')).toBe(true);
    const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(authHeader);
    expect(match).not.toBeNull();
    const jwt = match?.[1] ?? '';
    const pubFromHeader = match?.[2] ?? '';
    expect(pubFromHeader).toBe(publicKey);

    const [hB64, pB64, sigB64] = jwt.split('.');
    expect(hB64 && pB64 && sigB64).toBeTruthy();
    const header = JSON.parse(Buffer.from(hB64 as string, 'base64url').toString('utf8')) as {
      typ: string;
      alg: string;
    };
    const payload = JSON.parse(Buffer.from(pB64 as string, 'base64url').toString('utf8')) as {
      aud: string;
      exp: number;
      sub: string;
    };
    expect(header).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(payload).toEqual({
      aud: 'https://web.push.apple.com',
      exp: 1_700_000_000 + 12 * 3600,
      sub: 'mailto:owner@example.com',
    });

    const pubRaw = Buffer.from(publicKey, 'base64url');
    const pubObj = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pubRaw.subarray(1, 33).toString('base64url'),
        y: pubRaw.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    });
    const ok = verify(
      'sha256',
      Buffer.from(`${hB64}.${pB64}`, 'ascii'),
      { key: pubObj, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sigB64 as string, 'base64url'),
    );
    expect(ok).toBe(true);
  });

  it('encrypts and decrypts payloads using RFC 8291 aes128gcm (including RFC 8291 Appendix A keys)', () => {
    // RFC 8291 §5 Appendix A inputs
    const uaPriv = Buffer.from('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', 'base64url');
    const uaPub = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
    const asPriv = Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url');
    const auth = Buffer.from('BTBZMqHH6r4Tts7J_aSIgg', 'base64url');
    const salt = Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url');
    const plaintext = Buffer.from('When I grow up, I want to be a watermelon', 'utf8');

    const encrypted = encryptWebPushPayload(plaintext, uaPub, auth.toString('base64url'), {
      asPrivateKey: asPriv,
      salt,
      recordSize: 4096,
    });
    // Header: 16B salt + 4B rs (4096) + 1B idlen (65) + 65B AS public key = 86B
    expect(encrypted.subarray(0, 16)).toEqual(salt);
    expect(encrypted.readUInt32BE(16)).toBe(4096);
    expect(encrypted.readUInt8(20)).toBe(65);
    expect(encrypted.subarray(21, 86).toString('base64url')).toBe(
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    );
    const decrypted = decryptWebPushPayload(encrypted, uaPriv, auth);
    expect(decrypted.toString('utf8')).toBe('When I grow up, I want to be a watermelon');
  });

  it('rejects non-HTTPS and private/loopback push endpoints (SSRF guard)', () => {
    expect(validatePushEndpoint('https://web.push.apple.com/abc').ok).toBe(true);
    expect(validatePushEndpoint('http://web.push.apple.com/abc').ok).toBe(false);
    expect(validatePushEndpoint('https://127.0.0.1/push').ok).toBe(false);
    expect(validatePushEndpoint('https://localhost/push').ok).toBe(false);
    expect(validatePushEndpoint('https://192.168.1.5/push').ok).toBe(false);
    expect(validatePushEndpoint('https://10.0.0.1/push').ok).toBe(false);
    expect(validatePushEndpoint('not-a-url').ok).toBe(false);

    const valid = makeClientSubKeys();
    expect(validateSubscriptionKeys(valid.p256dh, valid.auth).ok).toBe(true);
    expect(validateSubscriptionKeys('short', valid.auth).ok).toBe(false);
    expect(validateSubscriptionKeys(valid.p256dh, 'short').ok).toBe(false);
  });

  it('NativeWebPushSender sends RFC 8291 aes128gcm POST with VAPID header and reports 410 as gone', async () => {
    const vapid = { ...generateVapidKeyPair(), subject: 'mailto:owner@example.com' };
    const subKeys = makeClientSubKeys();
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Uint8Array | null = null;

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      capturedBody = init?.body instanceof Uint8Array ? init.body : null;
      return new Response('', { status: 410 });
    };

    const sender = new NativeWebPushSender(vapid, fakeFetch);
    const res = await sender.send(
      { endpoint: SAMPLE_ENDPOINT, p256dh: subKeys.p256dh, auth: subKeys.auth },
      { title: 'Test', body: 'Hello', url: '/sentry?event=1', tag: 'vroom-test' },
      { urgency: 'high', ttlSeconds: 600 },
    );
    expect(res).toEqual({ ok: false, status: 410, gone: true });
    expect(capturedUrl).toBe(SAMPLE_ENDPOINT);
    expect(capturedHeaders['Content-Encoding']).toBe('aes128gcm');
    expect(capturedHeaders.Urgency).toBe('high');
    expect(capturedHeaders.Authorization?.startsWith('vapid t=')).toBe(true);
    expect(capturedBody).not.toBeNull();
    const decrypted = decryptWebPushPayload(capturedBody as unknown as Uint8Array, subKeys.privateKey, subKeys.authBuf);
    expect(JSON.parse(decrypted.toString('utf8'))).toEqual({
      title: 'Test',
      body: 'Hello',
      url: '/sentry?event=1',
      tag: 'vroom-test',
    });
  });
});

describe('VAPID config and CLI vapid-generate', () => {
  it('disables push cleanly when VAPID_* env vars are unset and rejects partial/mismatched keys', () => {
    expect(loadConfig({}).vapid).toBeNull();

    const a = generateVapidKeyPair();
    const b = generateVapidKeyPair();
    expect(() => loadConfig({ VAPID_PUBLIC_KEY: a.publicKey })).toThrow(ConfigError);
    expect(() =>
      loadConfig({ VAPID_PUBLIC_KEY: a.publicKey, VAPID_PRIVATE_KEY: b.privateKey, VAPID_SUBJECT: 'mailto:a@b.com' }),
    ).toThrow(ConfigError);
    expect(() =>
      loadConfig({ VAPID_PUBLIC_KEY: a.publicKey, VAPID_PRIVATE_KEY: a.privateKey, VAPID_SUBJECT: 'bad-subject' }),
    ).toThrow(ConfigError);

    const ok = loadConfig({
      VAPID_PUBLIC_KEY: a.publicKey,
      VAPID_PRIVATE_KEY: a.privateKey,
      VAPID_SUBJECT: 'mailto:owner@example.com',
    });
    expect(ok.vapid).toEqual({ ...a, subject: 'mailto:owner@example.com' });
  });

  it('cli vapid-generate writes mode 600 file and NEVER prints private key to stdout/stderr', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vroom-vapid-'));
    try {
      const envFile = join(dir, '.env');
      let out = '';
      let err = '';
      const code = runCli(
        ['vapid-generate', envFile, '--subject', 'mailto:owner@example.com'],
        {},
        {
          stdout: (s) => {
            out += s;
          },
          stderr: (s) => {
            err += s;
          },
        },
      );
      expect(code).toBe(0);
      expect(err).toBe('');

      const contents = readFileSync(envFile, 'utf8');
      const pubMatch = /^VAPID_PUBLIC_KEY=(.+)$/m.exec(contents);
      const privMatch = /^VAPID_PRIVATE_KEY=(.+)$/m.exec(contents);
      const subMatch = /^VAPID_SUBJECT=(.+)$/m.exec(contents);
      expect(pubMatch?.[1]).toBeTruthy();
      expect(privMatch?.[1]).toBeTruthy();
      expect(subMatch?.[1]).toBe('mailto:owner@example.com');

      // Public key printed, private key NEVER printed
      expect(out).toContain(pubMatch?.[1] as string);
      expect(out).not.toContain(privMatch?.[1] as string);
      expect(err).not.toContain(privMatch?.[1] as string);

      // File mode 600
      const mode = statSync(envFile).mode & 0o777;
      expect(mode).toBe(0o600);

      // Generated keys load cleanly through loadConfig
      const cfg = loadConfig({
        VAPID_PUBLIC_KEY: pubMatch?.[1],
        VAPID_PRIVATE_KEY: privMatch?.[1],
        VAPID_SUBJECT: subMatch?.[1],
      });
      expect(cfg.vapid?.publicKey).toBe(pubMatch?.[1]);

      // Refuses overwrite without --force
      chmodSync(envFile, 0o600);
      const code2 = runCli(['vapid-generate', envFile], {}, { stdout: () => {}, stderr: () => {} });
      expect(code2).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Auth DB additive migration v4 (v0.3.1) -> v5 (v0.4.0)', () => {
  it('upgrades a v0.3.1 auth DB without losing passkeys, sessions, or settings', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    // Apply only v1..v4 (v0.3.1 schema)
    for (let i = 0; i < 4; i++) {
      db.exec(MIGRATIONS[i] as string);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    }
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('currency', '"GBP"', 1000);
    db.prepare('INSERT INTO charge_cost_overrides (vin, charge_id, cost, updated_at) VALUES (?, ?, ?, ?)').run(
      MOCK_VIN,
      42,
      8.5,
      1000,
    );

    migrate(db);
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    expect(version).toBe(MIGRATIONS.length);

    const settingsStore = new SqliteSettingsStore(db);
    expect(settingsStore.get().currency).toBe('GBP');
    expect(settingsStore.get().notifications).toEqual(DEFAULT_NOTIFICATION_PREFS);
    expect(settingsStore.listChargeCosts()).toEqual([{ vin: MOCK_VIN, chargeId: 42, cost: 8.5 }]);

    const pushStore = new SqlitePushStore(db);
    expect(pushStore.listSubscriptions()).toEqual([]);
  });

  it('upgrades a v6 auth DB to v7 idempotently and stores nullable title/body in notification_log', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    // Apply v1..v6 (v0.7.0 schema)
    for (let i = 0; i < 6; i++) {
      db.exec(MIGRATIONS[i] as string);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    }
    db.prepare('INSERT INTO notification_log (event_key, type, sent_at) VALUES (?, ?, ?)').run(
      'legacy:1',
      'low_battery',
      1_000,
    );

    migrate(db);
    migrate(db); // idempotent
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    expect(version).toBe(MIGRATIONS.length);

    const pushStore = new SqlitePushStore(db);
    expect(pushStore.hasEventKey('legacy:1')).toBe(true);
    pushStore.recordSent('v7:with-copy', 'vehicle_alert', 2_000, 'Alerte voiture', 'Clé téléphone déconnectée');
    pushStore.recordSent('v7:no-copy', 'low_battery', 3_000);

    const rows = db
      .prepare('SELECT event_key, type, sent_at, title, body FROM notification_log ORDER BY sent_at ASC')
      .all() as { event_key: string; type: string; sent_at: number; title: string | null; body: string | null }[];
    expect(rows).toEqual([
      { event_key: 'legacy:1', type: 'low_battery', sent_at: 1_000, title: null, body: null },
      {
        event_key: 'v7:with-copy',
        type: 'vehicle_alert',
        sent_at: 2_000,
        title: 'Alerte voiture',
        body: 'Clé téléphone déconnectée',
      },
      { event_key: 'v7:no-copy', type: 'low_battery', sent_at: 3_000, title: null, body: null },
    ]);
  });
});

describe('Push HTTP routes (auth, CSRF, VAPID absent, 404/410 removal, rate limit)', () => {
  it('rejects unauthenticated requests with 401 and Cache-Control: no-store', async () => {
    const { app } = makeAuthedPushApp();
    for (const [method, path] of [
      ['GET', '/api/push/subscription'],
      ['POST', '/api/push/subscription'],
      ['DELETE', '/api/push/subscription'],
      ['POST', '/api/push/test'],
    ] as const) {
      const res = await app.request(path, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('enforces CSRF (Origin + JSON Content-Type) on POST and DELETE push routes', async () => {
    const { app, tsid } = makeAuthedPushApp();
    const badOrigin = await app.request('/api/push/subscription', {
      method: 'POST',
      headers: { Cookie: `tsid=${tsid}`, 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    });
    expect(badOrigin.status).toBe(403);

    const badDeleteOrigin = await app.request('/api/push/subscription', {
      method: 'DELETE',
      headers: { Cookie: `tsid=${tsid}`, 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    });
    expect(badDeleteOrigin.status).toBe(403);

    const badCt = await app.request('/api/push/test', {
      method: 'POST',
      headers: { Cookie: `tsid=${tsid}`, 'Content-Type': 'text/plain', Origin: TEST_ORIGIN },
      body: '{}',
    });
    expect(badCt.status).toBe(415);
  });

  it('disables push cleanly when VAPID is absent (configured: false, 503 on subscribe/test)', async () => {
    const { app, tsid } = makeAuthedPushApp({ configured: false });
    const getRes = await app.request('/api/push/subscription', { headers: { Cookie: `tsid=${tsid}` } });
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({ configured: false, publicKey: null, subscriptions: [] });

    const subKeys = makeClientSubKeys();
    const postRes = await app.request('/api/push/subscription', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({ endpoint: SAMPLE_ENDPOINT, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } }),
    });
    expect(postRes.status).toBe(503);

    const testRes = await app.request('/api/push/test', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: '{}',
    });
    expect(testRes.status).toBe(503);
  });

  it('subscribes, never leaks keys in GET, deletes on 410, and rate-limits /api/push/test', async () => {
    let nextStatus = 201;
    const sender: WebPushSender = {
      async send() {
        return { ok: nextStatus < 300, status: nextStatus, gone: nextStatus === 404 || nextStatus === 410 };
      },
    };
    const { app, tsid } = makeAuthedPushApp({ sender });
    const subKeys = makeClientSubKeys();

    const subRes = await app.request('/api/push/subscription', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({ endpoint: SAMPLE_ENDPOINT, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } }),
    });
    expect(subRes.status).toBe(200);

    const listRes = await app.request('/api/push/subscription', { headers: { Cookie: `tsid=${tsid}` } });
    const listText = await listRes.text();
    expect(listText).not.toContain(subKeys.p256dh);
    expect(listText).not.toContain(subKeys.auth);
    const listJson = JSON.parse(listText) as { configured: boolean; subscriptions: { endpoint: string }[] };
    expect(listJson.configured).toBe(true);
    expect(listJson.subscriptions).toHaveLength(1);

    // 410 removes subscription automatically
    nextStatus = 410;
    const goneTest = await app.request('/api/push/test', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: '{}',
    });
    expect(goneTest.status).toBe(200);
    expect(await goneTest.json()).toEqual({ ok: false, sent: 0, failed: 0, removed: 1 });

    const afterGone = await (
      await app.request('/api/push/subscription', { headers: { Cookie: `tsid=${tsid}` } })
    ).json();
    expect((afterGone as { subscriptions: unknown[] }).subscriptions).toHaveLength(0);

    // Re-subscribe and exhaust test rate limit (5 / 5 min -> 6th is 429)
    nextStatus = 201;
    await app.request('/api/push/subscription', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({ endpoint: SAMPLE_ENDPOINT, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } }),
    });
    for (let i = 0; i < 4; i++) {
      const r = await app.request('/api/push/test', { method: 'POST', headers: postHeaders(tsid), body: '{}' });
      expect(r.status).toBe(200);
    }
    const sixth = await app.request('/api/push/test', { method: 'POST', headers: postHeaders(tsid), body: '{}' });
    expect(sixth.status).toBe(429);
  });

  it('upserting an existing subscription updates locale from null or en to fr', async () => {
    const { app, deps, tsid, sent } = makeAuthedPushApp();
    const subKeys = makeClientSubKeys();

    // 1. Subscribe without locale (pre-0.6.0 style -> locale=null)
    const first = await app.request('/api/push/subscription', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({ endpoint: SAMPLE_ENDPOINT, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } }),
    });
    expect(first.status).toBe(200);
    expect(deps.pushStore.listSubscriptions()[0]?.locale).toBeNull();

    // 2. Upsert same endpoint with locale='en'
    const second = await app.request('/api/push/subscription', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({
        endpoint: SAMPLE_ENDPOINT,
        keys: { p256dh: subKeys.p256dh, auth: subKeys.auth },
        locale: 'en',
      }),
    });
    expect(second.status).toBe(200);
    expect(deps.pushStore.listSubscriptions()).toHaveLength(1);
    expect(deps.pushStore.listSubscriptions()[0]?.locale).toBe('en');

    // 3. Upsert same endpoint with locale='fr' -> updates in place, and test push uses FR copy
    const third = await app.request('/api/push/subscription', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({
        endpoint: SAMPLE_ENDPOINT,
        keys: { p256dh: subKeys.p256dh, auth: subKeys.auth },
        locale: 'fr',
      }),
    });
    expect(third.status).toBe(200);
    expect(deps.pushStore.listSubscriptions()).toHaveLength(1);
    expect(deps.pushStore.listSubscriptions()[0]?.locale).toBe('fr');

    const testRes = await app.request('/api/push/test', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: '{}',
    });
    expect(testRes.status).toBe(200);
    expect(sent[0]?.payload.title).toBe('Vroom');
    expect(sent[0]?.payload.body).toBe('Les notifications fonctionnent sur cet appareil.');
  });
});

describe('Open-Meteo WeatherClient', () => {
  it('rounds coordinates to 2 decimals and caches responses for 15 minutes', async () => {
    const clock = fakeClock(Date.UTC(2026, 4, 10, 12, 0, 0));
    const urls: string[] = [];
    const client = new OpenMeteoClient({
      now: clock.now,
      fetchFn: async (input) => {
        urls.push(String(input));
        return new Response(
          JSON.stringify({
            hourly: {
              precipitation_probability: [20, 75, 40],
              precipitation: [0, 1.4, 0.2],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    expect(roundCoordinate2(40.41587)).toBe(40.42);
    expect(roundCoordinate2(-3.70941)).toBe(-3.71);

    const first = await client.getRainForecast(40.41587, -3.70941);
    expect(first).toEqual({ maxProbabilityPercent: 75, maxPrecipitationMm: 1.4 });
    expect(urls).toHaveLength(1);
    const parsedUrl = new URL(urls[0] as string);
    expect(parsedUrl.searchParams.get('latitude')).toBe('40.42');
    expect(parsedUrl.searchParams.get('longitude')).toBe('-3.71');

    // Second call with slightly different precise coords in the same 0.01° cell hits cache
    const second = await client.getRainForecast(40.41612, -3.7089);
    expect(second).toEqual(first);
    expect(urls).toHaveLength(1);

    // After 16 minutes cache expires
    clock.advance(16 * 60_000);
    await client.getRainForecast(40.41587, -3.70941);
    expect(urls).toHaveLength(2);
  });
});

describe('NotificationEngine (all 8 rules, quiet hours, dedupe, rate limit, privacy)', () => {
  function setupEngine(startMs = Date.UTC(2026, 4, 10, 14, 0, 0), timeZone = 'Europe/Madrid') {
    const clock = fakeClock(startMs);
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    const settings = new SqliteSettingsStore(db);
    const pushStore = new SqlitePushStore(db);
    const subKeys = makeClientSubKeys();
    pushStore.upsertSubscription({
      endpoint: SAMPLE_ENDPOINT,
      p256dh: subKeys.p256dh,
      auth: subKeys.auth,
      userAgent: 'iPhone',
      now: clock.now(),
    });

    const delivered: PushPayload[] = [];
    const sender: WebPushSender = {
      async send(_sub, payload) {
        delivered.push(payload);
        return { ok: true, status: 201, gone: false };
      },
    };

    const weatherCalls: [number, number][] = [];
    let weatherResult = { maxProbabilityPercent: 0, maxPrecipitationMm: 0 };
    const weather: WeatherClient = {
      async getRainForecast(lat, lon) {
        weatherCalls.push([lat, lon]);
        return weatherResult;
      },
    };

    let latestSignals: LatestSignal[] = [];
    let alertsData: AlertsResponse = { vin: MOCK_VIN, alerts: [] };
    let sentryData: SentryResponse = { vin: MOCK_VIN, events: [] };

    const engine = new NotificationEngine({
      upstream: {
        async get(endpoint) {
          if (endpoint === 'latest') {
            const body: LatestResponse = { vin: MOCK_VIN, latest: latestSignals };
            return { status: 200, body: JSON.stringify(body) };
          }
          if (endpoint === 'alerts') return { status: 200, body: JSON.stringify(alertsData) };
          if (endpoint === 'sentry') return { status: 200, body: JSON.stringify(sentryData) };
          return { status: 200, body: '{}' };
        },
        async getTripRoute() {
          return { status: 200, body: '{"trip_id":1,"points":[]}' };
        },
      },
      settings,
      pushStore,
      sender,
      weather,
      logger: silentLogger,
      timeZone,
      pollIntervalMs: 60_000,
      now: clock.now,
    });

    const setSignals = (entries: Record<string, { text?: string | null; num?: number | null }>) => {
      const ts = new Date(clock.now()).toISOString();
      latestSignals = Object.entries(entries).map(([signal_name, v]) => ({
        signal_name,
        value_text: v.text ?? null,
        value_num: v.num ?? null,
        updated_at: ts,
      }));
    };

    return {
      clock,
      db,
      settings,
      pushStore,
      engine,
      delivered,
      weatherCalls,
      setWeather: (prob: number, mm = 0) => {
        weatherResult = { maxProbabilityPercent: prob, maxPrecipitationMm: mm };
      },
      setSignals,
      setAlerts: (a: AlertsResponse['alerts']) => {
        alertsData = { vin: MOCK_VIN, alerts: a };
      },
      setSentry: (e: SentryResponse['events']) => {
        sentryData = { vin: MOCK_VIN, events: e };
      },
    };
  }

  it('quiet hours helper handles overnight and daytime ranges cleanly', () => {
    expect(isInQuietHours(23 * 60, DEFAULT_NOTIFICATION_PREFS)).toBe(true);
    expect(isInQuietHours(6 * 60 + 59, DEFAULT_NOTIFICATION_PREFS)).toBe(true);
    expect(isInQuietHours(7 * 60, DEFAULT_NOTIFICATION_PREFS)).toBe(false);
    expect(isInQuietHours(15 * 60, DEFAULT_NOTIFICATION_PREFS)).toBe(false);
    expect(isInQuietHours(23 * 60, { ...DEFAULT_NOTIFICATION_PREFS, quietHoursEnabled: false })).toBe(false);
    expect(
      isInQuietHours(14 * 60, { ...DEFAULT_NOTIFICATION_PREFS, quietHoursStart: '13:00', quietHoursEnd: '15:00' }),
    ).toBe(true);
  });

  it('fires car_unlocked after threshold, dedupes, and respects quiet-hours bypass setting', async () => {
    const ctx = setupEngine(Date.UTC(2026, 4, 10, 12, 0, 0)); // 14:00 Madrid (outside quiet hours)
    ctx.setSignals({ Gear: { text: 'ShiftStateP' }, Locked: { text: 'False' }, VehicleSpeed: { num: 0 } });

    expect(await ctx.engine.pollOnce()).toBe(0); // 0 min
    ctx.clock.advance(9 * 60_000);
    expect(await ctx.engine.pollOnce()).toBe(0); // 9 min (< 10)
    ctx.clock.advance(1 * 60_000);
    expect(await ctx.engine.pollOnce()).toBe(1); // 10 min -> fires!
    expect(ctx.delivered[0]?.title).toContain('unlocked');

    // Dedupe: polling again does not resend
    ctx.clock.advance(5 * 60_000);
    expect(await ctx.engine.pollOnce()).toBe(0);
  });

  it('fires not_plugged_in at home in the evening once per day when below SoC threshold', async () => {
    // 2026-05-10 19:30 UTC = 21:30 Europe/Madrid (DST +2)
    const ctx = setupEngine(Date.UTC(2026, 4, 10, 19, 30, 0), 'Europe/Madrid');
    ctx.settings.update({ homeLat: 40.415, homeLon: -3.71, homeRadiusM: 150 }, ctx.clock.now());
    ctx.setSignals({
      Gear: { text: 'ShiftStateP' },
      Location: { text: '{"latitude":40.41502,"longitude":-3.71001}' },
      DetailedChargeState: { text: 'DetailedChargeStateDisconnected' },
      Soc: { num: 55 },
    });

    expect(await ctx.engine.pollOnce()).toBe(1);
    expect(ctx.delivered[0]?.title).toContain('not plugged in');
    // Same evening -> deduped
    ctx.clock.advance(10 * 60_000);
    expect(await ctx.engine.pollOnce()).toBe(0);
  });

  it('fires charge_finished for both Complete and Interrupted transitions', async () => {
    const ctx = setupEngine(Date.UTC(2026, 4, 10, 12, 0, 0));
    ctx.setSignals({
      DetailedChargeState: { text: 'DetailedChargeStateCharging' },
      ACChargingPower: { num: 11 },
      Soc: { num: 65 },
      ChargeLimitSoc: { num: 80 },
    });
    expect(await ctx.engine.pollOnce()).toBe(0);

    // Interrupted before limit
    ctx.clock.advance(20 * 60_000);
    ctx.setSignals({
      DetailedChargeState: { text: 'DetailedChargeStateStopped' },
      ACChargingPower: { num: 0 },
      Soc: { num: 70 },
      ChargeLimitSoc: { num: 80 },
    });
    expect(await ctx.engine.pollOnce()).toBe(1);
    expect(ctx.delivered[0]?.title).toContain('interrupted');

    // Resume and complete after cooldown
    ctx.clock.advance(15 * 60_000);
    ctx.setSignals({
      DetailedChargeState: { text: 'DetailedChargeStateCharging' },
      ACChargingPower: { num: 11 },
      Soc: { num: 78 },
      ChargeLimitSoc: { num: 80 },
    });
    await ctx.engine.pollOnce();
    ctx.clock.advance(15 * 60_000);
    ctx.setSignals({
      DetailedChargeState: { text: 'DetailedChargeStateComplete' },
      ACChargingPower: { num: 0 },
      Soc: { num: 80 },
      ChargeLimitSoc: { num: 80 },
    });
    expect(await ctx.engine.pollOnce()).toBe(1);
    expect(ctx.delivered[1]?.title).toContain('complete');
  });

  it('calls Open-Meteo ONLY when parked with a window open and fires when rain expected', async () => {
    const ctx = setupEngine(Date.UTC(2026, 4, 10, 12, 0, 0));
    ctx.setWeather(80, 1.5);
    // Windows closed -> Open-Meteo MUST NOT be called
    ctx.setSignals({
      Gear: { text: 'ShiftStateP' },
      Location: { text: '{"latitude":40.41512,"longitude":-3.71049}' },
      FdWindow: { text: 'WindowStateClosed' },
      FpWindow: { text: 'WindowStateClosed' },
    });
    expect(await ctx.engine.pollOnce()).toBe(0);
    expect(ctx.weatherCalls).toHaveLength(0);

    // Window opens -> calls Open-Meteo and alerts
    ctx.setSignals({
      Gear: { text: 'ShiftStateP' },
      Location: { text: '{"latitude":40.41512,"longitude":-3.71049}' },
      FdWindow: { text: 'WindowStatePartiallyOpen' },
      FpWindow: { text: 'WindowStateClosed' },
    });
    expect(await ctx.engine.pollOnce()).toBe(1);
    expect(ctx.weatherCalls).toHaveLength(1);
    expect(ctx.delivered[0]?.title).toContain('Rain');
    expect(ctx.delivered[0]?.body).not.toContain('40.41512');
    expect(ctx.delivered[0]?.body).not.toContain(MOCK_VIN);
  });

  it('fires tire_low, low_battery, sentry (with quiet-hours Panic bypass), and customer-only vehicle alerts', async () => {
    // 2026-05-10 22:30 UTC = 00:30 Europe/Madrid (INSIDE quiet hours 22:00-07:00)
    const ctx = setupEngine(Date.UTC(2026, 4, 10, 22, 30, 0), 'Europe/Madrid');
    ctx.setSignals({
      Gear: { text: 'ShiftStateP' },
      Soc: { num: 18 },
      TpmsPressureRl: { num: 2.3 },
    });
    ctx.setSentry([
      {
        id: 10,
        ts: new Date(ctx.clock.now()).toISOString(),
        kind: 'aware',
        prev_state: 'Armed',
        state: 'Aware',
        lat: 40.415,
        lon: -3.71,
        parking_session_id: 1,
      },
    ]);
    ctx.setAlerts([
      {
        id: 5,
        name: 'OldAlert',
        audiences: ['Customer'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
    ]);

    // Inside quiet hours: low_battery and tire_low are suppressed, and baseline seeds sentry_last_id=10 & alert_last_id=5
    expect(await ctx.engine.pollOnce()).toBe(0);

    // New Sentry Aware (still quiet hours -> suppressed) + new Sentry Panic (bypasses quiet hours by default!)
    ctx.setSentry([
      {
        id: 12,
        ts: new Date(ctx.clock.now()).toISOString(),
        kind: 'panic',
        prev_state: 'Aware',
        state: 'Panic',
        lat: 40.41512,
        lon: -3.71049,
        parking_session_id: 1,
      },
      {
        id: 11,
        ts: new Date(ctx.clock.now()).toISOString(),
        kind: 'aware',
        prev_state: 'Armed',
        state: 'Aware',
        lat: 40.41512,
        lon: -3.71049,
        parking_session_id: 1,
      },
      {
        id: 10,
        ts: new Date(ctx.clock.now()).toISOString(),
        kind: 'aware',
        prev_state: 'Armed',
        state: 'Aware',
        lat: 40.41512,
        lon: -3.71049,
        parking_session_id: 1,
      },
    ]);
    expect(await ctx.engine.pollOnce()).toBe(1);
    expect(ctx.delivered[0]?.title).toContain('Sentry alarm');
    expect(ctx.delivered[0]?.url).toBe('/sentry?event=12');
    expect(JSON.stringify(ctx.delivered[0])).not.toContain(MOCK_VIN);
    expect(JSON.stringify(ctx.delivered[0])).not.toContain('40.41512');

    // Move to daytime (10:00 Madrid): low_battery, tire_low, and new Customer vehicle_alert (not Service) fire!
    ctx.clock.advance(10 * 3_600_000);
    ctx.setAlerts([
      {
        id: 7,
        name: 'ServiceOnlyThing',
        audiences: ['Service'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
      {
        id: 6,
        name: 'ChargePortDoorOpen',
        audiences: ['Customer'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
      {
        id: 5,
        name: 'OldAlert',
        audiences: ['Customer'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
    ]);
    const sentDay = await ctx.engine.pollOnce();
    expect(sentDay).toBe(3); // tire_low + low_battery + vehicle_alert #6 (Service #7 ignored!)
    const titles = ctx.delivered.slice(1).map((p) => p.title);
    expect(titles.some((t) => t.toLowerCase().includes('tire'))).toBe(true);
    expect(titles.some((t) => t.toLowerCase().includes('low battery'))).toBe(true);
    expect(titles.some((t) => t.toLowerCase().includes('vehicle alert'))).toBe(true);
    for (const p of ctx.delivered) {
      expect(JSON.stringify(p)).not.toContain(MOCK_VIN);
    }
  });

  it('enforces global hourly cap across notifications', async () => {
    const ctx = setupEngine(Date.UTC(2026, 4, 10, 12, 0, 0));
    // Pre-fill notification_log up to GLOBAL_HOURLY_CAP within the last hour
    for (let i = 0; i < GLOBAL_HOURLY_CAP; i++) {
      ctx.pushStore.recordSent(`fill:${i}`, 'vehicle_alert', ctx.clock.now() - 10_000);
    }
    ctx.setSignals({ Gear: { text: 'ShiftStateP' }, Soc: { num: 15 } });
    expect(await ctx.engine.pollOnce()).toBe(0);
    expect(ctx.delivered).toHaveLength(0);
  });

  it('localizes low_battery and vehicle_alert in fr and en, and records rendered title/body in notification_log', async () => {
    const ctx = setupEngine(Date.UTC(2026, 4, 10, 12, 0, 0));
    const subKeys = makeClientSubKeys();
    // Refresh the subscription locale to French
    ctx.pushStore.upsertSubscription({
      endpoint: SAMPLE_ENDPOINT,
      p256dh: subKeys.p256dh,
      auth: subKeys.auth,
      userAgent: 'iPhone',
      now: ctx.clock.now(),
      locale: 'fr',
    });

    // Seed alert baseline
    ctx.setSignals({ Gear: { text: 'ShiftStateP' }, Soc: { num: 50 } });
    ctx.setAlerts([
      {
        id: 1,
        name: 'BaselineAlert',
        audiences: ['Customer'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
    ]);
    expect(await ctx.engine.pollOnce()).toBe(0);

    // Trigger low_battery (with range) + phone key vehicle_alert in French
    ctx.setSignals({
      Gear: { text: 'ShiftStateP' },
      Soc: { num: 18 },
      EstBatteryRange: { num: 52.816 }, // ~85 km (miles -> km)
    });
    ctx.setAlerts([
      {
        id: 2,
        name: 'VCSEC_a260_prsntPhoneKeyDisconnected',
        audiences: ['Customer'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
      {
        id: 1,
        name: 'BaselineAlert',
        audiences: ['Customer'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
    ]);

    expect(await ctx.engine.pollOnce()).toBe(2);
    const lowFr = ctx.delivered.find((p) => p.tag === 'vroom-low-battery');
    expect(lowFr?.title).toBe('Batterie faible');
    expect(lowFr?.body).toBe('Batterie à 18 % (85 km restants).');

    const alertFr = ctx.delivered.find((p) => p.tag === 'vroom-alert-2');
    expect(alertFr?.title).toBe('Alerte voiture');
    expect(alertFr?.body).toBe('Clé téléphone déconnectée');

    const logs = ctx.db.prepare('SELECT type, title, body FROM notification_log ORDER BY id ASC').all() as {
      type: string;
      title: string | null;
      body: string | null;
    }[];
    expect(logs).toEqual([
      { type: 'low_battery', title: 'Batterie faible', body: 'Batterie à 18 % (85 km restants).' },
      { type: 'vehicle_alert', title: 'Alerte voiture', body: 'Clé téléphone déconnectée' },
    ]);

    // Switch to English and recover battery, then fire low_battery without range + unknown code alert
    ctx.settings.update({ language: 'en' }, ctx.clock.now());
    ctx.clock.advance(7 * 3_600_000);
    ctx.setSignals({ Gear: { text: 'ShiftStateP' }, Soc: { num: 40 } });
    expect(await ctx.engine.pollOnce()).toBe(0); // clears low_battery_episode

    ctx.setSignals({ Gear: { text: 'ShiftStateP' }, Soc: { num: 15 } });
    ctx.setAlerts([
      {
        id: 3,
        name: 'XYZ_z999_prsntSomethingWeird',
        audiences: ['Customer'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
      {
        id: 2,
        name: 'VCSEC_a260_prsntPhoneKeyDisconnected',
        audiences: ['Customer'],
        started_at: new Date(ctx.clock.now()).toISOString(),
        ended_at: null,
        status: 'active',
      },
    ]);
    expect(await ctx.engine.pollOnce()).toBe(2);
    const lowEn = ctx.delivered.slice(2).find((p) => p.tag === 'vroom-low-battery');
    expect(lowEn?.title).toBe('Low battery');
    expect(lowEn?.body).toBe('Battery at 15%.');

    const alertEn = ctx.delivered.slice(2).find((p) => p.tag === 'vroom-alert-3');
    expect(alertEn?.title).toBe('Vehicle alert');
    expect(alertEn?.body).toBe('The car reported an alert.');
  });
});
