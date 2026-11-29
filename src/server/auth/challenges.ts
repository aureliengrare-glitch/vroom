import { randomSecret } from './crypto.ts';

/**
 * Short-lived WebAuthn challenges, in memory (single process; a restart just means
 * the user retries). Keyed by a random flow id carried in a separate HttpOnly cookie
 * ("__Host-tflow" / "tflow" in dev, Max-Age 120) so concurrent tabs don't collide.
 * The TTL only needs to exceed the 60 s ceremony timeout advertised to the browser
 * (webauthn.ts); everything beyond that margin just keeps a flow id usable for longer.
 */
export type ChallengeKind = 'registration' | 'authentication';

export interface PendingChallenge {
  kind: ChallengeKind;
  challenge: string;
  /** Registration only: sha256(setupCookie) for first passkey (null for add-passkey). */
  setupSecretHash: string | null;
  expiresAt: number;
}

export const CHALLENGE_TTL_MS = 120 * 1000;
export const FLOW_COOKIE_SECURE = '__Host-tflow';
export const FLOW_COOKIE_DEV = 'tflow';

export interface ChallengeStore {
  /** Returns the new flow id. */
  put(challenge: Omit<PendingChallenge, 'expiresAt'>): string;
  /** Single use: removes the entry. Null when absent, expired or of another kind. */
  take(flowId: string | undefined, kind: ChallengeKind): PendingChallenge | null;
}

export class MemoryChallengeStore implements ChallengeStore {
  readonly #now: () => number;
  readonly #entries = new Map<string, PendingChallenge>();
  #lastSweep = 0;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  put(challenge: Omit<PendingChallenge, 'expiresAt'>): string {
    const now = this.#now();
    this.#sweep(now);
    const flowId = randomSecret(32);
    this.#entries.set(flowId, {
      ...challenge,
      expiresAt: now + CHALLENGE_TTL_MS,
    });
    return flowId;
  }

  take(flowId: string | undefined, kind: ChallengeKind): PendingChallenge | null {
    if (!flowId) return null;
    const entry = this.#entries.get(flowId);
    if (!entry) return null;
    this.#entries.delete(flowId);
    if (entry.expiresAt <= this.#now()) return null;
    if (entry.kind !== kind) return null;
    return entry;
  }

  #sweep(now: number): void {
    if (this.#entries.size < 64 && now - this.#lastSweep < CHALLENGE_TTL_MS) return;
    for (const [k, v] of this.#entries) {
      if (v.expiresAt <= now) this.#entries.delete(k);
    }
    this.#lastSweep = now;
  }
}
