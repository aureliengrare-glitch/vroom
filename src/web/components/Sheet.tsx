import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { HapticButton } from './Haptic.tsx';

/**
 * iOS-style bottom sheet for card detail views. Dismissible via backdrop button, Escape, or Done button.
 */
export function Sheet({
  open,
  title,
  subtitle,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string | undefined;
  onClose: () => void;
  children: ComponentChildren;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div class="sheet-backdrop">
      <button type="button" class="sheet-backdrop__scrim" aria-label="Close detail sheet" onClick={onClose} />
      <div class="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div class="sheet__handle" aria-hidden="true" />
        <header class="sheet__header">
          <div>
            <h2 class="sheet__title">{title}</h2>
            {subtitle && <p class="sheet__subtitle">{subtitle}</p>}
          </div>
          <HapticButton class="sheet__close" onClick={onClose} aria-label="Close">
            Done
          </HapticButton>
        </header>
        <div class="sheet__body">{children}</div>
      </div>
    </div>
  );
}
