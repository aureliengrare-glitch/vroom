import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ClickEventLike,
  createSwitchOverlayHandlers,
  isHapticsEnabled,
  isIosDevice,
  setHapticsEnabled,
  shouldUseIosSwitchHaptic,
  supportsVibrate,
  triggerHaptic,
} from '../../src/web/lib/haptics.ts';

function fakeEvent(): ClickEventLike & { stopped: boolean; prevented: boolean } {
  const ev = {
    stopped: false,
    prevented: false,
    stopPropagation() {
      ev.stopped = true;
    },
    preventDefault() {
      ev.prevented = true;
    },
  };
  return ev;
}

afterEach(() => {
  setHapticsEnabled(true);
});

describe('haptics helper', () => {
  it('is a safe no-op when navigator.vibrate is absent or undefined', () => {
    expect(supportsVibrate(undefined)).toBe(false);
    expect(supportsVibrate({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe(false);
    expect(triggerHaptic(10, undefined)).toBe(false);
    expect(triggerHaptic(10, { userAgent: 'Mozilla/5.0 (Macintosh)' })).toBe(false);
  });

  it('calls navigator.vibrate on Android when enabled and skips when disabled', () => {
    const vibrate = vi.fn(() => true);
    const androidNav = {
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/130.0',
      vibrate,
    };

    expect(supportsVibrate(androidNav)).toBe(true);
    expect(shouldUseIosSwitchHaptic(androidNav)).toBe(false);
    expect(triggerHaptic(12, androidNav)).toBe(true);
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(12);

    setHapticsEnabled(false);
    expect(isHapticsEnabled()).toBe(false);
    expect(triggerHaptic(12, androidNav)).toBe(false);
    expect(vibrate).toHaveBeenCalledTimes(1);
  });

  it('detects iOS / iPadOS and selects the native switch overlay path only when enabled', () => {
    const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15' };
    const ipadDesktopUa = {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    };
    const macDesktop = {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 0,
    };

    expect(isIosDevice(iphone)).toBe(true);
    expect(isIosDevice(ipadDesktopUa)).toBe(true);
    expect(isIosDevice(macDesktop)).toBe(false);

    expect(shouldUseIosSwitchHaptic(iphone)).toBe(true);
    expect(shouldUseIosSwitchHaptic(ipadDesktopUa)).toBe(true);
    expect(shouldUseIosSwitchHaptic(macDesktop)).toBe(false);

    setHapticsEnabled(false);
    expect(shouldUseIosSwitchHaptic(iphone)).toBe(false);
  });

  it('switch overlay invokes the button handler exactly once across label click + synthetic input click', () => {
    const onActivate = vi.fn();
    const handlers = createSwitchOverlayHandlers(onActivate, () => false);

    // 1. User taps the transparent <label> covering the button.
    const labelEv = fakeEvent();
    handlers.onLabelClick(labelEv);
    // Must NOT preventDefault so WebKit toggles <input type="checkbox" switch> and plays the tick.
    expect(labelEv.prevented).toBe(false);
    expect(labelEv.stopped).toBe(true);
    expect(onActivate).toHaveBeenCalledTimes(1);

    // 2. Browser immediately dispatches synthetic click on the associated <input>.
    const inputEv = fakeEvent();
    handlers.onInputClick(inputEv);
    expect(inputEv.stopped).toBe(true);
    // Handler must still have run only once!
    expect(onActivate).toHaveBeenCalledTimes(1);

    // 3. A second user tap works again.
    handlers.onLabelClick(fakeEvent());
    handlers.onInputClick(fakeEvent());
    expect(onActivate).toHaveBeenCalledTimes(2);
  });

  it('switch overlay suppresses activation and prevents toggle when disabled', () => {
    const onActivate = vi.fn();
    const handlers = createSwitchOverlayHandlers(onActivate, () => true);

    const labelEv = fakeEvent();
    handlers.onLabelClick(labelEv);
    expect(labelEv.prevented).toBe(true);
    expect(labelEv.stopped).toBe(true);
    expect(onActivate).not.toHaveBeenCalled();

    const inputEv = fakeEvent();
    handlers.onInputClick(inputEv);
    expect(onActivate).not.toHaveBeenCalled();
  });
});
