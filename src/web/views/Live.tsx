import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { alertLabel, audienceRank, sortAlerts } from '../../shared/alerts.ts';
import {
  type CabinOverheatProtection,
  type ClimateKeeperMode,
  type DefrostMode,
  destinationLabel,
  type Gear,
  type HvacPower,
  isActiveNavigation,
  type LiveStatus,
  parseLatest,
  type SentryState,
  type WindowState,
} from '../../shared/signals.ts';
import type { AlertsResponse, BatteryResponse, LatestResponse, VehicleAlert } from '../../shared/upstream-types.ts';
import { apiGet } from '../api.ts';
import { LineChart } from '../components/Charts.tsx';
import { HapticButton } from '../components/Haptic.tsx';
import { PullToRefresh } from '../components/PullToRefresh.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { TireDiagram } from '../components/TireDiagram.tsx';
import {
  Badge,
  type BadgeTone,
  Card,
  ChevronRight,
  ErrorState,
  RefreshButton,
  RelativeTime,
  SettingsButton,
  Skeleton,
} from '../components/Ui.tsx';
import { batteryHealthSeries } from '../lib/aggregate.ts';
import { formatDateTime, formatMinutes, formatNumber, formatTeslaTimestamp, MISSING } from '../lib/format.ts';
import { useSettings } from '../lib/settings-context.tsx';
import { summarizeTires, TIRE_STALE_MS, TIRES_EMPTY_COPY } from '../lib/tires.ts';
import { usePolling } from '../lib/use-polling.ts';
import { navigate, ROUTES, useLocationSearch } from '../router.ts';

const POLL_MS = 30_000;
const STALE_MS = TIRE_STALE_MS;

type DetailSheet = 'security' | 'climate' | 'tires' | 'battery' | 'software' | null;

const SENTRY_LABELS: Record<SentryState, { label: string; tone: BadgeTone }> = {
  Off: { label: 'Sentry off', tone: 'neutral' },
  Idle: { label: 'Sentry idle', tone: 'neutral' },
  Armed: { label: 'Sentry armed', tone: 'ok' },
  Aware: { label: 'Sentry aware', tone: 'warn' },
  Panic: { label: 'Sentry alarm', tone: 'danger' },
  Quiet: { label: 'Sentry quiet', tone: 'info' },
};

const GEAR_LABELS: Record<Gear, string> = {
  P: 'Park',
  R: 'Reverse',
  N: 'Neutral',
  D: 'Drive',
};

const CHARGE_STATE_LABELS: Record<string, string> = {
  Disconnected: 'Unplugged',
  NoPower: 'Plugged in, no power',
  Starting: 'Starting charge',
  Charging: 'Charging',
  Complete: 'Charge complete',
  Stopped: 'Charge stopped',
  Idle: 'Idle',
};

const HVAC_LABELS: Record<HvacPower, { label: string; tone: BadgeTone }> = {
  Off: { label: 'Climate off', tone: 'neutral' },
  On: { label: 'Climate on', tone: 'info' },
  Precondition: { label: 'Preconditioning', tone: 'info' },
  OverheatProtect: { label: 'Overheat protect', tone: 'warn' },
};

const KEEPER_LABELS: Record<ClimateKeeperMode, string> = {
  Off: 'Off',
  On: 'Keep Climate',
  Dog: 'Dog Mode',
  Party: 'Camp Mode',
};

const OVERHEAT_LABELS: Record<CabinOverheatProtection, string> = {
  Off: 'Off',
  On: 'A/C',
  FanOnly: 'Fan only',
};

const DEFROST_LABELS: Record<DefrostMode, string> = {
  Off: 'Off',
  Normal: 'On',
  Max: 'Max defrost',
  AutoDefog: 'Auto defog',
};

const WINDOW_LABELS: Record<WindowState, { label: string; tone: BadgeTone }> = {
  Closed: { label: 'Closed', tone: 'ok' },
  PartiallyOpen: { label: 'Partly open', tone: 'warn' },
  Opened: { label: 'Open', tone: 'danger' },
};

interface CarBundle {
  latest: LatestResponse;
  alerts: AlertsResponse | null;
  battery: BatteryResponse | null;
}

async function fetchCarBundle(signal: AbortSignal): Promise<CarBundle> {
  const latest = await apiGet('latest', {}, signal);
  const [alertsRes, batteryRes] = await Promise.allSettled([
    apiGet('alerts', { limit: 50 }, signal),
    apiGet('battery', { limit: 365 }, signal),
  ]);
  return {
    latest,
    alerts: alertsRes.status === 'fulfilled' ? alertsRes.value : null,
    battery: batteryRes.status === 'fulfilled' ? batteryRes.value : null,
  };
}

function chargeStateLabel(detailed: string | null, raw: string | null, isCharging: boolean): string {
  if (isCharging) return 'Charging';
  if (detailed && detailed in CHARGE_STATE_LABELS) return CHARGE_STATE_LABELS[detailed] as string;
  if (raw && raw in CHARGE_STATE_LABELS) return CHARGE_STATE_LABELS[raw] as string;
  return detailed ?? raw ?? MISSING;
}

function vehicleStatusPill(status: LiveStatus): { label: string; tone: BadgeTone } {
  if (status.isCharging) return { label: 'Charging', tone: 'ok' };
  const gear = status.gear?.value;
  const speed = status.speedKmh?.value ?? 0;
  if ((gear && gear !== 'P') || speed > 1) {
    return {
      label: speed > 1 ? `Driving · ${formatNumber(speed, 'km/h', 0)}` : `Driving (${gear ?? ''})`,
      tone: 'info',
    };
  }
  return { label: 'Parked', tone: 'neutral' };
}

function audienceBadge(audiences: string[] | null): { label: string; tone: BadgeTone } | null {
  const rank = audienceRank(audiences);
  if (rank === 0) return { label: 'Customer', tone: 'warn' };
  if (rank === 1) return { label: 'Service', tone: 'info' };
  if (rank === 2) return { label: 'Service fix', tone: 'neutral' };
  return null;
}

function securitySummary(status: LiveStatus): { title: string; subtitle: string; tone: BadgeTone } {
  const { security } = status;
  if (security.secure === true) {
    return {
      title: 'Car is secure',
      subtitle: 'Locked · all doors, trunk, frunk and windows closed',
      tone: 'ok',
    };
  }
  if (security.secure === false) {
    const preview = security.issues.slice(0, 2).join(' · ');
    const more = security.issues.length > 2 ? ` +${security.issues.length - 2} more` : '';
    return {
      title: 'Attention needed',
      subtitle: `${preview}${more}`,
      tone: security.locked?.value === false ? 'danger' : 'warn',
    };
  }
  const missingList = security.missing.slice(0, 3).join(', ');
  const more = security.missing.length > 3 ? ` +${security.missing.length - 3}` : '';
  return {
    title: 'Status incomplete',
    subtitle: missingList ? `Waiting for ${missingList}${more}` : 'Waiting for vehicle security signals',
    tone: 'neutral',
  };
}

function softwareSummary(status: LiveStatus): { label: string; tone: BadgeTone; detail: string | null } {
  const sw = status.software;
  if (sw.updateInProgress?.value) {
    const pct = sw.installPercent?.value;
    return {
      label: pct !== null && pct !== undefined ? `Installing ${Math.round(pct)}%` : 'Installing update',
      tone: 'info',
      detail: sw.updateVersion?.value ? `Version ${sw.updateVersion.value}` : null,
    };
  }
  if (sw.updateAvailable?.value || sw.updateVersion?.value) {
    const dl = sw.downloadPercent?.value;
    const label =
      dl !== null && dl !== undefined && dl < 100
        ? `Downloading ${Math.round(dl)}%`
        : sw.updateVersion?.value
          ? `Update ${sw.updateVersion.value}`
          : 'Update available';
    return {
      label,
      tone: 'info',
      detail: sw.scheduledStart?.value
        ? `Scheduled ${formatTeslaTimestamp(sw.scheduledStart.value)}`
        : 'Ready to install',
    };
  }
  return { label: 'Up to date', tone: 'ok', detail: null };
}

export function LiveView({ appName }: { appName: string }) {
  const { settings } = useSettings();
  const search = useLocationSearch();
  const { data, error, loading, refresh } = usePolling(fetchCarBundle, POLL_MS);
  const [sheet, setSheet] = useState<DetailSheet>(null);

  useEffect(() => {
    const param = new URLSearchParams(search).get('sheet');
    if (
      param === 'security' ||
      param === 'climate' ||
      param === 'tires' ||
      param === 'battery' ||
      param === 'software'
    ) {
      setSheet(param);
    }
  }, [search]);

  const status = useMemo(
    () => (data?.latest ? parseLatest(data.latest.vin, data.latest.latest) : null),
    [data?.latest],
  );
  const sortedAlerts = useMemo<VehicleAlert[]>(
    () => (data?.alerts ? sortAlerts(data.alerts.alerts) : []),
    [data?.alerts],
  );
  const activeAlerts = useMemo(() => sortedAlerts.filter((a) => a.ended_at === null), [sortedAlerts]);
  const endedAlerts = useMemo(() => sortedAlerts.filter((a) => a.ended_at !== null).slice(0, 12), [sortedAlerts]);

  const batterySeries = useMemo(() => batteryHealthSeries(data?.battery?.days ?? []), [data?.battery]);

  const isStale = useMemo(() => {
    if (!status?.lastUpdate) return false;
    const ms = Date.parse(status.lastUpdate);
    return Number.isFinite(ms) && Date.now() - ms > STALE_MS;
  }, [status?.lastUpdate]);

  const closeSheet = useCallback(() => setSheet(null), []);

  const soc = status?.batteryPercent?.value ?? null;
  const limit = status?.chargeLimitPercent?.value ?? null;
  const clampedSoc = soc !== null ? Math.min(100, Math.max(0, soc)) : 0;
  const clampedLimit = limit !== null ? Math.min(100, Math.max(0, limit)) : null;

  const batteryTone =
    soc === null ? 'neutral' : status?.isCharging ? 'ok' : soc <= 20 ? 'danger' : soc <= 35 ? 'warn' : 'ok';

  const navMeta = [
    status?.distanceToArrivalKm && status.distanceToArrivalKm.value > 0
      ? `${formatNumber(status.distanceToArrivalKm.value, 'km', 0)} to go`
      : null,
    status?.expectedArrivalPercent ? `${formatNumber(status.expectedArrivalPercent.value, '%', 0)} on arrival` : null,
    status?.trafficDelayMinutes && status.trafficDelayMinutes.value > 0
      ? `+${formatMinutes(status.trafficDelayMinutes.value)} traffic`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const tireSummary = useMemo(
    () => (status ? summarizeTires(status.tires, settings.tireLowPressureBar) : null),
    [status, settings.tireLowPressureBar],
  );
  const tireEval = tireSummary?.corners ?? [];
  const hasTires = tireSummary?.hasData ?? false;

  const hasClimate = Boolean(
    status &&
      (status.climate.insideTempC || status.climate.outsideTempC || status.climate.hvacPower || status.climate.keeper),
  );
  const hasBatteryDetails = Boolean(
    status &&
      (status.battery.energyRemainingKwh ||
        status.battery.nominalFullPackKwh ||
        status.battery.ratedRangeKm ||
        status.battery.moduleTempMinC ||
        status.battery.moduleTempMaxC),
  );

  const carTitle = status?.vehicleName?.value ?? appName;
  const statusPill = status ? vehicleStatusPill(status) : null;
  const sec = status ? securitySummary(status) : null;
  const sw = status ? softwareSummary(status) : null;

  // Live charging electrical readout when actively charging.
  const liveChargeSpecs = useMemo(() => {
    if (!status?.isCharging) return null;
    const parts: string[] = [];
    if (status.charging.fastChargerType?.value && status.charging.fastChargerType.value !== 'Unknown') {
      parts.push(status.charging.fastChargerType.value === 'Combo' ? 'CCS' : status.charging.fastChargerType.value);
    }
    if (status.chargeKind === 'DC') {
      if (status.charging.packVoltageV) parts.push(formatNumber(status.charging.packVoltageV.value, 'V', 0));
      if (status.charging.packCurrentA) parts.push(formatNumber(Math.abs(status.charging.packCurrentA.value), 'A', 0));
    } else {
      if (status.charging.chargerVoltageV) parts.push(formatNumber(status.charging.chargerVoltageV.value, 'V', 0));
      if (status.charging.chargeAmps) parts.push(formatNumber(status.charging.chargeAmps.value, 'A', 0));
      if (status.charging.phases?.value) parts.push(`${status.charging.phases.value}-phase`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }, [status]);

  return (
    <PullToRefresh onRefresh={refresh} refreshing={loading && Boolean(status)}>
      <div class="view view--enter">
        <header class="view-header">
          <div class="view-header__main">
            <div class="car-title-row">
              <h1>{carTitle}</h1>
              {statusPill && <Badge tone={statusPill.tone}>{statusPill.label}</Badge>}
            </div>
            <div class="view-subtitle">
              {status?.lastUpdate ? (
                <RelativeTime iso={status.lastUpdate} prefix="Updated" />
              ) : (
                <span>Waiting for telemetry</span>
              )}
              {isStale && <Badge tone="warn">Stale</Badge>}
            </div>
          </div>
          <div class="header-actions">
            <RefreshButton onClick={refresh} spinning={loading} />
            <SettingsButton onClick={() => navigate(ROUTES.settings)} />
          </div>
        </header>

        {loading && !status && (
          <div class="stack">
            <Skeleton height={164} />
            <Skeleton height={86} />
            <Skeleton height={100} />
            <Skeleton height={196} />
            <Skeleton height={108} />
          </div>
        )}

        {error && !status && <ErrorState message="Could not load vehicle status." onRetry={refresh} />}

        {status && (
          <div class="stack">
            {/* Battery Hero */}
            <Card className="battery-card">
              <div class="battery-hero">
                <div class="battery-hero__pct">
                  <span class="battery-hero__num num">{soc !== null ? formatNumber(soc, undefined, 0) : MISSING}</span>
                  {soc !== null && <span class="battery-hero__unit">%</span>}
                </div>
                <div class="battery-hero__meta">
                  <div class="battery-hero__range num">
                    {status.rangeKm ? formatNumber(status.rangeKm.value, 'km', 0) : MISSING}
                  </div>
                  <Badge tone={status.isCharging ? 'ok' : 'neutral'}>
                    {chargeStateLabel(
                      status.detailedChargeState?.value ?? null,
                      status.chargeState?.value ?? null,
                      status.isCharging,
                    )}
                  </Badge>
                </div>
              </div>

              <div
                class="battery-bar"
                role="progressbar"
                aria-valuenow={soc ?? 0}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  class={`battery-bar__fill battery-bar__fill--${batteryTone}`}
                  style={{ width: `${clampedSoc}%` }}
                />
                {clampedLimit !== null && (
                  <div
                    class="battery-bar__limit"
                    style={{ left: `${clampedLimit}%` }}
                    title={`Charge limit: ${formatNumber(clampedLimit, '%', 0)}`}
                  />
                )}
              </div>

              <div class="battery-footer">
                <span class="num">Limit {limit !== null ? formatNumber(limit, '%', 0) : MISSING}</span>
                {status.isCharging ? (
                  <span class="battery-charging-info num">
                    {status.chargeKind && (
                      <Badge tone={status.chargeKind === 'DC' ? 'suc' : 'info'}>{status.chargeKind}</Badge>
                    )}
                    <strong>{formatNumber(status.chargePowerKw?.value, 'kW', 1)}</strong>
                    {status.minutesToFull && <span>· {formatMinutes(status.minutesToFull.value)} left</span>}
                  </span>
                ) : (
                  <span class="num">{status.odometerKm ? formatNumber(status.odometerKm.value, 'km', 0) : ''}</span>
                )}
              </div>
              {liveChargeSpecs && <div class="battery-charge-specs num">{liveChargeSpecs}</div>}
            </Card>

            {/* Active Navigation (only while driving with a current, fresh route) */}
            {isActiveNavigation(status) && !isStale && (
              <Card title="Navigation" right={<Badge tone="info">Active route</Badge>}>
                <div class="nav-dest">
                  <span class="nav-dest__name">{destinationLabel(status.destination)}</span>
                  {status.minutesToArrival && status.minutesToArrival.value > 0 && (
                    <span class="nav-dest__eta">
                      ETA <strong class="num">{formatMinutes(status.minutesToArrival.value)}</strong>
                    </span>
                  )}
                </div>
                {navMeta && <div class="nav-meta num">{navMeta}</div>}
              </Card>
            )}

            {/* Security Card */}
            {sec && (
              <HapticButton wrapClassName="card-tap-wrap" class="card card--tap" onClick={() => setSheet('security')}>
                <div class="card__header">
                  <span class="card__title">Security</span>
                  <div class="card__right-inline">
                    {status.sentry && (
                      <Badge tone={SENTRY_LABELS[status.sentry.value].tone}>
                        {SENTRY_LABELS[status.sentry.value].label}
                      </Badge>
                    )}
                    <ChevronRight />
                  </div>
                </div>
                <div class="security-banner">
                  <span class={`status-dot status-dot--${sec.tone}`} aria-hidden="true" />
                  <div class="security-banner__copy">
                    <div class="security-banner__title">{sec.title}</div>
                    <div class="security-banner__sub">{sec.subtitle}</div>
                  </div>
                </div>
              </HapticButton>
            )}

            {/* Climate Card */}
            <HapticButton wrapClassName="card-tap-wrap" class="card card--tap" onClick={() => setSheet('climate')}>
              <div class="card__header">
                <span class="card__title">Climate</span>
                <div class="card__right-inline">
                  {status.climate.hvacPower && (
                    <Badge tone={HVAC_LABELS[status.climate.hvacPower.value].tone}>
                      {HVAC_LABELS[status.climate.hvacPower.value].label}
                    </Badge>
                  )}
                  <ChevronRight />
                </div>
              </div>
              {hasClimate ? (
                <>
                  <div class="climate-temps">
                    <div class="climate-temp">
                      <span class="climate-temp__label">Cabin</span>
                      <span class="climate-temp__val num">
                        {formatNumber(status.climate.insideTempC?.value, '°C', 1)}
                      </span>
                    </div>
                    <div class="climate-temp">
                      <span class="climate-temp__label">Outside</span>
                      <span class="climate-temp__val num">
                        {formatNumber(status.climate.outsideTempC?.value, '°C', 1)}
                      </span>
                    </div>
                  </div>
                  <div class="pills-row">
                    {status.climate.acEnabled?.value && <Badge tone="info">A/C on</Badge>}
                    {status.climate.keeper && status.climate.keeper.value !== 'Off' && (
                      <Badge tone="info">{KEEPER_LABELS[status.climate.keeper.value]}</Badge>
                    )}
                    {status.climate.defrost && status.climate.defrost.value !== 'Off' && (
                      <Badge tone="warn">{DEFROST_LABELS[status.climate.defrost.value]}</Badge>
                    )}
                    {status.climate.cabinOverheatProtection &&
                      status.climate.cabinOverheatProtection.value !== 'Off' && (
                        <Badge tone="neutral">
                          Overheat: {OVERHEAT_LABELS[status.climate.cabinOverheatProtection.value]}
                        </Badge>
                      )}
                  </div>
                </>
              ) : (
                <p class="card-empty">No climate data yet — readings appear once the car wakes.</p>
              )}
            </HapticButton>

            {/* Tires Card */}
            <HapticButton wrapClassName="card-tap-wrap" class="card card--tap" onClick={() => setSheet('tires')}>
              <div class="card__header">
                <span class="card__title">Tires</span>
                <div class="card__right-inline">
                  {tireSummary?.badge && (
                    <Badge tone={tireSummary.badge.tone}>
                      {tireSummary.badge.kind === 'stale' && tireSummary.latestUpdatedAt ? (
                        <RelativeTime iso={tireSummary.latestUpdatedAt} prefix="Last seen" />
                      ) : (
                        tireSummary.badge.label
                      )}
                    </Badge>
                  )}
                  <ChevronRight />
                </div>
              </div>
              {hasTires ? (
                <>
                  <TireDiagram tires={status.tires} lowThresholdBar={settings.tireLowPressureBar} />
                  {tireSummary?.showLastSeen && tireSummary.badge?.kind !== 'stale' && tireSummary.latestUpdatedAt && (
                    <div class="tire-last-seen">
                      <RelativeTime iso={tireSummary.latestUpdatedAt} prefix="Last seen" />
                    </div>
                  )}
                </>
              ) : (
                <p class="card-empty">{TIRES_EMPTY_COPY}</p>
              )}
            </HapticButton>

            {/* Battery & Health Card */}
            <HapticButton wrapClassName="card-tap-wrap" class="card card--tap" onClick={() => setSheet('battery')}>
              <div class="card__header">
                <span class="card__title">Battery</span>
                <div class="card__right-inline">
                  {status.battery.heaterOn?.value && <Badge tone="warn">Heater on</Badge>}
                  <ChevronRight />
                </div>
              </div>
              {hasBatteryDetails ? (
                <div class="metric-strip">
                  <div class="metric-strip__item">
                    <span class="metric-strip__label">Energy</span>
                    <span class="metric-strip__val num">
                      {status.battery.energyRemainingKwh
                        ? formatNumber(status.battery.energyRemainingKwh.value, 'kWh', 1)
                        : MISSING}
                    </span>
                    {status.battery.nominalFullPackKwh && (
                      <span class="metric-strip__sub num">
                        of {formatNumber(status.battery.nominalFullPackKwh.value, 'kWh', 1)}
                      </span>
                    )}
                  </div>
                  <div class="metric-strip__item">
                    <span class="metric-strip__label">Rated range</span>
                    <span class="metric-strip__val num">
                      {status.battery.ratedRangeKm ? formatNumber(status.battery.ratedRangeKm.value, 'km', 0) : MISSING}
                    </span>
                    <span class="metric-strip__sub">
                      {batterySeries.rangeAt100.length >= 2
                        ? `~${formatNumber(batterySeries.rangeAt100.at(-1)?.value, 'km', 0)} at 100%`
                        : 'Health trend'}
                    </span>
                  </div>
                  <div class="metric-strip__item">
                    <span class="metric-strip__label">Pack temp</span>
                    <span class="metric-strip__val num">
                      {status.battery.moduleTempMinC && status.battery.moduleTempMaxC
                        ? `${formatNumber(status.battery.moduleTempMinC.value, undefined, 0)}–${formatNumber(status.battery.moduleTempMaxC.value, '°C', 0)}`
                        : MISSING}
                    </span>
                    <span class="metric-strip__sub">{status.battery.heaterOn?.value ? 'Heating' : 'Normal'}</span>
                  </div>
                </div>
              ) : (
                <p class="card-empty">No battery telemetry yet — waiting for the next vehicle report.</p>
              )}
            </HapticButton>

            {/* Software & Alerts Card */}
            <HapticButton wrapClassName="card-tap-wrap" class="card card--tap" onClick={() => setSheet('software')}>
              <div class="card__header">
                <span class="card__title">Software &amp; Alerts</span>
                <div class="card__right-inline">
                  {activeAlerts.length > 0 && (
                    <Badge tone="warn">
                      {activeAlerts.length} alert{activeAlerts.length === 1 ? '' : 's'}
                    </Badge>
                  )}
                  {sw && <Badge tone={sw.tone}>{sw.label}</Badge>}
                  <ChevronRight />
                </div>
              </div>
              <div class="kv-list">
                <div class="kv-row">
                  <span class="kv-row__k">Firmware</span>
                  <span class="kv-row__v kv-row__v--mono">{status.firmware?.value ?? MISSING}</span>
                </div>
                {sw?.detail && (
                  <div class="kv-row">
                    <span class="kv-row__k">Update</span>
                    <span class="kv-row__v">{sw.detail}</span>
                  </div>
                )}
              </div>
              {activeAlerts.length > 0 && (
                <div class="inline-alerts">
                  {activeAlerts.slice(0, 2).map((a) => (
                    <div key={a.id} class="inline-alert">
                      <span class="status-dot status-dot--warn" aria-hidden="true" />
                      <span class="inline-alert__name">{alertLabel(a.name)}</span>
                      <span class="inline-alert__time">
                        <RelativeTime iso={a.started_at} />
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </HapticButton>
          </div>
        )}

        {/* Security Detail Sheet */}
        <Sheet
          open={sheet === 'security' && Boolean(status)}
          title="Security"
          subtitle={sec?.title}
          onClose={closeSheet}
        >
          {status && (
            <div class="stack">
              <div class="inset-group">
                <div class="kv-row">
                  <span class="kv-row__k">Doors lock</span>
                  <Badge
                    tone={
                      status.security.locked?.value === true
                        ? 'ok'
                        : status.security.locked?.value === false
                          ? 'danger'
                          : 'neutral'
                    }
                  >
                    {status.security.locked === null ? MISSING : status.security.locked.value ? 'Locked' : 'Unlocked'}
                  </Badge>
                </div>
                <div class="kv-row">
                  <span class="kv-row__k">Sentry Mode</span>
                  {status.security.sentry ? (
                    <Badge tone={SENTRY_LABELS[status.security.sentry.value].tone}>
                      {status.security.sentry.value}
                    </Badge>
                  ) : (
                    <span class="kv-row__v">{MISSING}</span>
                  )}
                </div>
                <div class="kv-row">
                  <span class="kv-row__k">Charge port door</span>
                  <span class="kv-row__v">
                    {status.security.chargePortOpen === null
                      ? MISSING
                      : status.security.chargePortOpen.value
                        ? 'Open'
                        : 'Closed'}
                  </span>
                </div>
              </div>

              <div class="sheet-section-label">Doors &amp; Trunks</div>
              {status.security.doors ? (
                <div class="inset-group">
                  {(
                    [
                      ['Driver front', status.security.doors.value.driverFront],
                      ['Passenger front', status.security.doors.value.passengerFront],
                      ['Rear left', status.security.doors.value.driverRear],
                      ['Rear right', status.security.doors.value.passengerRear],
                      ['Frunk', status.security.doors.value.frunk],
                      ['Trunk', status.security.doors.value.trunk],
                    ] as const
                  ).map(([label, isOpen]) => (
                    <div key={label} class="kv-row">
                      <span class="kv-row__k">{label}</span>
                      <Badge tone={isOpen ? 'danger' : 'ok'}>{isOpen ? 'Open' : 'Closed'}</Badge>
                    </div>
                  ))}
                </div>
              ) : (
                <p class="card-empty">No door status received yet.</p>
              )}

              <div class="sheet-section-label">Windows</div>
              <div class="inset-group">
                {(
                  [
                    ['Front left', status.security.windows.fd?.value ?? null],
                    ['Front right', status.security.windows.fp?.value ?? null],
                    ['Rear left', status.security.windows.rd?.value ?? null],
                    ['Rear right', status.security.windows.rp?.value ?? null],
                  ] as const
                ).map(([label, state]) => (
                  <div key={label} class="kv-row">
                    <span class="kv-row__k">{label}</span>
                    {state ? (
                      <Badge tone={WINDOW_LABELS[state].tone}>{WINDOW_LABELS[state].label}</Badge>
                    ) : (
                      <span class="kv-row__v">{MISSING}</span>
                    )}
                  </div>
                ))}
              </div>

              <HapticButton
                class="btn btn--full"
                onClick={() => {
                  closeSheet();
                  navigate(ROUTES.sentry);
                }}
              >
                Open Sentry event log
              </HapticButton>
            </div>
          )}
        </Sheet>

        {/* Climate Detail Sheet */}
        <Sheet open={sheet === 'climate' && Boolean(status)} title="Climate" onClose={closeSheet}>
          {status && (
            <div class="inset-group">
              <div class="kv-row">
                <span class="kv-row__k">Cabin temperature</span>
                <span class="kv-row__v num">{formatNumber(status.climate.insideTempC?.value, '°C', 1)}</span>
              </div>
              <div class="kv-row">
                <span class="kv-row__k">Outside temperature</span>
                <span class="kv-row__v num">{formatNumber(status.climate.outsideTempC?.value, '°C', 1)}</span>
              </div>
              <div class="kv-row">
                <span class="kv-row__k">HVAC power</span>
                <span class="kv-row__v">
                  {status.climate.hvacPower ? HVAC_LABELS[status.climate.hvacPower.value].label : MISSING}
                </span>
              </div>
              <div class="kv-row">
                <span class="kv-row__k">A/C</span>
                <span class="kv-row__v">
                  {status.climate.acEnabled === null ? MISSING : status.climate.acEnabled.value ? 'On' : 'Off'}
                </span>
              </div>
              <div class="kv-row">
                <span class="kv-row__k">Climate Keeper</span>
                <span class="kv-row__v">
                  {status.climate.keeper ? KEEPER_LABELS[status.climate.keeper.value] : MISSING}
                </span>
              </div>
              <div class="kv-row">
                <span class="kv-row__k">Defrost</span>
                <span class="kv-row__v">
                  {status.climate.defrost ? DEFROST_LABELS[status.climate.defrost.value] : MISSING}
                </span>
              </div>
              <div class="kv-row">
                <span class="kv-row__k">Cabin Overheat Protection</span>
                <span class="kv-row__v">
                  {status.climate.cabinOverheatProtection
                    ? OVERHEAT_LABELS[status.climate.cabinOverheatProtection.value]
                    : MISSING}
                </span>
              </div>
            </div>
          )}
        </Sheet>

        {/* Tires Detail Sheet */}
        <Sheet
          open={sheet === 'tires' && Boolean(status)}
          title="Tire Pressures"
          subtitle={`Low-pressure warning below ${formatNumber(settings.tireLowPressureBar, 'bar', 2)}`}
          onClose={closeSheet}
        >
          {status && (
            <div class="stack">
              {hasTires ? (
                <>
                  <TireDiagram tires={status.tires} lowThresholdBar={settings.tireLowPressureBar} />
                  {tireSummary?.showLastSeen && tireSummary.latestUpdatedAt && (
                    <div class="tire-last-seen">
                      <RelativeTime iso={tireSummary.latestUpdatedAt} prefix="Last seen" /> ·{' '}
                      {formatDateTime(tireSummary.latestUpdatedAt)}
                    </div>
                  )}
                  <div class="inset-group">
                    {tireEval.map((item) => (
                      <div key={item.corner} class="kv-row">
                        <span class="kv-row__k">{item.label}</span>
                        <div class="card__right-inline">
                          <span class="kv-row__v num">
                            {item.pressureBar !== null ? formatNumber(item.pressureBar, 'bar', 2) : MISSING}
                          </span>
                          {item.hard && <Badge tone="danger">Hard warning</Badge>}
                          {!item.hard && item.soft && <Badge tone="warn">Soft warning</Badge>}
                          {!item.hard && !item.soft && item.low && <Badge tone="warn">Low</Badge>}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p class="card-empty">{TIRES_EMPTY_COPY}</p>
              )}
              <HapticButton
                class="btn btn--full"
                onClick={() => {
                  closeSheet();
                  navigate(ROUTES.settings);
                }}
              >
                Adjust warning threshold in Settings
              </HapticButton>
            </div>
          )}
        </Sheet>

        {/* Battery & Health Detail Sheet */}
        <Sheet open={sheet === 'battery' && Boolean(status)} title="Battery & Health" onClose={closeSheet}>
          {status && (
            <div class="stack">
              <div class="inset-group">
                <div class="kv-row">
                  <span class="kv-row__k">State of charge</span>
                  <span class="kv-row__v num">{formatNumber(status.battery.percent?.value, '%', 1)}</span>
                </div>
                <div class="kv-row">
                  <span class="kv-row__k">Estimated range</span>
                  <span class="kv-row__v num">{formatNumber(status.battery.rangeKm?.value, 'km', 0)}</span>
                </div>
                <div class="kv-row">
                  <span class="kv-row__k">Rated range</span>
                  <span class="kv-row__v num">{formatNumber(status.battery.ratedRangeKm?.value, 'km', 0)}</span>
                </div>
                <div class="kv-row">
                  <span class="kv-row__k">Energy remaining</span>
                  <span class="kv-row__v num">{formatNumber(status.battery.energyRemainingKwh?.value, 'kWh', 1)}</span>
                </div>
                <div class="kv-row">
                  <span class="kv-row__k">Nominal full pack</span>
                  <span class="kv-row__v num">{formatNumber(status.battery.nominalFullPackKwh?.value, 'kWh', 2)}</span>
                </div>
                <div class="kv-row">
                  <span class="kv-row__k">Module temp (min / max)</span>
                  <span class="kv-row__v num">
                    {status.battery.moduleTempMinC && status.battery.moduleTempMaxC
                      ? `${formatNumber(status.battery.moduleTempMinC.value, '°C', 1)} / ${formatNumber(status.battery.moduleTempMaxC.value, '°C', 1)}`
                      : MISSING}
                  </span>
                </div>
                <div class="kv-row">
                  <span class="kv-row__k">Battery heater</span>
                  <span class="kv-row__v">
                    {status.battery.heaterOn === null ? MISSING : status.battery.heaterOn.value ? 'On' : 'Off'}
                  </span>
                </div>
              </div>

              <div class="sheet-section-label">Estimated range at 100% (daily ≥ 50% SoC)</div>
              <div class="inset-group">
                <LineChart
                  points={batterySeries.rangeAt100}
                  unit="km"
                  color="var(--accent)"
                  emptyLabel="Not enough history yet — daily snapshots appear after a few days above 50% SoC."
                />
              </div>

              {batterySeries.nominalPack.length >= 2 && (
                <>
                  <div class="sheet-section-label">Nominal full pack (kWh)</div>
                  <div class="inset-group">
                    <LineChart points={batterySeries.nominalPack} unit="kWh" color="var(--ok)" />
                  </div>
                </>
              )}
            </div>
          )}
        </Sheet>

        {/* Software & Alerts Detail Sheet */}
        <Sheet open={sheet === 'software' && Boolean(status)} title="Software & Alerts" onClose={closeSheet}>
          {status && (
            <div class="stack">
              <div class="sheet-section-label">Software</div>
              <div class="inset-group">
                <div class="kv-row">
                  <span class="kv-row__k">Installed version</span>
                  <span class="kv-row__v kv-row__v--mono">{status.software.version?.value ?? MISSING}</span>
                </div>
                {status.software.updateVersion?.value && (
                  <div class="kv-row">
                    <span class="kv-row__k">Available version</span>
                    <span class="kv-row__v kv-row__v--mono">{status.software.updateVersion.value}</span>
                  </div>
                )}
                {status.software.downloadPercent !== null && (
                  <div class="kv-row">
                    <span class="kv-row__k">Download progress</span>
                    <span class="kv-row__v num">{formatNumber(status.software.downloadPercent.value, '%', 0)}</span>
                  </div>
                )}
                {status.software.updateInProgress?.value && status.software.installPercent !== null && (
                  <div class="kv-row">
                    <span class="kv-row__k">Install progress</span>
                    <span class="kv-row__v num">{formatNumber(status.software.installPercent.value, '%', 0)}</span>
                  </div>
                )}
                {status.software.scheduledStart?.value && (
                  <div class="kv-row">
                    <span class="kv-row__k">Scheduled start</span>
                    <span class="kv-row__v">{formatTeslaTimestamp(status.software.scheduledStart.value)}</span>
                  </div>
                )}
                {status.software.expectedDurationMinutes !== null && (
                  <div class="kv-row">
                    <span class="kv-row__k">Expected duration</span>
                    <span class="kv-row__v num">{formatMinutes(status.software.expectedDurationMinutes.value)}</span>
                  </div>
                )}
                {status.gear && (
                  <div class="kv-row">
                    <span class="kv-row__k">Gear</span>
                    <span class="kv-row__v">{GEAR_LABELS[status.gear.value]}</span>
                  </div>
                )}
              </div>

              <div class="sheet-section-label">Active Alerts ({activeAlerts.length})</div>
              {activeAlerts.length > 0 ? (
                <div class="inset-group">
                  {activeAlerts.map((a) => {
                    const aud = audienceBadge(a.audiences);
                    return (
                      <div key={a.id} class="alert-row">
                        <div class="alert-row__top">
                          <span class="alert-row__title">{alertLabel(a.name)}</span>
                          {aud && <Badge tone={aud.tone}>{aud.label}</Badge>}
                        </div>
                        <div class="alert-row__meta">
                          <span class="kv-row__v--mono">{a.name}</span>
                          <span>· Started {formatDateTime(a.started_at)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p class="card-empty">No active vehicle alerts.</p>
              )}

              <div class="sheet-section-label">Recent History</div>
              {endedAlerts.length > 0 ? (
                <div class="inset-group">
                  {endedAlerts.map((a) => {
                    const aud = audienceBadge(a.audiences);
                    return (
                      <div key={a.id} class="alert-row alert-row--ended">
                        <div class="alert-row__top">
                          <span class="alert-row__title">{alertLabel(a.name)}</span>
                          {aud && <Badge tone="neutral">{aud.label}</Badge>}
                        </div>
                        <div class="alert-row__meta">
                          <span>{formatDateTime(a.started_at)}</span>
                          {a.ended_at && <span>→ {formatDateTime(a.ended_at)}</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p class="card-empty">No vehicle alerts recorded.</p>
              )}
            </div>
          )}
        </Sheet>
      </div>
    </PullToRefresh>
  );
}
