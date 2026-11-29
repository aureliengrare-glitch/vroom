import { useMemo } from 'preact/hooks';
import { type Destination, type Gear, parseLatest, type SentryState } from '../../shared/signals.ts';
import { apiGet } from '../api.ts';
import {
  Badge,
  type BadgeTone,
  Card,
  ErrorState,
  RefreshButton,
  RelativeTime,
  Skeleton,
  StatTile,
} from '../components/Ui.tsx';
import { formatMinutes, formatNumber, MISSING } from '../lib/format.ts';
import { usePolling } from '../lib/use-polling.ts';

const POLL_MS = 30_000;
const STALE_MS = 15 * 60_000;

const SENTRY_LABELS: Record<SentryState, { label: string; tone: BadgeTone }> = {
  Off: { label: 'Sentry off', tone: 'neutral' },
  Idle: { label: 'Sentry idle', tone: 'neutral' },
  Armed: { label: 'Sentry armed', tone: 'ok' },
  Aware: { label: 'Sentry aware', tone: 'warn' },
  Panic: { label: 'Sentry alarm', tone: 'accent' },
  Quiet: { label: 'Sentry quiet', tone: 'info' },
};

const GEAR_LABELS: Record<Gear, string> = {
  P: 'Park (P)',
  R: 'Reverse (R)',
  N: 'Neutral (N)',
  D: 'Drive (D)',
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

function chargeStateLabel(detailed: string | null, raw: string | null, isCharging: boolean): string {
  if (isCharging) return 'Charging';
  if (detailed && detailed in CHARGE_STATE_LABELS) return CHARGE_STATE_LABELS[detailed] as string;
  if (raw && raw in CHARGE_STATE_LABELS) return CHARGE_STATE_LABELS[raw] as string;
  return detailed ?? raw ?? MISSING;
}

/** Destination name, or its coordinates when only DestinationLocation is known. */
function destinationLabel(destination: Destination): string {
  const { name, location } = destination;
  if (name) return name;
  return location ? `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}` : MISSING;
}

export function LiveView() {
  const { data, error, loading, refresh } = usePolling((signal) => apiGet('latest', {}, signal), POLL_MS);

  const status = useMemo(() => (data ? parseLatest(data.vin, data.latest) : null), [data]);

  const isStale = useMemo(() => {
    if (!status?.lastUpdate) return false;
    const ms = Date.parse(status.lastUpdate);
    return Number.isFinite(ms) && Date.now() - ms > STALE_MS;
  }, [status?.lastUpdate]);

  const soc = status?.batteryPercent?.value ?? null;
  const limit = status?.chargeLimitPercent?.value ?? null;
  const clampedSoc = soc !== null ? Math.min(100, Math.max(0, soc)) : 0;
  const clampedLimit = limit !== null ? Math.min(100, Math.max(0, limit)) : null;

  const batteryTone =
    soc === null ? 'neutral' : status?.isCharging ? 'ok' : soc <= 20 ? 'accent' : soc <= 35 ? 'warn' : 'ok';

  // Secondary navigation facts, e.g. "4 km to go · 76% battery on arrival · +2 min in traffic".
  const navMeta = [
    status?.distanceToArrivalKm ? `${formatNumber(status.distanceToArrivalKm.value, 'km', 0)} to go` : null,
    status?.expectedArrivalPercent
      ? `${formatNumber(status.expectedArrivalPercent.value, '%', 0)} battery on arrival`
      : null,
    status?.trafficDelayMinutes?.value ? `+${formatMinutes(status.trafficDelayMinutes.value)} in traffic` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div class="view">
      <header class="view-header">
        <div>
          <h1>Status</h1>
          <div class="view-subtitle">
            {status?.lastUpdate ? (
              <RelativeTime iso={status.lastUpdate} prefix="Updated" />
            ) : (
              <span>Waiting for data</span>
            )}
            {isStale && <Badge tone="warn">Stale</Badge>}
          </div>
        </div>
        <RefreshButton onClick={refresh} spinning={loading} />
      </header>

      {loading && !status && (
        <div class="stack">
          <Skeleton height={168} />
          <div class="grid-2">
            <Skeleton height={84} />
            <Skeleton height={84} />
            <Skeleton height={84} />
            <Skeleton height={84} />
          </div>
        </div>
      )}

      {error && !status && <ErrorState message="Could not load vehicle status." onRetry={refresh} />}

      {status && (
        <div class="stack">
          <Card className="battery-card">
            <div class="battery-hero">
              <div class="battery-hero__pct">
                <span class="battery-hero__num">{soc !== null ? formatNumber(soc, undefined, 0) : MISSING}</span>
                {soc !== null && <span class="battery-hero__unit">%</span>}
              </div>
              <div class="battery-hero__meta">
                <div class="battery-hero__range">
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

            <div class="battery-bar" role="progressbar" aria-valuenow={soc ?? 0} aria-valuemin={0} aria-valuemax={100}>
              <div class={`battery-bar__fill battery-bar__fill--${batteryTone}`} style={{ width: `${clampedSoc}%` }} />
              {clampedLimit !== null && (
                <div
                  class="battery-bar__limit"
                  style={{ left: `${clampedLimit}%` }}
                  title={`Limit: ${formatNumber(clampedLimit, '%', 0)}`}
                />
              )}
            </div>

            <div class="battery-footer">
              <span>Limit: {limit !== null ? formatNumber(limit, '%', 0) : MISSING}</span>
              {status.isCharging && (
                <span class="battery-charging-info">
                  {status.chargeKind && (
                    <Badge tone={status.chargeKind === 'DC' ? 'accent' : 'info'}>{status.chargeKind}</Badge>
                  )}
                  <strong>{formatNumber(status.chargePowerKw?.value, 'kW', 1)}</strong>
                  {status.minutesToFull && <span>· {formatMinutes(status.minutesToFull.value)} left</span>}
                </span>
              )}
            </div>
          </Card>

          {status.destination && (
            <Card title="Navigation">
              <div class="nav-dest">
                <span class="nav-dest__name">{destinationLabel(status.destination)}</span>
                {status.minutesToArrival && (
                  <span class="nav-dest__eta">
                    ETA <strong>{formatMinutes(status.minutesToArrival.value)}</strong>
                  </span>
                )}
              </div>
              {navMeta && <div class="nav-meta">{navMeta}</div>}
            </Card>
          )}

          <div class="pills-row">
            <Badge tone={status.locked?.value === true ? 'ok' : status.locked?.value === false ? 'warn' : 'neutral'}>
              {status.locked === null ? 'Lock: —' : status.locked.value ? 'Locked' : 'Unlocked'}
            </Badge>
            {status.sentry ? (
              <Badge tone={SENTRY_LABELS[status.sentry.value].tone}>{SENTRY_LABELS[status.sentry.value].label}</Badge>
            ) : (
              <Badge tone="neutral">Sentry: —</Badge>
            )}
            {status.gear && <Badge tone="neutral">{GEAR_LABELS[status.gear.value]}</Badge>}
          </div>

          <div class="grid-2">
            <StatTile label="Inside" value={formatNumber(status.insideTempC?.value, '°C', 1)} />
            <StatTile label="Outside" value={formatNumber(status.outsideTempC?.value, '°C', 1)} />
            <StatTile
              label="Speed"
              value={formatNumber(status.speedKmh?.value, 'km/h', 0)}
              sub={status.gear ? `Gear ${status.gear.value}` : null}
            />
            <StatTile label="Odometer" value={formatNumber(status.odometerKm?.value, 'km', 0)} />
          </div>

          <Card title="Vehicle">
            <div class="kv-list">
              <div class="kv-row">
                <span class="kv-row__k">Software version</span>
                <span class="kv-row__v kv-row__v--mono">{status.firmware?.value ?? MISSING}</span>
              </div>
              <div class="kv-row">
                <span class="kv-row__k">Location</span>
                <span class="kv-row__v">
                  {status.location
                    ? `${status.location.value.lat.toFixed(4)}, ${status.location.value.lon.toFixed(4)}`
                    : MISSING}
                </span>
              </div>
            </div>
          </Card>

          {status.alerts.length > 0 && (
            <Card title="Active alerts" right={<Badge tone="warn">{status.alerts.length}</Badge>}>
              <ul class="alert-list">
                {status.alerts.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
