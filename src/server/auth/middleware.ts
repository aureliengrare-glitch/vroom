import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../http/env.ts';
import { type SessionManager, sessionCookieAttributes } from './sessions.ts';

export interface SessionCookieConfig {
  name: string;
  secure: boolean;
  ttlDays: number;
}

export function setSessionCookie(c: Context<AppEnv>, cookie: SessionCookieConfig, value: string): void {
  const attrs = sessionCookieAttributes(cookie.secure, cookie.ttlDays);
  setCookie(c, cookie.name, value, {
    httpOnly: attrs.httpOnly,
    secure: attrs.secure,
    sameSite: attrs.sameSite,
    path: attrs.path,
    maxAge: attrs.maxAge,
  });
}

export function clearSessionCookie(c: Context<AppEnv>, cookie: SessionCookieConfig): void {
  setCookie(c, cookie.name, '', {
    httpOnly: true,
    secure: cookie.secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: 0,
  });
}

/**
 * Reads the session cookie, resolves it, sets c.var.session, re-issues the cookie when
 * the session was renewed. Responds 401 {error:"unauthenticated"} otherwise (Cache-Control:
 * no-store comes from the app-level wrapper). Mounted on /api/*.
 */
export function requireSession(sessions: SessionManager, cookie: SessionCookieConfig): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const raw = getCookie(c, cookie.name);
    const resolved = sessions.resolve(raw);
    if (!resolved) {
      return c.json({ error: 'unauthenticated' }, 401);
    }

    c.set('session', resolved.record);
    if (resolved.renewed && raw) {
      setSessionCookie(c, cookie, raw);
    }

    await next();
  };
}
