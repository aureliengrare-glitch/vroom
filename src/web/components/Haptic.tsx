import type { ComponentChildren, ComponentProps } from 'preact';
import { useId, useRef } from 'preact/hooks';
import {
  createSwitchOverlayHandlers,
  isHapticsEnabled,
  shouldUseIosSwitchHaptic,
  triggerHaptic,
} from '../lib/haptics.ts';

export interface HapticButtonProps extends Omit<ComponentProps<'button'>, 'onClick' | 'type' | 'disabled'> {
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
  /** Haptic vibration duration/pattern on Android (ignored on iOS where switch tick is fixed). */
  hapticPattern?: number | number[];
  /** Optional wrapper class name (defaults to "haptic-wrap"). */
  wrapClassName?: string;
  /** Override platform detection (primarily for unit tests). */
  forceIosSwitch?: boolean;
  onClick?: () => void;
  children?: ComponentChildren;
}

/**
 * Button with sparing, platform-native haptic feedback:
 * - On iOS Safari (17.4+ / 26.5+): mounts a visually hidden, unnamed `<input type="checkbox" switch>`
 *   paired with a transparent full-cover `<label>` over the button so a trusted user tap triggers
 *   WebKit's native switch haptic while invoking `onClick` exactly once.
 * - On Android / browsers with `navigator.vibrate`: triggers a short vibration pulse on click.
 * - Everywhere else (or when haptics are disabled in Settings): plain button no-op.
 *
 * Keyboard focus and assistive technology always interact with the underlying semantic `<button>`.
 */
export function HapticButton({
  type = 'button',
  disabled = false,
  hapticPattern = 10,
  wrapClassName = '',
  forceIosSwitch,
  onClick,
  class: cls,
  className,
  children,
  ...rest
}: HapticButtonProps) {
  const switchId = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const useIosSwitch =
    !disabled && (forceIosSwitch !== undefined ? forceIosSwitch && isHapticsEnabled() : shouldUseIosSwitchHaptic());

  const runAction = () => {
    if (disabled) return;
    if (type === 'submit') {
      const form = buttonRef.current?.form;
      if (form) {
        form.requestSubmit();
        return;
      }
    }
    onClick?.();
  };

  const overlay = createSwitchOverlayHandlers(runAction, () => disabled);
  const resolvedClass = [cls, className].filter(Boolean).join(' ') || undefined;

  if (!useIosSwitch) {
    return (
      <button
        ref={buttonRef}
        type={type}
        disabled={disabled}
        class={resolvedClass}
        onClick={() => {
          if (disabled) return;
          triggerHaptic(hapticPattern);
          onClick?.();
        }}
        {...rest}
      >
        {children}
      </button>
    );
  }

  return (
    <span class={`haptic-wrap ${wrapClassName}`.trim()}>
      <button
        ref={buttonRef}
        type={type}
        disabled={disabled}
        class={resolvedClass}
        onClick={() => {
          if (disabled) return;
          onClick?.();
        }}
        {...rest}
      >
        {children}
      </button>
      <input
        id={switchId}
        type="checkbox"
        class="haptic-switch-input"
        aria-hidden="true"
        tabIndex={-1}
        {...({ switch: '' } as Record<string, string>)}
        onClick={(e) => overlay.onInputClick(e)}
      />
      {/* biome-ignore lint/a11y/noLabelWithoutControl: associated with the hidden switch input via htmlFor */}
      <label
        htmlFor={switchId}
        class="haptic-switch-label"
        aria-hidden="true"
        onClick={(e) => overlay.onLabelClick(e)}
      />
    </span>
  );
}
