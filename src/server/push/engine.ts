import { alertLabel } from '../../shared/alerts.ts';
import { isAtHome } from '../../shared/charging.ts';
import {
  type NotificationPrefs,
  type NotificationType,
  type PushPayload,
  TIME_HHMM_PATTERN,
} from '../../shared/notifications.ts';
import { type Corner, type LiveStatus, parseLatest } from '../../shared/signals.ts';
import type { AlertsResponse, LatestResponse, SentryResponse } from '../../shared/upstream-types.ts';
import type { Logger } from '../logger.ts';
import type { UpstreamClient } from '../proxy/upstream.ts';
import type { SettingsStore } from '../settings/store.ts';
import { type PushI18n, payloadForSubscription } from './localize.ts';
import { deliverPushToSubscriptions } from './routes.ts';
import type { PushStore } from './store.ts';
import type { WeatherClient } from './weather.ts';
import type { PushUrgency, WebPushSender } from './webpush.ts';

/** Per-type cooldowns (milliseconds). */
export const TYPE_COOLDOWN_MS: Record<NotificationType, number> = {
  car_unlocked: 30 * 60_000,
  not_plugged_in: 18 * 3_600_000,
  charge_finished: 10 * 60_000,
  tire_low: 12 * 3_600_000,
  windows_rain: 60 * 60_000,
  low_battery: 6 * 3_600_000,
  sentry: 10 * 60_000,
  vehicle_alert: 15 * 60_000,
};

/** Sentry Panic has a shorter cooldown and is never blocked by a recent Aware alert. */
const SENTRY_PANIC_COOLDOWN_MS = 60_000;
export const GLOBAL_HOURLY_CAP = 12;
const LOG_RETENTION_MS = 14 * 86_400_000;
const EVENING_WINDOW_MINUTES = 120;

const CORNER_LABELS: Record<Corner, string> = {
  fl: 'Front left',
  fr: 'Front right',
  rl: 'Rear left',
  rr: 'Rear right',
};

const WINDOW_LABELS: Record<'fd' | 'fp' | 'rd' | 'rp', string> = {
  fd: 'front left',
  fp: 'front right',
  rd: 'rear left',
  rp: 'rear right',
};

export interface NotificationCandidate {
  type: NotificationType;
  eventKey: string;
  payload: PushPayload;
  /** Structured copy used to localize at delivery; English `payload` stays for tests. */
  i18n?: PushI18n;
  urgency: PushUrgency;
  /** True for Sentry Panic (can bypass quiet hours independently of Aware). */
  isSentryPanic?: boolean;
}

export function parseHHMM(hhmm: string): number | null {
  const m = TIME_HHMM_PATTERN.exec(hhmm);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Local calendar date key (YYYY-MM-DD) and minutes since midnight in `timeZone`. */
export function localClockParts(epochMs: number, timeZone: string): { dateKey: string; minutesOfDay: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(epochMs));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '0';
  const year = get('year');
  const month = get('month').padStart(2, '0');
  const day = get('day').padStart(2, '0');
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return {
    dateKey: `${year}-${month}-${day}`,
    minutesOfDay: hour * 60 + minute,
  };
}

/** True when `minutesOfDay` falls inside the configured quiet hours window. */
export function isInQuietHours(minutesOfDay: number, prefs: NotificationPrefs): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const start = parseHHMM(prefs.quietHoursStart);
  const end = parseHHMM(prefs.quietHoursEnd);
  if (start === null || end === null || start === end) return false;
  if (start < end) {
    return minutesOfDay >= start && minutesOfDay < end;
  }
  // Overnight window (e.g. 22:00 -> 07:00)
  return minutesOfDay >= start || minutesOfDay < end;
}

function isParked(status: LiveStatus): boolean {
  const gear = status.gear?.value ?? null;
  const speed = status.speedKmh?.value ?? 0;
  if (gear && gear !== 'P') return false;
  if (speed > 1) return false;
  return true;
}

function isUnplugged(status: LiveStatus): boolean {
  if (status.isCharging) return false;
  const detailed = status.detailedChargeState?.value?.toLowerCase() ?? '';
  const raw = status.chargeState?.value?.toLowerCase() ?? '';
  return detailed === 'disconnected' || raw.includes('disconnected');
}

function openWindows(status: LiveStatus): ('fd' | 'fp' | 'rd' | 'rp')[] {
  const out: ('fd' | 'fp' | 'rd' | 'rp')[] = [];
  for (const key of ['fd', 'fp', 'rd', 'rp'] as const) {
    const st = status.security.windows[key]?.value;
    if (st === 'Opened' || st === 'PartiallyOpen') out.push(key);
  }
  return out;
}

function lowTireCorners(status: LiveStatus, thresholdBar: number): { corners: Corner[]; hard: boolean } {
  const affected = new Set<Corner>();
  let hard = false;
  for (const c of ['fl', 'fr', 'rl', 'rr'] as const) {
    const p = status.tires.pressures[c]?.value;
    if (typeof p === 'number' && p < thresholdBar) affected.add(c);
    if (status.tires.softWarnings?.value[c]) affected.add(c);
    if (status.tires.hardWarnings?.value[c]) {
      affected.add(c);
      hard = true;
    }
  }
  return { corners: [...affected], hard };
}

function allTiresRecovered(status: LiveStatus, thresholdBar: number): boolean {
  const hysteresis = thresholdBar + 0.05;
  for (const c of ['fl', 'fr', 'rl', 'rr'] as const) {
    const p = status.tires.pressures[c]?.value;
    if (typeof p === 'number' && p < hysteresis) return false;
    if (status.tires.softWarnings?.value[c]) return false;
    if (status.tires.hardWarnings?.value[c]) return false;
  }
  return true;
}

export interface NotificationEngineDeps {
  upstream: UpstreamClient;
  settings: SettingsStore;
  pushStore: PushStore;
  sender: WebPushSender;
  weather: WeatherClient;
  logger: Logger;
  timeZone: string;
  pollIntervalMs: number;
  now?: () => number;
}

/**
 * Local-only notification rule engine. Polls the local ingestor HTTP API on a timer (NEVER
 * calls Tesla, NEVER wakes the car), diffs vehicle state, and delivers Web Push notifications
 * with quiet hours, dedupe, per-type cooldowns, and a global hourly cap.
 */
export class NotificationEngine {
  readonly #deps: NotificationEngineDeps;
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running = false;

  constructor(deps: NotificationEngineDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      void this.pollOnce().catch((err) => {
        this.#deps.logger.warn('notification engine poll failed', {
          err: err instanceof Error ? err.message : 'unknown',
        });
      });
    }, this.#deps.pollIntervalMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async #fetchJson<T>(endpoint: 'latest' | 'alerts' | 'sentry', limit?: number): Promise<T | null> {
    try {
      const res = await this.#deps.upstream.get(endpoint, limit ? { limit } : {});
      if (res.status < 200 || res.status >= 300) return null;
      return JSON.parse(res.body) as T;
    } catch {
      return null;
    }
  }

  /** Run one poll + evaluation cycle. Returns the number of notifications sent. */
  async pollOnce(): Promise<number> {
    if (this.#running) return 0;
    const subs = this.#deps.pushStore.listSubscriptions();
    if (subs.length === 0) return 0;

    this.#running = true;
    try {
      const now = this.#now();
      const [latestRes, alertsRes, sentryRes] = await Promise.all([
        this.#fetchJson<LatestResponse>('latest'),
        this.#fetchJson<AlertsResponse>('alerts', 50),
        this.#fetchJson<SentryResponse>('sentry', 20),
      ]);
      if (!latestRes) return 0;

      const status = parseLatest(latestRes.vin, latestRes.latest);
      const settings = this.#deps.settings.get();
      const prefs = settings.notifications;
      const store = this.#deps.pushStore;
      const clock = localClockParts(now, this.#deps.timeZone);
      const parked = isParked(status);
      const candidates: NotificationCandidate[] = [];

      // 1. Car unlocked while parked > N min
      if (parked && status.locked?.value === false) {
        let sinceMs = Number(store.getState('unlocked_since'));
        if (!Number.isFinite(sinceMs) || sinceMs <= 0) {
          sinceMs = now;
          store.setState('unlocked_since', String(sinceMs), now);
        }
        if (now - sinceMs >= prefs.unlockedAfterMinutes * 60_000) {
          const mins = Math.max(prefs.unlockedAfterMinutes, Math.round((now - sinceMs) / 60_000));
          candidates.push({
            type: 'car_unlocked',
            eventKey: `car_unlocked:${sinceMs}`,
            urgency: 'high',
            payload: {
              title: 'Car left unlocked',
              body: `Unlocked and parked for ${mins} min.`,
              url: '/?sheet=security',
              tag: 'vroom-car-unlocked',
            },
            i18n: {
              titleKey: 'push.carUnlockedTitle',
              bodyKey: 'push.carUnlockedBody',
              bodyVars: { mins },
            },
          });
        }
      } else if (status.locked?.value === true || !parked) {
        if (store.getState('unlocked_since') !== null) {
          store.deleteState('unlocked_since');
        }
      }

      // 2. Not plugged in at home in the evening
      const loc = status.location?.value;
      const atHome = Boolean(loc && isAtHome(loc.lat, loc.lon, settings));
      const targetMin = parseHHMM(prefs.notPluggedInTime);
      if (parked && atHome && isUnplugged(status) && targetMin !== null) {
        const endMin = Math.min(24 * 60, targetMin + EVENING_WINDOW_MINUTES);
        const inEveningWindow = clock.minutesOfDay >= targetMin && clock.minutesOfDay < endMin;
        const soc = status.batteryPercent?.value ?? null;
        const socQualifies = prefs.notPluggedInBelowSoc === null || (soc !== null && soc < prefs.notPluggedInBelowSoc);
        if (inEveningWindow && socQualifies) {
          candidates.push({
            type: 'not_plugged_in',
            eventKey: `not_plugged_in:${clock.dateKey}`,
            urgency: 'normal',
            payload: {
              title: 'Car not plugged in at home',
              body:
                soc !== null ? `Battery at ${Math.round(soc)}%. Charger disconnected.` : 'Parked at home, unplugged.',
              url: '/',
              tag: 'vroom-not-plugged-in',
            },
            i18n: {
              titleKey: 'push.notPluggedTitle',
              bodyKey: soc !== null ? 'push.notPluggedBodySoc' : 'push.notPluggedBody',
              ...(soc !== null ? { bodyVars: { soc: Math.round(soc) } } : {}),
            },
          });
        }
      }

      // 3. Charge finished or interrupted
      const prevCharging = store.getState('charging_active') === '1';
      const chargeState = status.detailedChargeState?.value ?? status.chargeState?.value ?? null;
      const chargeStateNorm = chargeState?.toLowerCase() ?? '';
      if (status.isCharging) {
        if (!prevCharging) {
          store.setState('charging_active', '1', now);
          store.setState('charging_started_at', String(now), now);
        }
      } else if (prevCharging) {
        store.setState('charging_active', '0', now);
        const startedKey = store.getState('charging_started_at') ?? String(now);
        const soc = status.batteryPercent?.value ?? null;
        const limit = status.chargeLimitPercent?.value ?? null;
        const reachedLimit = soc !== null && limit !== null && soc >= limit - 1;
        const isComplete = chargeStateNorm.includes('complete') || reachedLimit;
        const isInterrupted =
          !isComplete &&
          (chargeStateNorm.includes('stopped') ||
            chargeStateNorm.includes('nopower') ||
            chargeStateNorm.includes('disconnected'));

        if (isComplete) {
          candidates.push({
            type: 'charge_finished',
            eventKey: `charge_finished:${startedKey}:complete`,
            urgency: 'normal',
            payload: {
              title: 'Charging complete',
              body:
                soc !== null
                  ? `Battery at ${Math.round(soc)}%${limit !== null ? ` (limit ${Math.round(limit)}%)` : ''}.`
                  : 'Charging finished.',
              url: '/charging',
              tag: 'vroom-charge-finished',
            },
            i18n: {
              titleKey: 'push.chargeCompleteTitle',
              bodyKey:
                soc !== null && limit !== null
                  ? 'push.chargeCompleteBodySoc'
                  : soc !== null
                    ? 'push.chargeCompleteBodySocOnly'
                    : 'push.chargeCompleteBody',
              ...(soc !== null
                ? { bodyVars: { soc: Math.round(soc), ...(limit !== null ? { limit: Math.round(limit) } : {}) } }
                : {}),
            },
          });
        } else if (isInterrupted) {
          candidates.push({
            type: 'charge_finished',
            eventKey: `charge_finished:${startedKey}:interrupted`,
            urgency: 'high',
            payload: {
              title: 'Charging interrupted',
              body:
                soc !== null && limit !== null
                  ? `Stopped at ${Math.round(soc)}%. Limit is ${Math.round(limit)}%.`
                  : 'Charging stopped before the limit.',
              url: '/charging',
              tag: 'vroom-charge-finished',
            },
            i18n: {
              titleKey: 'push.chargeInterruptedTitle',
              bodyKey:
                soc !== null && limit !== null ? 'push.chargeInterruptedBody' : 'push.chargeInterruptedBodyGeneric',
              ...(soc !== null && limit !== null
                ? { bodyVars: { soc: Math.round(soc), limit: Math.round(limit) } }
                : {}),
            },
          });
        }
      }

      // 4. Tire low
      const tireCheck = lowTireCorners(status, settings.tireLowPressureBar);
      if (tireCheck.corners.length > 0) {
        let episode = store.getState('tire_low_episode');
        if (!episode) {
          episode = String(now);
          store.setState('tire_low_episode', episode, now);
        }
        const names = tireCheck.corners.map((c) => CORNER_LABELS[c]).join(', ');
        const sig = `${episode}:${tireCheck.corners.join(',')}`;
        candidates.push({
          type: 'tire_low',
          eventKey: `tire_low:${sig}`,
          urgency: tireCheck.hard ? 'high' : 'normal',
          payload: {
            title: tireCheck.hard ? 'Tire pressure alert' : 'Low tire pressure',
            body: `${names} ${tireCheck.corners.length === 1 ? 'is' : 'are'} below target.`,
            url: '/?sheet=tires',
            tag: 'vroom-tire-low',
          },
          i18n: {
            titleKey: tireCheck.hard ? 'push.tireAlertTitle' : 'push.tireLowTitle',
            bodyKey: tireCheck.corners.length === 1 ? 'push.tireLowBodyOne' : 'push.tireLowBodyOther',
            nameList: { kind: 'tire', ids: tireCheck.corners },
          },
        });
      } else if (
        store.getState('tire_low_episode') !== null &&
        allTiresRecovered(status, settings.tireLowPressureBar)
      ) {
        store.deleteState('tire_low_episode');
      }

      // 5. Windows open + rain forecast (Open-Meteo called ONLY when parked AND a window is open)
      const openWin = openWindows(status);
      if (parked && openWin.length > 0 && loc && prefs.types.windows_rain) {
        let winSince = store.getState('windows_open_since');
        if (!winSince) {
          winSince = String(now);
          store.setState('windows_open_since', winSince, now);
        }
        const forecast = await this.#deps.weather.getRainForecast(loc.lat, loc.lon);
        if (
          forecast &&
          (forecast.maxProbabilityPercent >= prefs.rainProbabilityPercent || forecast.maxPrecipitationMm >= 0.2)
        ) {
          const list = openWin.map((w) => WINDOW_LABELS[w]).join(', ');
          candidates.push({
            type: 'windows_rain',
            eventKey: `windows_rain:${winSince}`,
            urgency: 'high',
            payload: {
              title: 'Rain expected, windows open',
              body: `${forecast.maxProbabilityPercent}% chance of rain soon. Open: ${list}.`,
              url: '/?sheet=security',
              tag: 'vroom-windows-rain',
            },
            i18n: {
              titleKey: 'push.windowsRainTitle',
              bodyKey: 'push.windowsRainBody',
              bodyVars: { percent: forecast.maxProbabilityPercent },
              nameList: { kind: 'window', ids: openWin },
            },
          });
        }
      } else if (openWin.length === 0 && store.getState('windows_open_since') !== null) {
        store.deleteState('windows_open_since');
      }

      // 6. Low battery
      const soc = status.batteryPercent?.value ?? null;
      if (soc !== null && soc <= prefs.lowBatteryPercent && !status.isCharging) {
        let lowEpisode = store.getState('low_battery_episode');
        if (!lowEpisode) {
          lowEpisode = String(now);
          store.setState('low_battery_episode', lowEpisode, now);
        }
        const socInt = Math.round(soc);
        const rangeInt = status.rangeKm ? Math.round(status.rangeKm.value) : null;
        candidates.push({
          type: 'low_battery',
          eventKey: `low_battery:${lowEpisode}`,
          urgency: 'normal',
          payload: {
            title: 'Low battery',
            body: rangeInt !== null ? `Battery at ${socInt}% (${rangeInt} km left).` : `Battery at ${socInt}%.`,
            url: '/',
            tag: 'vroom-low-battery',
          },
          i18n: {
            titleKey: 'push.lowBatteryTitle',
            bodyKey: rangeInt !== null ? 'push.lowBatteryBodyRange' : 'push.lowBatteryBody',
            bodyVars: rangeInt !== null ? { soc: socInt, range: rangeInt } : { soc: socInt },
          },
        });
      } else if (
        store.getState('low_battery_episode') !== null &&
        (status.isCharging || (soc !== null && soc >= prefs.lowBatteryPercent + 5))
      ) {
        store.deleteState('low_battery_episode');
      }

      // 7. Sentry Aware / Panic
      if (sentryRes) {
        const events = sentryRes.events;
        const maxId = events.reduce((m, e) => Math.max(m, e.id), 0);
        const lastRaw = store.getState('sentry_last_id');
        if (lastRaw === null) {
          // Seed baseline on first poll so historical events never flood the owner.
          store.setState('sentry_last_id', String(maxId), now);
        } else {
          const lastId = Number(lastRaw) || 0;
          const fresh = events
            .filter((e) => e.id > lastId && (e.kind === 'aware' || e.kind === 'panic'))
            .sort((a, b) => a.id - b.id);
          if (maxId > lastId) {
            store.setState('sentry_last_id', String(maxId), now);
          }
          for (const ev of fresh) {
            const isPanic = ev.kind === 'panic';
            const nearHome = ev.lat !== null && ev.lon !== null && isAtHome(ev.lat, ev.lon, settings);
            candidates.push({
              type: 'sentry',
              eventKey: `sentry:${ev.id}`,
              urgency: isPanic ? 'high' : 'normal',
              isSentryPanic: isPanic,
              payload: {
                title: isPanic ? 'Sentry alarm' : 'Sentry activity',
                body: nearHome ? 'Recorded near home.' : 'Open Vroom to see when and where.',
                url: `/sentry?event=${ev.id}`,
                tag: isPanic ? 'vroom-sentry-panic' : 'vroom-sentry-aware',
              },
              i18n: {
                titleKey: isPanic ? 'push.sentryPanicTitle' : 'push.sentryAwareTitle',
                bodyKey: nearHome ? 'push.sentryBodyHome' : 'push.sentryBody',
              },
            });
          }
        }
      }

      // 8. Tesla vehicle alerts (Customer audience, active & new only)
      if (alertsRes) {
        const customerActive = alertsRes.alerts.filter(
          (a) =>
            a.ended_at === null &&
            Array.isArray(a.audiences) &&
            a.audiences.some((aud) => aud.toLowerCase() === 'customer'),
        );
        const maxAlertId = alertsRes.alerts.reduce((m, a) => Math.max(m, a.id), 0);
        const lastAlertRaw = store.getState('alert_last_id');
        if (lastAlertRaw === null) {
          store.setState('alert_last_id', String(maxAlertId), now);
        } else {
          const lastAlertId = Number(lastAlertRaw) || 0;
          const fresh = customerActive.filter((a) => a.id > lastAlertId).sort((a, b) => a.id - b.id);
          if (maxAlertId > lastAlertId) {
            store.setState('alert_last_id', String(maxAlertId), now);
          }
          for (const alert of fresh) {
            candidates.push({
              type: 'vehicle_alert',
              eventKey: `vehicle_alert:${alert.id}`,
              urgency: 'normal',
              payload: {
                title: 'Vehicle alert',
                body: alertLabel(alert.name, 'en'),
                url: '/?sheet=software',
                tag: `vroom-alert-${alert.id}`,
              },
              i18n: {
                titleKey: 'push.vehicleAlertTitle',
                bodyKey: 'alerts.generic',
                alertName: alert.name,
              },
            });
          }
        }
      }

      // Filter & deliver candidates with preferences, quiet hours, dedupe, per-type cooldown & global cap.
      const quiet = isInQuietHours(clock.minutesOfDay, prefs);
      let deliveredCount = 0;

      for (const cand of candidates) {
        if (!prefs.types[cand.type]) continue;
        if (quiet) {
          const bypass =
            (cand.isSentryPanic && prefs.bypassQuietSentryPanic) ||
            (cand.type === 'car_unlocked' && prefs.bypassQuietCarUnlocked);
          if (!bypass) continue;
        }
        if (store.hasEventKey(cand.eventKey)) continue;

        // Global hourly cap
        if (store.countSentSince(now - 3_600_000) >= GLOBAL_HOURLY_CAP) continue;

        // Per-type cooldown (Sentry Panic has its own short cooldown so Aware never suppresses Panic)
        const cooldown = cand.isSentryPanic ? SENTRY_PANIC_COOLDOWN_MS : TYPE_COOLDOWN_MS[cand.type];
        const lastTypeSent = store.lastSentAtForType(cand.type);
        if (lastTypeSent !== null && now - lastTypeSent < cooldown && !cand.isSentryPanic) {
          continue;
        }
        if (cand.isSentryPanic) {
          const lastPanic = Number(store.getState('last_sentry_panic_at'));
          if (Number.isFinite(lastPanic) && now - lastPanic < SENTRY_PANIC_COOLDOWN_MS) continue;
        }

        const currentSubs = store.listSubscriptions();
        if (currentSubs.length === 0) break;

        const languagePref = settings.language;
        const res = await deliverPushToSubscriptions(
          currentSubs,
          (sub) => payloadForSubscription(cand.payload, cand.i18n, languagePref, sub.locale),
          { sender: this.#deps.sender, store, logger: this.#deps.logger, now: this.#now },
          { urgency: cand.urgency, ttlSeconds: 3600, topic: cand.payload.tag },
        );
        if (res.sent > 0) {
          store.recordSent(cand.eventKey, cand.type, now, res.firstSent?.title, res.firstSent?.body);
          if (cand.isSentryPanic) {
            store.setState('last_sentry_panic_at', String(now), now);
          }
          deliveredCount += 1;
        }
      }

      store.purgeOldLogs(now - LOG_RETENTION_MS);
      return deliveredCount;
    } finally {
      this.#running = false;
    }
  }
}
