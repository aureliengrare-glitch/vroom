/**
 * Haptic feedback helpers tailored to iOS Safari PWA + Android Chrome.
 *
 * Reality on iOS:
 * - `navigator.vibrate` is not implemented in iOS Safari.
 * - The only native web haptic on iOS is the system tick of `<input type="checkbox" switch>`
 *   (Safari 17.4+). Since iOS 26.5, WebKit only plays that tick for a direct, trusted user tap
 *   landing on the switch or its `<label>` (programmatic `.click()` and async/timer callbacks
 *   are silent).
 * - On Android / browsers with `navigator.vibrate`, a short vibration pulse is used.
 * - Respects the user's "Haptics" setting (default on). `prefers-reduced-motion` does not
 *   disable haptics because it is a separate sensory modality with its own Settings toggle.
 */

let hapticsEnabled = true;

export function isHapticsEnabled(): boolean {
  return hapticsEnabled;
}

export function setHapticsEnabled(enabled: boolean): void {
  hapticsEnabled = enabled;
}

export interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  vibrate?: (pattern: number | number[]) => boolean;
}

function defaultNavigator(): NavigatorLike | undefined {
  return typeof navigator !== 'undefined' ? (navigator as NavigatorLike) : undefined;
}

/** True on browsers that expose `navigator.vibrate` (e.g. Android Chrome). */
export function supportsVibrate(nav: NavigatorLike | undefined = defaultNavigator()): boolean {
  return typeof nav?.vibrate === 'function';
}

/**
 * True on iOS / iPadOS (including iPadOS desktop-class UA where platform is MacIntel with touch).
 * Used to decide whether to mount the `<input type="checkbox" switch>` label overlay.
 */
export function isIosDevice(nav: NavigatorLike | undefined = defaultNavigator()): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  if (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1) return true;
  return false;
}

/** True when a trusted tap should use the native iOS switch overlay instead of `navigator.vibrate`. */
export function shouldUseIosSwitchHaptic(nav: NavigatorLike | undefined = defaultNavigator()): boolean {
  return hapticsEnabled && isIosDevice(nav) && !supportsVibrate(nav);
}

/**
 * Trigger a short vibration pulse when supported (Android). Safe no-op on iOS and desktop.
 * Note: on iOS 26.5+, async events (such as pull-to-refresh completion or network errors)
 * cannot trigger a switch tick because they are not a direct user tap.
 */
export function triggerHaptic(
  pattern: number | number[] = 10,
  nav: NavigatorLike | undefined = defaultNavigator(),
): boolean {
  if (!hapticsEnabled || !supportsVibrate(nav)) return false;
  try {
    return nav?.vibrate?.(pattern) ?? false;
  } catch {
    return false;
  }
}

export interface ClickEventLike {
  stopPropagation(): void;
  preventDefault(): void;
}

/**
 * Coordinates the transparent `<label>` + hidden `<input type="checkbox" switch>` overlay
 * on iOS so a single trusted tap plays the native switch tick AND invokes the button handler
 * exactly once (never double-firing from the synthetic label -> input click).
 */
export function createSwitchOverlayHandlers(onActivate: () => void, isDisabled: () => boolean) {
  let pendingSyntheticInputClick = false;

  return {
    onLabelClick(e: ClickEventLike) {
      if (isDisabled()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // Let the browser's default label -> switch toggle proceed (that produces the iOS haptic tick),
      // mark the immediate synthetic input click to be swallowed, and run the button action once.
      pendingSyntheticInputClick = true;
      e.stopPropagation();
      onActivate();
    },
    onInputClick(e: ClickEventLike) {
      e.stopPropagation();
      if (pendingSyntheticInputClick) {
        pendingSyntheticInputClick = false;
        return;
      }
      // Direct click on the input itself (should not happen since it is visually hidden, but safe).
      if (!isDisabled()) {
        onActivate();
      }
    },
  };
}
