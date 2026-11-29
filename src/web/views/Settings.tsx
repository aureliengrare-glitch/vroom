import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { AuthStatus } from '../../shared/auth-api.ts';
import {
  DEFAULT_NOTIFICATION_PREFS,
  type NotificationPrefs,
  type NotificationType,
  type PushStatusResponse,
  TIME_HHMM_PATTERN,
} from '../../shared/notifications.ts';
import {
  CURRENCY_PATTERN,
  DEFAULT_HOME_RADIUS_M,
  DEFAULT_TIRE_LOW_PRESSURE_BAR,
  type SettingsPatch,
} from '../../shared/settings.ts';
import { parseLatest } from '../../shared/signals.ts';
import { ApiError, apiGet, apiGetPushStatus, apiSendTestPush } from '../api.ts';
import { formatAuthError, logout, registerPasskey } from '../auth.ts';
import { HapticButton } from '../components/Haptic.tsx';
import { Badge, type BadgeTone, Card } from '../components/Ui.tsx';
import { getTimeZone } from '../lib/format.ts';
import { NATIVE_SWITCH_PROPS, setHapticsEnabled, triggerHaptic } from '../lib/haptics.ts';
import {
  detectPushSupport,
  getCurrentPushSubscription,
  getNotificationPermission,
  type PushSupportState,
  subscribeThisDevice,
  unsubscribeThisDevice,
} from '../lib/push.ts';
import { useSettings } from '../lib/settings-context.tsx';
import { navigate, ROUTES } from '../router.ts';

const COMMON_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'CAD', 'AUD'] as const;

const NOTIFICATION_TYPE_META: readonly { key: NotificationType; title: string; desc: string }[] = [
  { key: 'car_unlocked', title: 'Car left unlocked', desc: 'Alert if parked and unlocked past the delay' },
  { key: 'not_plugged_in', title: 'Not plugged in at home', desc: 'Evening reminder when unplugged at Home' },
  { key: 'charge_finished', title: 'Charging finished / stopped', desc: 'When charging completes or is interrupted' },
  { key: 'tire_low', title: 'Low tire pressure', desc: 'Below threshold or TPMS soft/hard warning' },
  {
    key: 'windows_rain',
    title: 'Windows open + rain',
    desc: 'Checks Open-Meteo (~1 km coords) only when parked with an open window',
  },
  { key: 'low_battery', title: 'Low battery', desc: 'Alert when battery drops below threshold while not charging' },
  { key: 'sentry', title: 'Sentry Aware / Panic', desc: 'Immediate alert on Sentry triggers (opens event)' },
  { key: 'vehicle_alert', title: 'Vehicle alerts', desc: 'New active customer-audience Tesla alerts' },
];

function numToInput(n: number | null): string {
  return n === null ? '' : String(n);
}

function parseOptionalPrice(
  raw: string,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return { ok: true, value: null };
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 10) {
    return { ok: false, error: `${label} must be between 0 and 10.` };
  }
  return { ok: true, value: Math.round(n * 10000) / 10000 };
}

function pushStatusBadge(
  pushStatus: PushStatusResponse | null,
  support: PushSupportState,
  permission: NotificationPermission | 'unsupported',
  thisDeviceSubscribed: boolean,
): { label: string; tone: BadgeTone } {
  if (pushStatus && !pushStatus.configured) return { label: 'Not configured', tone: 'neutral' };
  if (support === 'ios_not_installed') return { label: 'Install to Home Screen', tone: 'warn' };
  if (support === 'unsupported') return { label: 'Unsupported', tone: 'neutral' };
  if (permission === 'denied') return { label: 'Blocked', tone: 'danger' };
  if (thisDeviceSubscribed) return { label: 'Subscribed', tone: 'ok' };
  return { label: 'Off on this device', tone: 'neutral' };
}

export function SettingsView({ authStatus, onLogout }: { authStatus: AuthStatus; onLogout: () => void }) {
  const { settings, loaded, saveSettings } = useSettings();
  const notificationsRef = useRef<HTMLDivElement | null>(null);

  const [currency, setCurrency] = useState(settings.currency);
  const [homePrice, setHomePrice] = useState(numToInput(settings.homePricePerKwh));
  const [sucPrice, setSucPrice] = useState(numToInput(settings.superchargerPricePerKwh));
  const [otherPrice, setOtherPrice] = useState(numToInput(settings.otherPricePerKwh));
  const [homeLat, setHomeLat] = useState(numToInput(settings.homeLat));
  const [homeLon, setHomeLon] = useState(numToInput(settings.homeLon));
  const [homeRadiusM, setHomeRadiusM] = useState(String(settings.homeRadiusM));
  const [tireThreshold, setTireThreshold] = useState(String(settings.tireLowPressureBar));
  const [haptics, setHaptics] = useState(settings.haptics);

  // Notification preference inputs
  const [notifTypes, setNotifTypes] = useState<Record<NotificationType, boolean>>({
    ...DEFAULT_NOTIFICATION_PREFS.types,
    ...settings.notifications.types,
  });
  const [unlockedMin, setUnlockedMin] = useState(String(settings.notifications.unlockedAfterMinutes));
  const [eveningTime, setEveningTime] = useState(settings.notifications.notPluggedInTime);
  const [eveningBelowSoc, setEveningBelowSoc] = useState(numToInput(settings.notifications.notPluggedInBelowSoc));
  const [lowBatteryPct, setLowBatteryPct] = useState(String(settings.notifications.lowBatteryPercent));
  const [rainProbPct, setRainProbPct] = useState(String(settings.notifications.rainProbabilityPercent));
  const [quietEnabled, setQuietEnabled] = useState(settings.notifications.quietHoursEnabled);
  const [quietStart, setQuietStart] = useState(settings.notifications.quietHoursStart);
  const [quietEnd, setQuietEnd] = useState(settings.notifications.quietHoursEnd);
  const [bypassPanic, setBypassPanic] = useState(settings.notifications.bypassQuietSentryPanic);
  const [bypassUnlocked, setBypassUnlocked] = useState(settings.notifications.bypassQuietCarUnlocked);

  // Web Push device state
  const [pushStatus, setPushStatus] = useState<PushStatusResponse | null>(null);
  const [deviceEndpoint, setDeviceEndpoint] = useState<string | null>(null);
  const [pushSupport] = useState<PushSupportState>(() => detectPushSupport());
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermission(),
  );
  const [pushBusy, setPushBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [addingKey, setAddingKey] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const refreshPushState = useCallback(async (signal?: AbortSignal) => {
    try {
      const [status, currentSub] = await Promise.all([
        apiGetPushStatus(signal),
        getCurrentPushSubscription().catch(() => null),
      ]);
      if (signal?.aborted) return;
      setPushStatus(status);
      setDeviceEndpoint(currentSub?.endpoint ?? null);
      setPermission(getNotificationPermission());
    } catch {
      // Non-fatal: keep UI interactive even if push status fails temporarily.
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    void refreshPushState(ctrl.signal);
    return () => ctrl.abort();
  }, [refreshPushState]);

  useEffect(() => {
    if (typeof location === 'undefined') return;
    const isNotifTarget =
      location.hash === '#notifications' || new URLSearchParams(location.search).get('section') === 'notifications';
    if (isNotifTarget && notificationsRef.current) {
      notificationsRef.current.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }, []);

  // Hydrate inputs once settings load from the server.
  useEffect(() => {
    if (!loaded) return;
    setCurrency(settings.currency);
    setHomePrice(numToInput(settings.homePricePerKwh));
    setSucPrice(numToInput(settings.superchargerPricePerKwh));
    setOtherPrice(numToInput(settings.otherPricePerKwh));
    setHomeLat(numToInput(settings.homeLat));
    setHomeLon(numToInput(settings.homeLon));
    setHomeRadiusM(String(settings.homeRadiusM));
    setTireThreshold(String(settings.tireLowPressureBar));
    setHaptics(settings.haptics);

    const n = settings.notifications;
    setNotifTypes({ ...DEFAULT_NOTIFICATION_PREFS.types, ...n.types });
    setUnlockedMin(String(n.unlockedAfterMinutes));
    setEveningTime(n.notPluggedInTime);
    setEveningBelowSoc(numToInput(n.notPluggedInBelowSoc));
    setLowBatteryPct(String(n.lowBatteryPercent));
    setRainProbPct(String(n.rainProbabilityPercent));
    setQuietEnabled(n.quietHoursEnabled);
    setQuietStart(n.quietHoursStart);
    setQuietEnd(n.quietHoursEnd);
    setBypassPanic(n.bypassQuietSentryPanic);
    setBypassUnlocked(n.bypassQuietCarUnlocked);
  }, [loaded, settings]);

  const thisDeviceSubscribed = Boolean(
    deviceEndpoint && pushStatus?.subscriptions.some((s) => s.endpoint === deviceEndpoint),
  );
  const totalSubscriptions = pushStatus?.subscriptions.length ?? 0;
  const badge = pushStatusBadge(pushStatus, pushSupport, permission, thisDeviceSubscribed);

  const handleTogglePushDevice = async () => {
    if (!pushStatus?.configured || !pushStatus.publicKey) return;
    setPushBusy(true);
    setPushMessage(null);
    try {
      if (thisDeviceSubscribed) {
        await unsubscribeThisDevice();
        setPushMessage({ tone: 'ok', text: 'Push notifications disabled on this device.' });
      } else {
        await subscribeThisDevice(pushStatus.publicKey);
        setPushMessage({ tone: 'ok', text: 'Push notifications enabled on this device.' });
      }
      await refreshPushState();
    } catch (err) {
      const msg =
        err instanceof ApiError && err.reason
          ? err.reason
          : err instanceof Error
            ? err.message
            : 'Could not update push subscription.';
      setPushMessage({ tone: 'err', text: msg });
      setPermission(getNotificationPermission());
    } finally {
      setPushBusy(false);
    }
  };

  const handleSendTest = async () => {
    setTestBusy(true);
    setPushMessage(null);
    try {
      const res = await apiSendTestPush(thisDeviceSubscribed && deviceEndpoint ? deviceEndpoint : undefined);
      if (res.sent > 0) {
        setPushMessage({
          tone: 'ok',
          text: `Test notification sent (${res.sent} device${res.sent === 1 ? '' : 's'}).`,
        });
      } else {
        setPushMessage({ tone: 'err', text: 'Push service rejected the test notification.' });
      }
      if (res.removed > 0) await refreshPushState();
    } catch (err) {
      const msg =
        err instanceof ApiError && err.status === 429
          ? 'Too many test notifications — try again in a few minutes.'
          : err instanceof ApiError && err.reason
            ? err.reason
            : 'Could not send test notification.';
      setPushMessage({ tone: 'err', text: msg });
    } finally {
      setTestBusy(false);
    }
  };

  const handleUseCarLocation = async () => {
    setLocating(true);
    setFeedback(null);
    try {
      const latest = await apiGet('latest');
      const parsed = parseLatest(latest.vin, latest.latest);
      if (!parsed.location) {
        setFeedback({ tone: 'err', text: 'Car location is not available yet.' });
        return;
      }
      setHomeLat(parsed.location.value.lat.toFixed(5));
      setHomeLon(parsed.location.value.lon.toFixed(5));
      setFeedback({ tone: 'ok', text: 'Filled with car location — tap Save to apply.' });
    } catch {
      setFeedback({ tone: 'err', text: 'Could not read current car location.' });
    } finally {
      setLocating(false);
    }
  };

  const handleClearHome = () => {
    setHomeLat('');
    setHomeLon('');
    setFeedback(null);
  };

  const handleHapticsToggle = async (next: boolean) => {
    setHaptics(next);
    setHapticsEnabled(next);
    if (next) triggerHaptic(10);
    try {
      await saveSettings({ haptics: next });
    } catch {
      setHaptics(!next);
      setHapticsEnabled(!next);
      setFeedback({ tone: 'err', text: 'Could not update haptics setting.' });
    }
  };

  const handleSave = async () => {
    setFeedback(null);
    const cur = currency.trim().toUpperCase();
    if (!CURRENCY_PATTERN.test(cur)) {
      setFeedback({ tone: 'err', text: 'Currency must be a 3-letter ISO code (e.g. EUR).' });
      return;
    }

    const hp = parseOptionalPrice(homePrice, 'Home price');
    if (!hp.ok) return setFeedback({ tone: 'err', text: hp.error });
    const sp = parseOptionalPrice(sucPrice, 'Supercharger price');
    if (!sp.ok) return setFeedback({ tone: 'err', text: sp.error });
    const op = parseOptionalPrice(otherPrice, 'Other AC/DC price');
    if (!op.ok) return setFeedback({ tone: 'err', text: op.error });

    const latTrim = homeLat.trim().replace(',', '.');
    const lonTrim = homeLon.trim().replace(',', '.');
    let parsedLat: number | null = null;
    let parsedLon: number | null = null;
    if (latTrim !== '' || lonTrim !== '') {
      if (latTrim === '' || lonTrim === '') {
        setFeedback({ tone: 'err', text: 'Set both home latitude and longitude, or leave both blank.' });
        return;
      }
      parsedLat = Number(latTrim);
      parsedLon = Number(lonTrim);
      if (
        !Number.isFinite(parsedLat) ||
        !Number.isFinite(parsedLon) ||
        parsedLat < -90 ||
        parsedLat > 90 ||
        parsedLon < -180 ||
        parsedLon > 180
      ) {
        setFeedback({ tone: 'err', text: 'Home coordinates are out of range.' });
        return;
      }
    }

    const radiusNum = Math.round(Number(homeRadiusM.trim() || DEFAULT_HOME_RADIUS_M));
    if (!Number.isInteger(radiusNum) || radiusNum < 10 || radiusNum > 10_000) {
      setFeedback({ tone: 'err', text: 'Home radius must be between 10 and 10,000 m.' });
      return;
    }

    const tireNum = Number((tireThreshold.trim() || String(DEFAULT_TIRE_LOW_PRESSURE_BAR)).replace(',', '.'));
    if (!Number.isFinite(tireNum) || tireNum < 1.0 || tireNum > 5.0) {
      setFeedback({ tone: 'err', text: 'Tire warning threshold must be between 1.0 and 5.0 bar.' });
      return;
    }

    // Validate notification thresholds & times
    const unlockedNum = Math.round(Number(unlockedMin.trim() || DEFAULT_NOTIFICATION_PREFS.unlockedAfterMinutes));
    if (!Number.isInteger(unlockedNum) || unlockedNum < 1 || unlockedNum > 180) {
      setFeedback({ tone: 'err', text: 'Unlocked alert delay must be between 1 and 180 minutes.' });
      return;
    }
    if (!TIME_HHMM_PATTERN.test(eveningTime)) {
      setFeedback({ tone: 'err', text: 'Evening reminder time must be HH:MM (24-hour).' });
      return;
    }
    let eveningSocVal: number | null = null;
    if (eveningBelowSoc.trim() !== '') {
      const parsed = Math.round(Number(eveningBelowSoc.trim()));
      if (!Number.isInteger(parsed) || parsed < 5 || parsed > 100) {
        setFeedback({ tone: 'err', text: 'Evening reminder SoC threshold must be between 5% and 100%, or blank.' });
        return;
      }
      eveningSocVal = parsed;
    }
    const lowBatNum = Math.round(Number(lowBatteryPct.trim() || DEFAULT_NOTIFICATION_PREFS.lowBatteryPercent));
    if (!Number.isInteger(lowBatNum) || lowBatNum < 5 || lowBatNum > 50) {
      setFeedback({ tone: 'err', text: 'Low battery alert threshold must be between 5% and 50%.' });
      return;
    }
    const rainNum = Math.round(Number(rainProbPct.trim() || DEFAULT_NOTIFICATION_PREFS.rainProbabilityPercent));
    if (!Number.isInteger(rainNum) || rainNum < 10 || rainNum > 100) {
      setFeedback({ tone: 'err', text: 'Rain forecast probability threshold must be between 10% and 100%.' });
      return;
    }
    if (!TIME_HHMM_PATTERN.test(quietStart) || !TIME_HHMM_PATTERN.test(quietEnd)) {
      setFeedback({ tone: 'err', text: 'Quiet hours start and end must be HH:MM (24-hour).' });
      return;
    }

    const notificationsPatch: NotificationPrefs = {
      types: { ...notifTypes },
      unlockedAfterMinutes: unlockedNum,
      notPluggedInTime: eveningTime,
      notPluggedInBelowSoc: eveningSocVal,
      lowBatteryPercent: lowBatNum,
      rainProbabilityPercent: rainNum,
      quietHoursEnabled: quietEnabled,
      quietHoursStart: quietStart,
      quietHoursEnd: quietEnd,
      bypassQuietSentryPanic: bypassPanic,
      bypassQuietCarUnlocked: bypassUnlocked,
    };

    const patch: SettingsPatch = {
      currency: cur,
      homePricePerKwh: hp.value,
      superchargerPricePerKwh: sp.value,
      otherPricePerKwh: op.value,
      homeLat: parsedLat,
      homeLon: parsedLon,
      homeRadiusM: radiusNum,
      tireLowPressureBar: Math.round(tireNum * 100) / 100,
      haptics,
      notifications: notificationsPatch,
    };

    setSaving(true);
    try {
      await saveSettings(patch);
      setFeedback({ tone: 'ok', text: 'Settings saved.' });
    } catch (err) {
      const msg = err instanceof ApiError && err.reason ? err.reason : 'Could not save settings.';
      setFeedback({ tone: 'err', text: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleAddPasskey = async () => {
    setAddingKey(true);
    setKeyMessage(null);
    try {
      await registerPasskey();
      setKeyMessage({ tone: 'ok', text: 'Backup passkey added.' });
    } catch (err) {
      setKeyMessage({ tone: 'err', text: formatAuthError(err) });
    } finally {
      setAddingKey(false);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div class="view view--enter">
      <header class="view-header settings-header">
        <HapticButton class="back-btn" onClick={() => navigate(ROUTES.car)} aria-label="Back to Car">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <polyline points="15 18 9 12 15 6" />
          </svg>
          <span>Car</span>
        </HapticButton>
        <h1>Settings</h1>
      </header>

      <form
        class="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave();
        }}
      >
        <Card title="Charging prices">
          <div class="stack-sm">
            <label class="field">
              <span class="field__label">Currency (ISO 4217)</span>
              <select
                class="field__select"
                value={COMMON_CURRENCIES.includes(currency as (typeof COMMON_CURRENCIES)[number]) ? currency : 'EUR'}
                onChange={(e) => setCurrency((e.target as HTMLSelectElement).value)}
              >
                {COMMON_CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>

            <div class="grid-2">
              <label class="field">
                <span class="field__label">Home ({currency}/kWh)</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.001"
                  min="0"
                  max="10"
                  placeholder="e.g. 0.16"
                  value={homePrice}
                  onInput={(e) => setHomePrice((e.target as HTMLInputElement).value)}
                />
              </label>

              <label class="field">
                <span class="field__label">Supercharger ({currency}/kWh)</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.001"
                  min="0"
                  max="10"
                  placeholder="Estimate"
                  value={sucPrice}
                  onInput={(e) => setSucPrice((e.target as HTMLInputElement).value)}
                />
              </label>
            </div>

            <label class="field">
              <span class="field__label">Other AC / DC ({currency}/kWh)</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                min="0"
                max="10"
                placeholder="Leave blank if unset"
                value={otherPrice}
                onInput={(e) => setOtherPrice((e.target as HTMLInputElement).value)}
              />
            </label>
          </div>
        </Card>

        <Card title="Home location">
          <div class="stack-sm">
            <p class="field__hint">
              AC charging sessions within the home radius are classified as <strong>Home</strong> (also used for the
              evening unplugged reminder).
            </p>
            <div class="settings-btn-row">
              <HapticButton class="btn" disabled={locating} onClick={() => void handleUseCarLocation()}>
                {locating ? 'Locating…' : 'Use car location'}
              </HapticButton>
              {(homeLat || homeLon) && (
                <HapticButton class="btn btn--ghost" onClick={handleClearHome}>
                  Clear
                </HapticButton>
              )}
            </div>
            <div class="grid-2">
              <label class="field">
                <span class="field__label">Latitude</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.00001"
                  min="-90"
                  max="90"
                  placeholder="Not set"
                  value={homeLat}
                  onInput={(e) => setHomeLat((e.target as HTMLInputElement).value)}
                />
              </label>
              <label class="field">
                <span class="field__label">Longitude</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.00001"
                  min="-180"
                  max="180"
                  placeholder="Not set"
                  value={homeLon}
                  onInput={(e) => setHomeLon((e.target as HTMLInputElement).value)}
                />
              </label>
            </div>
            <label class="field">
              <span class="field__label">Home radius (metres)</span>
              <input
                type="number"
                inputMode="numeric"
                step="10"
                min="10"
                max="10000"
                value={homeRadiusM}
                onInput={(e) => setHomeRadiusM((e.target as HTMLInputElement).value)}
              />
            </label>
          </div>
        </Card>

        <Card title="Tires">
          <label class="field">
            <span class="field__label">Cold low-pressure warning (bar)</span>
            <input
              type="number"
              inputMode="decimal"
              step="0.05"
              min="1.0"
              max="5.0"
              value={tireThreshold}
              onInput={(e) => setTireThreshold((e.target as HTMLInputElement).value)}
            />
            <span class="field__hint">Model Y default is 2.6 bar. Pressures below this highlight in amber.</span>
          </label>
        </Card>

        {/* Smart Push Notifications */}
        <div id="notifications" ref={notificationsRef}>
          <Card title="Notifications" right={<Badge tone={badge.tone}>{badge.label}</Badge>}>
            <div class="stack-sm">
              {pushStatus && !pushStatus.configured && (
                <p class="field__hint">
                  Push notifications are not configured on this server. Generate VAPID keys with{' '}
                  <code>cli vapid-generate .env</code> and set <code>VAPID_SUBJECT</code>, then restart.
                </p>
              )}

              {pushSupport === 'ios_not_installed' && (
                <p class="field__hint">
                  On iOS 16.4+, tap <strong>Share → Add to Home Screen</strong> and open Vroom from your Home Screen to
                  enable push notifications.
                </p>
              )}

              {pushSupport === 'supported' && permission === 'denied' && (
                <p class="field__hint">
                  Notification permission is blocked for Vroom. Re-enable it in your device or browser notification
                  settings.
                </p>
              )}

              {pushStatus?.configured && pushSupport === 'supported' && permission !== 'denied' && (
                <div class="settings-btn-row">
                  <HapticButton
                    class={thisDeviceSubscribed ? 'btn' : 'btn btn--primary'}
                    disabled={pushBusy}
                    onClick={() => void handleTogglePushDevice()}
                  >
                    {pushBusy ? 'Updating…' : thisDeviceSubscribed ? 'Disable on this device' : 'Enable notifications'}
                  </HapticButton>
                  {totalSubscriptions > 0 && (
                    <HapticButton class="btn" disabled={testBusy} onClick={() => void handleSendTest()}>
                      {testBusy ? 'Sending…' : 'Send test notification'}
                    </HapticButton>
                  )}
                </div>
              )}

              {totalSubscriptions > 0 && (
                <p class="field__hint num">
                  {totalSubscriptions} subscribed device{totalSubscriptions === 1 ? '' : 's'}. Alerts evaluate local
                  telemetry every minute and never wake the car.
                </p>
              )}

              {pushMessage && (
                <p class={pushMessage.tone === 'ok' ? 'msg-ok' : 'auth-error'} role="status">
                  {pushMessage.text}
                </p>
              )}

              <div class="notif-divider">Alert types</div>

              <div class="notif-list">
                {NOTIFICATION_TYPE_META.map((item) => (
                  <label key={item.key} class="toggle-row">
                    <span class="toggle-row__copy">
                      <span class="toggle-row__title">{item.title}</span>
                      <span class="toggle-row__desc">{item.desc}</span>
                    </span>
                    <input
                      type="checkbox"
                      class="ios-switch"
                      checked={notifTypes[item.key]}
                      {...NATIVE_SWITCH_PROPS}
                      onChange={(e) => {
                        const checked = (e.target as HTMLInputElement).checked;
                        setNotifTypes((prev) => ({ ...prev, [item.key]: checked }));
                      }}
                    />
                  </label>
                ))}
              </div>

              <div class="notif-divider">Thresholds</div>

              <div class="grid-2">
                <label class="field">
                  <span class="field__label">Unlocked delay (min)</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="180"
                    value={unlockedMin}
                    onInput={(e) => setUnlockedMin((e.target as HTMLInputElement).value)}
                  />
                </label>

                <label class="field">
                  <span class="field__label">Low battery (%)</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="5"
                    max="50"
                    value={lowBatteryPct}
                    onInput={(e) => setLowBatteryPct((e.target as HTMLInputElement).value)}
                  />
                </label>

                <label class="field">
                  <span class="field__label">Unplugged time ({getTimeZone()})</span>
                  <input
                    type="time"
                    value={eveningTime}
                    onInput={(e) => setEveningTime((e.target as HTMLInputElement).value)}
                  />
                </label>

                <label class="field">
                  <span class="field__label">Unplugged below SoC (%)</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="5"
                    max="100"
                    placeholder="Always"
                    value={eveningBelowSoc}
                    onInput={(e) => setEveningBelowSoc((e.target as HTMLInputElement).value)}
                  />
                </label>
              </div>

              <label class="field">
                <span class="field__label">Rain chance threshold (%)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min="10"
                  max="100"
                  step="5"
                  value={rainProbPct}
                  onInput={(e) => setRainProbPct((e.target as HTMLInputElement).value)}
                />
              </label>

              <div class="notif-divider">Quiet hours ({getTimeZone()})</div>

              <label class="toggle-row">
                <span class="toggle-row__copy">
                  <span class="toggle-row__title">Enable quiet hours</span>
                  <span class="toggle-row__desc">Silence non-critical alerts overnight</span>
                </span>
                <input
                  type="checkbox"
                  class="ios-switch"
                  checked={quietEnabled}
                  {...NATIVE_SWITCH_PROPS}
                  onChange={(e) => setQuietEnabled((e.target as HTMLInputElement).checked)}
                />
              </label>

              {quietEnabled && (
                <div class="stack-sm">
                  <div class="grid-2">
                    <label class="field">
                      <span class="field__label">Start</span>
                      <input
                        type="time"
                        value={quietStart}
                        onInput={(e) => setQuietStart((e.target as HTMLInputElement).value)}
                      />
                    </label>
                    <label class="field">
                      <span class="field__label">End</span>
                      <input
                        type="time"
                        value={quietEnd}
                        onInput={(e) => setQuietEnd((e.target as HTMLInputElement).value)}
                      />
                    </label>
                  </div>

                  <label class="toggle-row">
                    <span class="toggle-row__copy">
                      <span class="toggle-row__title">Bypass for Sentry Panic</span>
                      <span class="toggle-row__desc">Deliver alarm alerts even during quiet hours</span>
                    </span>
                    <input
                      type="checkbox"
                      class="ios-switch"
                      checked={bypassPanic}
                      {...NATIVE_SWITCH_PROPS}
                      onChange={(e) => setBypassPanic((e.target as HTMLInputElement).checked)}
                    />
                  </label>

                  <label class="toggle-row">
                    <span class="toggle-row__copy">
                      <span class="toggle-row__title">Bypass for car unlocked</span>
                      <span class="toggle-row__desc">Deliver unlocked alerts even during quiet hours</span>
                    </span>
                    <input
                      type="checkbox"
                      class="ios-switch"
                      checked={bypassUnlocked}
                      {...NATIVE_SWITCH_PROPS}
                      onChange={(e) => setBypassUnlocked((e.target as HTMLInputElement).checked)}
                    />
                  </label>
                </div>
              )}
            </div>
          </Card>
        </div>

        <Card title="Feedback">
          <label class="toggle-row">
            <span class="toggle-row__copy">
              <span class="toggle-row__title">Haptics</span>
              <span class="toggle-row__desc">Subtle tactile tick on tab switches and key controls</span>
            </span>
            <input
              type="checkbox"
              class="ios-switch"
              checked={haptics}
              {...NATIVE_SWITCH_PROPS}
              onChange={(e) => void handleHapticsToggle((e.target as HTMLInputElement).checked)}
            />
          </label>
        </Card>

        {feedback && (
          <p class={feedback.tone === 'ok' ? 'msg-ok' : 'auth-error'} role="status">
            {feedback.text}
          </p>
        )}

        <HapticButton type="submit" class="btn btn--primary btn--full settings-save" disabled={saving}>
          {saving ? 'Saving…' : 'Save settings'}
        </HapticButton>
      </form>

      <Card title="Account & security" className="account-card">
        <div class="stack-sm">
          {authStatus.canAddPasskey && (
            <HapticButton class="btn btn--full" disabled={addingKey} onClick={() => void handleAddPasskey()}>
              {addingKey ? 'Registering…' : 'Add a backup passkey'}
            </HapticButton>
          )}
          {keyMessage && (
            <p class={keyMessage.tone === 'ok' ? 'msg-ok' : 'auth-error'} role="status">
              {keyMessage.text}
            </p>
          )}
          <HapticButton class="btn btn--danger btn--full" disabled={loggingOut} onClick={() => void handleLogout()}>
            {loggingOut ? 'Signing out…' : 'Sign out'}
          </HapticButton>
        </div>
      </Card>

      <footer class="app-version">Vroom v{__APP_VERSION__} · Tesla vehicles only</footer>
    </div>
  );
}
