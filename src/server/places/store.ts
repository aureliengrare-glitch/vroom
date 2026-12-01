import type { DatabaseSync } from 'node:sqlite';
import {
  type CreatePlaceRequest,
  MAX_PLACES,
  type Place,
  type PlaceIcon,
  type PlaceKind,
  type UpdatePlaceRequest,
} from '../../shared/places.ts';
import { DEFAULT_HOME_RADIUS_M } from '../../shared/settings.ts';

export type CreatePlaceResult = { ok: true; place: Place } | { ok: false; error: 'duplicate_name' | 'limit_reached' };

export type UpdatePlaceResult =
  | { ok: true; place: Place }
  | { ok: false; error: 'not_found' | 'duplicate_name' | 'name_required' };

export type DeletePlaceResult = { ok: true } | { ok: false; error: 'not_found' | 'confirm_required' };

export interface PlacesStore {
  list(): Place[];
  get(id: number): Place | null;
  create(input: CreatePlaceRequest, now: number): CreatePlaceResult;
  update(id: number, patch: UpdatePlaceRequest, now: number): UpdatePlaceResult;
  delete(id: number, confirm: boolean, now: number): DeletePlaceResult;
  listDismissedSuggestions(): string[];
  dismissSuggestion(clusterKey: string, now: number): void;
}

interface PlaceRow {
  id: number;
  kind: string;
  name: string | null;
  icon: string;
  lat: number;
  lon: number;
  radius_m: number;
  created_at: number;
  updated_at: number;
}

function mapPlace(row: PlaceRow): Place {
  return {
    id: row.id,
    kind: row.kind as PlaceKind,
    name: row.name,
    icon: row.icon as PlaceIcon,
    lat: row.lat,
    lon: row.lon,
    radiusM: row.radius_m,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Persistence for named places and dismissed suggestions in auth.sqlite (schema v8).
 * Keeps the Home place mirrored with settings keys (homeLat, homeLon, homeRadiusM)
 * inside a single atomic transaction on every Home edit or deletion.
 */
export class SqlitePlacesStore implements PlacesStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  list(): Place[] {
    const rows = this.#db
      .prepare(
        `SELECT id, kind, name, icon, lat, lon, radius_m, created_at, updated_at
         FROM places
         ORDER BY CASE WHEN kind = 'home' THEN 0 ELSE 1 END, id ASC`,
      )
      .all() as unknown as PlaceRow[];
    return rows.map(mapPlace);
  }

  get(id: number): Place | null {
    const row = this.#db
      .prepare('SELECT id, kind, name, icon, lat, lon, radius_m, created_at, updated_at FROM places WHERE id = ?')
      .get(id) as PlaceRow | undefined;
    return row ? mapPlace(row) : null;
  }

  create(input: CreatePlaceRequest, now: number): CreatePlaceResult {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const countRow = this.#db.prepare('SELECT COUNT(*) AS n FROM places').get() as { n: number };
      if (countRow.n >= MAX_PLACES) {
        this.#db.exec('ROLLBACK');
        return { ok: false, error: 'limit_reached' };
      }

      const dup = this.#db
        .prepare('SELECT id FROM places WHERE name IS NOT NULL AND lower(name) = lower(?)')
        .get(input.name) as { id: number } | undefined;
      if (dup) {
        this.#db.exec('ROLLBACK');
        return { ok: false, error: 'duplicate_name' };
      }

      const info = this.#db
        .prepare(
          `INSERT INTO places (kind, name, icon, lat, lon, radius_m, created_at, updated_at)
           VALUES ('user', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(input.name, input.icon, input.lat, input.lon, input.radiusM, now, now);

      const created = this.get(Number(info.lastInsertRowid));
      this.#db.exec('COMMIT');
      if (!created) throw new Error('Failed to load created place');
      return { ok: true, place: created };
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  update(id: number, patch: UpdatePlaceRequest, now: number): UpdatePlaceResult {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.get(id);
      if (!existing) {
        this.#db.exec('ROLLBACK');
        return { ok: false, error: 'not_found' };
      }

      const nextName = 'name' in patch ? (patch.name ?? null) : existing.name;
      if (existing.kind !== 'home' && nextName === null) {
        this.#db.exec('ROLLBACK');
        return { ok: false, error: 'name_required' };
      }

      if (nextName !== null) {
        const dup = this.#db
          .prepare('SELECT id FROM places WHERE id != ? AND name IS NOT NULL AND lower(name) = lower(?)')
          .get(id, nextName) as { id: number } | undefined;
        if (dup) {
          this.#db.exec('ROLLBACK');
          return { ok: false, error: 'duplicate_name' };
        }
      }

      const nextIcon = patch.icon ?? existing.icon;
      const nextLat = patch.lat ?? existing.lat;
      const nextLon = patch.lon ?? existing.lon;
      const nextRadiusM = patch.radiusM ?? existing.radiusM;

      this.#db
        .prepare('UPDATE places SET name = ?, icon = ?, lat = ?, lon = ?, radius_m = ?, updated_at = ? WHERE id = ?')
        .run(nextName, nextIcon, nextLat, nextLon, nextRadiusM, now, id);

      if (existing.kind === 'home') {
        this.#writeHomeSettingsMirror(nextLat, nextLon, nextRadiusM, now);
      }

      const updated = this.get(id);
      this.#db.exec('COMMIT');
      if (!updated) throw new Error('Failed to load updated place');
      return { ok: true, place: updated };
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  delete(id: number, confirm: boolean, now: number): DeletePlaceResult {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.get(id);
      if (!existing) {
        this.#db.exec('ROLLBACK');
        return { ok: false, error: 'not_found' };
      }

      if (existing.kind === 'home' && !confirm) {
        this.#db.exec('ROLLBACK');
        return { ok: false, error: 'confirm_required' };
      }

      this.#db.prepare('DELETE FROM places WHERE id = ?').run(id);

      if (existing.kind === 'home') {
        this.#writeHomeSettingsMirror(null, null, DEFAULT_HOME_RADIUS_M, now);
      }

      this.#db.exec('COMMIT');
      return { ok: true };
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  listDismissedSuggestions(): string[] {
    const rows = this.#db
      .prepare('SELECT cluster_key FROM dismissed_place_suggestions ORDER BY dismissed_at ASC, cluster_key ASC')
      .all() as { cluster_key: string }[];
    return rows.map((r) => r.cluster_key);
  }

  dismissSuggestion(clusterKey: string, now: number): void {
    this.#db
      .prepare(
        `INSERT INTO dismissed_place_suggestions (cluster_key, dismissed_at) VALUES (?, ?)
         ON CONFLICT(cluster_key) DO UPDATE SET dismissed_at = excluded.dismissed_at`,
      )
      .run(clusterKey, now);
  }

  #writeHomeSettingsMirror(lat: number | null, lon: number | null, radiusM: number, now: number): void {
    const stmt = this.#db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
    );
    stmt.run('homeLat', JSON.stringify(lat), now);
    stmt.run('homeLon', JSON.stringify(lon), now);
    stmt.run('homeRadiusM', JSON.stringify(radiusM), now);
  }
}
