import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CHARGER_CLASSES, type ChargerClass, chargerClassLabel } from '../../shared/charging.ts';
import type { ParkingCause } from '../../shared/upstream-types.ts';
import {
  type BucketPoint,
  type MonthlySourceShare,
  PARKING_CAUSES,
  type ParkingCauseShare,
  parkingCauseLabel,
  type TimeSeriesPoint,
} from '../lib/aggregate.ts';
import {
  clientXToRatio,
  clientXToSvgX,
  decideGestureAxis,
  findNearestBarIndex,
  findNearestLinePointIndex,
  findNearestShareSegmentIndex,
  formatBucketPeriod,
  formatLineTimestamp,
  type GestureMode,
  HOLD_SCRUB_DELAY_MS,
  type RectLike,
  shareSegmentAnchorPct,
  tooltipPositionStyle,
} from '../lib/chart-scrub.ts';
import { formatDate, formatNumber } from '../lib/format.ts';
import { triggerHaptic } from '../lib/haptics.ts';
import { useT } from '../lib/i18n.tsx';

interface GestureState {
  mode: GestureMode;
  pointerId: number | null;
  pointerType: string;
  startX: number;
  startY: number;
  captured: boolean;
  holdTimer: ReturnType<typeof setTimeout> | null;
}

function trySetPointerCapture(el: Element | null, pointerId: number): void {
  if (!el || typeof el.setPointerCapture !== 'function') return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Synthetic events or already-released pointers can throw NotFoundError.
  }
}

function tryReleasePointerCapture(el: Element | null, pointerId: number | null): void {
  if (!el || pointerId === null || typeof el.releasePointerCapture !== 'function') return;
  try {
    if (typeof el.hasPointerCapture !== 'function' || el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Ignore if capture was already released.
  }
}

/**
 * Shared touch/pointer + keyboard scrubbing controller for all Stats charts.
 *
 * iOS Safari / PWA ergonomics:
 * - Relies on `touch-action: pan-y` on the surface and never calls `preventDefault()` on
 *   `pointerdown`/`touchstart`, so vertical scrolling and pull-to-refresh work natively.
 * - Locks into horizontal scrubbing only after `SCRUB_THRESHOLD_PX` horizontal movement
 *   (with `|dx| >= |dy|`) or a brief stationary press-and-hold; vertical movement locks into
 *   `'scrolling'` and dismisses any tooltip.
 * - Dismisses on finger/pointer release after scrubbing, on `pointercancel`, on tapping
 *   outside the chart, or on Escape / blur.
 */
function useChartScrub<T extends Element>({
  itemCount,
  resolveIndex,
  resetKey,
}: {
  itemCount: number;
  resolveIndex: (clientX: number, rect: RectLike) => number;
  resetKey?: string | number | undefined;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<T | null>(null);
  const resolveRef = useRef(resolveIndex);
  resolveRef.current = resolveIndex;

  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const activeIndexRef = useRef<number | null>(null);
  const pinnedRef = useRef(false);
  const gestureRef = useRef<GestureState>({
    mode: 'idle',
    pointerId: null,
    pointerType: '',
    startX: 0,
    startY: 0,
    captured: false,
    holdTimer: null,
  });

  const clearHoldTimer = () => {
    if (gestureRef.current.holdTimer !== null) {
      clearTimeout(gestureRef.current.holdTimer);
      gestureRef.current.holdTimer = null;
    }
  };

  const ensureCapture = (pointerId: number | null) => {
    if (pointerId === null || gestureRef.current.captured) return;
    gestureRef.current.captured = true;
    trySetPointerCapture(surfaceRef.current, pointerId);
  };

  const updateIndex = (rawNext: number | null, haptic: boolean) => {
    const next = rawNext !== null && rawNext >= 0 && rawNext < itemCount ? rawNext : null;
    if (haptic && next !== null && next !== activeIndexRef.current) {
      triggerHaptic(6);
    }
    if (next !== activeIndexRef.current) {
      activeIndexRef.current = next;
      setActiveIndex(next);
    }
  };

  const resetGesture = (dismiss: boolean) => {
    clearHoldTimer();
    tryReleasePointerCapture(surfaceRef.current, gestureRef.current.pointerId);
    gestureRef.current = {
      mode: 'idle',
      pointerId: null,
      pointerType: '',
      startX: 0,
      startY: 0,
      captured: false,
      holdTimer: null,
    };
    if (dismiss) {
      pinnedRef.current = false;
      updateIndex(null, false);
    }
  };

  const resolveAtClientX = (clientX: number): number => {
    const el = surfaceRef.current;
    if (!el || itemCount <= 0) return -1;
    const rect = el.getBoundingClientRect();
    return resolveRef.current(clientX, rect);
  };

  const prevResetKeyRef = useRef(resetKey);

  // Reset active state if the selected month changes or active index is out of range for new data.
  useEffect(() => {
    const keyChanged = prevResetKeyRef.current !== resetKey;
    prevResetKeyRef.current = resetKey;
    if (keyChanged || itemCount <= 0 || (activeIndexRef.current ?? -1) >= itemCount) {
      pinnedRef.current = false;
      if (activeIndexRef.current !== null) {
        activeIndexRef.current = null;
        setActiveIndex(null);
      }
    }
  }, [itemCount, resetKey]);

  useEffect(() => () => clearHoldTimer(), []);

  // Non-passive touchmove listener: prevents diagonal scroll drift and PullToRefresh ONLY after
  // horizontal scrubbing is confirmed. Never prevents vertical scrolling or touchstart.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || typeof surface.addEventListener !== 'function') return;
    const onTouchMove = (e: Event) => {
      const te = e as TouchEvent;
      const g = gestureRef.current;
      if (te.touches && te.touches.length > 1) {
        clearHoldTimer();
        g.mode = 'scrolling';
        pinnedRef.current = false;
        updateIndex(null, false);
        return;
      }
      if (g.mode === 'pending' && te.touches && te.touches.length === 1) {
        const touch = te.touches[0];
        if (touch) {
          const axis = decideGestureAxis(touch.clientX - g.startX, touch.clientY - g.startY);
          if (axis === 'scrubbing') {
            clearHoldTimer();
            g.mode = 'scrubbing';
            pinnedRef.current = false;
            ensureCapture(g.pointerId);
            te.preventDefault();
            te.stopPropagation();
            return;
          }
          if (axis === 'scrolling') {
            clearHoldTimer();
            g.mode = 'scrolling';
            pinnedRef.current = false;
            updateIndex(null, false);
            return;
          }
        }
      }
      if (g.mode === 'scrubbing') {
        te.preventDefault();
        te.stopPropagation();
      }
    };
    surface.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      surface.removeEventListener('touchmove', onTouchMove);
    };
  }, [itemCount]);

  // Dismiss when the user taps outside the chart or presses Escape.
  useLayoutEffect(() => {
    if (activeIndex === null || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return;
    }
    const doc = document;
    const onDocPointerDown = (e: Event) => {
      const root = rootRef.current;
      if (!root) return;
      const target = e.target as Node | null;
      if (target && typeof root.contains === 'function' && root.contains(target)) return;
      pinnedRef.current = false;
      updateIndex(null, false);
    };
    const onDocKeyDown = (e: Event) => {
      if ((e as KeyboardEvent).key === 'Escape') {
        pinnedRef.current = false;
        updateIndex(null, false);
      }
    };
    doc.addEventListener('pointerdown', onDocPointerDown);
    doc.addEventListener('keydown', onDocKeyDown);
    return () => {
      doc.removeEventListener('pointerdown', onDocPointerDown);
      doc.removeEventListener('keydown', onDocKeyDown);
    };
  }, [activeIndex]);

  const onPointerDown = (e: PointerEvent) => {
    if (itemCount <= 0) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const g = gestureRef.current;
    if (g.pointerId !== null && g.pointerId !== e.pointerId) return;

    clearHoldTimer();
    const nextGesture: GestureState = {
      mode: 'pending',
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      captured: false,
      holdTimer: null,
    };
    gestureRef.current = nextGesture;

    if (e.pointerType === 'mouse') {
      nextGesture.mode = 'scrubbing';
      pinnedRef.current = false;
      ensureCapture(e.pointerId);
      updateIndex(resolveAtClientX(e.clientX), false);
      return;
    }

    // Touch / pen: do NOT preventDefault or capture on pointerdown so vertical scrolling stays native.
    // Holding still briefly also enters scrub mode (and still dismisses on finger release).
    nextGesture.holdTimer = setTimeout(() => {
      const cur = gestureRef.current;
      if (cur.mode !== 'pending' || cur.pointerId !== e.pointerId) return;
      cur.holdTimer = null;
      cur.mode = 'scrubbing';
      pinnedRef.current = false;
      ensureCapture(e.pointerId);
      updateIndex(resolveAtClientX(cur.startX), true);
    }, HOLD_SCRUB_DELAY_MS);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (itemCount <= 0) return;
    const g = gestureRef.current;

    if (g.pointerId === null) {
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        pinnedRef.current = false;
        updateIndex(resolveAtClientX(e.clientX), false);
      }
      return;
    }
    if (e.pointerId !== g.pointerId) return;
    if (g.mode === 'scrolling') return;

    if (g.mode === 'pending') {
      const axis = decideGestureAxis(e.clientX - g.startX, e.clientY - g.startY);
      if (axis === 'pending') return;
      clearHoldTimer();
      if (axis === 'scrolling') {
        g.mode = 'scrolling';
        pinnedRef.current = false;
        updateIndex(null, false);
        return;
      }
      g.mode = 'scrubbing';
      pinnedRef.current = false;
    }

    ensureCapture(e.pointerId);
    e.preventDefault();
    updateIndex(resolveAtClientX(e.clientX), true);
  };

  const onPointerUp = (e: PointerEvent) => {
    const g = gestureRef.current;
    if (g.pointerId !== e.pointerId) return;
    const prevMode = g.mode;
    clearHoldTimer();
    tryReleasePointerCapture(surfaceRef.current, g.pointerId);
    gestureRef.current = {
      mode: 'idle',
      pointerId: null,
      pointerType: '',
      startX: 0,
      startY: 0,
      captured: false,
      holdTimer: null,
    };

    if (prevMode === 'scrubbing' || prevMode === 'scrolling') {
      pinnedRef.current = false;
      updateIndex(null, false);
      return;
    }

    if (prevMode === 'pending') {
      // Quick stationary tap (movement < threshold): show the tapped item until tapping outside or toggling.
      const idx = resolveAtClientX(e.clientX);
      if (pinnedRef.current && activeIndexRef.current === idx) {
        pinnedRef.current = false;
        updateIndex(null, false);
      } else {
        pinnedRef.current = true;
        updateIndex(idx, true);
      }
    }
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (gestureRef.current.pointerId !== null && gestureRef.current.pointerId !== e.pointerId) return;
    resetGesture(true);
  };

  const onLostPointerCapture = (e: PointerEvent) => {
    if (gestureRef.current.pointerId !== null && gestureRef.current.pointerId !== e.pointerId) return;
    if (gestureRef.current.mode === 'scrubbing') {
      resetGesture(true);
    }
  };

  const onPointerLeave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && gestureRef.current.pointerId === null && !pinnedRef.current) {
      updateIndex(null, false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (itemCount <= 0) return;
    const cur = activeIndexRef.current;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      pinnedRef.current = true;
      updateIndex(cur === null ? 0 : Math.min(itemCount - 1, cur + 1), false);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      pinnedRef.current = true;
      updateIndex(cur === null ? itemCount - 1 : Math.max(0, cur - 1), false);
    } else if (e.key === 'Home') {
      e.preventDefault();
      pinnedRef.current = true;
      updateIndex(0, false);
    } else if (e.key === 'End') {
      e.preventDefault();
      pinnedRef.current = true;
      updateIndex(itemCount - 1, false);
    } else if (e.key === 'Escape') {
      pinnedRef.current = false;
      updateIndex(null, false);
    }
  };

  const onBlur = () => {
    if (gestureRef.current.pointerId === null) {
      pinnedRef.current = false;
      updateIndex(null, false);
    }
  };

  const validActiveIndex = activeIndex !== null && activeIndex >= 0 && activeIndex < itemCount ? activeIndex : null;

  return {
    rootRef,
    surfaceRef,
    activeIndex: validActiveIndex,
    surfaceProps: {
      tabIndex: 0,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture,
      onPointerLeave,
      onKeyDown,
      onBlur,
    },
  };
}

function ChartTooltip({
  anchorPct,
  color,
  primary,
  secondary,
}: {
  anchorPct: number;
  color: string;
  primary: string;
  secondary: string;
}) {
  return (
    <div class="chart-tooltip" style={tooltipPositionStyle(anchorPct)} aria-hidden="true">
      <div class="chart-tooltip__val num">
        <span class="chart-tooltip__dot" style={{ backgroundColor: color }} />
        <span>{primary}</span>
      </div>
      <div class="chart-tooltip__meta">{secondary}</div>
    </div>
  );
}

export function LineChart({
  points,
  unit = '%',
  minY,
  maxY,
  color = 'var(--ok)',
  emptyLabel,
  timestampStyle = 'date',
  digits,
}: {
  points: readonly TimeSeriesPoint[];
  unit?: string;
  minY?: number;
  maxY?: number;
  color?: string;
  emptyLabel?: string;
  timestampStyle?: 'date' | 'datetime';
  digits?: number;
}) {
  const t = useT();
  const gradId = useId();
  const width = 320;
  const height = 152;
  const padL = 36;
  const padR = 8;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const hasData = points.length >= 2;
  const values = hasData ? points.map((p) => p.value) : [0];
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const padY = Math.max(1, (rawMax - rawMin) * 0.15);
  const lo = minY ?? Math.floor(rawMin - padY);
  const hi = maxY ?? Math.ceil(rawMax + padY);

  const firstTs = points[0]?.ts ?? 0;
  const lastTs = points[points.length - 1]?.ts ?? firstTs + 1;
  const spanTs = Math.max(1, lastTs - firstTs);
  const spanY = Math.max(1, hi - lo);

  const coords = hasData
    ? points.map((p) => {
        const x = padL + ((p.ts - firstTs) / spanTs) * plotW;
        const clamped = Math.min(hi, Math.max(lo, p.value));
        const y = padT + plotH - ((clamped - lo) / spanY) * plotH;
        return { x, y };
      })
    : [];

  const scrub = useChartScrub<SVGSVGElement>({
    itemCount: hasData ? points.length : 0,
    resolveIndex: (clientX, rect) => findNearestLinePointIndex(coords, clientXToSvgX(clientX, rect, width)),
  });

  if (!hasData) {
    return <p class="chart-empty">{emptyLabel ?? t('stats.noData')}</p>;
  }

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

  const activePoint = scrub.activeIndex !== null ? points[scrub.activeIndex] : null;
  const activeCoord = scrub.activeIndex !== null ? coords[scrub.activeIndex] : null;
  const activeValueText = activePoint ? formatNumber(activePoint.value, unit, digits) : '';
  const activeDateText = activePoint ? formatLineTimestamp(activePoint.ts, timestampStyle) : '';
  const liveAnnouncement = activePoint ? `${activeDateText}: ${activeValueText}` : '';

  return (
    <div class="chart-wrap" ref={scrub.rootRef}>
      {activePoint && activeCoord && (
        <ChartTooltip
          anchorPct={(activeCoord.x / width) * 100}
          color={color}
          primary={activeValueText}
          secondary={activeDateText}
        />
      )}
      <svg
        ref={scrub.surfaceRef}
        class="chart-svg chart-interactive"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={t('stats.lineChartLabel', { unit })}
        {...scrub.surfaceProps}
      >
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
        {activeCoord && (
          <g class="chart-scrub-overlay">
            <line x1={activeCoord.x} y1={padT} x2={activeCoord.x} y2={padT + plotH} class="chart-cursor" />
            <circle cx={activeCoord.x} cy={activeCoord.y} r="7" fill={color} class="chart-point-halo" />
            <circle cx={activeCoord.x} cy={activeCoord.y} r="3.75" fill={color} class="chart-point" />
          </g>
        )}
        <text x={padL} y={height - 5} text-anchor="start" class="chart-axis">
          {startLabel}
        </text>
        <text x={width - padR} y={height - 5} text-anchor="end" class="chart-axis">
          {endLabel}
        </text>
      </svg>
      <div class="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
    </div>
  );
}

export function BarChart({
  buckets,
  unit,
  color = 'var(--accent)',
  emptyLabel,
}: {
  buckets: readonly BucketPoint[];
  unit: string;
  color?: string;
  emptyLabel?: string;
}) {
  const t = useT();
  const maxVal = Math.max(0, ...buckets.map((b) => b.value));
  const total = buckets.reduce((acc, b) => acc + b.value, 0);
  const hasData = buckets.length > 0 && maxVal > 0;

  const width = 320;
  const height = 148;
  const padL = 34;
  const padR = 8;
  const padT = 14;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const scrub = useChartScrub<SVGSVGElement>({
    itemCount: hasData ? buckets.length : 0,
    resolveIndex: (clientX, rect) =>
      findNearestBarIndex(buckets.length, clientXToSvgX(clientX, rect, width), padL, plotW),
  });

  if (!hasData) {
    return <p class="chart-empty">{emptyLabel ?? t('stats.noDataPeriod')}</p>;
  }

  const step = plotW / buckets.length;
  const barW = Math.max(4, step * 0.64);
  const labelEvery = buckets.length > 10 ? 3 : 2;

  const activeBucket = scrub.activeIndex !== null ? buckets[scrub.activeIndex] : null;
  const activeCenterX = scrub.activeIndex !== null ? padL + (scrub.activeIndex + 0.5) * step : null;
  const activeValueText = activeBucket ? formatNumber(activeBucket.value, unit, 1) : '';
  const activePeriodText = activeBucket
    ? formatBucketPeriod(activeBucket, (week, date) => t('stats.weekPeriod', { week, date }))
    : '';
  const liveAnnouncement = activeBucket ? `${activePeriodText}: ${activeValueText}` : '';

  return (
    <div>
      <div class="chart-summary">
        {t('stats.total')}: <strong class="num">{formatNumber(total, unit, 1)}</strong>
      </div>
      <div class="chart-wrap" ref={scrub.rootRef}>
        {activeBucket && activeCenterX !== null && (
          <ChartTooltip
            anchorPct={(activeCenterX / width) * 100}
            color={color}
            primary={activeValueText}
            secondary={activePeriodText}
          />
        )}
        <svg
          ref={scrub.surfaceRef}
          class="chart-svg chart-interactive"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={t('stats.barChartLabel', { unit })}
          {...scrub.surfaceProps}
        >
          <line x1={padL} y1={padT} x2={width - padR} y2={padT} class="chart-grid" />
          <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} class="chart-grid" />
          <text x={padL - 5} y={padT + 4} text-anchor="end" class="chart-axis">
            {Math.ceil(maxVal)}
          </text>
          <text x={padL - 5} y={padT + plotH + 3} text-anchor="end" class="chart-axis">
            0
          </text>
          {activeCenterX !== null && (
            <line x1={activeCenterX} y1={padT} x2={activeCenterX} y2={padT + plotH} class="chart-cursor" />
          )}
          {buckets.map((b, i) => {
            const h = (b.value / maxVal) * plotH;
            const x = padL + i * step + (step - barW) / 2;
            const y = padT + plotH - h;
            const showLabel = i === 0 || i === buckets.length - 1 || i % labelEvery === 0;
            const isActive = scrub.activeIndex === i;
            const hasSelection = scrub.activeIndex !== null;
            const opacity = hasSelection ? (isActive ? 1 : b.value > 0 ? 0.35 : 0.14) : b.value > 0 ? 0.9 : 0.2;
            return (
              <g key={b.key}>
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={Math.max(1, h)}
                  rx="3"
                  fill={color}
                  opacity={opacity}
                  class={isActive ? 'chart-bar chart-bar--active' : 'chart-bar'}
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
        <div class="sr-only" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>
      </div>
    </div>
  );
}

const SHARE_COLORS: Record<ChargerClass, string> = {
  home: 'var(--ok)',
  supercharger: 'var(--suc)',
  dc: 'var(--info)',
  ac_other: 'var(--muted)',
};

export function ChargingShareBar({
  shares,
  monthLabel,
}: {
  shares: Record<ChargerClass, MonthlySourceShare>;
  monthLabel?: string;
}) {
  const t = useT();
  const active = CHARGER_CLASSES.map((cls) => shares[cls]).filter((s) => s.kwh > 0);
  const weights = active.map((s) => s.kwh);
  const totalKwh = weights.reduce((sum, w) => sum + w, 0);
  const hasData = active.length > 0 && totalKwh > 0;

  const scrub = useChartScrub<HTMLDivElement>({
    itemCount: hasData ? active.length : 0,
    resolveIndex: (clientX, rect) => findNearestShareSegmentIndex(weights, clientXToRatio(clientX, rect)),
    resetKey: monthLabel,
  });

  if (!hasData) {
    return <p class="chart-empty">{t('stats.noChargingMonth')}</p>;
  }

  const activeSeg = scrub.activeIndex !== null ? active[scrub.activeIndex] : null;
  const activePrimary = activeSeg ? `${formatNumber(activeSeg.kwh, 'kWh', 1)} · ${activeSeg.pct}%` : '';
  const activeName = activeSeg ? chargerClassLabel(activeSeg.cls) : '';
  const activeSecondary = activeSeg ? (monthLabel ? `${activeName} · ${monthLabel}` : activeName) : '';
  const liveAnnouncement = activeSeg ? `${activeSecondary}: ${activePrimary}` : '';

  return (
    <div class="share" ref={scrub.rootRef}>
      <div class="chart-wrap chart-wrap--share">
        {activeSeg && scrub.activeIndex !== null && (
          <ChartTooltip
            anchorPct={shareSegmentAnchorPct(weights, scrub.activeIndex)}
            color={SHARE_COLORS[activeSeg.cls]}
            primary={activePrimary}
            secondary={activeSecondary}
          />
        )}
        <div
          ref={scrub.surfaceRef}
          class="share__track chart-interactive"
          role="img"
          aria-label={t('stats.chargingShareTitle')}
          {...scrub.surfaceProps}
        >
          <div class="share__bar">
            {active.map((s, idx) => {
              const isSelected = scrub.activeIndex === idx;
              const isDim = scrub.activeIndex !== null && !isSelected;
              const segClass = isSelected
                ? 'share__seg share__seg--active'
                : isDim
                  ? 'share__seg share__seg--dim'
                  : 'share__seg';
              return (
                <div
                  key={s.cls}
                  class={segClass}
                  style={{ width: `${(s.kwh / totalKwh) * 100}%`, backgroundColor: SHARE_COLORS[s.cls] }}
                  title={`${chargerClassLabel(s.cls)}: ${formatNumber(s.kwh, 'kWh', 1)} (${s.pct}%)`}
                />
              );
            })}
          </div>
        </div>
        <div class="sr-only" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>
      </div>
      <div class="share__legend">
        {active.map((s, idx) => (
          <div key={s.cls} class={scrub.activeIndex === idx ? 'share__item share__item--active' : 'share__item'}>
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

export function ParkingDrainCauseBar({
  byCause,
  monthLabel,
}: {
  byCause: Record<ParkingCause, ParkingCauseShare>;
  monthLabel?: string;
}) {
  const t = useT();
  const active = PARKING_CAUSES.map((c) => byCause[c]).filter((s) => s.kwh > 0);
  const weights = active.map((s) => s.kwh);
  const totalKwh = weights.reduce((sum, w) => sum + w, 0);
  const hasData = active.length > 0 && totalKwh > 0;

  const scrub = useChartScrub<HTMLDivElement>({
    itemCount: hasData ? active.length : 0,
    resolveIndex: (clientX, rect) => findNearestShareSegmentIndex(weights, clientXToRatio(clientX, rect)),
    resetKey: monthLabel,
  });

  if (!hasData) {
    return <p class="chart-empty">{t('stats.noParkingMonth')}</p>;
  }

  const activeSeg = scrub.activeIndex !== null ? active[scrub.activeIndex] : null;
  const activePrimary = activeSeg ? `${formatNumber(activeSeg.kwh, 'kWh', 1)} · ${activeSeg.pct}%` : '';
  const activeName = activeSeg ? parkingCauseLabel(activeSeg.cause) : '';
  const activeSecondary = activeSeg ? (monthLabel ? `${activeName} · ${monthLabel}` : activeName) : '';
  const liveAnnouncement = activeSeg ? `${activeSecondary}: ${activePrimary}` : '';

  return (
    <div class="share" ref={scrub.rootRef}>
      <div class="chart-wrap chart-wrap--share">
        {activeSeg && scrub.activeIndex !== null && (
          <ChartTooltip
            anchorPct={shareSegmentAnchorPct(weights, scrub.activeIndex)}
            color={PARKING_CAUSE_COLORS[activeSeg.cause]}
            primary={activePrimary}
            secondary={activeSecondary}
          />
        )}
        <div
          ref={scrub.surfaceRef}
          class="share__track chart-interactive"
          role="img"
          aria-label={t('stats.parkingShareTitle')}
          {...scrub.surfaceProps}
        >
          <div class="share__bar">
            {active.map((s, idx) => {
              const isSelected = scrub.activeIndex === idx;
              const isDim = scrub.activeIndex !== null && !isSelected;
              const segClass = isSelected
                ? 'share__seg share__seg--active'
                : isDim
                  ? 'share__seg share__seg--dim'
                  : 'share__seg';
              return (
                <div
                  key={s.cause}
                  class={segClass}
                  style={{ width: `${(s.kwh / totalKwh) * 100}%`, backgroundColor: PARKING_CAUSE_COLORS[s.cause] }}
                  title={`${parkingCauseLabel(s.cause)}: ${formatNumber(s.kwh, 'kWh', 1)} (${s.pct}%)`}
                />
              );
            })}
          </div>
        </div>
        <div class="sr-only" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>
      </div>
      <div class="share__legend">
        {active.map((s, idx) => (
          <div key={s.cause} class={scrub.activeIndex === idx ? 'share__item share__item--active' : 'share__item'}>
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
