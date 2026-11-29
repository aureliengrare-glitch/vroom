/**
 * Haptic feedback helpers tailored to iOS Safari PWA + Android Chrome.
 *
 * Reality on iOS:
 * - `navigator.vibrate` is not implemented in iOS Safari.
 * - The only native web haptic on iOS is the system tick of `<input type="checkbox" switch>`
 *   (switch rendering shipped in Safari 17.4; native switch haptics require iOS 18+ / Safari 18+
 *   with System Haptics enabled in iOS Settings > Sounds & Haptics).
 * - Since iOS 26.5, WebKit only plays that tick for a direct, trusted user tap landing on the
 *   switch or its associated `<label>` whose default activation toggles the switch (programmatic
 *   `.click()` and async/timer callbacks are silent).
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

export interface SwitchElementLike {
  setAttribute(name: string, value: string): void;
}

/**
 * Ref callback that guarantees the HTML `switch` content attribute is present on an
 * `<input type="checkbox">` across every browser.
 *
 * Preact assigns props via `dom[name] = value` whenever `name in dom` is true. On real iOS/macOS
 * Safari, `HTMLInputElement.prototype.switch` is a reflected boolean IDL property, so passing
 * `switch=""` evaluates `input.switch = ""` -> `false`, stripping the attribute and turning the
 * element into a plain checkbox (no native switch appearance, no haptic tick).
 */
export function attachSwitchAttribute(el: SwitchElementLike | null): void {
  if (!el) return;
  el.setAttribute('switch', '');
}

/**
 * Props to spread on every native `<input type="checkbox" switch>` element:
 * - `switch: true` sets Safari's reflected boolean IDL property to `true` synchronously during
 *   Preact's prop diff (before DOM insertion).
 * - `ref: attachSwitchAttribute` guarantees the canonical empty `switch=""` content attribute in
 *   every browser regardless of whether `HTMLInputElement.prototype.switch` is exposed.
 */
export const NATIVE_SWITCH_PROPS: Record<string, unknown> = {
  switch: true,
  ref: attachSwitchAttribute,
};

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
 * True on iOS / iPadOS (including standalone PWA UAs and iPadOS desktop-class UAs where
 * platform/UA reports Mac with multi-touch). Used to decide whether to mount the
 * `<input type="checkbox" switch>` label overlay.
 */
export function isIosDevice(nav: NavigatorLike | undefined = defaultNavigator()): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  if ((nav.platform === 'MacIntel' || /Macintosh/i.test(ua)) && (nav.maxTouchPoints ?? 0) > 1) return true;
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

export interface ChangeEventLike {
  stopPropagation(): void;
}

/**
 * Coordinates the transparent `<label>` + hidden `<input type="checkbox" switch>` overlay
 * on iOS so a single trusted tap lets WebKit toggle the switch and play its native haptic tick
 * BEFORE invoking the button action once.
 *
 * Running `onActivate` from the input's `change` event (rather than synchronously inside the
 * label's `click` handler) ensures that navigation, View Transitions, sheet dismissal, or a
 * `disabled={true}` re-render can never unmount/replace the switch before WebKit's default
 * label->switch activation finishes, while still running synchronously inside the trusted tap
 * gesture so WebAuthn and `form.requestSubmit()` preserve user activation.
 */
export function createSwitchOverlayHandlers(onActivate: () => void, isDisabled: () => boolean) {
  return {
    onLabelClick(e: ClickEventLike) {
      e.stopPropagation();
      if (isDisabled()) {
        e.preventDefault();
      }
    },
    onInputClick(e: ClickEventLike) {
      e.stopPropagation();
      if (isDisabled()) {
        e.preventDefault();
      }
    },
    onInputChange(e: ChangeEventLike) {
      e.stopPropagation();
      if (!isDisabled()) {
        onActivate();
      }
    },
  };
}
