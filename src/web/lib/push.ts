/**
 * Client-side Web Push subscription helpers (iOS 16.4+ Home Screen PWA & desktop/Android browsers).
 * Subscribing MUST be invoked from a direct user gesture (HapticButton click).
 */

import type { LocaleId } from '../../shared/i18n/locales.ts';
import { getActiveLocale, t } from '../../shared/i18n/runtime.ts';
import { apiDeletePushSubscription, apiSubscribePush } from '../api.ts';

export type PushSupportState = 'supported' | 'ios_not_installed' | 'unsupported';

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent ?? '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS 13+ reports Macintosh UA with touch points
  return /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  return typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
}

export function detectPushSupport(): PushSupportState {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'unsupported';
  const hasSw = 'serviceWorker' in navigator;
  const hasPush = 'PushManager' in window && 'Notification' in window;
  if (hasSw && hasPush) return 'supported';
  if (isIosDevice() && !isStandalonePwa()) return 'ios_not_installed';
  return 'unsupported';
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (detectPushSupport() !== 'supported') return null;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg?.pushManager) return null;
  return reg.pushManager.getSubscription();
}

export async function subscribeThisDevice(vapidPublicKey: string): Promise<PushSubscription> {
  if (detectPushSupport() !== 'supported') {
    throw new Error(t('settings.pushNotSupported'));
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(t('settings.pushPermissionDenied'));
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  }
  const json = sub.toJSON();
  const endpoint = sub.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) {
    throw new Error(t('settings.pushBadKeys'));
  }
  await apiSubscribePush({ endpoint, keys: { p256dh, auth }, locale: getActiveLocale() });
  return sub;
}

export async function unsubscribeThisDevice(): Promise<void> {
  const sub = await getCurrentPushSubscription();
  if (sub) {
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    await apiDeletePushSubscription({ endpoint });
  }
}

/**
 * Silently updates the server-side locale for an existing push subscription on this device.
 * Never requests notification permission and never creates a new subscription if none exists.
 */
export async function refreshPushSubscriptionLocale(locale: LocaleId = getActiveLocale()): Promise<boolean> {
  try {
    const sub = await getCurrentPushSubscription();
    if (!sub) return false;
    const json = sub.toJSON();
    const endpoint = sub.endpoint;
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;
    if (!endpoint || !p256dh || !auth) return false;
    await apiSubscribePush({ endpoint, keys: { p256dh, auth }, locale });
    return true;
  } catch {
    return false;
  }
}
