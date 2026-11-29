import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { triggerHaptic } from '../lib/haptics.ts';

const TRIGGER_PX = 56;
const MAX_PULL_PX = 76;

/**
 * Lightweight touch pull-to-refresh for scrollable views.
 * Activates only when scrolled to the top (`scrollY <= 0`). On Android, triggers a short
 * vibration pulse when the refresh threshold is crossed (iOS 26.5+ cannot tick on async
 * gesture completion — documented in docs/DESIGN.md).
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
  const [pullPx, setPullPx] = useState(0);
  const startYRef = useRef<number | null>(null);
  const crossedRef = useRef(false);

  const onTouchStart = (e: TouchEvent) => {
    if (refreshing || window.scrollY > 0 || e.touches.length !== 1) return;
    startYRef.current = e.touches[0]?.clientY ?? null;
    crossedRef.current = false;
  };

  const onTouchMove = (e: TouchEvent) => {
    const startY = startYRef.current;
    if (startY === null) return;
    if (window.scrollY > 0) {
      startYRef.current = null;
      setPullPx(0);
      return;
    }
    const currentY = e.touches[0]?.clientY ?? startY;
    const raw = currentY - startY;
    if (raw <= 0) {
      setPullPx(0);
      return;
    }
    // Rubber-band damping so the pull feels tactile without fighting native scroll.
    const damped = Math.min(MAX_PULL_PX, Math.round(raw * 0.45));
    if (damped >= TRIGGER_PX && !crossedRef.current) {
      crossedRef.current = true;
      triggerHaptic(12);
    }
    setPullPx(damped);
  };

  const onTouchEnd = () => {
    const shouldRefresh = pullPx >= TRIGGER_PX;
    startYRef.current = null;
    crossedRef.current = false;
    setPullPx(0);
    if (shouldRefresh && !refreshing) {
      onRefresh();
    }
  };

  const ready = pullPx >= TRIGGER_PX;
  const visible = pullPx > 8 || refreshing;

  return (
    <div class="ptr" onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
      <div
        class={visible ? 'ptr__indicator ptr__indicator--visible' : 'ptr__indicator'}
        style={pullPx > 0 ? { height: `${Math.max(28, pullPx)}px` } : undefined}
        aria-live="polite"
      >
        {refreshing ? 'Refreshing…' : ready ? 'Release to refresh' : pullPx > 8 ? 'Pull to refresh' : ''}
      </div>
      {children}
    </div>
  );
}
