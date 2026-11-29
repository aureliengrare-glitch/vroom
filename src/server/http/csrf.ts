import type { MiddlewareHandler } from 'hono';
import { MAX_JSON_BODY_BYTES, payloadTooLarge } from './body.ts';
import type { AppEnv } from './env.ts';

/**
 * CSRF guard for every state-changing endpoint (/auth/* POST, /api/settings POST,
 * /api/charge-costs POST, /api/push/* POST/DELETE):
 * - method must be in allowedMethods (default POST; others: 405),
 * - Content-Type must be application/json (blocks HTML form posts; 415),
 * - Origin header must be present and equal config.origin exactly (403);
 *   Sec-Fetch-Site, when present, must be "same-origin",
 * - declared Content-Length over MAX_JSON_BODY_BYTES -> 413 before the body is read
 *   (readJsonBody enforces the same cap on the actual bytes, chunked or not).
 * SameSite=Lax on the session cookie is a second layer, not the primary defense.
 */
export function requireJsonMutationFromOrigin(
  origin: string,
  allowedMethods: readonly string[] = ['POST'],
): MiddlewareHandler<AppEnv> {
  const allowed = new Set(allowedMethods.map((m) => m.toUpperCase()));
  return async (c, next) => {
    if (!allowed.has(c.req.method.toUpperCase())) {
      return c.json({ error: 'bad_request' }, 405);
    }

    const contentType = c.req.header('content-type') ?? '';
    const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    if (mediaType !== 'application/json') {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }

    const reqOrigin = c.req.header('origin');
    if (!reqOrigin || reqOrigin !== origin) {
      return c.json({ error: 'bad_origin' }, 403);
    }

    const fetchSite = c.req.header('sec-fetch-site');
    if (fetchSite !== undefined && fetchSite !== 'same-origin') {
      return c.json({ error: 'bad_origin' }, 403);
    }

    if (Number(c.req.header('content-length')) > MAX_JSON_BODY_BYTES) {
      return payloadTooLarge(c);
    }

    await next();
  };
}

export function requireJsonPostFromOrigin(origin: string): MiddlewareHandler<AppEnv> {
  return requireJsonMutationFromOrigin(origin, ['POST']);
}
