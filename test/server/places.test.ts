import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { seedMockPlaces } from '../../src/mock/places.ts';
import { MIGRATIONS, migrate, SqliteAuthStore } from '../../src/server/auth/store.ts';
import { SqlitePlacesStore } from '../../src/server/places/store.ts';
import { SqliteSettingsStore } from '../../src/server/settings/store.ts';
import { MAX_PLACES, type Place, suggestionClusterKey } from '../../src/shared/places.ts';
import { DEFAULT_HOME_RADIUS_M } from '../../src/shared/settings.ts';
import { buildTestApp, TEST_ORIGIN } from '../helpers/app.ts';

const HOME_COORDS = { lat: 40.415, lon: -3.71 };
const WORK_COORDS = { lat: 40.4388, lon: -3.677 };

function jsonHeaders(tsid: string, extra: Record<string, string> = {}) {
  return {
    Cookie: `tsid=${tsid}`,
    'Content-Type': 'application/json',
    Origin: TEST_ORIGIN,
    'Sec-Fetch-Site': 'same-origin',
    ...extra,
  };
}

function authenticatedApp() {
  const { app, deps, clock } = buildTestApp();
  deps.store.addPasskey({
    id: 'cred-places',
    publicKey: new Uint8Array([1]),
    counter: 0,
    transports: ['internal'],
    deviceType: 'multiDevice',
    backedUp: true,
    label: 'iPhone',
    createdAt: 1000,
    lastUsedAt: null,
  });
  const tsid = deps.sessions.create('cred-places', 'iPhone').cookieValue;
  return { app, deps, clock, tsid };
}

function buildV7Db(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (let v = 0; v < 7; v += 1) {
    db.exec(MIGRATIONS[v] as string);
    db.exec(`PRAGMA user_version = ${v + 1}`);
  }
  return db;
}

describe('migration v8 (places)', () => {
  it('migrates existing Home settings into a home place while leaving existing data intact', () => {
    const db = buildV7Db();
    db.prepare("INSERT INTO owner (id, user_id, user_name, created_at) VALUES (1, 'u1', 'Owner', 100)").run();
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('homeLat', '40.415', 5000);
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('homeLon', '-3.71', 5000);
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('homeRadiusM', '220', 5000);
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('currency', '"USD"', 5000);

    migrate(db);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.length);

    const placesStore = new SqlitePlacesStore(db);
    const places = placesStore.list();
    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({
      kind: 'home',
      name: null,
      icon: 'home',
      lat: 40.415,
      lon: -3.71,
      radiusM: 220,
      createdAt: 5000,
      updatedAt: 5000,
    });

    // Existing rows untouched
    expect(new SqliteAuthStore(db).getOwner()?.userName).toBe('Owner');
    expect(new SqliteSettingsStore(db).get().currency).toBe('USD');

    // Re-running migration is idempotent
    migrate(db);
    expect(placesStore.list()).toHaveLength(1);
  });

  it('creates nothing when Home is unset or null in settings', () => {
    const dbUnset = buildV7Db();
    migrate(dbUnset);
    expect(new SqlitePlacesStore(dbUnset).list()).toEqual([]);

    const dbNull = buildV7Db();
    dbNull.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('homeLat', 'null', 1000);
    dbNull.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run('homeLon', 'null', 1000);
    migrate(dbNull);
    expect(new SqlitePlacesStore(dbNull).list()).toEqual([]);
  });
});

describe('Home mirror (both directions)', () => {
  it('syncs settings POST -> places and places PATCH/DELETE -> settings without drift', async () => {
    const { app, tsid } = authenticatedApp();

    // 1. Settings POST sets Home -> creates Home place
    const setRes = await app.request('/api/settings', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ homeLat: HOME_COORDS.lat, homeLon: HOME_COORDS.lon, homeRadiusM: 180 }),
    });
    expect(setRes.status).toBe(200);
    const setBody = (await setRes.json()) as {
      settings: { homeLat: number | null; homeLon: number | null; homeRadiusM: number };
      places: Place[];
    };
    expect(setBody.places).toHaveLength(1);
    const home = setBody.places[0] as Place;
    expect(home.kind).toBe('home');
    expect(home.name).toBeNull();
    expect(home.lat).toBe(HOME_COORDS.lat);
    expect(home.lon).toBe(HOME_COORDS.lon);
    expect(home.radiusM).toBe(180);

    // 2. PATCH Home place -> rewrites settings mirror and allows custom name
    const patchRes = await app.request(`/api/places/${home.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: 'Maison', lat: 40.42, lon: -3.7, radiusM: 250 }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as {
      place: Place;
      settings: { homeLat: number | null; homeLon: number | null; homeRadiusM: number };
    };
    expect(patchBody.place.name).toBe('Maison');
    expect(patchBody.settings.homeLat).toBe(40.42);
    expect(patchBody.settings.homeLon).toBe(-3.7);
    expect(patchBody.settings.homeRadiusM).toBe(250);

    // 3. Settings POST updates radius -> updates Home place while keeping custom name
    const radRes = await app.request('/api/settings', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ homeRadiusM: 320 }),
    });
    expect(radRes.status).toBe(200);
    const radBody = (await radRes.json()) as { places: Place[] };
    expect(radBody.places[0]?.name).toBe('Maison');
    expect(radBody.places[0]?.radiusM).toBe(320);

    // 4. PATCH Home name back to null (restores localized default)
    const resetName = await app.request(`/api/places/${home.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: null }),
    });
    expect(resetName.status).toBe(200);
    expect(((await resetName.json()) as { place: Place }).place.name).toBeNull();

    // 5. DELETE Home without confirm -> 400 and mirror stays intact
    const noConfirm = await app.request(`/api/places/${home.id}`, {
      method: 'DELETE',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({}),
    });
    expect(noConfirm.status).toBe(400);
    expect(((await noConfirm.json()) as { error: string }).error).toBe('confirm_required');

    // 6. DELETE Home with confirm: true -> deletes Home place and clears mirror
    const confirmed = await app.request(`/api/places/${home.id}`, {
      method: 'DELETE',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ confirm: true }),
    });
    expect(confirmed.status).toBe(200);
    const delBody = (await confirmed.json()) as {
      places: Place[];
      settings: { homeLat: number | null; homeLon: number | null; homeRadiusM: number };
    };
    expect(delBody.places).toEqual([]);
    expect(delBody.settings.homeLat).toBeNull();
    expect(delBody.settings.homeLon).toBeNull();
    expect(delBody.settings.homeRadiusM).toBe(DEFAULT_HOME_RADIUS_M);

    // 7. Re-create Home via settings POST, then clear via settings POST
    await app.request('/api/settings', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ homeLat: HOME_COORDS.lat, homeLon: HOME_COORDS.lon, homeRadiusM: 150 }),
    });
    const clearSettings = await app.request('/api/settings', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ homeLat: null, homeLon: null }),
    });
    expect(clearSettings.status).toBe(200);
    expect(((await clearSettings.json()) as { places: Place[] }).places).toEqual([]);
  });
});

describe('places API CRUD, auth, CSRF, and validation', () => {
  it('requires authentication and no-store on all /api/places routes', async () => {
    const { app } = authenticatedApp();
    const res = await app.request('/api/places');
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('enforces CSRF Origin and JSON rules on POST, PATCH, and DELETE', async () => {
    const { app, tsid } = authenticatedApp();
    const noOrigin = await app.request('/api/places', {
      method: 'POST',
      headers: { Cookie: `tsid=${tsid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Work', icon: 'work', ...WORK_COORDS, radiusM: 150 }),
    });
    expect(noOrigin.status).toBe(403);

    const created = await app.request('/api/places', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: 'Work', icon: 'work', ...WORK_COORDS, radiusM: 150 }),
    });
    expect(created.status).toBe(201);
    const placeId = ((await created.json()) as { place: Place }).place.id;

    const badPatch = await app.request(`/api/places/${placeId}`, {
      method: 'PATCH',
      headers: { Cookie: `tsid=${tsid}`, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Office' }),
    });
    expect(badPatch.status).toBe(403);

    const badDelete = await app.request(`/api/places/${placeId}`, {
      method: 'DELETE',
      headers: { Cookie: `tsid=${tsid}`, Origin: TEST_ORIGIN, 'Content-Type': 'text/plain' },
      body: '{}',
    });
    expect(badDelete.status).toBe(415);
  });

  it('supports create, list (Home first), update, delete, and dismissed suggestions', async () => {
    const { app, tsid } = authenticatedApp();

    // Create a user place first, then add Home -> list still puts Home first
    const createWork = await app.request('/api/places', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: '  Work  ', icon: 'work', ...WORK_COORDS, radiusM: 200 }),
    });
    expect(createWork.status).toBe(201);
    expect(createWork.headers.get('cache-control')).toBe('no-store');
    const work = ((await createWork.json()) as { place: Place }).place;
    expect(work.name).toBe('Work');
    expect(work.kind).toBe('user');

    await app.request('/api/settings', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ homeLat: HOME_COORDS.lat, homeLon: HOME_COORDS.lon, homeRadiusM: 150 }),
    });

    const listRes = await app.request('/api/places', { headers: { Cookie: `tsid=${tsid}` } });
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { places: Place[]; dismissedSuggestions: string[] };
    expect(listed.places.map((p) => p.kind)).toEqual(['home', 'user']);

    // Update user place
    const patchRes = await app.request(`/api/places/${work.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: 'Office', icon: 'star', radiusM: 300 }),
    });
    expect(patchRes.status).toBe(200);
    const updated = ((await patchRes.json()) as { place: Place }).place;
    expect(updated.name).toBe('Office');
    expect(updated.icon).toBe('star');
    expect(updated.radiusM).toBe(300);

    // Dismiss suggestion key
    const key = suggestionClusterKey(40.4722, -3.6825);
    const dismissRes = await app.request('/api/places/dismissed-suggestions', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ key }),
    });
    expect(dismissRes.status).toBe(200);
    expect(((await dismissRes.json()) as { dismissedSuggestions: string[] }).dismissedSuggestions).toEqual([key]);

    // Delete user place (no confirm required)
    const delRes = await app.request(`/api/places/${work.id}`, {
      method: 'DELETE',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({}),
    });
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { places: Place[] }).places).toHaveLength(1);
  });

  it('rejects bad names, control chars, duplicates, invalid coords/icons/radius, client kind, and >50 places', async () => {
    const { app, tsid } = authenticatedApp();

    const invalidPayloads: unknown[] = [
      { name: '', icon: 'pin', ...WORK_COORDS, radiusM: 150 },
      { name: '   ', icon: 'pin', ...WORK_COORDS, radiusM: 150 },
      { name: 'a'.repeat(41), icon: 'pin', ...WORK_COORDS, radiusM: 150 },
      { name: 'Bad\nName', icon: 'pin', ...WORK_COORDS, radiusM: 150 },
      { name: 'Bad\u0000Name', icon: 'pin', ...WORK_COORDS, radiusM: 150 },
      { name: 'Work', icon: 'rocket', ...WORK_COORDS, radiusM: 150 },
      { name: 'Work', icon: 'work', lat: 95.1234, lon: -3.677, radiusM: 150 },
      { name: 'Work', icon: 'work', lat: 40.4388, lon: 185.5678, radiusM: 150 },
      { name: 'Work', icon: 'work', ...WORK_COORDS, radiusM: 5 },
      { name: 'Work', icon: 'work', ...WORK_COORDS, radiusM: 10001 },
      { name: 'Work', icon: 'work', ...WORK_COORDS, radiusM: 150.5 },
      { name: 'Work', icon: 'work', kind: 'home', ...WORK_COORDS, radiusM: 150 },
      { name: 'Work', icon: 'work', kind: 'user', ...WORK_COORDS, radiusM: 150 },
      { name: 'Work', icon: 'work', extra: true, ...WORK_COORDS, radiusM: 150 },
    ];

    for (const payload of invalidPayloads) {
      const res = await app.request('/api/places', {
        method: 'POST',
        headers: jsonHeaders(tsid),
        body: JSON.stringify(payload),
      });
      expect(res.status, JSON.stringify(payload)).toBe(400);
      const text = await res.text();
      // Never leak coordinates in error messages
      expect(text).not.toContain('95.1234');
      expect(text).not.toContain('185.5678');
    }

    // Create one valid place and test case-insensitive duplicate + PATCH rejections
    const first = await app.request('/api/places', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: 'Gym', icon: 'star', ...WORK_COORDS, radiusM: 150 }),
    });
    expect(first.status).toBe(201);
    const gymId = ((await first.json()) as { place: Place }).place.id;

    const dup = await app.request('/api/places', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: 'gym', icon: 'pin', ...WORK_COORDS, radiusM: 150 }),
    });
    expect(dup.status).toBe(409);

    // PATCH cannot set kind or set null name on user place
    const patchKind = await app.request(`/api/places/${gymId}`, {
      method: 'PATCH',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ kind: 'home' }),
    });
    expect(patchKind.status).toBe(400);

    const patchNullName = await app.request(`/api/places/${gymId}`, {
      method: 'PATCH',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: null }),
    });
    expect(patchNullName.status).toBe(400);

    // Fill up to MAX_PLACES (50), then verify 51st is rejected
    for (let i = 2; i <= MAX_PLACES; i++) {
      const res = await app.request('/api/places', {
        method: 'POST',
        headers: jsonHeaders(tsid),
        body: JSON.stringify({ name: `Spot ${i}`, icon: 'pin', ...WORK_COORDS, radiusM: 150 }),
      });
      expect(res.status).toBe(201);
    }

    const overLimit = await app.request('/api/places', {
      method: 'POST',
      headers: jsonHeaders(tsid),
      body: JSON.stringify({ name: 'Spot 51', icon: 'pin', ...WORK_COORDS, radiusM: 150 }),
    });
    expect(overLimit.status).toBe(409);
    expect(((await overLimit.json()) as { error: string }).error).toBe('limit_reached');
  });

  it('seedMockPlaces populates sample places once and is idempotent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vroom-mock-places-'));
    try {
      expect(seedMockPlaces(dir, 1000)).toBe(true);
      expect(seedMockPlaces(dir, 2000)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
