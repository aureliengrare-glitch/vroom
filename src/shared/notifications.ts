/**
 * Shared contracts for Web Push notifications (VAPID, subscriptions, preferences, and API routes).
 */

export const NOTIFICATION_TYPES = [
  'car_unlocked',
  'not_plugged_in',
  'charge_finished',
  'tire_low',
  'windows_rain',
  'low_battery',
  'sentry',
  'vehicle_alert',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface NotificationPrefs {
  /** Per-type enable switches. */
  types: Record<NotificationType, boolean>;
  /** Car unlocked while parked threshold (minutes, default 10). */
  unlockedAfterMinutes: number;
  /** Local HH:MM evening reminder time when unplugged at home (default "21:00"). */
  notPluggedInTime: string;
  /** Only remind when SoC is below this %; null means always remind when unplugged at home. */
  notPluggedInBelowSoc: number | null;
  /** Low battery alert threshold (%, default 20). */
  lowBatteryPercent: number;
  /** Minimum Open-Meteo rain probability % for the next 1-2 h when a window is open (default 50). */
  rainProbabilityPercent: number;
  /** Quiet hours window in server TIME_ZONE. */
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  /** Critical alert overrides during quiet hours (default: bypass only for Sentry Panic). */
  bypassQuietSentryPanic: boolean;
  bypassQuietCarUnlocked: boolean;
}

export type NotificationPrefsPatch = Partial<Omit<NotificationPrefs, 'types'>> & {
  types?: Partial<Record<NotificationType, boolean>>;
};

export const TIME_HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  types: {
    car_unlocked: true,
    not_plugged_in: true,
    charge_finished: true,
    tire_low: true,
    windows_rain: true,
    low_battery: true,
    sentry: true,
    vehicle_alert: true,
  },
  unlockedAfterMinutes: 10,
  notPluggedInTime: '21:00',
  notPluggedInBelowSoc: 70,
  lowBatteryPercent: 20,
  rainProbabilityPercent: 50,
  quietHoursEnabled: true,
  quietHoursStart: '22:00',
  quietHoursEnd: '07:00',
  bypassQuietSentryPanic: true,
  bypassQuietCarUnlocked: false,
};

export interface PushSubscriptionSummary {
  id: string;
  endpoint: string;
  userAgent: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface PushStatusResponse {
  /** False when VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT are unset on the server. */
  configured: boolean;
  /** Base64url uncompressed P-256 VAPID applicationServerKey (never the private key). */
  publicKey: string | null;
  subscriptions: PushSubscriptionSummary[];
}

export interface PushSubscribeRequest {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  /** BCP 47 primary subtag (en, fr, …) used when settings.language is auto. */
  locale?: string;
}

export interface PushDeleteRequest {
  endpoint?: string;
  id?: string;
}

export interface PushTestResponse {
  ok: boolean;
  sent: number;
  failed: number;
  removed: number;
}

export interface PushPayload {
  title: string;
  body: string;
  /** Same-origin deep link opened when the user taps the notification (e.g. "/sentry?event=42"). */
  url: string;
  /** Notification tag for OS-level replacement/grouping. */
  tag: string;
}

export const PUSH_ROUTES = {
  subscription: '/api/push/subscription', // GET, POST, DELETE
  test: '/api/push/test', // POST (rate-limited)
} as const;
