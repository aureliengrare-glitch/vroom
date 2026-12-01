/**
 * Pure state machine and math helpers for the speedometer pull-to-refresh control.
 * Keeps touchmove calculations allocation-free and testable without a browser.
 */

export type PullState = 'idle' | 'pulling' | 'ready' | 'loading' | 'retracting';

export const PULL_TRIGGER_PX = 56;
export const PULL_MAX_PX = 76;
export const PULL_DAMPING = 0.45;
export const PULL_START_THRESHOLD_PX = 6;
export const PULL_MIN_LOADING_MS = 600;
export const PULL_RETRACT_MS = 250;

export const NEEDLE_MIN_DEG = -90;
export const NEEDLE_MAX_DEG = 90;
export const NEEDLE_OVERSHOOT_DEG = 96;

export const HAPTIC_CROSS_PATTERN = 12;
export const HAPTIC_RELEASE_PATTERN = 18;

/** Selectors marking interactive chart surfaces whose touch gestures must not trigger pull-to-refresh. */
export const CHART_ORIGIN_SELECTOR = '[data-chart], .chart-wrap, .chart-interactive';

export interface TargetLike {
  closest?: (selector: string) => unknown;
  parentElement?: TargetLike | null;
}

/** True when a touch started on or inside an interactive chart container. */
export function isChartOrigin(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as TargetLike;
  if (typeof el.closest === 'function') {
    return Boolean(el.closest(CHART_ORIGIN_SELECTOR));
  }
  if (el.parentElement && typeof el.parentElement.closest === 'function') {
    return Boolean(el.parentElement.closest(CHART_ORIGIN_SELECTOR));
  }
  return false;
}

/** Rubber-band damped pull distance in CSS pixels, clamped to [0, PULL_MAX_PX]. */
export function dampPullDistance(rawDy: number): number {
  if (!Number.isFinite(rawDy) || rawDy <= 0) return 0;
  return Math.min(PULL_MAX_PX, rawDy * PULL_DAMPING);
}

/** Normalized pull progress in [0, 1] relative to the refresh trigger threshold. */
export function computePullProgress(dampedPx: number): number {
  if (!Number.isFinite(dampedPx) || dampedPx <= 0) return 0;
  return Math.min(1, dampedPx / PULL_TRIGGER_PX);
}

/**
 * Speedometer needle angle in degrees (-90 at rest on the left, +90 at threshold on the right).
 * Past threshold in 'ready' adds a slight overshoot unless reduced motion is enabled.
 */
export function computeNeedleAngle(progress: number, state: PullState, reducedMotion = false): number {
  if (state === 'idle' || state === 'retracting') return NEEDLE_MIN_DEG;
  if (state === 'ready') return reducedMotion ? NEEDLE_MAX_DEG : NEEDLE_OVERSHOOT_DEG;
  if (state === 'loading') return NEEDLE_MAX_DEG;
  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  return NEEDLE_MIN_DEG + clamped * (NEEDLE_MAX_DEG - NEEDLE_MIN_DEG);
}

/** True when pull-to-refresh is busy (loading or retracting) and must ignore a new pull. */
export function isPullBusy(state: PullState): boolean {
  return state === 'loading' || state === 'retracting';
}

export interface PullStartInput {
  state: PullState;
  scrollY: number;
  touchCount: number;
  target: unknown;
}

/** Decide whether a touchstart may begin tracking a pull-to-refresh gesture. */
export function shouldStartPull(input: PullStartInput): boolean {
  if (isPullBusy(input.state)) return false;
  if (!Number.isFinite(input.scrollY) || input.scrollY > 0) return false;
  if (input.touchCount !== 1) return false;
  if (isChartOrigin(input.target)) return false;
  return true;
}

export interface PullMoveInput {
  state: PullState;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  scrollY: number;
  touchCount: number;
  armedHaptic: boolean;
}

export interface PullMoveResult {
  state: PullState;
  dampedPx: number;
  progress: number;
  shouldCancel: boolean;
  fireCrossHaptic: boolean;
  armedHaptic: boolean;
}

/** Pure state transition for a single touchmove sample during a pull gesture. */
export function evaluatePullMove(input: PullMoveInput): PullMoveResult {
  if (isPullBusy(input.state)) {
    return {
      state: input.state,
      dampedPx: 0,
      progress: 0,
      shouldCancel: true,
      fireCrossHaptic: false,
      armedHaptic: input.armedHaptic,
    };
  }
  if (input.touchCount !== 1 || !Number.isFinite(input.scrollY) || input.scrollY > 0) {
    return {
      state: 'idle',
      dampedPx: 0,
      progress: 0,
      shouldCancel: true,
      fireCrossHaptic: false,
      armedHaptic: true,
    };
  }

  const dx = input.currentX - input.startX;
  const dy = input.currentY - input.startY;

  // Before the pull locks in, reject predominantly horizontal gestures (e.g. chart scrubs or swipes).
  if (input.state === 'idle' && Math.abs(dx) > dy) {
    return {
      state: 'idle',
      dampedPx: 0,
      progress: 0,
      shouldCancel: Math.abs(dx) >= PULL_START_THRESHOLD_PX,
      fireCrossHaptic: false,
      armedHaptic: true,
    };
  }

  if (dy <= 0) {
    return {
      state: 'idle',
      dampedPx: 0,
      progress: 0,
      shouldCancel: false,
      fireCrossHaptic: false,
      armedHaptic: true,
    };
  }

  if (input.state === 'idle' && dy < PULL_START_THRESHOLD_PX) {
    return {
      state: 'idle',
      dampedPx: 0,
      progress: 0,
      shouldCancel: false,
      fireCrossHaptic: false,
      armedHaptic: input.armedHaptic,
    };
  }

  const dampedPx = dampPullDistance(dy);
  const progress = computePullProgress(dampedPx);

  if (dampedPx >= PULL_TRIGGER_PX) {
    return {
      state: 'ready',
      dampedPx,
      progress: 1,
      shouldCancel: false,
      fireCrossHaptic: input.armedHaptic,
      armedHaptic: false,
    };
  }

  // Below threshold: stay pulling and re-arm the threshold haptic so crossing again ticks.
  return {
    state: 'pulling',
    dampedPx,
    progress,
    shouldCancel: false,
    fireCrossHaptic: false,
    armedHaptic: true,
  };
}

export interface PullReleaseResult {
  nextState: PullState;
  triggerRefresh: boolean;
  fireReleaseHaptic: boolean;
}

/** Pure state transition when the user lifts their finger. */
export function evaluatePullRelease(state: PullState, reducedMotion = false): PullReleaseResult {
  if (state === 'ready') {
    return { nextState: 'loading', triggerRefresh: true, fireReleaseHaptic: true };
  }
  if (state === 'pulling') {
    return {
      nextState: reducedMotion ? 'idle' : 'retracting',
      triggerRefresh: false,
      fireReleaseHaptic: false,
    };
  }
  return { nextState: state, triggerRefresh: false, fireReleaseHaptic: false };
}

/**
 * Remaining milliseconds to keep the loading state visible before retracting.
 * Returns null if `refreshingEndedAtMs` is null (refresh still actively in flight).
 */
export function remainingLoadingMs(
  triggerTimeMs: number,
  refreshingEndedAtMs: number | null,
  nowMs: number,
  minDisplayMs = PULL_MIN_LOADING_MS,
): number | null {
  if (refreshingEndedAtMs === null) return null;
  const elapsed = Math.max(0, Math.max(nowMs, refreshingEndedAtMs) - triggerTimeMs);
  return Math.max(0, minDisplayMs - elapsed);
}
