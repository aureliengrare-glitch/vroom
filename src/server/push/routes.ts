import { Hono } from 'hono';
import { isLocaleId, type LanguagePref, resolvePushLocale } from '../../shared/i18n/locales.ts';
import { t } from '../../shared/i18n/runtime.ts';
import type { PushPayload, PushStatusResponse, PushTestResponse } from '../../shared/notifications.ts';
import { readJsonBody } from '../http/body.ts';
import type { AppEnv } from '../http/env.ts';
import { sanitizeUserAgentLabel } from '../http/user-agent.ts';
import type { Logger } from '../logger.ts';
import type { PushStore } from './store.ts';
import {
  type StoredPushSubscription,
  validatePushEndpoint,
  validateSubscriptionKeys,
  type WebPushSender,
} from './webpush.ts';

export interface PushRoutesDeps {
  publicKey: string | null;
  store: PushStore;
  sender: WebPushSender | null;
  logger: Logger;
  now: () => number;
  /** Used to honour a fixed language setting on test (and future) deliveries. */
  languagePref?: () => LanguagePref;
}

function isRecord(body: unknown): body is Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body);
}

export type PushPayloadOrFactory = PushPayload | ((sub: StoredPushSubscription) => PushPayload);

export interface PushDeliveryResult {
  sent: number;
  failed: number;
  removed: number;
  /** Rendered title and body of the first successfully delivered payload, if any. */
  firstSent: { title: string; body: string } | null;
}

/** Deliver a payload to the given subscriptions, deleting any that return 404/410. */
export async function deliverPushToSubscriptions(
  subs: readonly StoredPushSubscription[],
  payload: PushPayloadOrFactory,
  deps: { sender: WebPushSender; store: PushStore; logger: Logger; now: () => number },
  options?: { urgency?: 'very-low' | 'low' | 'normal' | 'high'; ttlSeconds?: number; topic?: string },
): Promise<PushDeliveryResult> {
  let sent = 0;
  let failed = 0;
  let removed = 0;
  let firstSent: { title: string; body: string } | null = null;
  const current = deps.now();

  for (const sub of subs) {
    try {
      const body = typeof payload === 'function' ? payload(sub) : payload;
      const res = await deps.sender.send(sub, body, {
        ...options,
        now: deps.now,
      });
      if (res.ok) {
        sent += 1;
        if (firstSent === null) {
          firstSent = { title: body.title, body: body.body };
        }
        deps.store.touchSubscription(sub.id, current);
      } else if (res.gone) {
        deps.store.deleteSubscriptionById(sub.id);
        removed += 1;
        deps.logger.info('removed expired push subscription', { id: sub.id, status: res.status });
      } else {
        failed += 1;
        deps.logger.warn('push delivery failed', { id: sub.id, status: res.status });
      }
    } catch (err) {
      failed += 1;
      deps.logger.warn('push delivery error', {
        id: sub.id,
        err: err instanceof Error ? err.message : 'unknown',
      });
    }
  }
  return { sent, failed, removed, firstSent };
}

/**
 * Push notification subscription & test routes, mounted under /api (behind requireSession,
 * noStore, rate limit, and CSRF guard for POST/DELETE).
 */
export function pushRoutes(deps: PushRoutesDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/push/subscription', (c) => {
    const subs = deps.store.listSubscriptions();
    const body: PushStatusResponse = {
      configured: deps.publicKey !== null && deps.sender !== null,
      publicKey: deps.publicKey,
      subscriptions: subs.map((s) => ({
        id: s.id,
        endpoint: s.endpoint,
        userAgent: s.userAgent,
        createdAt: s.createdAt,
        lastUsedAt: s.lastUsedAt,
      })),
    };
    return c.json(body);
  });

  app.post('/push/subscription', async (c) => {
    if (!deps.publicKey || !deps.sender) {
      return c.json({ error: 'push_not_configured' }, 503);
    }
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    if (!isRecord(body.body)) {
      return c.json({ error: 'bad_request', reason: 'body must be a JSON object' }, 400);
    }
    const { endpoint, keys } = body.body;
    const ep = validatePushEndpoint(typeof endpoint === 'string' ? endpoint : '');
    if (!ep.ok) return c.json({ error: 'bad_request', reason: ep.reason }, 400);
    if (!isRecord(keys)) {
      return c.json({ error: 'bad_request', reason: 'keys must be an object' }, 400);
    }
    const validKeys = validateSubscriptionKeys(keys.p256dh, keys.auth);
    if (!validKeys.ok) return c.json({ error: 'bad_request', reason: validKeys.reason }, 400);

    const rawLocale = body.body.locale;
    const locale = typeof rawLocale === 'string' && isLocaleId(rawLocale) ? rawLocale : null;
    const saved = deps.store.upsertSubscription({
      endpoint: ep.url.toString(),
      p256dh: validKeys.p256dh,
      auth: validKeys.auth,
      userAgent: sanitizeUserAgentLabel(c.req.header('user-agent')),
      now: deps.now(),
      locale,
    });
    return c.json({ ok: true, id: saved.id, count: deps.store.countSubscriptions() });
  });

  app.delete('/push/subscription', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    if (!isRecord(body.body)) {
      return c.json({ error: 'bad_request', reason: 'body must be a JSON object' }, 400);
    }
    const { endpoint, id } = body.body;
    let deleted = false;
    if (typeof endpoint === 'string' && endpoint.trim() !== '') {
      deleted = deps.store.deleteSubscriptionByEndpoint(endpoint.trim());
    } else if (typeof id === 'string' && id.trim() !== '') {
      deleted = deps.store.deleteSubscriptionById(id.trim());
    } else {
      return c.json({ error: 'bad_request', reason: 'endpoint or id is required' }, 400);
    }
    return c.json({ ok: true, deleted, count: deps.store.countSubscriptions() });
  });

  app.post('/push/test', async (c) => {
    if (!deps.publicKey || !deps.sender) {
      return c.json({ error: 'push_not_configured' }, 503);
    }
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const targetEndpoint =
      isRecord(body.body) && typeof body.body.endpoint === 'string' && body.body.endpoint.trim() !== ''
        ? body.body.endpoint.trim()
        : null;

    const allSubs = deps.store.listSubscriptions();
    const subs = targetEndpoint ? allSubs.filter((s) => s.endpoint === targetEndpoint) : allSubs;
    if (subs.length === 0) {
      return c.json({ error: 'no_subscriptions' }, 400);
    }

    const pref = deps.languagePref?.() ?? 'auto';
    const result = await deliverPushToSubscriptions(
      subs,
      (sub) => {
        const locale = resolvePushLocale(pref, sub.locale);
        return {
          title: t('push.testTitle', undefined, locale),
          body: t('push.testBody', undefined, locale),
          url: '/settings#notifications',
          tag: 'vroom-test',
        };
      },
      { sender: deps.sender, store: deps.store, logger: deps.logger, now: deps.now },
      { urgency: 'normal', ttlSeconds: 300, topic: 'vroom-test' },
    );
    const response: PushTestResponse = {
      ok: result.sent > 0,
      sent: result.sent,
      failed: result.failed,
      removed: result.removed,
    };
    return c.json(response);
  });

  return app;
}
