import type { DatabaseSync } from 'node:sqlite';
import { isLanguagePref } from '../../shared/i18n/locales.ts';
import {
  DEFAULT_NOTIFICATION_PREFS,
  NOTIFICATION_TYPES,
  type NotificationPrefs,
  type NotificationPrefsPatch,
} from '../../shared/notifications.ts';
import {
  type AppSettings,
  type ChargeCostOverride,
  DEFAULT_SETTINGS,
  type SettingsPatch,
} from '../../shared/settings.ts';

/**
 * Owner settings and per-session manual charge costs, kept in the dashboard's own SQLite file
 * (the same auth.sqlite, tables added by migration v4). One row per key with a JSON value, so a
 * partial update touches only the keys it carries and unknown keys never reach the database.
 */
export interface SettingsStore {
  get(): AppSettings;
  /** Persists the given keys only (validated by the caller); returns the full settings afterwards. */
  update(patch: SettingsPatch, now: number): AppSettings;
  listChargeCosts(): ChargeCostOverride[];
  /** cost null deletes the override. */
  setChargeCost(vin: string, chargeId: number, cost: number | null, now: number): void;
}

type PrimitiveSettingValue = string | number | boolean | null;

const PRIMITIVE_KEYS = new Set<string>([
  'currency',
  'homePricePerKwh',
  'superchargerPricePerKwh',
  'otherPricePerKwh',
  'homeLat',
  'homeLon',
  'homeRadiusM',
  'tireLowPressureBar',
  'haptics',
  'language',
]);

function isPrimitiveValue(value: unknown): value is PrimitiveSettingValue {
  const t = typeof value;
  return value === null || t === 'string' || t === 'number' || t === 'boolean';
}

function mergeNotificationPrefs(base: NotificationPrefs, raw: unknown): NotificationPrefs {
  const merged: NotificationPrefs = {
    ...base,
    types: { ...base.types },
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return merged;
  const obj = raw as Record<string, unknown>;
  if (obj.types && typeof obj.types === 'object' && !Array.isArray(obj.types)) {
    const tObj = obj.types as Record<string, unknown>;
    for (const key of NOTIFICATION_TYPES) {
      if (typeof tObj[key] === 'boolean') merged.types[key] = tObj[key] as boolean;
    }
  }
  if (typeof obj.unlockedAfterMinutes === 'number') merged.unlockedAfterMinutes = obj.unlockedAfterMinutes;
  if (typeof obj.notPluggedInTime === 'string') merged.notPluggedInTime = obj.notPluggedInTime;
  if (obj.notPluggedInBelowSoc === null || typeof obj.notPluggedInBelowSoc === 'number') {
    merged.notPluggedInBelowSoc = obj.notPluggedInBelowSoc;
  }
  if (typeof obj.lowBatteryPercent === 'number') merged.lowBatteryPercent = obj.lowBatteryPercent;
  if (typeof obj.rainProbabilityPercent === 'number') merged.rainProbabilityPercent = obj.rainProbabilityPercent;
  if (typeof obj.quietHoursEnabled === 'boolean') merged.quietHoursEnabled = obj.quietHoursEnabled;
  if (typeof obj.quietHoursStart === 'string') merged.quietHoursStart = obj.quietHoursStart;
  if (typeof obj.quietHoursEnd === 'string') merged.quietHoursEnd = obj.quietHoursEnd;
  if (typeof obj.bypassQuietSentryPanic === 'boolean') merged.bypassQuietSentryPanic = obj.bypassQuietSentryPanic;
  if (typeof obj.bypassQuietCarUnlocked === 'boolean') merged.bypassQuietCarUnlocked = obj.bypassQuietCarUnlocked;
  return merged;
}

export class SqliteSettingsStore implements SettingsStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get(): AppSettings {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      notifications: {
        ...DEFAULT_NOTIFICATION_PREFS,
        types: { ...DEFAULT_NOTIFICATION_PREFS.types },
      },
    };
    const rows = this.#db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    for (const row of rows) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.value);
      } catch {
        continue;
      }
      if (row.key === 'notifications') {
        settings.notifications = mergeNotificationPrefs(settings.notifications, parsed);
      } else if (PRIMITIVE_KEYS.has(row.key) && isPrimitiveValue(parsed)) {
        if (row.key === 'language' && !isLanguagePref(parsed)) continue;
        (settings as unknown as Record<string, PrimitiveSettingValue>)[row.key] = parsed;
      }
    }
    return settings;
  }

  update(patch: SettingsPatch, now: number): AppSettings {
    const stmt = this.#db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at',
    );
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      for (const [key, value] of Object.entries(patch)) {
        if (key === 'notifications' && value && typeof value === 'object') {
          const current = this.get().notifications;
          const next = mergeNotificationPrefs(current, value as NotificationPrefsPatch);
          stmt.run('notifications', JSON.stringify(next), now);
        } else if (PRIMITIVE_KEYS.has(key) && isPrimitiveValue(value)) {
          stmt.run(key, JSON.stringify(value), now);
        }
      }
      if ('homeLat' in patch || 'homeLon' in patch || 'homeRadiusM' in patch) {
        this.#syncHomePlaceMirror(now);
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    return this.get();
  }

  /**
   * Mirror settings homeLat/homeLon/homeRadiusM into the places table (kind='home')
   * within the caller's active transaction so both representations never drift.
   */
  #syncHomePlaceMirror(now: number): void {
    const current = this.get();
    if (current.homeLat !== null && current.homeLon !== null) {
      const existing = this.#db.prepare("SELECT id FROM places WHERE kind = 'home'").get() as
        | { id: number }
        | undefined;
      if (existing) {
        this.#db
          .prepare('UPDATE places SET lat = ?, lon = ?, radius_m = ?, updated_at = ? WHERE id = ?')
          .run(current.homeLat, current.homeLon, current.homeRadiusM, now, existing.id);
      } else {
        this.#db
          .prepare(
            `INSERT INTO places (kind, name, icon, lat, lon, radius_m, created_at, updated_at)
             VALUES ('home', NULL, 'home', ?, ?, ?, ?, ?)`,
          )
          .run(current.homeLat, current.homeLon, current.homeRadiusM, now, now);
      }
    } else {
      this.#db.prepare("DELETE FROM places WHERE kind = 'home'").run();
    }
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
