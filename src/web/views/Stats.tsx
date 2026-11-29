import { useMemo, useState } from 'preact/hooks';
import type { AuthStatus } from '../../shared/auth-api.ts';
import type { Charge, TelemetryEvent, Trip } from '../../shared/upstream-types.ts';
import { apiGet } from '../api.ts';
import { formatAuthError, logout, registerPasskey } from '../auth.ts';
import { BarChart, LineChart } from '../components/Charts.tsx';
import { Card, ErrorState, RefreshButton, Skeleton } from '../components/Ui.tsx';
import { kmPerDay, kmPerWeek, kwhPerWeek, socSeries } from '../lib/aggregate.ts';
import { usePolling } from '../lib/use-polling.ts';

interface StatsBundle {
  events: TelemetryEvent[];
  trips: Trip[];
  charges: Charge[];
}

async function fetchStatsBundle(signal: AbortSignal): Promise<StatsBundle> {
  const [socRes, tripsRes, chargesRes] = await Promise.all([
    apiGet('events', { signal: 'Soc', limit: 1000 }, signal),
    apiGet('trips', { limit: 1000 }, signal),
    apiGet('charges', { limit: 1000 }, signal),
  ]);
  let events = socRes.events;
  if (events.length === 0) {
    const fallback = await apiGet('events', { signal: 'BatteryLevel', limit: 1000 }, signal);
    events = fallback.events;
  }
  return { events, trips: tripsRes.trips, charges: chargesRes.charges };
}

export function StatsView({ authStatus, onLogout }: { authStatus: AuthStatus; onLogout: () => void }) {
  const { data, error, loading, refresh } = usePolling(fetchStatsBundle, 0);
  const [addingKey, setAddingKey] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const socPoints = useMemo(() => (data ? socSeries(data.events) : []), [data]);
  const dailyKm = useMemo(() => (data ? kmPerDay(data.trips, 14) : []), [data]);
  const weeklyKm = useMemo(() => (data ? kmPerWeek(data.trips, 12) : []), [data]);
  const weeklyKwh = useMemo(() => (data ? kwhPerWeek(data.charges, 12) : []), [data]);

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
    <div class="view">
      <header class="view-header">
        <div>
          <h1>Stats</h1>
          <div class="view-subtitle">Battery, trips and charges</div>
        </div>
        <RefreshButton onClick={refresh} spinning={loading} />
      </header>

      {loading && !data && (
        <div class="stack">
          <Skeleton height={180} />
          <Skeleton height={180} />
          <Skeleton height={180} />
        </div>
      )}

      {error && !data && <ErrorState message="Could not load statistics." onRetry={refresh} />}

      {data && (
        <div class="stack">
          <Card title="Battery (SOC %)">
            <LineChart points={socPoints} unit="%" minY={0} maxY={100} emptyLabel="No battery history yet" />
          </Card>

          <Card title="Kilometres per day (14 d)">
            <BarChart buckets={dailyKm} unit="km" color="#2ec4b6" emptyLabel="No trips in the last 14 days" />
          </Card>

          <Card title="Kilometres per week (12 wk)">
            <BarChart buckets={weeklyKm} unit="km" color="#4da3ff" emptyLabel="No trips in the last 12 weeks" />
          </Card>

          <Card title="Energy added per week (12 wk)">
            <BarChart buckets={weeklyKwh} unit="kWh" color="#3ccf7a" emptyLabel="No charges in the last 12 weeks" />
          </Card>
        </div>
      )}

      <Card title="Account & security" className="account-card">
        <div class="stack-sm">
          {authStatus.canAddPasskey && (
            <button type="button" class="btn btn--full" disabled={addingKey} onClick={handleAddPasskey}>
              {addingKey ? 'Registering…' : 'Add a backup passkey'}
            </button>
          )}
          {keyMessage && (
            <p class={keyMessage.tone === 'ok' ? 'msg-ok' : 'auth-error'} role="status">
              {keyMessage.text}
            </p>
          )}
          <button type="button" class="btn btn--danger btn--full" disabled={loggingOut} onClick={handleLogout}>
            {loggingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </Card>

      <footer class="app-version">Vroom v{__APP_VERSION__}</footer>
    </div>
  );
}
