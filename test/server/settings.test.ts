import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate, SqliteAuthStore } from '../../src/server/auth/store.ts';
import { loadConfig } from '../../src/server/config.ts';
import { SqliteSettingsStore } from '../../src/server/settings/store.ts';
import { validateChargeCost, validateSettingsPatch } from '../../src/server/settings/validate.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.ts';
import { buildTestApp, TEST_ORIGIN } from '../helpers/app.ts';

const VIN = '5YJ0000000M0CK000';

function postHeaders(tsid: string, extra: Record<string, string> = {}) {
  return {
    Cookie: `tsid=${tsid}`,
    'Content-Type': 'application/json',
    Origin: TEST_ORIGIN,
    'Sec-Fetch-Site': 'same-origin',
    ...extra,
  };
}

function authenticatedApp() {
  const upstreamCalls: unknown[][] = [];
  const { app, deps } = buildTestApp({
    upstream: {
      async get(endpoint, query) {
        upstreamCalls.push([endpoint, query]);
        if (endpoint === 'alerts') return { status: 200, body: JSON.stringify({ vin: VIN, alerts: [] }) };
        if (endpoint === 'battery') return { status: 200, body: JSON.stringify({ vin: VIN, days: [] }) };
        return { status: 200, body: JSON.stringify({}) };
      },
      async getTripRoute(tripId) {
        upstreamCalls.push(['tripRoute', tripId]);
        return { status: 200, body: JSON.stringify({ trip_id: tripId, points: [] }) };
      },
    },
  });
  deps.store.addPasskey({
    id: 'cred-settings',
    publicKey: new Uint8Array([1]),
    counter: 0,
    transports: ['internal'],
    deviceType: 'multiDevice',
    backedUp: true,
    label: 'iPhone',
    createdAt: 1000,
    lastUsedAt: null,
  });
  const tsid = deps.sessions.create('cred-settings', 'iPhone').cookieValue;
  return { app, deps, tsid, upstreamCalls };
}

describe('validateSettingsPatch', () => {
  it('accepts every key in range and normalises nothing', () => {
    const result = validateSettingsPatch({
      currency: 'EUR',
      homePricePerKwh: 0.18,
      superchargerPricePerKwh: null,
      otherPricePerKwh: 0.45,
      homeLat: 40.4167,
      homeLon: -3.7033,
      homeRadiusM: 150,
      tireLowPressureBar: 2.6,
      haptics: true,
    });
    expect(result).toEqual({
      ok: true,
      patch: {
        currency: 'EUR',
        homePricePerKwh: 0.18,
        superchargerPricePerKwh: null,
        otherPricePerKwh: 0.45,
        homeLat: 40.4167,
        homeLon: -3.7033,
        homeRadiusM: 150,
        tireLowPressureBar: 2.6,
        haptics: true,
      },
    });
  });

  it('accepts auto and supported locales, rejects unknown ones', () => {
    expect(validateSettingsPatch({ language: 'auto' })).toEqual({ ok: true, patch: { language: 'auto' } });
    expect(validateSettingsPatch({ language: 'fr' })).toEqual({ ok: true, patch: { language: 'fr' } });
    expect(validateSettingsPatch({ language: 'ca' }).ok).toBe(false);
    expect(validateSettingsPatch({ language: 'romanian' }).ok).toBe(false);
  });

  it.each<[unknown, string]>([
    [{ nope: 1 }, 'unknown setting'],
    [{ currency: 'eur' }, 'currency'],
    [{ currency: 'EURO' }, 'currency'],
    [{ homePricePerKwh: -1 }, 'homePricePerKwh'],
    [{ homePricePerKwh: '0.2' }, 'homePricePerKwh'],
    [{ homePricePerKwh: 11 }, 'homePricePerKwh'],
    [{ homeLat: 91 }, 'homeLat'],
    [{ homeLon: 181 }, 'homeLon'],
    [{ homeLat: 40.4 }, 'together'],
    [{ homeLon: -3.7 }, 'together'],
    [{ homeLat: 40.4, homeLon: null }, 'both'],
    [{ homeRadiusM: 5 }, 'homeRadiusM'],
    [{ homeRadiusM: 150.5 }, 'homeRadiusM'],
    [{ tireLowPressureBar: 0.5 }, 'tireLowPressureBar'],
    [{ tireLowPressureBar: null }, 'tireLowPressureBar'],
    [{ haptics: 'yes' }, 'haptics'],
    [[], 'object'],
    ['x', 'object'],
  ])('rejects %j (%s)', (body, why) => {
    const result = validateSettingsPatch(body);
    expect(result.ok, why).toBe(false);
  });

  it('allows clearing the home location and the prices with null', () => {
    expect(validateSettingsPatch({ homeLat: null, homeLon: null })).toEqual({
      ok: true,
      patch: { homeLat: null, homeLon: null },
    });
    expect(validateSettingsPatch({ homePricePerKwh: null }).ok).toBe(true);
    expect(validateSettingsPatch({}).ok).toBe(true);
  });

  it('validates notification preferences patches and rejects bad times or out-of-range thresholds', () => {
    const ok = validateSettingsPatch({
      notifications: {
        types: { sentry: false, windows_rain: true },
        unlockedAfterMinutes: 15,
        notPluggedInTime: '21:30',
        notPluggedInBelowSoc: null,
        lowBatteryPercent: 15,
        rainProbabilityPercent: 60,
        quietHoursEnabled: true,
        quietHoursStart: '23:00',
        quietHoursEnd: '06:30',
        bypassQuietSentryPanic: true,
        bypassQuietCarUnlocked: true,
      },
    });
    expect(ok.ok).toBe(true);

    expect(validateSettingsPatch({ notifications: { quietHoursStart: '25:00' } }).ok).toBe(false);
    expect(validateSettingsPatch({ notifications: { lowBatteryPercent: 80 } }).ok).toBe(false);
    expect(validateSettingsPatch({ notifications: { unlockedAfterMinutes: 0 } }).ok).toBe(false);
    expect(validateSettingsPatch({ notifications: { types: { nope: true } } }).ok).toBe(false);
  });
});

describe('validateChargeCost', () => {
  it('accepts an override and a deletion', () => {
    expect(validateChargeCost({ vin: VIN, chargeId: 12, cost: 7.5 })).toEqual({
      ok: true,
      request: { vin: VIN, chargeId: 12, cost: 7.5 },
    });
    expect(validateChargeCost({ vin: VIN, chargeId: 12, cost: null }).ok).toBe(true);
  });

  it.each<[unknown, string]>([
    [{ vin: 'BAD', chargeId: 1, cost: 1 }, 'vin'],
    [{ vin: VIN, chargeId: 0, cost: 1 }, 'chargeId'],
    [{ vin: VIN, chargeId: 1.5, cost: 1 }, 'chargeId'],
    [{ vin: VIN, chargeId: 1, cost: -1 }, 'cost'],
    [{ vin: VIN, chargeId: 1, cost: '7' }, 'cost'],
    [{ vin: VIN, chargeId: 1, cost: 1, extra: true }, 'unknown field'],
    [{ chargeId: 1, cost: 1 }, 'vin'],
  ])('rejects %j (%s)', (body) => {
    expect(validateChargeCost(body).ok).toBe(false);
  });
});

describe('settings store', () => {
  it('returns defaults, stores only the given keys, and round-trips manual charge costs', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    const store = new SqliteSettingsStore(db);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);

    const updated = store.update({ haptics: false, homeLat: 40.4, homeLon: -3.7 }, 1000);
    expect(updated.haptics).toBe(false);
    expect(updated.homeLat).toBe(40.4);
    expect(updated.currency).toBe('EUR');
    expect(store.get()).toEqual(updated);

    store.update({ homeLat: null, homeLon: null }, 2000);
    expect(store.get().homeLat).toBeNull();

    store.setChargeCost(VIN, 3, 12.5, 3000);
    store.setChargeCost(VIN, 4, 1, 3000);
    store.setChargeCost(VIN, 3, 9.99, 4000); // upsert
    expect(store.listChargeCosts()).toEqual([
      { vin: VIN, chargeId: 3, cost: 9.99 },
      { vin: VIN, chargeId: 4, cost: 1 },
    ]);
    store.setChargeCost(VIN, 4, null, 5000);
    expect(store.listChargeCosts()).toEqual([{ vin: VIN, chargeId: 3, cost: 9.99 }]);
  });

  it('ignores rows with unknown keys or broken JSON (forward compatibility)', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('futureKey', '"x"', 1);
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('haptics', '{broken', 1);
    expect(new SqliteSettingsStore(db).get()).toEqual(DEFAULT_SETTINGS);
  });

  it('migration v4 adds the settings tables to a v3 database without touching its rows', () => {
    const db = new DatabaseSync(':memory:');
    for (let v = 0; v < 3; v += 1) {
      db.exec(MIGRATIONS[v] as string);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    }
    db.prepare("INSERT INTO owner (id, user_id, user_name, created_at) VALUES (1, 'u', 'Owner', 1)").run();
    migrate(db);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.length);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
      (t) => t.name,
    );
    expect(tables).toEqual(expect.arrayContaining(['settings', 'charge_cost_overrides']));
    expect(new SqliteAuthStore(db).getOwner()?.userName).toBe('Owner');
    migrate(db); // idempotent
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.length);
  });
});

describe('settings routes', () => {
  it('GET /api/settings returns the defaults with a session', async () => {
    const { app, tsid } = authenticatedApp();
    const res = await app.request('/api/settings', { headers: { Cookie: `tsid=${tsid}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      settings: DEFAULT_SETTINGS,
      chargeCosts: [],
      places: [],
      dismissedSuggestions: [],
    });
  });

  it('POST /api/settings requires the exact Origin + JSON (CSRF) and persists a partial patch', async () => {
    const { app, tsid } = authenticatedApp();
    const noOrigin = await app.request('/api/settings', {
      method: 'POST',
      headers: { Cookie: `tsid=${tsid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ haptics: false }),
    });
    expect(noOrigin.status).toBe(403);
    expect(await noOrigin.json()).toEqual({ error: 'bad_origin' });

    const form = await app.request('/api/settings', {
      method: 'POST',
      headers: { Cookie: `tsid=${tsid}`, Origin: TEST_ORIGIN, 'Content-Type': 'text/plain' },
      body: 'haptics=false',
    });
    expect(form.status).toBe(415);

    const ok = await app.request('/api/settings', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({ haptics: false, homePricePerKwh: 0.16, currency: 'EUR' }),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { settings: Record<string, unknown> };
    expect(body.settings.haptics).toBe(false);
    expect(body.settings.homePricePerKwh).toBe(0.16);
    expect(body.settings.tireLowPressureBar).toBe(DEFAULT_SETTINGS.tireLowPressureBar);

    const stored = await app.request('/api/settings', { headers: { Cookie: `tsid=${tsid}` } });
    expect(((await stored.json()) as { settings: { haptics: boolean } }).settings.haptics).toBe(false);
  });

  it('POST /api/settings rejects invalid bodies with 400 and stores nothing', async () => {
    const { app, tsid } = authenticatedApp();
    for (const payload of [{ homePricePerKwh: 99 }, { homeLat: 40 }, { bogus: 1 }, { haptics: 'on' }]) {
      const res = await app.request('/api/settings', {
        method: 'POST',
        headers: postHeaders(tsid),
        body: JSON.stringify(payload),
      });
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    const after = await app.request('/api/settings', { headers: { Cookie: `tsid=${tsid}` } });
    expect(((await after.json()) as { settings: unknown }).settings).toEqual(DEFAULT_SETTINGS);
  });

  it('POST /api/charge-costs upserts and deletes a manual cost', async () => {
    const { app, tsid } = authenticatedApp();
    const set = await app.request('/api/charge-costs', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({ vin: VIN, chargeId: 7, cost: 4.2 }),
    });
    expect(set.status).toBe(200);
    expect(((await set.json()) as { chargeCosts: unknown[] }).chargeCosts).toEqual([
      { vin: VIN, chargeId: 7, cost: 4.2 },
    ]);

    const invalid = await app.request('/api/charge-costs', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({ vin: VIN, chargeId: 7, cost: -2 }),
    });
    expect(invalid.status).toBe(400);

    const cleared = await app.request('/api/charge-costs', {
      method: 'POST',
      headers: postHeaders(tsid),
      body: JSON.stringify({ vin: VIN, chargeId: 7, cost: null }),
    });
    expect(((await cleared.json()) as { chargeCosts: unknown[] }).chargeCosts).toEqual([]);
  });

  it('proxies the new read-only endpoints with a session and validates their query', async () => {
    const { app, tsid, upstreamCalls } = authenticatedApp();
    const headers = { Cookie: `tsid=${tsid}` };
    expect((await app.request('/api/alerts?limit=50', { headers })).status).toBe(200);
    expect((await app.request('/api/battery', { headers })).status).toBe(200);
    expect((await app.request('/api/alerts?signal=x', { headers })).status).toBe(400);
    expect((await app.request('/api/battery?limit=5000', { headers })).status).toBe(400);
    expect(upstreamCalls).toEqual([
      ['alerts', { limit: 50 }],
      ['battery', {}],
    ]);
  });

  it('GET /charging and /settings serve the SPA shell', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vroom-spa-'));
    try {
      writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body>Vroom</body></html>');
      const config = loadConfig({
        ORIGIN: TEST_ORIGIN,
        RP_ID: 'localhost',
        DATA_DIR: ':memory:',
        STATIC_DIR: dir,
        SERVE_STATIC: 'true',
      });
      const { app } = buildTestApp({ config, serveStatic: true });
      for (const route of ['/charging', '/settings', '/charges']) {
        const res = await app.request(route);
        expect(res.status, route).toBe(200);
        expect(res.headers.get('cache-control'), route).toBe('no-cache');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
