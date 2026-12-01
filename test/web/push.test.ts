import { afterEach, describe, expect, it, vi } from 'vitest';
import { setActiveLocale } from '../../src/shared/i18n/runtime.ts';
import { refreshPushSubscriptionLocale } from '../../src/web/lib/push.ts';

function stubPushEnvironment(existingSub: PushSubscription | null) {
  const requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
  const subscribe = vi.fn(async () => {
    throw new Error('subscribe must not be called by refreshPushSubscriptionLocale');
  });
  const getSubscription = vi.fn(async () => existingSub);
  const getRegistration = vi.fn(async () => ({
    pushManager: { getSubscription, subscribe },
  }));

  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ ok: true, id: 'sub-1', count: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );

  const notificationStub = { permission: 'granted', requestPermission };
  vi.stubGlobal('Notification', notificationStub);
  vi.stubGlobal('window', { PushManager: {}, Notification: notificationStub });
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    serviceWorker: { getRegistration },
  });
  vi.stubGlobal('fetch', fetchMock);

  return { requestPermission, subscribe, getSubscription, fetchMock };
}

afterEach(() => {
  setActiveLocale('en');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('refreshPushSubscriptionLocale', () => {
  it('does nothing when no push subscription exists and never requests permission', async () => {
    const env = stubPushEnvironment(null);
    setActiveLocale('fr');

    const refreshed = await refreshPushSubscriptionLocale();

    expect(refreshed).toBe(false);
    expect(env.fetchMock).not.toHaveBeenCalled();
    expect(env.requestPermission).not.toHaveBeenCalled();
    expect(env.subscribe).not.toHaveBeenCalled();
  });

  it('upserts an existing subscription with the active locale without requesting permission', async () => {
    const fakeSub = {
      endpoint: 'https://web.push.apple.com/Qtest-sub-refresh',
      toJSON: () => ({
        endpoint: 'https://web.push.apple.com/Qtest-sub-refresh',
        keys: { p256dh: 'p256dh-key-value', auth: 'auth-key-value' },
      }),
    } as unknown as PushSubscription;
    const env = stubPushEnvironment(fakeSub);
    setActiveLocale('fr');

    const refreshed = await refreshPushSubscriptionLocale();

    expect(refreshed).toBe(true);
    expect(env.requestPermission).not.toHaveBeenCalled();
    expect(env.subscribe).not.toHaveBeenCalled();
    expect(env.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = env.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/push/subscription');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      endpoint: 'https://web.push.apple.com/Qtest-sub-refresh',
      keys: { p256dh: 'p256dh-key-value', auth: 'auth-key-value' },
      locale: 'fr',
    });
  });

  it('fails silently when the server request rejects', async () => {
    const fakeSub = {
      endpoint: 'https://web.push.apple.com/Qtest-sub-refresh',
      toJSON: () => ({
        endpoint: 'https://web.push.apple.com/Qtest-sub-refresh',
        keys: { p256dh: 'p256dh-key-value', auth: 'auth-key-value' },
      }),
    } as unknown as PushSubscription;
    const env = stubPushEnvironment(fakeSub);
    env.fetchMock.mockRejectedValueOnce(new Error('offline'));

    await expect(refreshPushSubscriptionLocale('es')).resolves.toBe(false);
    expect(env.requestPermission).not.toHaveBeenCalled();
  });
});
