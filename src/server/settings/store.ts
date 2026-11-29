import type { DatabaseSync } from 'node:sqlite';
import { type AppSettings, type ChargeCostOverride, DEFAULT_SETTINGS } from '../../shared/settings.ts';

/**
 * Owner settings and per-session manual charge costs, kept in the dashboard's own SQLite file
 * (the same auth.sqlite, tables added by migration v4). One row per key with a JSON value, so a
 * partial update touches only the keys it carries and unknown keys never reach the database.
 */
export interface SettingsStore {
  get(): AppSettings;
  /** Persists the given keys only (validated by the caller); returns the full settings afterwards. */
  update(patch: Partial<AppSettings>, now: number): AppSettings;
  listChargeCosts(): ChargeCostOverride[];
  /** cost null deletes the override. */
  setChargeCost(vin: string, chargeId: number, cost: number | null, now: number): void;
}

type SettingValue = string | number | boolean | null;

/** Only keys of AppSettings may be stored; anything else is dropped on read. */
function isSettingKey(key: string): key is keyof AppSettings {
  return Object.hasOwn(DEFAULT_SETTINGS, key);
}

function isSettingValue(value: unknown): value is SettingValue {
  const t = typeof value;
  return value === null || t === 'string' || t === 'number' || t === 'boolean';
}

export class SqliteSettingsStore implements SettingsStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get(): AppSettings {
    const settings: AppSettings = { ...DEFAULT_SETTINGS };
    const rows = this.#db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    for (const row of rows) {
      if (!isSettingKey(row.key)) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.value);
      } catch {
        continue;
      }
      if (isSettingValue(parsed)) (settings as unknown as Record<string, SettingValue>)[row.key] = parsed;
    }
    return settings;
  }

  update(patch: Partial<AppSettings>, now: number): AppSettings {
    const stmt = this.#db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
    );
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      for (const [key, value] of Object.entries(patch)) {
        if (!isSettingKey(key) || !isSettingValue(value)) continue;
        stmt.run(key, JSON.stringify(value), now);
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    return this.get();
  }

  listChargeCosts(): ChargeCostOverride[] {
    const rows = this.#db
      .prepare('SELECT vin, charge_id, cost FROM charge_cost_overrides ORDER BY vin, charge_id')
      .all() as { vin: string; charge_id: number; cost: number }[];
    return rows.map((r) => ({ vin: r.vin, chargeId: r.charge_id, cost: r.cost }));
  }

  setChargeCost(vin: string, chargeId: number, cost: number | null, now: number): void {
    if (cost === null) {
      this.#db.prepare('DELETE FROM charge_cost_overrides WHERE vin=? AND charge_id=?').run(vin, chargeId);
      return;
    }
    this.#db
      .prepare(
        'INSERT INTO charge_cost_overrides (vin, charge_id, cost, updated_at) VALUES (?, ?, ?, ?) ' +
          'ON CONFLICT(vin, charge_id) DO UPDATE SET cost=excluded.cost, updated_at=excluded.updated_at',
      )
      .run(vin, chargeId, cost, now);
  }
}
