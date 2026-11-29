import type { BucketPoint, TimeSeriesPoint } from '../lib/aggregate.ts';
import { formatDate, formatNumber } from '../lib/format.ts';

export function LineChart({
  points,
  unit = '%',
  minY = 0,
  maxY = 100,
  emptyLabel = 'No data available',
}: {
  points: readonly TimeSeriesPoint[];
  unit?: string;
  minY?: number;
  maxY?: number;
  emptyLabel?: string;
}) {
  if (points.length < 2) {
    return <p class="chart-empty">{emptyLabel}</p>;
  }

  const width = 320;
  const height = 150;
  const padL = 32;
  const padR = 8;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const firstTs = points[0]?.ts ?? 0;
  const lastTs = points[points.length - 1]?.ts ?? firstTs + 1;
  const spanTs = Math.max(1, lastTs - firstTs);
  const spanY = Math.max(1, maxY - minY);

  const coords = points.map((p) => {
    const x = padL + ((p.ts - firstTs) / spanTs) * plotW;
    const clamped = Math.min(maxY, Math.max(minY, p.value));
    const y = padT + plotH - ((clamped - minY) / spanY) * plotH;
    return { x, y };
  });

  const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const firstCoord = coords[0];
  const lastCoord = coords[coords.length - 1];
  const areaPath =
    firstCoord && lastCoord
      ? `${linePath} L${lastCoord.x.toFixed(1)},${(padT + plotH).toFixed(1)} L${firstCoord.x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : '';

  const gridValues = [minY, Math.round((minY + maxY) / 2), maxY];
  const startLabel = formatDate(new Date(firstTs).toISOString());
  const endLabel = formatDate(new Date(lastTs).toISOString());

  return (
    <svg class="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Graphique ${unit}`}>
      <defs>
        <linearGradient id="socAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#3ccf7a" stop-opacity="0.32" />
          <stop offset="100%" stop-color="#3ccf7a" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      {gridValues.map((val) => {
        const y = padT + plotH - ((val - minY) / spanY) * plotH;
        return (
          <g key={val}>
            <line x1={padL} y1={y} x2={width - padR} y2={y} class="chart-grid" />
            <text x={padL - 5} y={y + 3} text-anchor="end" class="chart-axis">
              {val}
            </text>
          </g>
        );
      })}
      <path d={areaPath} fill="url(#socAreaGrad)" />
      <path d={linePath} fill="none" stroke="#3ccf7a" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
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
  color = '#2ec4b6',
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
        Total : <strong>{formatNumber(total, unit, 1)}</strong>
      </div>
      <svg class="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Histogramme ${unit}`}>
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
                <title>{`${b.label} : ${formatNumber(b.value, unit, 1)}`}</title>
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
