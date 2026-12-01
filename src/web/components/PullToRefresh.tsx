import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { triggerHaptic } from '../lib/haptics.ts';
import { useT } from '../lib/i18n.tsx';
import {
  computeNeedleAngle,
  evaluatePullMove,
  evaluatePullRelease,
  HAPTIC_CROSS_PATTERN,
  HAPTIC_RELEASE_PATTERN,
  PULL_MIN_LOADING_MS,
  PULL_RETRACT_MS,
  PULL_TRIGGER_PX,
  type PullState,
  remainingLoadingMs,
  shouldStartPull,
} from '../lib/pull-to-refresh.ts';
import { PullGauge } from './PullGauge.tsx';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Touch pull-to-refresh wrapper with a semicircular speedometer gauge.
 *
 * - Updates pull position/progress via requestAnimationFrame and CSS custom properties so the
 *   children subtree does not re-render on every touchmove pixel.
 * - Uses transform and opacity only (no animated height) and clears transform when idle so fixed
 *   sheets/overlays inside views keep their viewport containing block.
 * - Keeps native vertical scroll and v0.7.0 chart scrub gestures intact (ignores pulls starting
 *   inside interactive chart containers).
 * - Guarantees at least 600 ms of visible loading feedback before smoothly retracting.
 * - On Android, plays a short vibration pulse on threshold cross (re-arming if pulled back) and
 *   on release. On iOS PWAs, WebKit does not allow haptics from touchmove/touchend (silent).
 */
export function PullToRefresh({
  onRefresh,
  refreshing = false,
  children,
}: {
  onRefresh: () => void;
  refreshing?: boolean;
  children: ComponentChildren;
}) {
  const t = useT();
  const [pullState, setPullState] = useState<PullState>('idle');

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<PullState>('idle');
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const armedHapticRef = useRef(true);
  const rafIdRef = useRef<number | null>(null);
  const pendingVisualRef = useRef<{ offsetPx: number; progress: number; state: PullState } | null>(null);

  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;
  const triggerTimeRef = useRef<number | null>(null);
  const minTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retractTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    if (minTimerRef.current !== null) {
      clearTimeout(minTimerRef.current);
      minTimerRef.current = null;
    }
    if (retractTimerRef.current !== null) {
      clearTimeout(retractTimerRef.current);
      retractTimerRef.current = null;
    }
    if (rafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    pendingVisualRef.current = null;
  }, []);

  const writeVisualVars = useCallback((offsetPx: number, progress: number, state: PullState) => {
    const el = rootRef.current;
    if (!el) return;
    const reduced = prefersReducedMotion();
    const angle = computeNeedleAngle(progress, state, reduced);
    const opacity = state === 'idle' ? 0 : state === 'loading' || state === 'ready' ? 1 : Math.min(1, progress * 1.4);
    el.style.setProperty('--ptr-offset', `${offsetPx.toFixed(1)}px`);
    el.style.setProperty('--ptr-progress', String(progress));
    el.style.setProperty('--ptr-angle', `${angle.toFixed(1)}deg`);
    el.style.setProperty('--ptr-opacity', opacity.toFixed(3));
  }, []);

  const scheduleVisualVars = useCallback(
    (offsetPx: number, progress: number, state: PullState) => {
      pendingVisualRef.current = { offsetPx, progress, state };
      if (typeof requestAnimationFrame !== 'function') {
        const next = pendingVisualRef.current;
        pendingVisualRef.current = null;
        if (next) writeVisualVars(next.offsetPx, next.progress, next.state);
        return;
      }
      if (rafIdRef.current !== null) return;
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        const next = pendingVisualRef.current;
        pendingVisualRef.current = null;
        if (next) writeVisualVars(next.offsetPx, next.progress, next.state);
      });
    },
    [writeVisualVars],
  );

  const setStateSynced = useCallback((next: PullState) => {
    stateRef.current = next;
    setPullState(next);
  }, []);

  const beginRetract = useCallback(() => {
    if (minTimerRef.current !== null) {
      clearTimeout(minTimerRef.current);
      minTimerRef.current = null;
    }
    triggerTimeRef.current = null;
    if (prefersReducedMotion()) {
      writeVisualVars(0, 0, 'idle');
      setStateSynced('idle');
      return;
    }
    writeVisualVars(0, 0, 'retracting');
    setStateSynced('retracting');
    if (retractTimerRef.current !== null) clearTimeout(retractTimerRef.current);
    retractTimerRef.current = setTimeout(() => {
      retractTimerRef.current = null;
      writeVisualVars(0, 0, 'idle');
      setStateSynced('idle');
    }, PULL_RETRACT_MS);
  }, [setStateSynced, writeVisualVars]);

  // Finish loading once `refreshing` becomes false AND at least PULL_MIN_LOADING_MS have passed.
  useEffect(() => {
    if (stateRef.current !== 'loading') return;
    if (refreshing) return;
    const triggeredAt = triggerTimeRef.current;
    if (triggeredAt === null) {
      beginRetract();
      return;
    }
    const now = Date.now();
    const waitMs = remainingLoadingMs(triggeredAt, now, now, PULL_MIN_LOADING_MS) ?? 0;
    if (minTimerRef.current !== null) clearTimeout(minTimerRef.current);
    if (waitMs <= 0) {
      beginRetract();
    } else {
      minTimerRef.current = setTimeout(() => {
        minTimerRef.current = null;
        if (stateRef.current === 'loading' && !refreshingRef.current) {
          beginRetract();
        }
      }, waitMs);
    }
  }, [refreshing, beginRetract]);

  useEffect(() => clearTimers, [clearTimers]);

  // Attach passive touch listeners directly so scrolling stays smooth and non-blocking.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    const onTouchStart = (e: TouchEvent) => {
      const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;
      if (
        !shouldStartPull({
          state: stateRef.current,
          scrollY,
          touchCount: e.touches.length,
          target: e.target,
        })
      ) {
        startRef.current = null;
        return;
      }
      const touch = e.touches[0];
      if (!touch) return;
      startRef.current = { x: touch.clientX, y: touch.clientY };
      armedHapticRef.current = true;
    };

    const onTouchMove = (e: TouchEvent) => {
      const start = startRef.current;
      if (!start) return;
      const touch = e.touches[0];
      if (!touch) return;
      const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;

      const res = evaluatePullMove({
        state: stateRef.current,
        startX: start.x,
        startY: start.y,
        currentX: touch.clientX,
        currentY: touch.clientY,
        scrollY,
        touchCount: e.touches.length,
        armedHaptic: armedHapticRef.current,
      });

      armedHapticRef.current = res.armedHaptic;

      if (res.shouldCancel) {
        startRef.current = null;
        if (stateRef.current === 'pulling' || stateRef.current === 'ready') {
          writeVisualVars(0, 0, 'idle');
          setStateSynced('idle');
        }
        return;
      }

      if (res.fireCrossHaptic) {
        triggerHaptic(HAPTIC_CROSS_PATTERN);
      }

      if (res.state !== stateRef.current) {
        setStateSynced(res.state);
      }
      scheduleVisualVars(res.dampedPx, res.progress, res.state);
    };

    const onTouchEnd = () => {
      if (!startRef.current) return;
      startRef.current = null;
      armedHapticRef.current = true;

      const release = evaluatePullRelease(stateRef.current, prefersReducedMotion());
      if (release.triggerRefresh) {
        if (release.fireReleaseHaptic) {
          triggerHaptic(HAPTIC_RELEASE_PATTERN);
        }
        triggerTimeRef.current = Date.now();
        writeVisualVars(PULL_TRIGGER_PX, 1, 'loading');
        setStateSynced('loading');
        onRefresh();

        if (minTimerRef.current !== null) clearTimeout(minTimerRef.current);
        minTimerRef.current = setTimeout(() => {
          minTimerRef.current = null;
          if (stateRef.current === 'loading' && !refreshingRef.current) {
            beginRetract();
          }
        }, PULL_MIN_LOADING_MS);
      } else if (release.nextState === 'retracting') {
        beginRetract();
      } else if (release.nextState === 'idle') {
        writeVisualVars(0, 0, 'idle');
        setStateSynced('idle');
      }
    };

    const onTouchCancel = () => {
      if (!startRef.current) return;
      startRef.current = null;
      armedHapticRef.current = true;
      if (stateRef.current === 'pulling' || stateRef.current === 'ready') {
        writeVisualVars(0, 0, 'idle');
        setStateSynced('idle');
      }
    };

    const passive: AddEventListenerOptions = { passive: true };
    el.addEventListener('touchstart', onTouchStart, passive);
    el.addEventListener('touchmove', onTouchMove, passive);
    el.addEventListener('touchend', onTouchEnd, passive);
    el.addEventListener('touchcancel', onTouchCancel, passive);
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [onRefresh, beginRetract, scheduleVisualVars, setStateSynced, writeVisualVars]);

  const liveText =
    pullState === 'loading'
      ? t('common.refreshing')
      : pullState === 'ready'
        ? t('common.releaseToRefresh')
        : pullState === 'pulling'
          ? t('common.pullToRefresh')
          : '';

  const rootClass = `ptr ptr--${pullState}`;

  return (
    <div ref={rootRef} class={rootClass} data-ptr-state={pullState}>
      <div class="ptr__stage" aria-hidden="true">
        <PullGauge progress={pullState === 'loading' || pullState === 'ready' ? 1 : 0} state={pullState} />
      </div>
      <div class="sr-only" aria-live="polite" aria-atomic="true">
        {liveText}
      </div>
      <div class="ptr__content">{children}</div>
    </div>
  );
}
