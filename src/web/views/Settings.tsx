import { useEffect, useState } from 'preact/hooks';
import type { AuthStatus } from '../../shared/auth-api.ts';
import {
  CURRENCY_PATTERN,
  DEFAULT_HOME_RADIUS_M,
  DEFAULT_TIRE_LOW_PRESSURE_BAR,
  type SettingsPatch,
} from '../../shared/settings.ts';
import { parseLatest } from '../../shared/signals.ts';
import { ApiError, apiGet } from '../api.ts';
import { formatAuthError, logout, registerPasskey } from '../auth.ts';
import { HapticButton } from '../components/Haptic.tsx';
import { Card } from '../components/Ui.tsx';
import { NATIVE_SWITCH_PROPS, setHapticsEnabled, triggerHaptic } from '../lib/haptics.ts';
import { useSettings } from '../lib/settings-context.tsx';
import { navigate, ROUTES } from '../router.ts';

const COMMON_CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'CAD', 'AUD'] as const;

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

export function SettingsView({ authStatus, onLogout }: { authStatus: AuthStatus; onLogout: () => void }) {
  const { settings, loaded, saveSettings } = useSettings();

  const [currency, setCurrency] = useState(settings.currency);
  const [homePrice, setHomePrice] = useState(numToInput(settings.homePricePerKwh));
  const [sucPrice, setSucPrice] = useState(numToInput(settings.superchargerPricePerKwh));
  const [otherPrice, setOtherPrice] = useState(numToInput(settings.otherPricePerKwh));
  const [homeLat, setHomeLat] = useState(numToInput(settings.homeLat));
  const [homeLon, setHomeLon] = useState(numToInput(settings.homeLon));
  const [homeRadiusM, setHomeRadiusM] = useState(String(settings.homeRadiusM));
  const [tireThreshold, setTireThreshold] = useState(String(settings.tireLowPressureBar));
  const [haptics, setHaptics] = useState(settings.haptics);

  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [addingKey, setAddingKey] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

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
  }, [loaded, settings]);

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
              AC charging sessions within the home radius are classified as <strong>Home</strong>.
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
