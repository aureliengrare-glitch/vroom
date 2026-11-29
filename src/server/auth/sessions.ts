import { hashSecret, randomSecret } from './crypto.ts';
import type { AuthStore } from './store.ts';
import type { SessionRecord } from './types.ts';

export const SECURE_COOKIE_NAME = '__Host-tsid';
/** Browsers reject "__Host-" cookies without Secure, so plain-http localhost dev uses this name. */
export const DEV_COOKIE_NAME = 'tsid';

export function sessionCookieName(secure: boolean): string {
  return secure ? SECURE_COOKIE_NAME : DEV_COOKIE_NAME;
}

export interface CookieAttributes {
  httpOnly: true;
  secure: boolean;
  sameSite: 'Lax';
  path: '/';
  /** Seconds. */
  maxAge: number;
}

export function sessionCookieAttributes(secure: boolean, ttlDays: number): CookieAttributes {
  return { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: ttlDays * 24 * 60 * 60 };
}

export interface SessionManagerDeps {
  store: AuthStore;
  ttlDays: number;
  renewAfterHours: number;
  now: () => number;
}

export interface CreatedSession {
  /** Raw session id for the cookie value. Never persisted, never logged. */
  cookieValue: string;
  record: SessionRecord;
}

export interface ResolvedSession {
  record: SessionRecord;
  /** True when expiry was just extended: the caller must re-send Set-Cookie with a fresh Max-Age. */
  renewed: boolean;
}

const MAX_UA_LENGTH = 256;

/**
 * Server-side sessions. Cookie holds a random 256-bit id; the store holds sha256(id).
 * Sliding renewal: on a valid request where now - renewedAt > renewAfterHours,
 * set expiresAt = now + ttl and re-issue the cookie.
 */
export class SessionManager {
  readonly #deps: SessionManagerDeps;

  constructor(deps: SessionManagerDeps) {
    this.#deps = deps;
  }

  create(credentialId: string, userAgent: string | null): CreatedSession {
    const { store, ttlDays, now } = this.#deps;
    const cookieValue = randomSecret(32);
    const idHash = hashSecret(cookieValue);
    const createdAt = now();
    const expiresAt = createdAt + ttlDays * 86_400_000;
    const record: SessionRecord = {
      idHash,
      credentialId,
      createdAt,
      renewedAt: createdAt,
      expiresAt,
      userAgent: userAgent ? userAgent.slice(0, MAX_UA_LENGTH) : null,
    };
    store.createSession(record);
    return { cookieValue, record };
  }

  /** Null when missing, unknown or expired (expired rows are deleted). */
  resolve(cookieValue: string | undefined): ResolvedSession | null {
    if (!cookieValue) return null;
    const { store, ttlDays, renewAfterHours, now } = this.#deps;
    const idHash = hashSecret(cookieValue);
    const record = store.getSession(idHash);
    if (!record) return null;

    const current = now();
    if (record.expiresAt <= current) {
      store.deleteSession(idHash);
      return null;
    }

    const renewThresholdMs = renewAfterHours * 3_600_000;
    if (current - record.renewedAt > renewThresholdMs) {
      const nextExpiresAt = current + ttlDays * 86_400_000;
      store.renewSession(idHash, current, nextExpiresAt);
      return {
        record: { ...record, renewedAt: current, expiresAt: nextExpiresAt },
        renewed: true,
      };
    }

    return { record, renewed: false };
  }

  destroy(cookieValue: string | undefined): void {
    if (!cookieValue) return;
    this.#deps.store.deleteSession(hashSecret(cookieValue));
  }
}
