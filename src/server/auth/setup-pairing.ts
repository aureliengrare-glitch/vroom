import { randomBytes, randomInt } from 'node:crypto';
import type { SetupStatusResponse } from '../../shared/auth-api.ts';
import { sanitizeUserAgentLabel } from '../http/user-agent.ts';
import { hashSecret, randomSecret } from './crypto.ts';
import type { AuthStore } from './store.ts';
import type { ApproveSetupRequestResult, SetupRequestLimits } from './types.ts';

/** Unambiguous 31-character alphabet (no 0/O/1/I/L). 8 chars ≈ 39.6 bits. */
export const SETUP_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const SETUP_CODE_LENGTH = 8;

/** Pending pairing request expires after 10 minutes. */
export const SETUP_REQUEST_TTL_MS = 10 * 60_000;
/** Once approved via CLI, the browser has 5 minutes to finish Face ID registration. */
export const SETUP_APPROVAL_TTL_MS = 5 * 60_000;
/**
 * Active (unexpired) setup requests allowed per client IP, so one IP cannot fill every slot
 * and lock the owner out of first setup. Same-browser replacement is unaffected: the caller's
 * own row is deleted before counting.
 */
export const MAX_ACTIVE_SETUP_REQUESTS_PER_IP = 2;
/** Global backstop on active (unexpired) setup requests. */
export const MAX_ACTIVE_SETUP_REQUESTS = 5;
export const SETUP_REQUEST_LIMITS: SetupRequestLimits = {
  maxActive: MAX_ACTIVE_SETUP_REQUESTS,
  maxPerIp: MAX_ACTIVE_SETUP_REQUESTS_PER_IP,
};

/** Setup cookie lifetime: an approval at minute 9 must still be reachable by the cookie. */
export const SETUP_COOKIE_MAX_AGE_SEC = Math.floor((SETUP_REQUEST_TTL_MS + SETUP_APPROVAL_TTL_MS) / 1000);

export const SETUP_COOKIE_SECURE = '__Host-tsetup';
/** Browsers reject "__Host-" cookies without Secure, so plain-http localhost dev uses this name. */
export const SETUP_COOKIE_DEV = 'tsetup';

export function setupCookieName(secure: boolean): string {
  return secure ? SETUP_COOKIE_SECURE : SETUP_COOKIE_DEV;
}

const ALPHABET_SET = new Set(SETUP_CODE_ALPHABET);

/** Generates an 8-char code using crypto.randomInt, formatted as XXXX-XXXX. */
export function generateSetupCode(): { normalized: string; formatted: string } {
  let raw = '';
  for (let i = 0; i < SETUP_CODE_LENGTH; i++) {
    raw += SETUP_CODE_ALPHABET[randomInt(0, SETUP_CODE_ALPHABET.length)];
  }
  return {
    normalized: raw,
    formatted: `${raw.slice(0, 4)}-${raw.slice(4)}`,
  };
}

/**
 * Normalizes a human-entered code. ASCII only: any non-ASCII input is rejected outright,
 * because Unicode case folding can change the length ('ß' -> 'SS') and turn a 7-char input
 * into a valid 8-char code. Then strips whitespace/dashes and uppercases a-z.
 * Returns null if the result does not have the exact expected length and alphabet.
 */
export function normalizeSetupCode(input: string): string | null {
  if (typeof input !== 'string') return null;
  for (let i = 0; i < input.length; i++) {
    if (input.charCodeAt(i) > 0x7f) return null;
  }
  const cleaned = input.replace(/[\s-]+/g, '').replace(/[a-z]/g, (ch) => ch.toUpperCase());
  if (cleaned.length !== SETUP_CODE_LENGTH) return null;
  for (const ch of cleaned) {
    if (!ALPHABET_SET.has(ch)) return null;
  }
  return cleaned;
}

export type RequestSetupResult =
  | { status: 'ok'; code: string; expiresAt: number; secret: string }
  | { status: 'already_registered' }
  | { status: 'capacity_reached' };

export interface SetupPairingServiceDeps {
  store: AuthStore;
  now: () => number;
}

export interface SetupRequestInput {
  /** Client IP from the clientIp middleware. Only its SHA-256 is stored (per-IP cap grouping key). */
  clientIp: string;
  /** Raw User-Agent header; sanitized and truncated before storage (requester hint for the CLI). */
  userAgent: string | undefined;
  /** Existing setup cookie secret: the caller's previous request is replaced. */
  existingSecret?: string | undefined;
}

/**
 * Reverse-pairing service gating the FIRST passkey registration.
 * - Browser calls request(): server creates a short code + 256-bit pending secret cookie;
 *   stores only SHA-256 hashes of both.
 * - Owner reads the code to the operator; operator runs CLI approve(code) on the server.
 * - Browser polls status(cookie) until 'approved', then runs WebAuthn registration which
 *   atomically verifies the approved cookie, inserts the passkey, and wipes all pending requests.
 */
export class SetupPairingService {
  readonly #deps: SetupPairingServiceDeps;

  constructor(deps: SetupPairingServiceDeps) {
    this.#deps = deps;
  }

  request(input: SetupRequestInput): RequestSetupResult {
    const { store, now } = this.#deps;
    const createdAt = now();
    const expiresAt = createdAt + SETUP_REQUEST_TTL_MS;
    const { normalized, formatted } = generateSetupCode();
    const secret = randomSecret(32);
    const id = randomBytes(8).toString('hex');
    const replaceSecretHash = input.existingSecret ? hashSecret(input.existingSecret) : null;

    const result = store.createSetupRequest(
      {
        id,
        codeHash: hashSecret(normalized),
        secretHash: hashSecret(secret),
        ipHash: hashSecret(input.clientIp),
        userAgent: sanitizeUserAgentLabel(input.userAgent),
        createdAt,
        expiresAt,
        approvedAt: null,
      },
      replaceSecretHash,
      SETUP_REQUEST_LIMITS,
      createdAt,
    );

    if (result === 'already_registered') return { status: 'already_registered' };
    if (result === 'capacity_reached') return { status: 'capacity_reached' };
    return { status: 'ok', code: formatted, expiresAt, secret };
  }

  /** Status for the browser holding `secret`. Unknown/missing/expired all return 'expired'. */
  status(secret: string | undefined): SetupStatusResponse {
    if (!secret) return { state: 'expired' };
    const record = this.#deps.store.getSetupRequestBySecretHash(hashSecret(secret));
    const current = this.#deps.now();
    if (!record || record.expiresAt <= current) return { state: 'expired' };
    if (record.approvedAt !== null) {
      return { state: 'approved', expiresAt: record.expiresAt };
    }
    return { state: 'pending', expiresAt: record.expiresAt };
  }

  /** Returns the secretHash when the browser's setup cookie is approved and unexpired, else null. */
  checkApproved(secret: string | undefined): string | null {
    if (!secret) return null;
    const secretHash = hashSecret(secret);
    const record = this.#deps.store.getSetupRequestBySecretHash(secretHash);
    if (!record || record.approvedAt === null || record.expiresAt <= this.#deps.now()) {
      return null;
    }
    return record.secretHash;
  }

  /** Server-side CLI approval: normalizes code, constant-time matches hash, extends expiry by 5 min. */
  approve(rawCode: string): ApproveSetupRequestResult {
    const { store, now } = this.#deps;
    if (store.countPasskeys() > 0) {
      return { status: 'already_registered' };
    }
    const normalized = normalizeSetupCode(rawCode);
    if (!normalized) {
      return { status: 'not_found' };
    }
    const current = now();
    return store.approveSetupRequest(hashSecret(normalized), current, current + SETUP_APPROVAL_TTL_MS);
  }
}
