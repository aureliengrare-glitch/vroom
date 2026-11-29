import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './env.ts';

export interface RateLimitOptions {
  /** Bucket name, e.g. "auth". */
  name: string;
  windowMs: number;
  max: number;
  now?: () => number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimitVerdict {
  allowed: boolean;
  /** Seconds until the window resets; only set when not allowed. */
  retryAfterSec?: number;
}

/**
 * Fixed-window counters per key. Expired buckets are only reused lazily (a hit on an expired
 * bucket starts a fresh window), so this class also sweeps them on a time basis, every
 * windowMs whatever the number of buckets, which bounds the map to roughly one window of
 * distinct keys instead of growing with the number of source IPs.
 */
export class RateLimitBuckets {
  readonly #windowMs: number;
  readonly #max: number;
  readonly #now: () => number;
  readonly #buckets = new Map<string, Bucket>();
  #lastSweep: number;

  constructor(options: { windowMs: number; max: number; now: () => number }) {
    this.#windowMs = options.windowMs;
    this.#max = options.max;
    this.#now = options.now;
    this.#lastSweep = this.#now();
  }

  get size(): number {
    return this.#buckets.size;
  }

  hit(key: string): RateLimitVerdict {
    const now = this.#now();
    this.#sweep(now);

    const bucket = this.#buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.#buckets.set(key, { count: 1, resetAt: now + this.#windowMs });
      return { allowed: true };
    }
    if (bucket.count >= this.#max) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
    }
    bucket.count += 1;
    return { allowed: true };
  }

  #sweep(now: number): void {
    if (now - this.#lastSweep < this.#windowMs) return;
    for (const [key, bucket] of this.#buckets) {
      if (bucket.resetAt <= now) this.#buckets.delete(key);
    }
    this.#lastSweep = now;
  }
}

/**
 * Fixed-window, in-memory limiter keyed by c.var.clientIp (+ name). On excess: 429 with
 * Retry-After. Applied to /auth/* (suggested: 20 requests / 5 min / IP) and globally
 * to /api/* at a looser rate (e.g. 300 / min) to protect the upstream.
 */
export function rateLimit(options: RateLimitOptions): MiddlewareHandler<AppEnv> {
  const { name } = options;
  const buckets = new RateLimitBuckets({
    windowMs: options.windowMs,
    max: options.max,
    now: options.now ?? (() => Date.now()),
  });

  return async (c, next) => {
    const verdict = buckets.hit(`${name}:${c.get('clientIp') ?? 'unknown'}`);
    if (!verdict.allowed) {
      c.header('Retry-After', String(verdict.retryAfterSec));
      return c.json({ error: 'rate_limited' }, 429);
    }
    await next();
  };
}
