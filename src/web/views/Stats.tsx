import { useMemo, useState } from 'preact/hooks';
import type { BatteryDay, Charge, ParkingSession, TelemetryEvent, Trip } from '../../shared/upstream-types.ts';
import { apiGet } from '../api.ts';
import { BarChart, ChargingShareBar, LineChart, ParkingDrainCauseBar } from '../components/Charts.tsx';
import { HapticButton } from '../components/Haptic.tsx';
import { PullToRefresh } from '../components/PullToRefresh.tsx';
import { Card, EmptyState, ErrorState, RefreshButton, Skeleton, StatTile } from '../components/Ui.tsx';
import {
  batteryHealthSeries,
  hasAnyAssistedDriving,
  kmPerDay,
  kmPerWeek,
  kwhPerWeek,
  monthlyParkingStats,
  monthlyStats,
  socSeries,
} from '../lib/aggregate.ts';
import { formatCurrency, formatNumber, MISSING } from '../lib/format.ts';
import { useSettings } from '../lib/settings-context.tsx';
import { usePolling } from '../lib/use-polling.ts';
import { navigate, ROUTES } from '../router.ts';

interface StatsBundle {
  vin: string;
  events: TelemetryEvent[];
  trips: Trip[];
  charges: Charge[];
  batteryDays: BatteryDay[];
  parking: ParkingSession[];
}

async function fetchStatsBundle(signal: AbortSignal): Promise<StatsBundle> {
  const [socRes, tripsRes, chargesRes, batteryRes, parkingRes] = await Promise.all([
    apiGet('events', { signal: 'Soc', limit: 1000 }, signal),
    apiGet('trips', { limit: 1000 }, signal),
    apiGet('charges', { limit: 1000 }, signal),
    apiGet('battery', { limit: 365 }, signal).catch(() => ({ vin: '', days: [] })),
    apiGet('parking', { limit: 1000 }, signal).catch(() => ({ vin: '', sessions: [] })),
  ]);
  let events = socRes.events;
  if (events.length === 0) {
    const fallback = await apiGet('events', { signal: 'BatteryLevel', limit: 1000 }, signal);
    events = fallback.events;
  }
  return {
    vin: tripsRes.vin || chargesRes.vin || socRes.vin,
    events,
    trips: tripsRes.trips,
    charges: chargesRes.charges,
    batteryDays: batteryRes.days,
    parking: parkingRes.sessions,
  };
}

export function StatsView() {
  const { settings, chargeCosts } = useSettings();
  const { data, error, loading, refresh } = usePolling(fetchStatsBundle, 0);
  const [monthIdx, setMonthIdx] = useState(0);

  const vinOverrides = useMemo(
    () => (data?.vin ? chargeCosts.filter((o) => o.vin === data.vin) : chargeCosts),
    [chargeCosts, data?.vin],
  );

  const months = useMemo(
    () => (data ? monthlyStats(data.trips, data.charges, settings, vinOverrides, 6) : []),
    [data, settings, vinOverrides],
  );
  const parkingMonths = useMemo(() => (data ? monthlyParkingStats(data.parking, 6) : []), [data]);
  const selectedMonth = months[monthIdx] ?? months[0] ?? null;
  const selectedParking = parkingMonths[monthIdx] ?? parkingMonths[0] ?? null;
  const hasAnyMonthlyActivity = useMemo(() => months.some((m) => m.tripCount > 0 || m.chargeCount > 0), [months]);
  const showAssisted = useMemo(() => hasAnyAssistedDriving(data?.trips ?? []), [data?.trips]);
  const hasAnyParking = useMemo(() => (data?.parking.length ?? 0) > 0, [data?.parking]);

  const batterySeries = useMemo(() => batteryHealthSeries(data?.batteryDays ?? []), [data?.batteryDays]);
  const socPoints = useMemo(() => (data ? socSeries(data.events) : []), [data]);
  const dailyKm = useMemo(() => (data ? kmPerDay(data.trips, 14) : []), [data]);
  const weeklyKm = useMemo(() => (data ? kmPerWeek(data.trips, 12) : []), [data]);
  const weeklyKwh = useMemo(() => (data ? kwhPerWeek(data.charges, 12) : []), [data]);

  const latestRange100 = batterySeries.rangeAt100.at(-1)?.value ?? null;
  const latestPack = batterySeries.nominalPack.at(-1)?.value ?? null;

  return (
    <PullToRefresh onRefresh={refresh} refreshing={loading && Boolean(data)}>
      <div class="view view--enter">
        <header class="view-header">
          <div>
            <h1>Stats</h1>
            <div class="view-subtitle">Monthly insights, parking drain, battery health &amp; trends</div>
          </div>
          <RefreshButton onClick={refresh} spinning={loading} />
        </header>

        {loading && !data && (
          <div class="stack">
            <Skeleton height={220} />
            <Skeleton height={180} />
            <Skeleton height={180} />
          </div>
        )}

        {error && !data && <ErrorState message="Could not load statistics." onRetry={refresh} />}

        {data && (
          <div class="stack">
            {/* Monthly Summary */}
            <Card title="Monthly summary">
              {hasAnyMonthlyActivity && selectedMonth ? (
                <div class="stack-sm">
                  <div class="month-strip" role="tablist" aria-label="Select month">
                    {months.map((m, idx) => {
                      const active = idx === monthIdx;
                      return (
                        <HapticButton
                          key={m.key}
                          role="tab"
                          aria-selected={active}
                          class={active ? 'month-pill month-pill--active' : 'month-pill'}
                          onClick={() => setMonthIdx(idx)}
                        >
                          {m.label}
                        </HapticButton>
                      );
                    })}
                  </div>

                  <div class="grid-2">
                    <StatTile
                      label="Distance"
                      value={formatNumber(selectedMonth.distanceKm, 'km', 0)}
                      sub={`${selectedMonth.tripCount} trip${selectedMonth.tripCount === 1 ? '' : 's'}`}
                    />
                    <StatTile
                      label="Efficiency"
                      value={
                        selectedMonth.avgWhPerKm !== null ? formatNumber(selectedMonth.avgWhPerKm, 'Wh/km', 0) : MISSING
                      }
                      sub={
                        selectedMonth.energyUsedKwh > 0
                          ? `${formatNumber(selectedMonth.energyUsedKwh, 'kWh', 1)} used`
                          : 'No energy delta yet'
                      }
                    />
                    <StatTile
                      label="Charged"
                      value={formatNumber(selectedMonth.energyChargedKwh, 'kWh', 1)}
                      sub={`${selectedMonth.chargeCount} session${selectedMonth.chargeCount === 1 ? '' : 's'}`}
                    />
                    <StatTile
                      label="Charging cost"
                      value={
                        selectedMonth.totalCost !== null
                          ? formatCurrency(selectedMonth.totalCost, selectedMonth.currency)
                          : MISSING
                      }
                      sub={
                        selectedMonth.chargeCount === 0
                          ? 'No charges'
                          : selectedMonth.totalCost === null
                            ? 'Set prices in Settings'
                            : selectedMonth.pricedCharges < selectedMonth.chargeCount
                              ? `${selectedMonth.pricedCharges}/${selectedMonth.chargeCount} priced`
                              : 'All sessions priced'
                      }
                    />
                  </div>

                  {showAssisted && (
                    <StatTile
                      label="Assisted driving"
                      value={
                        selectedMonth.assistedKm !== null ? formatNumber(selectedMonth.assistedKm, 'km', 0) : MISSING
                      }
                      sub={
                        selectedMonth.assistedPct !== null
                          ? `${formatNumber(selectedMonth.assistedPct, '%', 0)} of driven distance`
                          : 'No assisted data this month'
                      }
                    />
                  )}

                  {selectedMonth.chargeCount > 0 && selectedMonth.totalCost === null && (
                    <div class="hint-banner">
                      <span>Add electricity rates to track monthly charging spend.</span>
                      <HapticButton class="hint-banner__cta" onClick={() => navigate(ROUTES.settings)}>
                        Set prices
                      </HapticButton>
                    </div>
                  )}

                  <div class="month-share-section">
                    <div class="month-share-section__title">Charging share</div>
                    <ChargingShareBar shares={selectedMonth.shares} />
                  </div>
                </div>
              ) : (
                <EmptyState title="No monthly activity yet" description="Drive or charge to build monthly summaries." />
              )}
            </Card>

            {/* Parking Drain Summary */}
            <Card
              title={selectedParking ? `Parking drain · ${selectedParking.label}` : 'Parking drain'}
              right={
                hasAnyParking ? (
                  <HapticButton class="link-btn" onClick={() => navigate(ROUTES.parking)}>
                    Sessions →
                  </HapticButton>
                ) : undefined
              }
            >
              {selectedParking && selectedParking.sessionCount > 0 ? (
                <div class="stack-sm">
                  <div class="grid-2">
                    <StatTile
                      label="Total drain"
                      value={formatNumber(selectedParking.totalEnergyLostKwh, 'kWh', 1)}
                      sub={`${formatNumber(selectedParking.totalRangeLostKm, 'km', 0)} · ${selectedParking.sessionCount} session${selectedParking.sessionCount === 1 ? '' : 's'}`}
                    />
                    <StatTile
                      label="Average / day"
                      value={
                        selectedParking.avgPctPerDay !== null
                          ? formatNumber(selectedParking.avgPctPerDay, '%/day', 1)
                          : MISSING
                      }
                      sub={
                        selectedParking.avgKwhPerDay !== null
                          ? `${formatNumber(selectedParking.avgKwhPerDay, 'kWh/day', 2)}`
                          : 'Not enough parked duration'
                      }
                    />
                  </div>
                  <div class="month-share-section">
                    <div class="month-share-section__title">Drain by cause</div>
                    <ParkingDrainCauseBar byCause={selectedParking.byCause} />
                  </div>
                </div>
              ) : (
                <EmptyState
                  title="No parking drain recorded"
                  description="Idle drain between drives and charges appears here once tracked."
                />
              )}
            </Card>

            {/* Battery Health Over Time */}
            <Card
              title="Battery health (range at 100%)"
              right={
                latestRange100 !== null ? (
                  <span class="card-metric num">
                    {formatNumber(latestRange100, 'km', 0)}
                    {latestPack !== null ? ` · ${formatNumber(latestPack, 'kWh', 1)}` : ''}
                  </span>
                ) : undefined
              }
            >
              <LineChart
                points={batterySeries.rangeAt100}
                unit="km"
                color="var(--accent)"
                emptyLabel="Not enough history yet — daily snapshots appear after a few days above 50% SoC."
              />
            </Card>

            <Card title="Battery (SoC %)">
              <LineChart
                points={socPoints}
                unit="%"
                minY={0}
                maxY={100}
                color="var(--ok)"
                emptyLabel="No battery history yet"
              />
            </Card>

            <Card title="Kilometres per day (14 d)">
              <BarChart buckets={dailyKm} unit="km" color="var(--accent)" emptyLabel="No trips in the last 14 days" />
            </Card>

            <Card title="Kilometres per week (12 wk)">
              <BarChart buckets={weeklyKm} unit="km" color="var(--info)" emptyLabel="No trips in the last 12 weeks" />
            </Card>

            <Card title="Energy added per week (12 wk)">
              <BarChart buckets={weeklyKwh} unit="kWh" color="var(--ok)" emptyLabel="No charges in the last 12 weeks" />
            </Card>
          </div>
        )}

        <footer class="app-version">Vroom v{__APP_VERSION__}</footer>
      </div>
    </PullToRefresh>
  );
}
