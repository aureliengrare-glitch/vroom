import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { NotificationType } from '../../shared/notifications.ts';
import type { StoredPushSubscription } from './webpush.ts';

/**
 * Persistence for Web Push subscriptions, rule-engine cursor state, and notification dedupe/rate-limit logs.
 * Backed by auth.sqlite tables added in migration v5.
 */
export interface PushStore {
  listSubscriptions(): StoredPushSubscription[];
  countSubscriptions(): number;
  upsertSubscription(input: {
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
    now: number;
    locale?: string | null;
  }): StoredPushSubscription;
  deleteSubscriptionByEndpoint(endpoint: string): boolean;
  deleteSubscriptionById(id: string): boolean;
  touchSubscription(id: string, now: number): void;

  getState(key: string): string | null;
  setState(key: string, value: string, now: number): void;
  deleteState(key: string): void;

  hasEventKey(eventKey: string): boolean;
  lastSentAtForType(type: NotificationType): number | null;
  countSentSince(sinceMs: number): number;
  recordSent(eventKey: string, type: NotificationType, now: number, title?: string | null, body?: string | null): void;
  purgeOldLogs(beforeMs: number): void;
}

interface SubRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: number;
  last_used_at: number | null;
  locale: string | null;
}

const SUB_COLUMNS = 'id, endpoint, p256dh, auth, user_agent, created_at, last_used_at, locale';

function mapSub(row: SubRow): StoredPushSubscription {
  return {
    id: row.id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    userAgent: row.user_agent,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    locale: row.locale ?? null,
  };
}

export class SqlitePushStore implements PushStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  listSubscriptions(): StoredPushSubscription[] {
    const rows = this.#db
      .prepare(`SELECT ${SUB_COLUMNS} FROM push_subscriptions ORDER BY created_at ASC`)
      .all() as unknown as SubRow[];
    return rows.map(mapSub);
  }

  countSubscriptions(): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get() as { n: number };
    return row.n;
  }

  upsertSubscription(input: {
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
    now: number;
    locale?: string | null;
  }): StoredPushSubscription {
    const locale = input.locale ?? null;
    const existing = this.#db.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').get(input.endpoint) as
      | { id: string }
      | undefined;
    if (existing) {
      this.#db
        .prepare(
          'UPDATE push_subscriptions SET p256dh = ?, auth = ?, user_agent = ?, last_used_at = ?, locale = ? WHERE id = ?',
        )
        .run(input.p256dh, input.auth, input.userAgent, input.now, locale, existing.id);
      const row = this.#db
        .prepare(`SELECT ${SUB_COLUMNS} FROM push_subscriptions WHERE id = ?`)
        .get(existing.id) as unknown as SubRow;
      return mapSub(row);
    }
    const id = randomBytes(16).toString('hex');
    this.#db
      .prepare(
        'INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, user_agent, created_at, last_used_at, locale) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, input.endpoint, input.p256dh, input.auth, input.userAgent, input.now, null, locale);
    return {
      id,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      userAgent: input.userAgent,
      createdAt: input.now,
      lastUsedAt: null,
      locale,
    };
  }

  deleteSubscriptionByEndpoint(endpoint: string): boolean {
    const result = this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
    return Number(result.changes) > 0;
  }

  deleteSubscriptionById(id: string): boolean {
    const result = this.#db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  touchSubscription(id: string, now: number): void {
    this.#db.prepare('UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?').run(now, id);
  }

  getState(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM notification_state WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  setState(key: string, value: string, now: number): void {
    this.#db
      .prepare(
        'INSERT INTO notification_state (key, value, updated_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      )
      .run(key, value, now);
  }

  deleteState(key: string): void {
    this.#db.prepare('DELETE FROM notification_state WHERE key = ?').run(key);
  }

  hasEventKey(eventKey: string): boolean {
    const row = this.#db.prepare('SELECT 1 AS ok FROM notification_log WHERE event_key = ?').get(eventKey) as
      | { ok: number }
      | undefined;
    return Boolean(row);
  }

  lastSentAtForType(type: NotificationType): number | null {
    const row = this.#db.prepare('SELECT MAX(sent_at) AS ts FROM notification_log WHERE type = ?').get(type) as
      | { ts: number | null }
      | undefined;
    return row?.ts ?? null;
  }

  countSentSince(sinceMs: number): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS n FROM notification_log WHERE sent_at >= ?').get(sinceMs) as {
      n: number;
    };
    return row.n;
  }

  recordSent(eventKey: string, type: NotificationType, now: number, title?: string | null, body?: string | null): void {
    this.#db
      .prepare('INSERT OR IGNORE INTO notification_log (event_key, type, sent_at, title, body) VALUES (?, ?, ?, ?, ?)')
      .run(eventKey, type, now, title ?? null, body ?? null);
  }

  purgeOldLogs(beforeMs: number): void {
    this.#db.prepare('DELETE FROM notification_log WHERE sent_at < ?').run(beforeMs);
  }
}
