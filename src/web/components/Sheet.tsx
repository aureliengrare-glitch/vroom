import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect } from 'preact/hooks';
import { useT } from '../lib/i18n.tsx';
import { HapticButton } from './Haptic.tsx';

/**
 * iOS-style bottom sheet for card detail views.
 * Portalled into `document.body` so it always renders above the fixed bottom tab bar and never
 * gets clipped by a view's stacking context or scroll container. Dismissible via backdrop button,
 * Escape, or Done button.
 */
export function Sheet({
  open,
  title,
  subtitle,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string | undefined;
  onClose: () => void;
  footer?: ComponentChildren;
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

  const t = useT();
  if (!open) return null;

  const content = (
    <div class="sheet-backdrop">
      <button type="button" class="sheet-backdrop__scrim" aria-label={t('common.closeSheet')} onClick={onClose} />
      <div class="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div class="sheet__handle" aria-hidden="true" />
        <header class="sheet__header">
          <div>
            <h2 class="sheet__title">{title}</h2>
            {subtitle && <p class="sheet__subtitle num">{subtitle}</p>}
          </div>
          <HapticButton class="sheet__close" onClick={onClose} aria-label={t('common.close')}>
            {t('common.close')}
          </HapticButton>
        </header>
        <div class={footer ? 'sheet__body sheet__body--with-footer' : 'sheet__body'}>{children}</div>
        {footer && <footer class="sheet__footer">{footer}</footer>}
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(content, document.body);
  }
  return content;
}
