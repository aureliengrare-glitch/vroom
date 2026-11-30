import { useId } from 'preact/hooks';
import { CHARGER_CLASSES, type ChargerClass, chargerClassLabel } from '../../shared/charging.ts';
import { t } from '../../shared/i18n/runtime.ts';
import type { ParkingCause } from '../../shared/upstream-types.ts';
import {
  type BucketPoint,
  type MonthlySourceShare,
  PARKING_CAUSES,
  type ParkingCauseShare,
  parkingCauseLabel,
  type TimeSeriesPoint,
} from '../lib/aggregate.ts';
import { formatDate, formatNumber } from '../lib/format.ts';

export function LineChart({
  points,
  unit = '%',
  minY,
  maxY,
  color = 'var(--ok)',
  emptyLabel = 'No data available',
}: {
  points: readonly TimeSeriesPoint[];
  unit?: string;
  minY?: number;
  maxY?: number;
  color?: string;
  emptyLabel?: string;
}) {
  const gradId = useId();
  if (points.length < 2) {
    return <p class="chart-empty">{emptyLabel}</p>;
  }

  const values = points.map((p) => p.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const padY = Math.max(1, (rawMax - rawMin) * 0.15);
  const lo = minY ?? Math.floor(rawMin - padY);
  const hi = maxY ?? Math.ceil(rawMax + padY);

  const width = 320;
  const height = 152;
  const padL = 36;
  const padR = 8;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const firstTs = points[0]?.ts ?? 0;
  const lastTs = points[points.length - 1]?.ts ?? firstTs + 1;
  const spanTs = Math.max(1, lastTs - firstTs);
  const spanY = Math.max(1, hi - lo);

  const coords = points.map((p) => {
    const x = padL + ((p.ts - firstTs) / spanTs) * plotW;
    const clamped = Math.min(hi, Math.max(lo, p.value));
    const y = padT + plotH - ((clamped - lo) / spanY) * plotH;
    return { x, y };
  });

  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const firstCoord = coords[0];
  const lastCoord = coords[coords.length - 1];
  const areaPath =
    firstCoord && lastCoord
      ? `${linePath} L${lastCoord.x.toFixed(1)},${(padT + plotH).toFixed(1)} L${firstCoord.x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : '';

  const gridValues = [lo, Math.round((lo + hi) / 2), hi];
  const startLabel = formatDate(new Date(firstTs).toISOString());
  const endLabel = formatDate(new Date(lastTs).toISOString());

  return (
    <svg class="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Line chart (${unit})`}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color={color} stop-opacity="0.28" />
          <stop offset="100%" stop-color={color} stop-opacity="0.02" />
        </linearGradient>
      </defs>
      {gridValues.map((val) => {
        const y = padT + plotH - ((val - lo) / spanY) * plotH;
        return (
          <g key={val}>
            <line x1={padL} y1={y} x2={width - padR} y2={y} class="chart-grid" />
            <text x={padL - 6} y={y + 3} text-anchor="end" class="chart-axis">
              {val}
            </text>
          </g>
        );
      })}
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path d={linePath} fill="none" stroke={color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      <text x={padL} y={height - 5} text-anchor="start" class="chart-axis">
        {startLabel}
      </text>
      <text x={width - padR} y={height - 5} text-anchor="end" class="chart-axis">
        {endLabel}
      </text>
    </svg>
  );
}

export function BarChart({
  buckets,
  unit,
  color = 'var(--accent)',
  emptyLabel = 'No data in this period',
}: {
  buckets: readonly BucketPoint[];
  unit: string;
  color?: string;
  emptyLabel?: string;
}) {
  const maxVal = Math.max(0, ...buckets.map((b) => b.value));
  const total = buckets.reduce((acc, b) => acc + b.value, 0);

  if (buckets.length === 0 || maxVal === 0) {
    return <p class="chart-empty">{emptyLabel}</p>;
  }

  const width = 320;
  const height = 148;
  const padL = 34;
  const padR = 8;
  const padT = 14;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const step = plotW / buckets.length;
  const barW = Math.max(4, step * 0.64);
  const labelEvery = buckets.length > 10 ? 3 : 2;

  return (
    <div>
      <div class="chart-summary">
        Total: <strong class="num">{formatNumber(total, unit, 1)}</strong>
      </div>
      <svg class="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Bar chart (${unit})`}>
        <line x1={padL} y1={padT} x2={width - padR} y2={padT} class="chart-grid" />
        <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} class="chart-grid" />
        <text x={padL - 5} y={padT + 4} text-anchor="end" class="chart-axis">
          {Math.ceil(maxVal)}
        </text>
        <text x={padL - 5} y={padT + plotH + 3} text-anchor="end" class="chart-axis">
          0
        </text>
        {buckets.map((b, i) => {
          const h = (b.value / maxVal) * plotH;
          const x = padL + i * step + (step - barW) / 2;
          const y = padT + plotH - h;
          const showLabel = i === 0 || i === buckets.length - 1 || i % labelEvery === 0;
          return (
            <g key={b.key}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={Math.max(1, h)}
                rx="3"
                fill={color}
                opacity={b.value > 0 ? 0.9 : 0.2}
              >
                <title>{`${b.label}: ${formatNumber(b.value, unit, 1)}`}</title>
              </rect>
              {showLabel && (
                <text x={x + barW / 2} y={height - 6} text-anchor="middle" class="chart-axis">
                  {b.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

const SHARE_COLORS: Record<ChargerClass, string> = {
  home: 'var(--ok)',
  supercharger: 'var(--suc)',
  dc: 'var(--info)',
  ac_other: 'var(--muted)',
};

export function ChargingShareBar({ shares }: { shares: Record<ChargerClass, MonthlySourceShare> }) {
  const active = CHARGER_CLASSES.map((cls) => shares[cls]).filter((s) => s.kwh > 0);
  if (active.length === 0) {
    return <p class="chart-empty">{t('stats.noChargingMonth')}</p>;
  }
  const totalKwh = active.reduce((sum, s) => sum + s.kwh, 0);

  return (
    <div class="share">
      <div class="share__bar" role="img" aria-label={t('stats.chargingShareTitle')}>
        {active.map((s) => (
          <div
            key={s.cls}
            class="share__seg"
            style={{ width: `${(s.kwh / totalKwh) * 100}%`, backgroundColor: SHARE_COLORS[s.cls] }}
            title={`${chargerClassLabel(s.cls)}: ${formatNumber(s.kwh, 'kWh', 1)} (${s.pct}%)`}
          />
        ))}
      </div>
      <div class="share__legend">
        {active.map((s) => (
          <div key={s.cls} class="share__item">
            <span class="share__dot" style={{ backgroundColor: SHARE_COLORS[s.cls] }} aria-hidden="true" />
            <span class="share__name">{chargerClassLabel(s.cls)}</span>
            <span class="share__val num">
              {formatNumber(s.kwh, 'kWh', 1)} · {s.pct}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const PARKING_CAUSE_COLORS: Record<ParkingCause, string> = {
  sentry: 'var(--warn)',
  climate: 'var(--info)',
  overheat_protection: 'var(--danger)',
  standby: 'var(--muted)',
};

export function ParkingDrainCauseBar({ byCause }: { byCause: Record<ParkingCause, ParkingCauseShare> }) {
  const active = PARKING_CAUSES.map((c) => byCause[c]).filter((s) => s.kwh > 0 || s.sessions > 0);
  const totalKwh = active.reduce((sum, s) => sum + s.kwh, 0);
  if (active.length === 0 || totalKwh <= 0) {
    return <p class="chart-empty">{t('stats.noParkingMonth')}</p>;
  }

  return (
    <div class="share">
      <div class="share__bar" role="img" aria-label={t('stats.parkingShareTitle')}>
        {active
          .filter((s) => s.kwh > 0)
          .map((s) => (
            <div
              key={s.cause}
              class="share__seg"
              style={{ width: `${(s.kwh / totalKwh) * 100}%`, backgroundColor: PARKING_CAUSE_COLORS[s.cause] }}
              title={`${parkingCauseLabel(s.cause)}: ${formatNumber(s.kwh, 'kWh', 1)} (${s.pct}%)`}
            />
          ))}
      </div>
      <div class="share__legend">
        {active
          .filter((s) => s.kwh > 0)
          .map((s) => (
            <div key={s.cause} class="share__item">
              <span class="share__dot" style={{ backgroundColor: PARKING_CAUSE_COLORS[s.cause] }} aria-hidden="true" />
              <span class="share__name">{parkingCauseLabel(s.cause)}</span>
              <span class="share__val num">
                {formatNumber(s.kwh, 'kWh', 1)} · {s.pct}%
              </span>
            </div>
          ))}
      </div>
    </div>
  );
}
