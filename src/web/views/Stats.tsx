import { useMemo, useState } from 'preact/hooks';
import { bcp47 } from '../../shared/i18n/index.ts';
import { estimateUsage, TESLA_USAGE_PRICING, type UsagePartKind } from '../../shared/tesla-usage.ts';
import type {
  BatteryDay,
  Charge,
  ParkingSession,
  TelemetryEvent,
  TeslaUsage,
  Trip,
} from '../../shared/upstream-types.ts';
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
import { useI18n } from '../lib/i18n.tsx';
import { useSettings } from '../lib/settings-context.tsx';
import {
  classifyUsagePercent,
  formatUsageCount,
  formatUsd,
  usageBarWidthPct,
  usageTone,
} from '../lib/tesla-usage-format.ts';
import { usePolling } from '../lib/use-polling.ts';
import { navigate, ROUTES } from '../router.ts';

interface StatsBundle {
  vin: string;
  events: TelemetryEvent[];
  trips: Trip[];
  charges: Charge[];
  batteryDays: BatteryDay[];
  parking: ParkingSession[];
  usage: TeslaUsage | null;
}

async function fetchStatsBundle(signal: AbortSignal): Promise<StatsBundle> {
  const [socRes, tripsRes, chargesRes, batteryRes, parkingRes, usageRes] = await Promise.all([
    apiGet('events', { signal: 'Soc', limit: 1000 }, signal),
    apiGet('trips', { limit: 1000 }, signal),
    apiGet('charges', { limit: 1000 }, signal),
    apiGet('battery', { limit: 365 }, signal).catch(() => ({ vin: '', days: [] })),
    apiGet('parking', { limit: 1000 }, signal).catch(() => ({ vin: '', sessions: [] })),
    apiGet('usage', {}, signal).catch(() => null),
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
    usage: usageRes,
  };
}

function usagePartLabelKey(kind: UsagePartKind) {
  switch (kind) {
    case 'streaming':
      return 'stats.usageStreaming' as const;
    case 'command':
      return 'stats.usageCommands' as const;
    case 'data':
      return 'stats.usageDataRequests' as const;
    case 'wake':
      return 'stats.usageWakes' as const;
  }
}

function TeslaUsageCard({ usage }: { usage: TeslaUsage | null }) {
  const { locale, t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  if (!usage) {
    return (
      <article class="card usage-card">
        <div class="usage-card__static">
          <div class="card__title">{t('stats.usageTitle')}</div>
          <div class="usage-card__subline">{t('stats.usageUnavailable')}</div>
        </div>
      </article>
    );
  }

  const localeTag = bcp47(locale);
  const estimate = estimateUsage(usage);
  const tone = usageTone(estimate.pct);
  const widthPct = usageBarWidthPct(estimate.pct);
  const pctDisplay = classifyUsagePercent(estimate.pct);

  const summaryLine =
    pctDisplay.kind === 'zero'
      ? t('stats.usageEstimateZero')
      : pctDisplay.kind === 'underOne'
        ? t('stats.usageEstimateUnderOne')
        : t('stats.usageEstimatePct', { pct: pctDisplay.value });

  const creditText = formatUsd(TESLA_USAGE_PRICING.monthlyCreditUsd, localeTag);

  return (
    <article class="card usage-card">
      <button
        type="button"
        class="usage-card__btn"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <div class="usage-card__head">
          <span class="card__title">{t('stats.usageTitle')}</span>
          <svg
            class={expanded ? 'usage-card__chevron usage-card__chevron--open' : 'usage-card__chevron'}
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </div>

        <div
          class="usage-bar"
          role="progressbar"
          aria-valuenow={Math.round(estimate.pct)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={t('stats.usageBarLabel')}
        >
          <div
            class={`usage-bar__fill usage-bar__fill--${tone}`}
            style={{ width: `${widthPct}%`, ...(widthPct > 0 ? { minWidth: '4px' } : {}) }}
          />
        </div>

        <div class="usage-card__summary num">{summaryLine}</div>
        <div class="usage-card__subline">{t('stats.usageSubline')}</div>
      </button>

      {expanded && (
        <div class="usage-breakdown">
          <div class="usage-breakdown__rows">
            {estimate.parts.map((part) => (
              <div key={part.kind} class="usage-breakdown__row">
                <span class="usage-breakdown__label">{t(usagePartLabelKey(part.kind))}</span>
                <span class="usage-breakdown__count num">{formatUsageCount(part.count, localeTag)}</span>
                <span class="usage-breakdown__cost num">{formatUsd(part.costUsd, localeTag)}</span>
              </div>
            ))}
          </div>

          <div class="usage-breakdown__total">
            <span>{t('stats.usageTotal')}</span>
            <span class="usage-breakdown__total-val num">
              <strong>{formatUsd(estimate.costUsd, localeTag)}</strong>{' '}
              <span class="usage-breakdown__of">{t('stats.usageOfCredit', { credit: creditText })}</span>
            </span>
          </div>

          <p class="usage-breakdown__note">{t('stats.usageNote')}</p>
        </div>
      )}
    </article>
  );
}

export function StatsView() {
  const { t } = useI18n();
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
            <h1>{t('stats.title')}</h1>
            <div class="view-subtitle">{t('stats.subtitle')}</div>
          </div>
          <RefreshButton onClick={refresh} spinning={loading} />
        </header>

        {loading && !data && (
          <div class="stack">
            <Skeleton height={220} />
            <Skeleton height={180} />
            <Skeleton height={180} />
            <Skeleton height={96} />
          </div>
        )}

        {error && !data && <ErrorState message={t('stats.loadError')} onRetry={refresh} />}

        {data && (
          <div class="stack">
            {/* Monthly Summary */}
            <Card title={t('stats.monthlySummary')}>
              {hasAnyMonthlyActivity && selectedMonth ? (
                <div class="stack-sm">
                  <div class="month-strip" role="tablist" aria-label={t('stats.selectMonth')}>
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
                      label={t('stats.distance')}
                      value={formatNumber(selectedMonth.distanceKm, 'km', 0)}
                      sub={`${selectedMonth.tripCount} trip${selectedMonth.tripCount === 1 ? '' : 's'}`}
                    />
                    <StatTile
                      label={t('stats.efficiency')}
                      value={
                        selectedMonth.avgWhPerKm !== null ? formatNumber(selectedMonth.avgWhPerKm, 'Wh/km', 0) : MISSING
                      }
                      sub={
                        selectedMonth.energyUsedKwh > 0
                          ? `${formatNumber(selectedMonth.energyUsedKwh, 'kWh', 1)} used`
                          : t('stats.noEnergyDelta')
                      }
                    />
                    <StatTile
                      label={t('stats.charged')}
                      value={formatNumber(selectedMonth.energyChargedKwh, 'kWh', 1)}
                      sub={`${selectedMonth.chargeCount} session${selectedMonth.chargeCount === 1 ? '' : 's'}`}
                    />
                    <StatTile
                      label={t('stats.chargingCost')}
                      value={
                        selectedMonth.totalCost !== null
                          ? formatCurrency(selectedMonth.totalCost, selectedMonth.currency)
                          : MISSING
                      }
                      sub={
                        selectedMonth.chargeCount === 0
                          ? t('stats.noCharges')
                          : selectedMonth.totalCost === null
                            ? t('stats.setPrices')
                            : selectedMonth.pricedCharges < selectedMonth.chargeCount
                              ? `${selectedMonth.pricedCharges}/${selectedMonth.chargeCount} priced`
                              : t('stats.allPriced')
                      }
                    />
                  </div>

                  {showAssisted && (
                    <StatTile
                      label={t('stats.assistedKm')}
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
                      <span>{t('stats.addRates')}</span>
                      <HapticButton class="hint-banner__cta" onClick={() => navigate(ROUTES.settings)}>
                        {t('stats.setPrices')}
                      </HapticButton>
                    </div>
                  )}

                  <div class="month-share-section">
                    <div class="month-share-section__title">{t('stats.chargingShare')}</div>
                    <ChargingShareBar shares={selectedMonth.shares} monthLabel={selectedMonth.label} />
                  </div>
                </div>
              ) : (
                <EmptyState title={t('stats.noMonthly')} description={t('stats.noMonthlyDesc')} />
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
                      label={t('stats.totalDrain')}
                      value={formatNumber(selectedParking.totalEnergyLostKwh, 'kWh', 1)}
                      sub={`${formatNumber(selectedParking.totalRangeLostKm, 'km', 0)} · ${selectedParking.sessionCount} session${selectedParking.sessionCount === 1 ? '' : 's'}`}
                    />
                    <StatTile
                      label={t('stats.averagePerDay')}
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
                    <div class="month-share-section__title">{t('stats.drainByCause')}</div>
                    <ParkingDrainCauseBar byCause={selectedParking.byCause} monthLabel={selectedParking.label} />
                  </div>
                </div>
              ) : (
                <EmptyState title={t('stats.noParkingRecorded')} description={t('stats.noParkingDesc')} />
              )}
            </Card>

            {/* Battery Health Over Time */}
            <Card
              title={t('stats.batteryHealthRange')}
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
                emptyLabel={t('stats.notEnoughHistory')}
              />
            </Card>

            <Card title={t('stats.batterySoc')}>
              <LineChart
                points={socPoints}
                unit="%"
                minY={0}
                maxY={100}
                color="var(--ok)"
                timestampStyle="datetime"
                emptyLabel={t('stats.noBatteryHistory')}
              />
            </Card>

            <Card title={t('stats.kmPerDay')}>
              <BarChart buckets={dailyKm} unit="km" color="var(--accent)" emptyLabel={t('stats.noTrips14d')} />
            </Card>

            <Card title={t('stats.kmPerWeek')}>
              <BarChart buckets={weeklyKm} unit="km" color="var(--info)" emptyLabel={t('stats.noTrips12w')} />
            </Card>

            <Card title={t('stats.energyPerWeek')}>
              <BarChart buckets={weeklyKwh} unit="kWh" color="var(--ok)" emptyLabel={t('stats.noCharges12w')} />
            </Card>

            <TeslaUsageCard usage={data.usage} />
          </div>
        )}

        <footer class="app-version">Vroom v{__APP_VERSION__}</footer>
      </div>
    </PullToRefresh>
  );
}
