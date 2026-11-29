import type { MiddlewareHandler } from 'hono';
import type { Logger } from '../logger.ts';
import type { AppEnv } from './env.ts';

/**
 * Logs each completed HTTP request (method, path without query string, status, ms, clientIp).
 * Never logs cookies, tokens, Authorization headers, or query parameters.
 */
export function requestLogger(logger: Logger): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const start = performance.now();
    await next();
    const ms = Math.round(performance.now() - start);
    logger.info('http', {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms,
      clientIp: c.get('clientIp') ?? 'unknown',
    });
  };
}
