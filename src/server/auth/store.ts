import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CredentialDeviceType } from '@simplewebauthn/server';
import { hashesEqual, randomSecret } from './crypto.ts';
import type {
  ApproveSetupRequestResult,
  CreateSetupRequestResult,
  OwnerRecord,
  PasskeyRecord,
  RegisterFirstPasskeyResult,
  SessionRecord,
  SetupRequestLimits,
  SetupRequestRecord,
} from './types.ts';

/**
 * Persistence for owner, passkeys, reverse-pairing setup requests and sessions.
 * Synchronous on purpose: node:sqlite is sync, the dataset is tiny, and it makes the
 * check-then-write sequences below trivially atomic inside one transaction.
 */
export interface AuthStore {
  getOwner(): OwnerRecord | null;
  /** Returns the owner, creating it (random 32-byte user handle) if absent. */
  ensureOwner(userName: string, now: number): OwnerRecord;

  countPasskeys(): number;
  listPasskeys(): PasskeyRecord[];
  getPasskey(id: string): PasskeyRecord | null;
  /**
   * Atomically: verify no passkey exists, the setup request matching setupSecretHash is
   * approved and unexpired, then insert the passkey and delete all pending setup requests.
   * The only way the first credential can be created.
   */
  registerFirstPasskey(setupSecretHash: string, passkey: PasskeyRecord, now: number): RegisterFirstPasskeyResult;
  /** Additional passkey for an already authenticated owner. */
  addPasskey(passkey: PasskeyRecord): void;
  updatePasskeyUsage(id: string, counter: number, lastUsedAt: number): void;
  /** reset-passkeys CLI: deletes every passkey, session, and pending setup request. */
  deleteAllPasskeys(): void;

  /**
   * Atomically purges expired setup requests, optionally deletes the caller's previous
   * request (replaceSecretHash), enforces the per-IP and global caps, and inserts the new request.
   */
  createSetupRequest(
    record: SetupRequestRecord,
    replaceSecretHash: string | null,
    limits: SetupRequestLimits,
    now: number,
  ): CreateSetupRequestResult;
  getSetupRequestBySecretHash(secretHash: string): SetupRequestRecord | null;
  /** Constant-time hash match over active pending requests; marks approved and extends expiry. */
  approveSetupRequest(codeHash: string, now: number, approvedExpiresAt: number): ApproveSetupRequestResult;
  /** Lists active (unexpired) setup requests ordered by creation time. */
  listSetupRequests(now: number): SetupRequestRecord[];

  createSession(record: SessionRecord): void;
  getSession(idHash: string): SessionRecord | null;
  renewSession(idHash: string, renewedAt: number, expiresAt: number): void;
  deleteSession(idHash: string): void;
  deleteAllSessions(): void;
  /** Drops expired sessions and expired setup requests. Called on startup and hourly. */
  purgeExpired(now: number): void;

  close(): void;
}

export const AUTH_DB_FILENAME = 'auth.sqlite';

/** Schema v1. Bump PRAGMA user_version and append migrations; never edit applied ones. */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE owner (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    user_id     TEXT    NOT NULL,
    user_name   TEXT    NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE passkeys (
    id            TEXT    PRIMARY KEY,
    public_key    BLOB    NOT NULL,
    counter       INTEGER NOT NULL DEFAULT 0,
    transports    TEXT    NOT NULL DEFAULT '[]',
    device_type   TEXT    NOT NULL,
    backed_up     INTEGER NOT NULL,
    label         TEXT,
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER
  );
  CREATE TABLE setup_tokens (
    token_hash       TEXT    PRIMARY KEY,
    created_at       INTEGER NOT NULL,
    expires_at       INTEGER NOT NULL,
    used_at          INTEGER,
    failed_attempts  INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE sessions (
    id_hash        TEXT    PRIMARY KEY,
    credential_id  TEXT    NOT NULL REFERENCES passkeys(id) ON DELETE CASCADE,
    created_at     INTEGER NOT NULL,
    renewed_at     INTEGER NOT NULL,
    expires_at     INTEGER NOT NULL,
    user_agent     TEXT
  );
  CREATE INDEX sessions_expires_at ON sessions(expires_at);
  `,
  // Schema v2: replace setup_tokens with reverse-pairing setup_requests.
  `
  DROP TABLE IF EXISTS setup_tokens;
  CREATE TABLE setup_requests (
    id          TEXT    PRIMARY KEY,
    code_hash   TEXT    NOT NULL UNIQUE,
    secret_hash TEXT    NOT NULL UNIQUE,
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    approved_at INTEGER
  );
  CREATE INDEX setup_requests_expires_at ON setup_requests(expires_at);
  `,
  // Schema v3: per-IP cap and requester hint on setup_requests. Rows created under v2 keep
  // ip_hash '' (counted by no IP, gone within the 10-min request TTL).
  `
  ALTER TABLE setup_requests ADD COLUMN ip_hash TEXT NOT NULL DEFAULT '';
  ALTER TABLE setup_requests ADD COLUMN user_agent TEXT;
  `,
  // Schema v4 (0.3.0): owner settings (one row per key, JSON value) and per-session manual
  // charge costs. Lives in the same file so one DB handle serves auth and settings.
  `
  CREATE TABLE settings (
    key        TEXT    PRIMARY KEY,
    value      TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE charge_cost_overrides (
    vin        TEXT    NOT NULL,
    charge_id  INTEGER NOT NULL,
    cost       REAL    NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (vin, charge_id)
  );
  `,
  // Schema v5 (0.4.0): Web Push subscriptions, rule-engine cursor state, and dedupe/rate-limit log.
  `
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id           TEXT    PRIMARY KEY,
    endpoint     TEXT    NOT NULL UNIQUE,
    p256dh       TEXT    NOT NULL,
    auth         TEXT    NOT NULL,
    user_agent   TEXT,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS notification_state (
    key          TEXT    PRIMARY KEY,
    value        TEXT    NOT NULL,
    updated_at   INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS notification_log (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    event_key    TEXT    NOT NULL UNIQUE,
    type         TEXT    NOT NULL,
    sent_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS notification_log_type_sent ON notification_log (type, sent_at);
  CREATE INDEX IF NOT EXISTS notification_log_sent ON notification_log (sent_at);
  `,
  // Schema v6 (0.6.0): locale for per-subscription push notification language.
  `
  ALTER TABLE push_subscriptions ADD COLUMN locale TEXT;
  `,
  // Schema v7 (0.7.1): rendered notification title and body for audit/inspection.
  `
  ALTER TABLE notification_log ADD COLUMN title TEXT;
  ALTER TABLE notification_log ADD COLUMN body TEXT;
  `,
  // Schema v8 (0.9.0): named places + dismissed suggestions, migrating existing Home settings.
  `
  CREATE TABLE IF NOT EXISTS places (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT    NOT NULL CHECK (kind IN ('home', 'user')),
    name        TEXT    CHECK ((kind = 'home' AND name IS NULL) OR (name IS NOT NULL AND length(trim(name)) BETWEEN 1 AND 40)),
    icon        TEXT    NOT NULL CHECK (icon IN ('home', 'work', 'school', 'shop', 'charger', 'star', 'pin')),
    lat         REAL    NOT NULL CHECK (lat >= -90 AND lat <= 90),
    lon         REAL    NOT NULL CHECK (lon >= -180 AND lon <= 180),
    radius_m    INTEGER NOT NULL DEFAULT 150 CHECK (radius_m >= 10 AND radius_m <= 10000),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS places_single_home ON places(kind) WHERE kind = 'home';
  CREATE TABLE IF NOT EXISTS dismissed_place_suggestions (
    cluster_key  TEXT    PRIMARY KEY,
    dismissed_at INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO places (kind, name, icon, lat, lon, radius_m, created_at, updated_at)
  SELECT
    'home',
    NULL,
    'home',
    CAST(json_extract(lat_row.value, '$') AS REAL),
    CAST(json_extract(lon_row.value, '$') AS REAL),
    CASE
      WHEN rad_row.value IS NOT NULL
        AND json_valid(rad_row.value)
        AND json_type(rad_row.value, '$') IN ('integer', 'real')
        AND CAST(json_extract(rad_row.value, '$') AS INTEGER) BETWEEN 10 AND 10000
      THEN CAST(json_extract(rad_row.value, '$') AS INTEGER)
      ELSE 150
    END,
    COALESCE(lat_row.updated_at, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
    COALESCE(lat_row.updated_at, CAST(strftime('%s', 'now') AS INTEGER) * 1000)
  FROM settings AS lat_row
  JOIN settings AS lon_row ON lon_row.key = 'homeLon'
  LEFT JOIN settings AS rad_row ON rad_row.key = 'homeRadiusM'
  WHERE lat_row.key = 'homeLat'
    AND json_valid(lat_row.value)
    AND json_valid(lon_row.value)
    AND json_type(lat_row.value, '$') IN ('integer', 'real')
    AND json_type(lon_row.value, '$') IN ('integer', 'real')
    AND CAST(json_extract(lat_row.value, '$') AS REAL) BETWEEN -90 AND 90
    AND CAST(json_extract(lon_row.value, '$') AS REAL) BETWEEN -180 AND 180;
  `,
];

export function openAuthDatabase(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dataDir, 0o700);
  } catch {
    // Ignore on filesystems that do not support chmod.
  }
  const dbPath = join(dataDir, AUTH_DB_FILENAME);
  const db = new DatabaseSync(dbPath);
  try {
    chmodSync(dbPath, 0o600);
  } catch {
    // Ignore on filesystems that do not support chmod.
  }
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

export function migrate(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v] as string);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

interface OwnerRow {
  user_id: string;
  user_name: string;
  created_at: number;
}

interface PasskeyRow {
  id: string;
  public_key: Uint8Array;
  counter: number;
  transports: string;
  device_type: string;
  backed_up: number;
  label: string | null;
  created_at: number;
  last_used_at: number | null;
}

interface SetupRequestRow {
  id: string;
  code_hash: string;
  secret_hash: string;
  ip_hash: string;
  user_agent: string | null;
  created_at: number;
  expires_at: number;
  approved_at: number | null;
}

interface SessionRow {
  id_hash: string;
  credential_id: string;
  created_at: number;
  renewed_at: number;
  expires_at: number;
  user_agent: string | null;
}

function mapPasskey(row: PasskeyRow): PasskeyRecord {
  let transports: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.transports);
    if (Array.isArray(parsed)) {
      transports = parsed.filter((t): t is string => typeof t === 'string');
    }
  } catch {
    transports = [];
  }
  return {
    id: row.id,
    publicKey: Uint8Array.from(row.public_key),
    counter: row.counter,
    transports,
    deviceType: row.device_type as CredentialDeviceType,
    backedUp: row.backed_up !== 0,
    label: row.label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

function mapSetupRequest(row: SetupRequestRow): SetupRequestRecord {
  return {
    id: row.id,
    codeHash: row.code_hash,
    secretHash: row.secret_hash,
    ipHash: row.ip_hash,
    userAgent: row.user_agent,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    approvedAt: row.approved_at,
  };
}

function mapSession(row: SessionRow): SessionRecord {
  return {
    idHash: row.id_hash,
    credentialId: row.credential_id,
    createdAt: row.created_at,
    renewedAt: row.renewed_at,
    expiresAt: row.expires_at,
    userAgent: row.user_agent,
  };
}

/** node:sqlite implementation. Pass ':memory:' via `new DatabaseSync(':memory:')` + migrate() in tests. */
export class SqliteAuthStore implements AuthStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  getOwner(): OwnerRecord | null {
    const row = this.#db.prepare('SELECT user_id, user_name, created_at FROM owner WHERE id = 1').get() as
      | OwnerRow
      | undefined;
    if (!row) return null;
    return { userId: row.user_id, userName: row.user_name, createdAt: row.created_at };
  }

  ensureOwner(userName: string, now: number): OwnerRecord {
    const existing = this.getOwner();
    if (existing) return existing;
    this.#db
      .prepare('INSERT OR IGNORE INTO owner (id, user_id, user_name, created_at) VALUES (1, ?, ?, ?)')
      .run(randomSecret(32), userName, now);
    const owner = this.getOwner();
    if (!owner) throw new Error('Failed to create owner record');
    return owner;
  }

  countPasskeys(): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS n FROM passkeys').get() as { n: number };
    return row.n;
  }

  listPasskeys(): PasskeyRecord[] {
    const rows = this.#db
      .prepare(
        'SELECT id, public_key, counter, transports, device_type, backed_up, label, created_at, last_used_at FROM passkeys ORDER BY created_at ASC',
      )
      .all() as unknown as PasskeyRow[];
    return rows.map(mapPasskey);
  }

  getPasskey(id: string): PasskeyRecord | null {
    const row = this.#db
      .prepare(
        'SELECT id, public_key, counter, transports, device_type, backed_up, label, created_at, last_used_at FROM passkeys WHERE id = ?',
      )
      .get(id) as PasskeyRow | undefined;
    return row ? mapPasskey(row) : null;
  }

  registerFirstPasskey(setupSecretHash: string, passkey: PasskeyRecord, now: number): RegisterFirstPasskeyResult {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const countRow = this.#db.prepare('SELECT COUNT(*) AS n FROM passkeys').get() as { n: number };
      if (countRow.n > 0) {
        this.#db.exec('ROLLBACK');
        return 'already_registered';
      }

      const reqRow = this.#db
        .prepare('SELECT id FROM setup_requests WHERE secret_hash = ? AND approved_at IS NOT NULL AND expires_at > ?')
        .get(setupSecretHash, now) as { id: string } | undefined;
      if (!reqRow) {
        this.#db.exec('ROLLBACK');
        return 'setup_not_approved';
      }

      this.#db
        .prepare(
          `INSERT INTO passkeys (id, public_key, counter, transports, device_type, backed_up, label, created_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          passkey.id,
          passkey.publicKey,
          passkey.counter,
          JSON.stringify(passkey.transports),
          passkey.deviceType,
          passkey.backedUp ? 1 : 0,
          passkey.label,
          passkey.createdAt,
          passkey.lastUsedAt,
        );

      this.#db.exec('DELETE FROM setup_requests');
      this.#db.exec('COMMIT');
      return 'ok';
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  addPasskey(passkey: PasskeyRecord): void {
    this.#db
      .prepare(
        `INSERT INTO passkeys (id, public_key, counter, transports, device_type, backed_up, label, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        passkey.id,
        passkey.publicKey,
        passkey.counter,
        JSON.stringify(passkey.transports),
        passkey.deviceType,
        passkey.backedUp ? 1 : 0,
        passkey.label,
        passkey.createdAt,
        passkey.lastUsedAt,
      );
  }

  updatePasskeyUsage(id: string, counter: number, lastUsedAt: number): void {
    this.#db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(counter, lastUsedAt, id);
  }

  deleteAllPasskeys(): void {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.exec('DELETE FROM passkeys');
      this.#db.exec('DELETE FROM setup_requests');
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  createSetupRequest(
    record: SetupRequestRecord,
    replaceSecretHash: string | null,
    limits: SetupRequestLimits,
    now: number,
  ): CreateSetupRequestResult {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const passkeyCount = this.#db.prepare('SELECT COUNT(*) AS n FROM passkeys').get() as { n: number };
      if (passkeyCount.n > 0) {
        this.#db.exec('ROLLBACK');
        return 'already_registered';
      }

      this.#db.prepare('DELETE FROM setup_requests WHERE expires_at <= ?').run(now);
      if (replaceSecretHash) {
        this.#db.prepare('DELETE FROM setup_requests WHERE secret_hash = ?').run(replaceSecretHash);
      }

      const activeCount = this.#db.prepare('SELECT COUNT(*) AS n FROM setup_requests').get() as { n: number };
      if (activeCount.n >= limits.maxActive) {
        this.#db.exec('ROLLBACK');
        return 'capacity_reached';
      }
      const perIp = this.#db
        .prepare('SELECT COUNT(*) AS n FROM setup_requests WHERE ip_hash = ?')
        .get(record.ipHash) as { n: number };
      if (perIp.n >= limits.maxPerIp) {
        this.#db.exec('ROLLBACK');
        return 'capacity_reached';
      }

      this.#db
        .prepare(
          'INSERT INTO setup_requests (id, code_hash, secret_hash, ip_hash, user_agent, created_at, expires_at, approved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          record.id,
          record.codeHash,
          record.secretHash,
          record.ipHash,
          record.userAgent,
          record.createdAt,
          record.expiresAt,
          record.approvedAt,
        );
      this.#db.exec('COMMIT');
      return 'ok';
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  getSetupRequestBySecretHash(secretHash: string): SetupRequestRecord | null {
    const row = this.#db
      .prepare(
        'SELECT id, code_hash, secret_hash, ip_hash, user_agent, created_at, expires_at, approved_at FROM setup_requests WHERE secret_hash = ?',
      )
      .get(secretHash) as SetupRequestRow | undefined;
    return row ? mapSetupRequest(row) : null;
  }

  approveSetupRequest(codeHash: string, now: number, approvedExpiresAt: number): ApproveSetupRequestResult {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const passkeyCount = this.#db.prepare('SELECT COUNT(*) AS n FROM passkeys').get() as { n: number };
      if (passkeyCount.n > 0) {
        this.#db.exec('ROLLBACK');
        return { status: 'already_registered' };
      }

      this.#db.prepare('DELETE FROM setup_requests WHERE expires_at <= ?').run(now);
      const rows = this.#db
        .prepare('SELECT id, code_hash FROM setup_requests WHERE approved_at IS NULL AND expires_at > ?')
        .all(now) as unknown as { id: string; code_hash: string }[];

      let matchedId: string | null = null;
      for (const row of rows) {
        if (hashesEqual(row.code_hash, codeHash)) {
          matchedId = row.id;
        }
      }

      if (!matchedId) {
        this.#db.exec('ROLLBACK');
        return { status: 'not_found' };
      }

      this.#db
        .prepare('UPDATE setup_requests SET approved_at = ?, expires_at = ? WHERE id = ?')
        .run(now, approvedExpiresAt, matchedId);
      this.#db.exec('COMMIT');
      return { status: 'ok', id: matchedId, expiresAt: approvedExpiresAt };
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  listSetupRequests(now: number): SetupRequestRecord[] {
    const rows = this.#db
      .prepare(
        'SELECT id, code_hash, secret_hash, ip_hash, user_agent, created_at, expires_at, approved_at FROM setup_requests WHERE expires_at > ? ORDER BY created_at ASC',
      )
      .all(now) as unknown as SetupRequestRow[];
    return rows.map(mapSetupRequest);
  }

  createSession(record: SessionRecord): void {
    this.#db
      .prepare(
        'INSERT INTO sessions (id_hash, credential_id, created_at, renewed_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(record.idHash, record.credentialId, record.createdAt, record.renewedAt, record.expiresAt, record.userAgent);
  }

  getSession(idHash: string): SessionRecord | null {
    const row = this.#db
      .prepare(
        'SELECT id_hash, credential_id, created_at, renewed_at, expires_at, user_agent FROM sessions WHERE id_hash = ?',
      )
      .get(idHash) as SessionRow | undefined;
    return row ? mapSession(row) : null;
  }

  renewSession(idHash: string, renewedAt: number, expiresAt: number): void {
    this.#db
      .prepare('UPDATE sessions SET renewed_at = ?, expires_at = ? WHERE id_hash = ?')
      .run(renewedAt, expiresAt, idHash);
  }

  deleteSession(idHash: string): void {
    this.#db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(idHash);
  }

  deleteAllSessions(): void {
    this.#db.exec('DELETE FROM sessions');
  }

  purgeExpired(now: number): void {
    this.#db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    this.#db.prepare('DELETE FROM setup_requests WHERE expires_at <= ?').run(now);
  }

  close(): void {
    this.#db.close();
  }
}
